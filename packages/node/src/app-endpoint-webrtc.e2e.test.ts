import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import type { Browser, BrowserContext, Page } from 'playwright'
import { createServer } from 'vite'
import type { ViteDevServer } from 'vite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { encodeCanonical } from '@o2/core'
import type { CanonicalValue } from '@o2/core'
import type { BrowserNode } from '@o2/browser'
import type { RpcEndpoint, encodeRequest, parseResponse } from '@o2/net'
// Test-only relative import, the same one `app-endpoint.node.test.ts` takes.
import { MODULE_ECHOES_INPUT } from '../../core/src/executor/fixtures.ts'
import { fixtureViteCacheDir, launchFixtureBrowser } from './e2e-browser-launch.ts'
import { FabricNode } from './fabric-node.ts'

/**
 * APP-01 (o2 #60), the browser half: an app endpoint on two real tabs.
 *
 * `app-endpoint.node.test.ts` holds #60's node-side criteria at real `FabricNode`s. This
 * file holds the two browser criteria, as #60 writes them:
 *
 * 1. on one `BrowserNode`, an app endpoint on `/spic/rpc/1.0.0` and the fabric's agent
 *    endpoint serve together, so a fabric exec dispatched to that tab by another browser
 *    node still succeeds after the app endpoint is open;
 * 2. two browser nodes exchange a request on `/spic/rpc/1.0.0` over a direct WebRTC
 *    connection, read off the connection and not assumed.
 *
 * ## Why the tabs are driven through the capability harness page, not the demo page
 *
 * `two-tabs.e2e.test.ts` drives `window.o2`, the demo's `TabApi`. That surface keeps its
 * node private, and it has no app endpoint, so it cannot reach `openAppEndpoint`. Adding one
 * would be a production hook for a test, which this plan forbids. So each tab loads the
 * test-only `packages/browser/harness/capability.html` (the precedent is
 * `cold-start-seed-race.e2e.test.ts`) and constructs its own `BrowserNode` through the same
 * `BrowserNode.start` the demo calls. The page's module graph already holds `browser-node.ts`,
 * so Vite has nothing new to optimise and does not reload the page under the test.
 *
 * The modules are loaded with a STRING evaluate. A function passed to `page.evaluate` is
 * transformed by Vitest first, and Vitest rewrites `import()` into a helper that does not
 * exist in the page. Every later evaluate is a function over `globalThis.app01`, and each
 * returns only plain JSON.
 *
 * ## What "direct" is read from
 *
 * A tab's `/webrtc` address contains `/p2p-circuit`, because it names the relay that carries
 * its SDP. So a substring cannot tell a relayed connection from a direct one. What does is
 * `connection.limits`: libp2p sets it on a relayed circuit and leaves it undefined on a
 * WebRTC connection. A pair that upgraded also keeps its signalling circuit open beside the
 * WebRTC connection, so "a WebRTC connection exists" does not show that the request used it.
 * Before the app request, this file closes every limited connection between the two tabs, on
 * both sides, and then reads that every connection left is unlimited and `/webrtc`. The
 * connections are read again after the exchange, and the same must hold there.
 *
 * **The body size is NOT a second proof, and it was measured not to be one.** The echo is
 * {@link APP_BODY_BYTES} each way, over the 64 KiB each way a relayed connection carries at
 * the shipped `RELAY_DATA_LIMIT_BYTES` (CLAUDE.md, Connectivity, amended 2026-08-24). On
 * 2026-11-20 the helper below was planted to close the WebRTC connection and keep the
 * circuit, with the connection assertions disabled. The echo still completed, because
 * libp2p does not open a stream on a limited connection when it can dial an unlimited one:
 * the reading after the exchange held a NEW `/webrtc` connection, unlimited, beside the
 * circuit. So no run here has sent the body over a circuit, and the claim "direct" rests
 * on the two connection readings alone.
 *
 * ## What this file does not claim
 *
 * One host, one chromium, the local relay only, and no STUN. These are two tabs of one
 * machine. The three-engine reading of the `/o2/` refusal is
 * `packages/browser/src/app-endpoint.browser.test.ts`.
 */

const ROOT = fileURLToPath(new URL('../../..', import.meta.url))
const PAGE = 'packages/browser/harness/capability.html'

/** The photo app's protocol id, from o2alexanderfedin/photo-compression#19. */
const APP = '/spic/rpc/1.0.0'

/**
 * The echo body's byte length. It is an odd size, so A's manifest entry for the reply is
 * identified by its exact frame length among the fabric frames A also sent to B. It is
 * over 64 KiB, but see the file's docblock for why that is not a proof of a direct path.
 */
const APP_BODY_BYTES = 96 * 1024 + 13

/**
 * Phase 47.1 (Pitfall 10): a body above `byteStream`'s 4 MiB default read buffer, on both
 * ends, so the framed writer's whole-message write and the framed reader's raised buffer are
 * both exercised over direct WebRTC, whose transport splits writes at 16 KiB. Odd, like
 * {@link APP_BODY_BYTES}, so a short reply cannot match by length.
 */
const LARGE_BODY_BYTES = 6 * 1024 * 1024 + 7

/** Page load, Vite's first transform of the module graph, and node start. */
const TAB_BUDGET_MS = 180_000

/** What each tab's page holds between evaluates. Types only: the page receives none of this. */
interface PageState {
  readonly BrowserNode: typeof BrowserNode
  readonly createTaskWorker: () => Worker
  readonly encodeRequest: typeof encodeRequest
  readonly parseResponse: typeof parseResponse
  node: BrowserNode | null
  app: RpcEndpoint | null
  handled: number
}

/** One connection a tab holds to a peer, as plain JSON. */
interface HeldConnection {
  readonly remoteAddr: string
  readonly limited: boolean
  readonly status: string
}

interface Tab {
  readonly name: string
  readonly context: BrowserContext
  readonly page: Page
  readonly peerId: string
}

let relay: FabricNode
let relayAddr: string
let server: ViteDevServer
let browser: Browser
let baseUrl: string
let workdir: string
const tabs: Tab[] = []

/** The byte length of the reply frame `RpcEndpoint` sends for request `id`. */
function replyFrameBytes(id: number, body: CanonicalValue): number {
  const encoded = encodeCanonical({ k: 'res', id, body })
  if (!encoded.ok) throw new Error('reply frame does not encode')
  return encoded.bytes.byteLength
}

/** Load the harness page in its own context, and start a `BrowserNode` in it on the relay. */
async function openTab(name: string): Promise<Tab> {
  const context = await browser.newContext()
  const page = await context.newPage()
  page.on('pageerror', (error) => {
    process.stderr.write(`[${name}] page error: ${error.message}\n`)
  })
  page.on('console', (message) => {
    if (message.type() === 'error') process.stderr.write(`[${name}] console: ${message.text()}\n`)
  })

  await page.goto(`${baseUrl}${PAGE}`)
  await page.waitForFunction(() => typeof window.o2capability !== 'undefined', null, {
    timeout: TAB_BUDGET_MS,
  })
  // A string, not a function: see the file's docblock.
  await page.evaluate(`(async () => {
    const [browserNode, workerFactory, net] = await Promise.all([
      import('/packages/browser/src/browser-node.ts'),
      import('/packages/browser/src/worker-factory.ts'),
      import('/packages/net/src/index.ts'),
    ])
    globalThis.app01 = {
      BrowserNode: browserNode.BrowserNode,
      createTaskWorker: workerFactory.createTaskWorker,
      encodeRequest: net.encodeRequest,
      parseResponse: net.parseResponse,
      node: null,
      app: null,
      handled: 0,
    }
  })()`)

  const peerId = await page.evaluate(
    async ([address, store]) => {
      const state = (globalThis as unknown as { app01: PageState }).app01
      state.node = await state.BrowserNode.start({
        relayAddrs: [address!],
        blockstoreName: store!,
        // DET-03: the fabric exec below runs an unsigned fixture module. The subject is that
        // the fabric keeps executing beside an app endpoint, not artifact provenance.
        trustAnchors: 'runs-unsigned-artifacts',
        whenSeedIsGone: 'mints-a-new-identity',
        identityProtection: { kind: 'writes-no-new-secret' },
        startReporting: 'reports-its-own-start',
        // The relay listens on loopback, which libp2p refuses from a browser by default.
        allowPrivateAddrs: true,
        createWorker: state.createTaskWorker,
      })
      return state.node.peerId
    },
    [relayAddr, `o2-app01-${name}`],
  )

  const tab: Tab = { name, context, page, peerId }
  tabs.push(tab)
  return tab
}

/** Every connection `tab` holds to `peer`, read off libp2p's own connection list. */
async function connectionsTo(tab: Tab, peer: string): Promise<HeldConnection[]> {
  return tab.page.evaluate((remote) => {
    const node = (globalThis as unknown as { app01: PageState }).app01.node!
    return node.libp2p
      .getConnections()
      .filter((c) => c.remotePeer.toString() === remote)
      .map((c) => ({ remoteAddr: c.remoteAddr.toString(), limited: c.limits !== undefined, status: c.status }))
  }, peer)
}

/** Close every limited connection `tab` holds to `peer`, and return how many it closed. */
async function closeLimitedTo(tab: Tab, peer: string): Promise<number> {
  return tab.page.evaluate(async (remote) => {
    const node = (globalThis as unknown as { app01: PageState }).app01.node!
    const limited = node.libp2p
      .getConnections()
      .filter((c) => c.remotePeer.toString() === remote && c.limits !== undefined)
    await Promise.all(limited.map(async (c) => c.close()))
    return limited.length
  }, peer)
}

beforeAll(async () => {
  workdir = await mkdtemp(join(tmpdir(), 'o2-app01-tabs-'))

  relay = await FabricNode.start({
    relayAdmission: 'admits-any-peer',
    startReporting: 'reports-its-own-start',
    maxReservations: 16,
    listen: ['/ip4/127.0.0.1/tcp/0/ws'],
    // DET-03: relays, executes nothing. The subject is two tabs reaching each other.
    trustAnchors: 'runs-unsigned-artifacts',
  })
  const address = relay.browserDialableAddrs[0]
  if (address === undefined) throw new Error('relay produced no browser-dialable address')
  relayAddr = address

  server = await createServer({
    root: ROOT,
    logLevel: 'error',
    server: { port: 0 },
    cacheDir: fixtureViteCacheDir(ROOT),
  })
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
        const state = (globalThis as unknown as { app01?: PageState }).app01
        await state?.node?.stop()
      })
      .catch(() => {})
    await tab.context.close().catch(() => {})
  }
  await browser?.close().catch(() => {})
  await server?.close().catch(() => {})
  await relay?.stop().catch(() => {})
  await rm(workdir, { recursive: true, force: true })
}, 120_000)

describe('APP-01 - two browser nodes on /spic/rpc/1.0.0 over direct WebRTC (o2 #60)', () => {
  it('serves a fabric exec beside an open app endpoint, then carries the app request over direct WebRTC', async () => {
    const a = await openTab('a')
    const b = await openTab('b')
    expect(a.peerId).not.toBe(b.peerId)

    // A opens the app endpoint and serves an echo BEFORE the fabric exec, so the exec runs
    // with the app endpoint fully in place. B opens its own, to ask from.
    const opened = await a.page.evaluate(async (protocol) => {
      const state = (globalThis as unknown as { app01: PageState }).app01
      const node = state.node!
      state.app = await node.openAppEndpoint(protocol)
      state.app.serve(async (_from, body) => {
        state.handled += 1
        return body
      })
      return { isFabricRpc: (state.app as unknown) === (node.rpc as unknown) }
    }, APP)
    // Soft, so that one plant shows both halves of the defect (47-GAPS A13, 47-08's P2b): an
    // endpoint that is `node.rpc` fails here, and the case runs on to the exec below, which
    // fails too because the app's echo handler replaced the fabric one. A hard assertion
    // stopped the case here, and the exec half could only be read by disabling this line.
    expect.soft(opened.isFabricRpc).toBe(false)
    await b.page.evaluate(async (protocol) => {
      const state = (globalThis as unknown as { app01: PageState }).app01
      state.app = await state.node!.openAppEndpoint(protocol, { timeoutMs: 60_000 })
    }, APP)

    // The paired negative: before B dials A's /webrtc address it holds no unlimited
    // connection to A, so the reading below is one this dial produced.
    expect((await connectionsTo(b, a.peerId)).filter((c) => !c.limited)).toEqual([])

    const aWebrtc = await a.page.evaluate(async () => {
      const node = (globalThis as unknown as { app01: PageState }).app01.node!
      const deadline = Date.now() + 60_000
      while (Date.now() < deadline) {
        if (node.webrtcAddrs.length > 0) return [...node.webrtcAddrs]
        await new Promise((r) => setTimeout(r, 100))
      }
      return []
    })
    expect(aWebrtc.length).toBeGreaterThan(0)
    const dialed = await b.page.evaluate(async (address) => {
      const node = (globalThis as unknown as { app01: PageState }).app01.node!
      return node.dial(address)
    }, aWebrtc[0]!)
    expect(dialed).toBe(a.peerId)

    // Drop the signalling circuits on both sides, so the only path left between the tabs
    // is one libp2p did not mark limited. See the file's docblock.
    const closed = [await closeLimitedTo(b, a.peerId), await closeLimitedTo(a, b.peerId)]
    const held = { b: await connectionsTo(b, a.peerId), a: await connectionsTo(a, b.peerId) }
    console.info(`APP-01 limited connections closed (b, a): ${closed.join(', ')}; held: ${JSON.stringify(held)}`)
    for (const side of [held.b, held.a]) {
      const open = side.filter((c) => c.status === 'open')
      expect(open.length).toBeGreaterThan(0)
      for (const connection of open) expect(connection.limited).toBe(false)
    }
    // Both sides name the transport. Measured 2026-11-20: B, the dialer, reads
    // `<relay>/p2p-circuit/webrtc/p2p/<A>` and A reads `/webrtc/p2p/<B>`, both unlimited.
    for (const connection of [...held.b, ...held.a].filter((c) => c.status === 'open')) {
      expect(connection.remoteAddr).toContain('/webrtc')
    }

    // Criterion 1: B dispatches a fabric exec of a public module to A over `node.rpc`, and it
    // still runs with A's app endpoint open. Only B holds the module; A pulls it from B.
    const input = encodeCanonical({ shard: 'beside-an-app' })
    if (!input.ok) throw new Error('fixture input does not encode')
    const exec = await b.page.evaluate(
      async ([remote, moduleBytes, inputBytes]) => {
        const state = (globalThis as unknown as { app01: PageState }).app01
        const node = state.node!
        const moduleCid = await node.store.put(new Uint8Array(moduleBytes as number[]))
        const inputCid = await node.store.put(new Uint8Array(inputBytes as number[]))
        const reply = state.parseResponse(
          await node.rpc.request(
            remote as string,
            state.encodeRequest({
              kind: 'exec',
              task: { moduleCid, inputCid, partitionIndex: 0, partitionCount: 1, label: 'public' },
            }),
          ),
        )
        if (reply?.kind !== 'exec') return { kind: reply?.kind ?? null, ok: false, reason: 'not an exec reply' }
        return {
          kind: reply.kind,
          ok: reply.outcome.ok,
          reason: reply.outcome.ok ? null : reply.outcome.reason,
        }
      },
      [a.peerId, [...MODULE_ECHOES_INPUT], [...input.bytes]] as const,
    )
    expect(exec).toEqual({ kind: 'exec', ok: true, reason: null })

    // Criterion 2: the app request, over the connection read above.
    const entriesBefore = await a.page.evaluate(
      () => (globalThis as unknown as { app01: PageState }).app01.node!.egress.manifest.entries.length,
    )
    const answered = await b.page.evaluate(
      async ([remote, size]) => {
        const state = (globalThis as unknown as { app01: PageState }).app01
        const sent = new Uint8Array(size as number).fill(0x5a)
        const reply = (await state.app!.request(remote as string, { echo: sent })) as {
          readonly echo?: Uint8Array
        }
        const echo = reply.echo
        return {
          bytes: echo instanceof Uint8Array ? echo.byteLength : -1,
          same: echo instanceof Uint8Array && echo.every((v) => v === 0x5a),
        }
      },
      [a.peerId, APP_BODY_BYTES] as const,
    )
    expect(answered).toEqual({ bytes: APP_BODY_BYTES, same: true })
    expect(await a.page.evaluate(() => (globalThis as unknown as { app01: PageState }).app01.handled)).toBe(1)

    // Still direct after the exchange: no limited connection came back to carry it.
    const after = { b: await connectionsTo(b, a.peerId), a: await connectionsTo(a, b.peerId) }
    console.info(`APP-01 held after the app exchange: ${JSON.stringify(after)}`)
    for (const side of [after.b, after.a]) {
      const open = side.filter((c) => c.status === 'open')
      expect(open.length).toBeGreaterThan(0)
      for (const connection of open) expect(connection.limited).toBe(false)
    }

    // T-47-19: the app reply A sent is in A's one egress manifest. B's app endpoint is fresh,
    // so its first request carried id 1, and A's reply frame is `{k:'res', id:1, body}`.
    const entries = await a.page.evaluate(() =>
      (globalThis as unknown as { app01: PageState }).app01.node!.egress.manifest.entries.map((e) => ({
        to: e.to,
        bytes: e.bytes,
      })),
    )
    expect(entries.length).toBeGreaterThan(entriesBefore)
    expect(entries).toContainEqual({
      to: b.peerId,
      bytes: replyFrameBytes(1, { echo: new Uint8Array(APP_BODY_BYTES).fill(0x5a) }),
    })

    // Phase 47.1 (D-15, Pitfall 10): one multi-MiB body each way over the same direct
    // connection, length-prefixed on the app's id. Positional content, so a reply that
    // arrived short or reordered cannot match. B's endpoint was opened above with a
    // 60 000 ms request timeout; the round trip read 8 774 ms on its first run
    // (2026-11-21, one host, chromium), so that timeout is kept rather than raised.
    const large = await b.page.evaluate(
      async ([remote, size]) => {
        const state = (globalThis as unknown as { app01: PageState }).app01
        const sent = new Uint8Array(size as number)
        for (let i = 0; i < sent.byteLength; i++) sent[i] = (i * 31 + 7) & 0xff
        const started = performance.now()
        const reply = (await state.app!.request(remote as string, { echo: sent })) as {
          readonly echo?: Uint8Array
        }
        const elapsedMs = Math.round(performance.now() - started)
        const echo = reply.echo
        let same = echo instanceof Uint8Array && echo.byteLength === sent.byteLength
        if (same) for (let i = 0; i < sent.byteLength; i++) if (echo![i] !== sent[i]) { same = false; break }
        return { bytes: echo instanceof Uint8Array ? echo.byteLength : -1, same, elapsedMs }
      },
      [a.peerId, LARGE_BODY_BYTES] as const,
    )
    console.info(`APP-01 large echo over direct WebRTC: ${JSON.stringify(large)}`)
    expect({ bytes: large.bytes, same: large.same }).toEqual({ bytes: LARGE_BODY_BYTES, same: true })
    expect(await a.page.evaluate(() => (globalThis as unknown as { app01: PageState }).app01.handled)).toBe(2)
  }, 360_000)
})
