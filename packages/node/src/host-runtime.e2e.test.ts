import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ed25519 } from '@noble/curves/ed25519.js'
import { chromium } from 'playwright'
import type { Browser, BrowserContext, Page } from 'playwright'
import { createServer } from 'vite'
import type { ViteDevServer } from 'vite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { NETWORK_REACH_FEATURE, encodeCanonical, toHex } from '@o2/core'
import type { CanonicalValue } from '@o2/core'
import { nodeKeyForPeerId } from '@o2/libp2p'
import { encodeRequest, parseResponse } from '@o2/net'
import { fixtureViteCacheDir, launchFixtureBrowser } from './e2e-browser-launch.ts'
import { FabricNode } from './fabric-node.ts'

/**
 * APP-02 (o2 #61), criterion 1 over real tabs: the in-tree reference provider
 * (`packages/browser/src/host-runtime.worker.ts`, a plain module Worker with no runtime) holds
 * the only port to tab A's `HostRuntime`, and through the protocol alone it completes an app
 * request to tab B, a block put and get, and a provider lookup.
 *
 * Each tab's page code plays the trusted page. It starts a `BrowserNode` on the local relay,
 * builds the `HostRuntimeNode` capability object from it, opens a `HostRuntime` on one end of a
 * `MessageChannel`, builds the Worker from its URL and transfers it the other end. The Worker is
 * handed nothing else, so everything it learns about the node arrives as a v1 reply on that
 * port. The test drives the Worker only by telling the page which op the Worker should send.
 *
 * ## The provider lookup reads the remote tab, both ways
 *
 * A node's asking index leaves the node itself out (`DhtRecordIndexOptions.self`, 47-14's
 * deviation 4), so a lookup from A's own port never lists A. So each tab runs a reference
 * Worker: A's Worker finds B for a block B holds, and B's Worker finds A for the block A's
 * Worker put through the port. The second is #61's "a lookup lists A after A announces the
 * block", read from the only place it can be read.
 *
 * The rig is 47-08's (`app-endpoint-webrtc.e2e.test.ts`): the capability harness page, modules
 * loaded with a STRING evaluate (Vitest rewrites `import()` in a function it serialises), and a
 * local `FabricNode` relay for signalling. One host, one chromium, no STUN.
 *
 * The file also carries two 47-GAPS rows the same rig can read: B11 (e), a host closed with a
 * request in flight in a real tab, and B13, a tab's serving index read by a peer over RPC.
 */

const ROOT = fileURLToPath(new URL('../../..', import.meta.url))
const PAGE = 'packages/browser/harness/capability.html'

/** The photo app's protocol id, from o2alexanderfedin/photo-compression#19. */
const APP = '/spic/rpc/1.0.0'

/** Page load, Vite's first transform of the module graph, and node start. */
const TAB_BUDGET_MS = 180_000

/** A body byte B's app handler never answers, so a request can be held in flight. */
const NEVER_ANSWERED = 0xff

/**
 * A publisher key every node here pins. The B13 tabs need one to build a fetch service; the
 * others execute nothing, and pinning a key keeps this file out of
 * `trust-anchors.node.test.ts`'s count of specs that opt out of provenance.
 */
const PUBLISHER_PUB = toHex(ed25519.getPublicKey(new Uint8Array(32).fill(0x24)))

interface Tab {
  readonly name: string
  readonly context: BrowserContext
  readonly page: Page
  readonly peerId: string
  readonly nodeKey: string
}

let relay: FabricNode
let relayAddr: string
let server: ViteDevServer
let browser: Browser
let baseUrl: string
let workdir: string
const tabs: Tab[] = []

/** The byte length of the request frame an app endpoint sends for request `id`. */
function requestFrameBytes(id: number, body: CanonicalValue): number {
  const encoded = encodeCanonical({ k: 'req', id, body })
  if (!encoded.ok) throw new Error('request frame does not encode')
  return encoded.bytes.byteLength
}

/**
 * Load the harness page in its own context and start a `BrowserNode` in it on the relay.
 * `extra` is spread into the node's options (B13's tabs enrol and may hold reach grants).
 */
async function openTab(name: string, extra: string = '{}'): Promise<Tab> {
  const context = await browser.newContext()
  const page = await context.newPage()
  page.on('pageerror', (error) => {
    process.stderr.write(`[${name}] page error: ${error.message}\n`)
  })
  page.on('console', (message) => {
    if (message.type() === 'error') process.stderr.write(`[${name}] console: ${message.text()}\n`)
  })
  await page.goto(`${baseUrl}${PAGE}`)
  await page.waitForFunction(() => typeof window.o2capability !== 'undefined', null, { timeout: TAB_BUDGET_MS })

  // A string, not a function: see the file's docblock. `globalThis.app02` is the page's state.
  // `provide()` is the trusted page code #61 describes: capabilities in, one port out.
  const peerId = (await page.evaluate(`(async () => {
    const [browserNode, workerFactory, net, libp2p, core] = await Promise.all([
      import('/packages/browser/src/browser-node.ts'),
      import('/packages/browser/src/worker-factory.ts'),
      import('/packages/net/src/index.ts'),
      import('/packages/libp2p/src/index.ts'),
      import('/packages/core/src/index.ts'),
    ])
    const extra = ${extra}
    if (extra.enrollment) extra.enrollment.userPrivateKey = new Uint8Array(extra.enrollment.userPrivateKey)
    const node = await browserNode.BrowserNode.start({
      relayAddrs: [${JSON.stringify(relayAddr)}],
      blockstoreName: ${JSON.stringify(`o2-app02-${name}`)},
      trustAnchors: [${JSON.stringify(PUBLISHER_PUB)}],
      whenSeedIsGone: 'mints-a-new-identity',
      identityProtection: { kind: 'writes-no-new-secret' },
      startReporting: 'reports-its-own-start',
      // The relay listens on loopback, which libp2p refuses from a browser by default.
      allowPrivateAddrs: true,
      createWorker: workerFactory.createTaskWorker,
      ...extra,
    })
    const capabilities = {
      peerId: node.peerId,
      nodeKey: libp2p.nodeKeyForPeerId(node.peerId),
      ownerKey: node.certificate?.userKey ?? null,
      openAppEndpoint: (protocol) => node.openAppEndpoint(protocol),
      releaseAppEndpoint: (protocol) => node.releaseAppEndpoint(protocol),
      maxMessageBytes: node.transport.maxMessageBytes,
      blockstore: node.blockstore,
      sovereignCids: node.sovereignCids,
      egress: node.egress,
      recordIndex: node.recordIndex,
      verifyChain: (chain, options) => core.verifyChain(chain, { ...options, now: Date.now() }),
      hostedRuntimes: node.hostedRuntimes,
    }
    const state = {
      node,
      net,
      app: null,
      host: null,
      worker: null,
      events: [],
      errors: [],
      pending: new Map(),
      held: new Map(),
      nextAsk: 0,
      async provide() {
        const channel = new MessageChannel()
        state.host = new net.HostRuntime(capabilities, channel.port1)
        state.events = []
        const worker = new Worker('/packages/browser/src/host-runtime.worker.ts', { type: 'module' })
        state.worker = worker
        const ready = new Promise((resolve) => {
          worker.addEventListener('message', (event) => {
            const report = event.data
            if (report.kind === 'ready') resolve()
            if (report.kind === 'event') state.events.push(report.message)
            if (report.kind === 'error') state.errors.push(report.detail)
            if (report.kind === 'answer') {
              state.pending.get(report.ask)?.(report.reply)
              state.pending.delete(report.ask)
            }
          })
        })
        worker.postMessage({ kind: 'port', port: channel.port2 }, [channel.port2])
        await ready
      },
      ask(op, fields = {}) {
        const ask = state.nextAsk++
        const reply = new Promise((resolve) => state.pending.set(ask, resolve))
        state.worker.postMessage({ kind: 'ask', ask, op, fields })
        return reply
      },
    }
    globalThis.app02 = state
    return node.peerId
  })()`)) as string

  const nodeKey = nodeKeyForPeerId(peerId)
  if (nodeKey === null) throw new Error(`${name}: a tab peer id names an Ed25519 key`)
  const tab: Tab = { name, context, page, peerId, nodeKey }
  tabs.push(tab)
  return tab
}

/** The page state, typed loosely: the page holds live objects, and each evaluate returns JSON. */
interface PageState {
  readonly node: {
    readonly webrtcAddrs: readonly string[]
    readonly libp2p: { getProtocols(): string[] }
    readonly egress: { readonly manifest: { readonly entries: readonly { readonly to: string; readonly bytes: number }[] } }
    readonly blockstore: { put(bytes: Uint8Array): Promise<{ toString(): string }> }
    readonly rpc: { request(to: string, body: unknown): Promise<unknown> }
    readonly certificate: { readonly nodeKey: string } | null
    dial(address: string): Promise<string>
    openAppEndpoint(protocol: string, options?: { readonly timeoutMs?: number }): Promise<{
      serve(handler: (from: string, body: unknown) => Promise<unknown>): void
      request(to: string, body: unknown): Promise<unknown>
    }>
  }
  app: {
    serve(handler: (from: string, body: unknown) => Promise<unknown>): void
    request(to: string, body: unknown): Promise<unknown>
  } | null
  readonly host: { close(): Promise<void>; readonly provider: unknown } | null
  readonly events: { readonly event?: string; readonly incomingId?: number }[]
  readonly errors: string[]
  readonly held: Map<string, Promise<unknown>>
  provide(): Promise<void>
  ask(op: string, fields?: Record<string, unknown>): Promise<Record<string, unknown>>
}

/** Ask `tab`'s reference Worker to send `op`, and return the node's reply as JSON-safe data. */
async function askWorker(tab: Tab, op: string, fields: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  return tab.page.evaluate(
    async ([o, f]) => {
      const state = (globalThis as unknown as { app02: PageState }).app02
      // Byte fields cross as number arrays and become bytes here, in the page.
      const fieldsIn: Record<string, unknown> = {}
      for (const [key, value] of Object.entries(f as Record<string, unknown>)) {
        fieldsIn[key] = Array.isArray(value) && key !== 'chain' ? new Uint8Array(value as number[]) : value
      }
      const reply = await state.ask(o as string, fieldsIn)
      const out: Record<string, unknown> = {}
      for (const [key, value] of Object.entries(reply)) out[key] = value instanceof Uint8Array ? [...value] : value
      return out
    },
    [op, fields] as const,
  )
}

beforeAll(async () => {
  workdir = await mkdtemp(join(tmpdir(), 'o2-app02-tabs-'))
  relay = await FabricNode.start({
    relayAdmission: 'admits-any-peer',
    startReporting: 'reports-its-own-start',
    maxReservations: 16,
    listen: ['/ip4/127.0.0.1/tcp/0/ws'],
    blockstoreDir: join(workdir, 'relay'),
    // B13's tabs enrol with the relay, so their records carry a certificate a peer verifies.
    issuesCertificates: 'issues-without-an-aggregate-budget',
    // Relays and issues, executes nothing.
    trustAnchors: [PUBLISHER_PUB],
  })
  const address = relay.browserDialableAddrs[0]
  if (address === undefined) throw new Error('relay produced no browser-dialable address')
  relayAddr = address

  server = await createServer({ root: ROOT, logLevel: 'error', server: { port: 0 }, cacheDir: fixtureViteCacheDir(ROOT) })
  await server.listen()
  const url = server.resolvedUrls?.local[0]
  if (url === undefined) throw new Error('vite dev server produced no URL')
  baseUrl = url.endsWith('/') ? url : `${url}/`
  browser = await launchFixtureBrowser(chromium)
}, 180_000)

afterAll(async () => {
  for (const tab of tabs) {
    await tab.page
      .evaluate(async () => {
        const state = (globalThis as unknown as { app02?: PageState }).app02
        await state?.host?.close()
        await (state?.node as unknown as { stop(): Promise<void> } | undefined)?.stop()
      })
      .catch(() => {})
    await tab.context.close().catch(() => {})
  }
  await browser?.close().catch(() => {})
  await server?.close().catch(() => {})
  await relay?.stop().catch(() => {})
  await rm(workdir, { recursive: true, force: true })
}, 120_000)

/** Tabs A and B, A dialed to B's `/webrtc` address, B serving the app id. Opened once. */
let pair: Promise<{ readonly a: Tab; readonly b: Tab }> | null = null

function openPair(): Promise<{ readonly a: Tab; readonly b: Tab }> {
  pair ??= (async () => {
    const a = await openTab('a')
    const b = await openTab('b')
    // B answers on the app id with its own endpoint, as a remote app would: the body
    // reversed, or never, for a body that starts with NEVER_ANSWERED.
    await b.page.evaluate(
      async ([protocol, never]) => {
        const state = (globalThis as unknown as { app02: PageState }).app02
        state.app = await state.node.openAppEndpoint(protocol as string)
        state.app.serve(async (_from, body) => {
          if (!(body instanceof Uint8Array)) return { error: 'not bytes' }
          if (body[0] === never) return new Promise<unknown>(() => {})
          return Uint8Array.from(body).reverse()
        })
      },
      [APP, NEVER_ANSWERED] as const,
    )
    const bWebrtc = await b.page.evaluate(async () => {
      const node = (globalThis as unknown as { app02: PageState }).app02.node
      const deadline = Date.now() + 60_000
      while (Date.now() < deadline) {
        if (node.webrtcAddrs.length > 0) return [...node.webrtcAddrs]
        await new Promise((r) => setTimeout(r, 100))
      }
      return []
    })
    expect(bWebrtc.length).toBeGreaterThan(0)
    // Page code dials, never the Worker: the Worker has no node to dial with.
    const dialed = await a.page.evaluate(
      async (address) => (globalThis as unknown as { app02: PageState }).app02.node.dial(address),
      bWebrtc[0]!,
    )
    expect(dialed).toBe(b.peerId)
    return { a, b }
  })()
  return pair
}

describe('APP-02 - the reference provider completes #61 criterion 1 over real tabs', () => {
  it('through the protocol alone: an app request to tab B, a block put and get, and provider lookups both ways', async () => {
    const { a, b } = await openPair()
    await a.page.evaluate(async () => (globalThis as unknown as { app02: PageState }).app02.provide())

    // #61 rule 3: hello first, and the host reports the provider before anything else.
    expect(await askWorker(a, 'hello', { name: 'o2-reference', version: '1' })).toEqual({ v: 1, id: 0, ok: true, protocolVersion: 1 })
    expect(await a.page.evaluate(() => (globalThis as unknown as { app02: PageState }).app02.host!.provider)).toEqual({
      name: 'o2-reference',
      version: '1',
    })
    expect(await askWorker(a, 'whoami')).toEqual({ v: 1, id: 1, ok: true, peerId: a.peerId, nodeKey: a.nodeKey, ownerKey: null })

    // Request and response with a remote peer. An odd size, so A's manifest entry is
    // identified by its exact frame length.
    expect(await askWorker(a, 'app.open', { protocol: APP })).toEqual({ v: 1, id: 2, ok: true })
    const body = Array.from({ length: 1237 }, (_, i) => i % 251)
    const asked = await askWorker(a, 'app.request', { protocol: APP, to: b.peerId, body })
    expect(asked['ok']).toBe(true)
    expect(asked['body']).toEqual([...body].reverse())
    // CAP-04 / T-47-36: the frame the Worker's request became left through A's one egress tap.
    const entries = await a.page.evaluate(() =>
      (globalThis as unknown as { app02: PageState }).app02.node.egress.manifest.entries.map((e) => ({ to: e.to, bytes: e.bytes })),
    )
    expect(entries).toContainEqual({ to: b.peerId, bytes: requestFrameBytes(1, new Uint8Array(body)) })

    // A block put and get through the port, into A's real store.
    const bytes = [...new TextEncoder().encode('a block the reference provider put through the port, 47-24')]
    const put = await askWorker(a, 'block.put', { bytes })
    expect(put['ok']).toBe(true)
    const cid = put['cid'] as string
    expect(await askWorker(a, 'block.get', { cid })).toEqual({ v: 1, id: 5, ok: true, bytes })

    // A lookup from A's Worker finds B, for a block B holds.
    const bCid = await b.page.evaluate(async () => {
      const state = (globalThis as unknown as { app02: PageState }).app02
      return (await state.node.blockstore.put(new TextEncoder().encode('a block tab B holds, 47-24'))).toString()
    })
    const fromA = await askWorker(a, 'providers', { cid: bCid })
    expect(fromA['ok']).toBe(true)
    expect(fromA['nodeKeys']).toContain(b.nodeKey)

    // And B's own reference Worker finds A, for the block A's Worker put.
    await b.page.evaluate(async () => (globalThis as unknown as { app02: PageState }).app02.provide())
    expect(await askWorker(b, 'hello', { name: 'o2-reference', version: '1' })).toMatchObject({ ok: true })
    const fromB = await askWorker(b, 'providers', { cid })
    expect(fromB['ok']).toBe(true)
    expect(fromB['nodeKeys']).toContain(a.nodeKey)
    console.info(`APP-02 provider lookups: from A ${JSON.stringify(fromA['nodeKeys'])}, from B ${JSON.stringify(fromB['nodeKeys'])}`)

    for (const tab of [a, b]) {
      expect(await tab.page.evaluate(() => (globalThis as unknown as { app02: PageState }).app02.errors)).toEqual([])
    }
    // Closing A's host gives the id back in the tab (47-GAPS B10), for the next case.
    const released = await a.page.evaluate(async (protocol) => {
      const state = (globalThis as unknown as { app02: PageState }).app02
      await state.host!.close()
      return !state.node.libp2p.getProtocols().includes(protocol)
    }, APP)
    expect(released).toBe(true)
  }, 360_000)

  it('[47-GAPS B11e] a host closed with requests in flight answers both by name in a real tab, never by timeout', async () => {
    const { a, b } = await openPair()
    await a.page.evaluate(async () => (globalThis as unknown as { app02: PageState }).app02.provide())
    expect(await askWorker(a, 'hello', { name: 'o2-reference', version: '1' })).toMatchObject({ ok: true })
    expect(await askWorker(a, 'app.open', { protocol: APP })).toMatchObject({ ok: true })
    expect(await askWorker(a, 'app.serve', { protocol: APP })).toMatchObject({ ok: true })

    // In flight both ways: the Worker's request B never answers, and B's request the Worker
    // never answers (B's endpoint keeps the default 30 s timeout).
    await a.page.evaluate(
      async ([to, protocol, never]) => {
        const state = (globalThis as unknown as { app02: PageState }).app02
        state.held.set(
          'outgoing',
          state.ask('app.request', { protocol, to, body: new Uint8Array([never as number]) }),
        )
      },
      [b.peerId, APP, NEVER_ANSWERED] as const,
    )
    await b.page.evaluate(async (to) => {
      const state = (globalThis as unknown as { app02: PageState }).app02
      state.held.set('incoming', state.app!.request(to, new Uint8Array([7])))
    }, a.peerId)
    await a.page.evaluate(async () => {
      const state = (globalThis as unknown as { app02: PageState }).app02
      const deadline = Date.now() + 20_000
      while (!state.events.some((e) => e.event === 'app.incoming')) {
        if (Date.now() > deadline) throw new Error('no app.incoming event reached the Worker')
        await new Promise((r) => setTimeout(r, 20))
      }
    })

    const closedAt = Date.now()
    const atA = await a.page.evaluate(async (protocol) => {
      const state = (globalThis as unknown as { app02: PageState }).app02
      const started = performance.now()
      const released = state.host!.close()
      const outgoing = (await state.held.get('outgoing')) as Record<string, unknown>
      const answeredMs = Math.round(performance.now() - started)
      await released
      const releasedMs = Math.round(performance.now() - started)
      const deadline = Date.now() + 5_000
      while (!state.events.some((e) => e.event === 'stop') && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 20))
      }
      return {
        outgoing: { ok: outgoing['ok'], refusal: outgoing['refusal'] },
        answeredMs,
        releasedMs,
        stopEvent: state.events.some((e) => e.event === 'stop'),
        stillHeld: state.node.libp2p.getProtocols().includes(protocol as string),
      }
    }, APP)
    const atB = await b.page.evaluate(async () => {
      const state = (globalThis as unknown as { app02: PageState }).app02
      return state.held.get('incoming')!.then(
        (reply) => ({ reply }),
        (cause: unknown) => ({ failed: String(cause) }),
      )
    })
    const remoteMs = Date.now() - closedAt
    console.info(`47-GAPS B11e tab host close: ${JSON.stringify(atA)}; B answered ${JSON.stringify(atB)} ${remoteMs} ms after the close began`)

    expect(atA.outgoing).toEqual({ ok: false, refusal: 'closed' })
    expect(atA.stopEvent).toBe(true)
    expect(atA.stillHeld).toBe(false)
    expect(atB).toEqual({ reply: { error: 'the host runtime closed' } })
    expect(remoteMs).toBeLessThan(10_000)
  }, 360_000)
})

describe('47-GAPS B13 - a peer reads a tab\'s serving index over RPC', () => {
  it('[47-GAPS B13] a tab that offers reach answers records with network-reach, and one that does not answers none', async () => {
    const enrol = (label: string, grants: boolean): string =>
      JSON.stringify({
        enrollment: { userPrivateKey: [...new Uint8Array(32).fill(label === 'granting' ? 0xc1 : 0xc2)], providerAddr: relayAddr },
        ...(grants ? { reachGrants: { operatorKey: 'ab'.repeat(32), chains: [] } } : {}),
      })
    const granting = await openTab('granting', enrol('granting', true))
    const plain = await openTab('plain', enrol('plain', false))

    const read = async (tab: Tab): Promise<{ readonly nodeKey: string | null; readonly features: unknown }> => {
      const certified = await tab.page.evaluate(
        () => (globalThis as unknown as { app02: PageState }).app02.node.certificate?.nodeKey ?? null,
      )
      expect(certified, `${tab.name} enrolled without a certificate`).toBe(tab.nodeKey)
      // The relay asks the tab directly over the fabric rpc: the serving index's answer, not
      // the copy its publisher put into the keyspace.
      const response = parseResponse(await relay.rpc.request(tab.peerId, encodeRequest({ kind: 'records', nodeKey: tab.nodeKey })))
      if (response?.kind !== 'records' || response.records === null) throw new Error(`${tab.name} answered no records`)
      return { nodeKey: response.records.certificate.nodeKey, features: response.records.capabilities.features }
    }
    const fromGranting = await read(granting)
    const fromPlain = await read(plain)
    console.info(`47-GAPS B13 records over RPC: granting ${JSON.stringify(fromGranting)}, plain ${JSON.stringify(fromPlain)}`)
    expect(fromGranting).toEqual({ nodeKey: granting.nodeKey, features: [NETWORK_REACH_FEATURE] })
    expect(fromPlain).toEqual({ nodeKey: plain.nodeKey, features: [] })
  }, 360_000)
})
