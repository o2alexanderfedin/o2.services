import { ed25519 } from '@noble/curves/ed25519.js'
import { toHex, verifyChain } from '@o2/core'
import { nodeKeyForPeerId } from '@o2/libp2p'
import { HostRuntime } from '@o2/net'
import type { HostRuntimeNode } from '@o2/net'
import { afterEach, describe, expect, it } from 'vitest'
import { BrowserNode } from './browser-node.ts'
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
function capabilitiesOf(node: BrowserNode): HostRuntimeNode {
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
    recordIndex: node.recordIndex,
    verifyChain: (chain, options) => verifyChain(chain, { ...options, now: Date.now() }),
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
async function provide(node: BrowserNode): Promise<{ readonly host: HostRuntime; readonly provider: Provider }> {
  const channel = new MessageChannel()
  const host = new HostRuntime(capabilitiesOf(node), channel.port1)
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
    // #61 rule 3: recorded by the time the first reply reached the Worker.
    expect(host.provider).toEqual({ name: 'o2-reference', version: '1' })

    const who = await provider.ask('whoami')
    expect(who).toEqual({ v: 1, id: 1, ok: true, peerId: node.peerId, nodeKey: nodeKeyForPeerId(node.peerId), ownerKey: null })
  }, 60_000)

  it('is refused hello-required for a request it sends before hello, and the host records no provider', async () => {
    const node = await startTab('before-hello')
    const { host, provider } = await provide(node)

    const before = await provider.ask('whoami')
    expect(before).toMatchObject({ v: 1, id: 0, ok: false, refusal: 'hello-required' })
    expect(before['peerId']).toBeUndefined()
    expect(host.provider).toBeNull()

    // The refusal is not sticky: hello then whoami still work on the same port.
    expect(await provider.ask('hello', { name: 'o2-reference', version: '1' })).toMatchObject({ ok: true })
    expect(await provider.ask('whoami')).toMatchObject({ ok: true, peerId: node.peerId })
  }, 60_000)
})
