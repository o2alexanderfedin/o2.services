import { ed25519 } from '@noble/curves/ed25519.js'
import { delegate, signName, toHex, verifyChain } from '@o2/core'
import type { FetchSession, NodeCertificate } from '@o2/core'
import { generateSeed, identityFromSeed, nodeKeyForPeerId } from '@o2/libp2p'
import { HostRuntime, blockCid } from '@o2/net'
import type { HostRuntimeNode } from '@o2/net'
import { openDB } from 'idb'
import { afterEach, describe, expect, it } from 'vitest'
// Test-only relative imports, the ones `network-reach-composition.browser.test.ts` takes.
import { certificatePayload } from '../../core/src/enrollment.ts'
import { fetchRequestBytes } from '../../core/src/executor/fixtures.ts'
import { BrowserNode } from './browser-node.ts'
import { FunnelReporter } from './funnel-reporter.ts'
import { IDENTITY_STORE, IdbIdentityStore, SEED_KEY } from './idb-identity-store.ts'
import TaskExecutorWorker from './task-executor.worker.ts?worker'

/**
 * APP-02 (o2 #61) in one tab on each engine: the in-tree reference provider,
 * `host-runtime.worker.ts`, speaks the host-runtime protocol to a real `BrowserNode`.
 *
 * Trusted test code plays the page. It starts the node, builds the {@link HostRuntimeNode}
 * capability object from it, and opens a `HostRuntime` on one end of a `MessageChannel`. The
 * reference Worker is built from its URL and handed the other end, and nothing else. What the
 * Worker learns about the node arrives as a v1 reply on that port.
 *
 * `host-runtime.node.test.ts` holds the same protocol at real `FabricNode`s with the test as the
 * runtime. `packages/node/src/host-runtime.e2e.test.ts` holds #61's first criterion over real
 * tabs, with this Worker as the runtime and a remote tab as the peer.
 */

const started: BrowserNode[] = []
const workers: Worker[] = []
const hosts: HostRuntime[] = []
/** Anything a Worker reported as an error. Read after each case, so none passes silently. */
const workerErrors: string[] = []

afterEach(async () => {
  expect(workerErrors.splice(0)).toEqual([])
  for (const worker of workers.splice(0)) worker.terminate()
  await Promise.all(hosts.splice(0).map((host) => host.close()))
  await Promise.all(
    started.splice(0).map(async (node) => {
      try {
        await node.stop()
      } catch {
        // A node that already failed is not worth failing teardown over.
      }
    }),
  )
})

let seq = 0

/**
 * A publisher key the tab pins. The tab runs no artifact here; a pinned key keeps it out of
 * `trust-anchors.node.test.ts`'s count of specs that opt out of provenance.
 */
const PUBLISHER_PUB = toHex(ed25519.getPublicKey(new Uint8Array(32).fill(0x61)))

async function startTab(label: string): Promise<BrowserNode> {
  const node = await BrowserNode.start({
    relayAddrs: [],
    createWorker: (): Worker => new TaskExecutorWorker(),
    blockstoreName: `o2-app02-${label}-${seq++}`,
    trustAnchors: [PUBLISHER_PUB],
    whenSeedIsGone: 'mints-a-new-identity',
    identityProtection: { kind: 'writes-no-new-secret' },
    startReporting: 'reports-its-own-start',
  })
  started.push(node)
  return node
}

/** What page code hands the host: the node's capabilities, never its keys. */
function capabilitiesOf(node: BrowserNode, reach?: FetchSession): HostRuntimeNode {
  const nodeKey = nodeKeyForPeerId(node.peerId)
  if (nodeKey === null) throw new Error('a BrowserNode peer id names an Ed25519 key')
  return {
    peerId: node.peerId,
    nodeKey,
    ownerKey: node.certificate?.userKey ?? null,
    openAppEndpoint: (protocol) => node.openAppEndpoint(protocol),
    releaseAppEndpoint: (protocol) => node.releaseAppEndpoint(protocol),
    maxMessageBytes: node.transport.maxMessageBytes,
    blockstore: node.blockstore,
    sovereignCids: node.sovereignCids,
    egress: node.egress,
    recordIndex: node.recordIndex,
    verifyChain: (chain, options) => verifyChain(chain, { ...options, now: Date.now() }),
    hostedRuntimes: node.hostedRuntimes,
    ...(reach === undefined ? {} : { reach }),
  }
}

/** The page's handle on the reference Worker: it says what to send, and reads what came back. */
interface Provider {
  ask(op: string, fields?: { readonly [field: string]: unknown }): Promise<Record<string, unknown>>
}

/**
 * Open a host on `node`, build the reference Worker from its URL, and hand it the host's other
 * port. The port is the only thing the Worker is given.
 */
async function provide(node: BrowserNode, reach?: FetchSession): Promise<{ readonly host: HostRuntime; readonly provider: Provider }> {
  const channel = new MessageChannel()
  const host = new HostRuntime(capabilitiesOf(node, reach), channel.port1)
  hosts.push(host)
  const worker = new Worker(new URL('./host-runtime.worker.ts', import.meta.url), { type: 'module' })
  workers.push(worker)
  const answers = new Map<number, (reply: Record<string, unknown>) => void>()
  let ready = (): void => {}
  const isReady = new Promise<void>((resolve) => {
    ready = resolve
  })
  worker.addEventListener('message', (event: MessageEvent) => {
    const report = event.data as { readonly kind: string; readonly ask?: number; readonly reply?: unknown; readonly detail?: string }
    if (report.kind === 'ready') ready()
    if (report.kind === 'answer') answers.get(report.ask!)?.(report.reply as Record<string, unknown>)
    if (report.kind === 'error') workerErrors.push(report.detail ?? '')
  })
  worker.postMessage({ kind: 'port', port: channel.port2 }, [channel.port2])
  await isReady
  let nextAsk = 0
  const provider: Provider = {
    ask: (op, fields = {}) => {
      const ask = nextAsk++
      const reply = new Promise<Record<string, unknown>>((resolve) => answers.set(ask, resolve))
      worker.postMessage({ kind: 'ask', ask, op, fields })
      return reply
    },
  }
  return { host, provider }
}

describe('APP-02 - the reference provider speaks the host-runtime protocol (o2 #61)', () => {
  it('says hello first, then learns who the node is, and the host reports the provider before it answers anything else', async () => {
    const node = await startTab('hello')
    const { host, provider } = await provide(node)
    expect(host.provider).toBeNull()

    const hello = await provider.ask('hello', { name: 'o2-reference', version: '1' })
    expect(hello).toEqual({ v: 1, id: 0, ok: true, protocolVersion: 1 })
    // #61 rule 3: recorded by the time the first reply reached the Worker, on the host and in the
    // tab's own record of the runtimes it hosts.
    expect(host.provider).toEqual({ name: 'o2-reference', version: '1' })
    expect(node.hostedRuntimes.providers).toEqual([{ name: 'o2-reference', version: '1' }])

    const who = await provider.ask('whoami')
    expect(who).toEqual({ v: 1, id: 1, ok: true, peerId: node.peerId, nodeKey: nodeKeyForPeerId(node.peerId), ownerKey: null })
  }, 60_000)

  it('47-GAPS B23 - the hello name and version reach the funnel, capped, as the demo wires them', async () => {
    const node = await startTab('funnel')
    // The demo's wiring (`demo/main.ts`, after `node.onActivity`): every hosted provider goes to
    // the reporter. The send port records what would go to the collector.
    const bodies: string[] = []
    const funnel = new FunnelReporter({ send: { send: (body) => bodies.push(body) > 0 }, clock: { hourBucket: () => 0 } })
    funnel.arm()
    node.hostedRuntimes.observe((one) => funnel.hostedRuntime(one))
    const { provider } = await provide(node)

    const longName = `o2-reference-${'x'.repeat(100)}`
    expect(await provider.ask('hello', { name: longName, version: '1.0.0-rc.1+build.12345' })).toMatchObject({ ok: true })
    expect(bodies.map((body) => JSON.parse(body) as unknown)).toEqual([
      {
        kind: 'runtime',
        population: 'opted-in-only',
        runtimeName: longName.slice(0, 32),
        runtimeVersion: '1.0.0-rc.1+build',
      },
    ])
  }, 60_000)

  it('is refused hello-required for a request it sends before hello, and the host records no provider', async () => {
    const node = await startTab('before-hello')
    const { host, provider } = await provide(node)

    const before = await provider.ask('whoami')
    expect(before).toMatchObject({ v: 1, id: 0, ok: false, refusal: 'hello-required' })
    expect(before['peerId']).toBeUndefined()
    expect(host.provider).toBeNull()
    expect(node.hostedRuntimes.providers).toEqual([])

    // The refusal is not sticky: hello then whoami still work on the same port.
    expect(await provider.ask('hello', { name: 'o2-reference', version: '1' })).toMatchObject({ ok: true })
    expect(await provider.ask('whoami')).toMatchObject({ ok: true, peerId: node.peerId })
  }, 60_000)
})

/**
 * The browser lane starts no provider peer, so a granting tab's certificate is placed, not
 * enrolled for: a plaintext seed the tab adopts and a certificate over its node key, the pattern
 * `network-reach-composition.browser.test.ts` uses. Returns the tab's node key.
 */
async function placeCertificate(blockstoreName: string): Promise<string> {
  const seed = generateSeed()
  const dbName = `${blockstoreName}-identity`
  const db = await openDB(dbName, 1, {
    upgrade(database) {
      if (!database.objectStoreNames.contains(IDENTITY_STORE)) database.createObjectStore(IDENTITY_STORE)
    },
  })
  try {
    await db.put(IDENTITY_STORE, seed, SEED_KEY)
  } finally {
    db.close()
  }
  const issuerSeed = generateSeed()
  const unsigned: Omit<NodeCertificate, 'signature'> = {
    nodeKey: (await identityFromSeed(seed)).nodeKey,
    userKey: toHex(ed25519.getPublicKey(issuerSeed)),
    operatorId: 'phase-47-app02-fetch',
    discoverability: 'via-relay',
    relayIds: [],
    issuedAt: Date.now() - 1000,
    expiresAt: Date.now() + 3_600_000,
    issuer: toHex(ed25519.getPublicKey(issuerSeed)),
  }
  const certificate = { ...unsigned, signature: toHex(ed25519.sign(certificatePayload(unsigned), issuerSeed)) }
  const store = await IdbIdentityStore.open(dbName)
  try {
    await store.saveCertificate(certificate)
  } finally {
    store.close()
  }
  return unsigned.nodeKey
}

/**
 * APP-02's fetch, in one tab on each engine: the reference Worker sends `fetch` and the tab's
 * ONE fetch service answers it, through the session trusted test code (playing the page) got
 * from `node.openReachSession(appRecord)`.
 *
 * **What the injected port proves, and what it does not (47-01 decision).** The port records
 * each request and answers it in-process. It proves the policy path: the record accepted by the
 * tab's resolver, the operator's grant, the fetch service's checks and the egress record. It
 * does NOT prove a TLS handshake and says nothing about CORS: no request leaves the browser.
 * `packages/node/src/reach-fetch.node.test.ts` holds the same path over a real TLS socket.
 */
describe('APP-02 - the reference provider fetches through the node', () => {
  const REACH_HOST = 'reach.o2.test'
  const PUBLISHER_PRIV = new Uint8Array(32).fill(0x61)
  const OPERATOR_PRIV = new Uint8Array(32).fill(0x62)
  const OPERATOR_PUB = toHex(ed25519.getPublicKey(OPERATOR_PRIV))
  const APP_BYTES = new TextEncoder().encode('the reference app, as its publisher signed it') as Uint8Array<ArrayBuffer>

  async function grantingTab(label: string): Promise<{ readonly node: BrowserNode; readonly requests: string[] }> {
    const blockstoreName = `o2-app02-fetch-${label}-${seq++}-${Math.trunc(performance.now() * 1000)}`
    const nodeKey = await placeCertificate(blockstoreName)
    const requests: string[] = []
    const node = await BrowserNode.start({
      relayAddrs: [],
      createWorker: (): Worker => new TaskExecutorWorker(),
      blockstoreName,
      trustAnchors: [PUBLISHER_PUB],
      whenSeedIsGone: 'mints-a-new-identity',
      identityProtection: { kind: 'writes-no-new-secret' },
      startReporting: 'reports-its-own-start',
      enrollment: { userPrivateKey: new Uint8Array(32).fill(0xb4), providerAddr: '/dns4/provider.o2.test/tcp/443/tls/ws' },
      reachGrants: {
        operatorKey: OPERATOR_PUB,
        chains: [
          [
            delegate(OPERATOR_PRIV, {
              audience: nodeKey,
              ownerId: OPERATOR_PUB,
              abilities: ['reach'],
              expiresAt: Date.now() + 3_600_000,
              hosts: [REACH_HOST],
              subject: { moduleCid: (await blockCid(APP_BYTES)).toString() },
            }),
          ],
        ],
        port: async (url) => {
          requests.push(url)
          return new Response(`reached ${new URL(url).pathname}`, { status: 200, headers: { 'content-type': 'text/plain' } })
        },
      },
    })
    started.push(node)
    expect(node.offersNetworkReach).toBe(true)
    return { node, requests }
  }

  async function appRecord() {
    return signName(PUBLISHER_PRIV, {
      name: 'app02-reference',
      cid: await blockCid(APP_BYTES),
      version: 1,
      expiresAt: Date.now() + 3_600_000,
      wantsNetworkReach: true,
      wantedHosts: [REACH_HOST],
    })
  }

  const fetchEntries = (node: BrowserNode): readonly { to: string; bytes: number }[] =>
    node.egress.manifest.entries.filter((entry) => entry.to.startsWith('https://'))

  it('fetches through the session page code opened from the app record: the port records one request and the manifest has it', async () => {
    const { node, requests } = await grantingTab('granted')
    const opened = node.openReachSession(await appRecord())
    expect(opened.ok, opened.ok ? '' : `${opened.refusal}: ${opened.reason}`).toBe(true)
    if (!opened.ok) return
    const { provider } = await provide(node, opened.session)
    expect(await provider.ask('hello', { name: 'o2-reference', version: '1' })).toMatchObject({ ok: true })

    const reply = await provider.ask('fetch', { request: fetchRequestBytes(`https://${REACH_HOST}/app`) })
    expect(requests).toEqual([`https://${REACH_HOST}/app`])
    expect(fetchEntries(node).map((entry) => entry.to)).toEqual([`https://${REACH_HOST}`])
    expect(reply).toMatchObject({ v: 1, id: 1, ok: true, response: { status: 200 } })
    const response = reply['response'] as { readonly body: Uint8Array }
    expect(new TextDecoder().decode(response.body)).toBe('reached /app')
    expect(node.reachLog.some((line) => line.startsWith('reach granted app='))).toBe(true)
  }, 60_000)

  it('refuses the Worker fetch as not granted when page code attached no session, and the port is never asked', async () => {
    const { node, requests } = await grantingTab('no-session')
    const { provider } = await provide(node)
    expect(await provider.ask('hello', { name: 'o2-reference', version: '1' })).toMatchObject({ ok: true })

    const reply = await provider.ask('fetch', { request: fetchRequestBytes(`https://${REACH_HOST}/app`) })
    expect(requests).toEqual([])
    expect(fetchEntries(node)).toEqual([])
    expect(reply).toEqual({
      v: 1,
      id: 1,
      ok: false,
      refusal: 'refused-by-node',
      reason: `refused-by-node: network reach not granted on ${node.peerId}`,
    })
  }, 60_000)

  it('sends nothing for a session once the tab has stopped, and opens none on a stopping tab', async () => {
    const { node, requests } = await grantingTab('stopping')
    const record = await appRecord()
    const opened = node.openReachSession(record)
    if (!opened.ok) throw new Error(`no session: ${opened.refusal}`)
    await node.stop()
    const request = { url: `https://${REACH_HOST}/after-stop`, method: 'GET', headers: {}, body: new Uint8Array() }
    expect(await opened.session.fetch(request)).toEqual({ kind: 'refused', reason: `network reach not granted on ${node.peerId}` })
    expect(node.openReachSession(record)).toEqual({
      ok: false,
      refusal: 'node-stopping',
      reason: `refused-by-node: network reach not granted on ${node.peerId}`,
    })
    expect(requests).toEqual([])
  }, 60_000)

  it('opens no session for a record the tab must refuse: provenance, no declared reach, no covering chain, and an expired record', async () => {
    const { node, requests } = await grantingTab('refusals')
    const notGranted = `refused-by-node: network reach not granted on ${node.peerId}`
    const appCid = await blockCid(APP_BYTES)
    const base = { cid: appCid, version: 1, expiresAt: Date.now() + 3_600_000, wantsNetworkReach: true as const, wantedHosts: [REACH_HOST] }
    // A key the tab does not pin: the tab's own resolver refuses it before any grant is read.
    const stranger = signName(new Uint8Array(32).fill(0x63), { name: 'app02-stranger', ...base })
    expect(node.openReachSession(stranger)).toEqual({ ok: false, refusal: 'provenance', reason: notGranted })
    expect(node.reachLog.at(-1)).toContain('untrusted-signer')
    const quiet = signName(PUBLISHER_PRIV, { name: 'app02-quiet', cid: appCid, version: 1, expiresAt: Date.now() + 3_600_000 })
    expect(node.openReachSession(quiet)).toEqual({ ok: false, refusal: 'declares-no-reach', reason: notGranted })
    // The chain names the app's CID by subject; another artifact of the same publisher is not covered.
    const otherCid = await blockCid(new TextEncoder().encode('another artifact') as Uint8Array<ArrayBuffer>)
    const uncovered = signName(PUBLISHER_PRIV, { name: 'app02-uncovered', ...base, cid: otherCid })
    expect(node.openReachSession(uncovered)).toEqual({ ok: false, refusal: 'not-granted', reason: notGranted })
    expect(node.reachLog.at(-1)).toContain(`names module ${appCid.toString()}, not ${otherCid.toString()}`)
    // A record that has already expired is not one the resolver accepts.
    const expired = signName(PUBLISHER_PRIV, { name: 'app02-expired', ...base, expiresAt: Date.now() - 1_000 })
    expect(node.openReachSession(expired)).toEqual({ ok: false, refusal: 'provenance', reason: notGranted })
    expect(node.reachLog.at(-1)).toContain('expired')
    expect(requests).toEqual([])
  }, 60_000)
})
