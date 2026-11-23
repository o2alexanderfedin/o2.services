import { verifyChain } from '@o2/core'
import type { CanonicalValue, PublicKeyHex } from '@o2/core'
import { AppProtocolRefusedError } from '@o2/libp2p'
import { HostRuntime } from '@o2/net'
import type { HostRuntimeNode } from '@o2/net'
import { afterEach, describe, expect, it } from 'vitest'
import { commands } from 'vitest/browser'
// Types only: the module runs in the Vitest process, behind `vitest.config.ts`'s commands.
import type { LanePeer, LanePeerRole, LaneRequestOutcome } from '../../node/src/browser-lane-peers.ts'
import { BrowserNode } from './browser-node.ts'
import type { BrowserNodeOptions } from './browser-node.ts'
// Vite's `?worker` suffix bundles the module and its imports into a real Worker, as in
// `network-reach-composition.browser.test.ts`, whose node construction this file copies.
import TaskExecutorWorker from './task-executor.worker.ts?worker'

/**
 * APP-01 (o2 #60), in one tab on each engine: `BrowserNode.openAppEndpoint` refuses the
 * fabric's ids by name and hands back an endpoint that is not `node.rpc`.
 *
 * `app-endpoint.node.test.ts` holds the same refusals at a real `FabricNode`, and
 * `packages/node/src/app-endpoint-webrtc.e2e.test.ts` holds the exchange between two tabs on
 * one engine. This file is the reading on chromium, firefox and webkit. The node starts with
 * no relay.
 *
 * **47-GAPS A4.** The last two cases need a remote peer, which a tab alone cannot have: it
 * cannot listen, and this lane runs no relay. So the peers are real `FabricNode`s started in
 * the Vitest process through `vitest.config.ts`'s browser commands
 * (`packages/node/src/browser-lane-peers.ts`), and the tab dials their `/ws` address on
 * loopback. They hold #60's "same admission" and "same bounds" at `BrowserNode` itself, which
 * until then only `app-endpoint.node.test.ts` held, at `FabricNode`.
 */

/** The photo app's protocol id, from o2alexanderfedin/photo-compression#19. */
const APP = '/spic/rpc/1.0.0'

const started: BrowserNode[] = []

afterEach(async () => {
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

async function startTab(
  label: string,
  extra: Pick<BrowserNodeOptions, 'trustedIssuers' | 'maxMessageBytes' | 'allowPrivateAddrs'> = {},
): Promise<BrowserNode> {
  const node = await BrowserNode.start({
    relayAddrs: [],
    createWorker: (): Worker => new TaskExecutorWorker(),
    blockstoreName: `o2-app01-${label}-${seq++}`,
    trustAnchors: 'runs-unsigned-artifacts',
    whenSeedIsGone: 'mints-a-new-identity',
    identityProtection: { kind: 'writes-no-new-secret' },
    startReporting: 'reports-its-own-start',
    ...extra,
  })
  started.push(node)
  return node
}

/** The commands `vitest.config.ts` registers for this lane, typed by the module behind them. */
interface LaneCommands {
  laneStartPeer(spec: LanePeerRole): Promise<LanePeer>
  laneAppRequest(request: {
    readonly id: string
    readonly to: string
    readonly protocol: string
    readonly bytes: number
    readonly timeoutMs: number
  }): Promise<LaneRequestOutcome>
  laneConnectedTo(id: string, to: string): Promise<boolean>
  laneStopPeers(ids: readonly string[]): Promise<void>
}
const lane = commands as unknown as LaneCommands

const peers: string[] = []

afterEach(async () => {
  await lane.laneStopPeers(peers.splice(0))
})

async function startPeer(spec: LanePeerRole): Promise<LanePeer> {
  const peer = await lane.laneStartPeer(spec)
  peers.push(peer.id)
  return peer
}

/** An echo of the body's size, counting who it served. */
async function serveSizes(node: BrowserNode): Promise<string[]> {
  const served: string[] = []
  const endpoint = await node.openAppEndpoint(APP)
  endpoint.serve(async (from, body) => {
    served.push(from)
    return { bytes: (body as { readonly blob: Uint8Array }).blob.byteLength }
  })
  return served
}

/** What a call settled with when it rejected, or `null` when it resolved. */
async function refusalOf(call: Promise<unknown>): Promise<unknown> {
  return call.then(
    () => null,
    (cause: unknown) => cause,
  )
}

describe('APP-01 - BrowserNode.openAppEndpoint (o2 #60)', () => {
  it('refuses any /o2/ protocol id by name, and registers nothing for it', async () => {
    const node = await startTab('refuse')
    const before = [...node.libp2p.getProtocols()].sort()

    for (const id of ['/o2/rpc/1.0.0', '/o2/x']) {
      const refusal = await refusalOf(node.openAppEndpoint(id))
      expect(refusal).toBeInstanceOf(AppProtocolRefusedError)
      expect((refusal as AppProtocolRefusedError).protocol).toBe(id)
      expect((refusal as AppProtocolRefusedError).reason).toBe('reserved-for-the-fabric')
      expect((refusal as Error).message).toContain(id)
    }
    expect([...node.libp2p.getProtocols()].sort()).toEqual(before)
  }, 60_000)

  it('returns an endpoint that is not node.rpc, and refuses a second one on the same id by name', async () => {
    const node = await startTab('open')
    const endpoint = await node.openAppEndpoint(APP)
    expect(endpoint).not.toBe(node.rpc)
    expect(node.libp2p.getProtocols()).toContain(APP)

    const second = await refusalOf(node.openAppEndpoint(APP))
    expect(second).toBeInstanceOf(AppProtocolRefusedError)
    expect((second as AppProtocolRefusedError).protocol).toBe(APP)
    expect((second as AppProtocolRefusedError).reason).toBe('already-open')
  }, 60_000)

  it('[47-GAPS A4] delivers an app request from a peer the pinned issuer certified, and drops one from a peer it did not', async () => {
    const provider = await startPeer({ role: 'provider' })
    const certified = await startPeer({ role: 'enrolled', providerId: provider.id })
    const stranger = await startPeer({ role: 'plain' })
    expect(certified.certified).toBe(true)
    expect(stranger.certified).toBe(false)

    const tab = await startTab('admit', { trustedIssuers: [provider.issuerKey as string], allowPrivateAddrs: true })
    const served = await serveSizes(tab)
    await tab.dial(certified.addr)
    await tab.dial(stranger.addr)

    const fromCertified = await lane.laneAppRequest({ id: certified.id, to: tab.peerId, protocol: APP, bytes: 64, timeoutMs: 15_000 })
    expect(fromCertified).toEqual({ answered: true, reply: { bytes: 64 } })
    // The stranger's request reached nothing: dropped, so it learns only by its own timeout.
    const fromStranger = await lane.laneAppRequest({ id: stranger.id, to: tab.peerId, protocol: APP, bytes: 64, timeoutMs: 3_000 })
    expect(fromStranger).toEqual({ answered: false, kind: 'timeout' })

    expect(served).toEqual([certified.peerId])
    expect(tab.verdictFor(certified.peerId)?.ok).toBe(true)
    expect(tab.verdictFor(stranger.peerId)?.ok).toBe(false)
    // A drop and not a disconnect: the stranger still holds its connection to the tab.
    expect(await lane.laneConnectedTo(stranger.id, tab.peerId)).toBe(true)
  }, 90_000)

  it('[47-GAPS A4] refuses an app message over the bound the tab configured, and delivers an in-limit one after it', async () => {
    // A small cap, so the case ships kilobytes: the app transport must apply THIS tab's bound,
    // which a second default would not.
    const cap = 32 * 1024
    const sender = await startPeer({ role: 'plain' })
    const tab = await startTab('bound', { maxMessageBytes: cap, allowPrivateAddrs: true })
    expect(tab.transport.maxMessageBytes).toBe(cap)
    const served = await serveSizes(tab)
    await tab.dial(sender.addr)

    const over = await lane.laneAppRequest({ id: sender.id, to: tab.peerId, protocol: APP, bytes: cap + 1, timeoutMs: 3_000 })
    expect(over.answered).toBe(false)
    expect(served).toEqual([])

    const under = await lane.laneAppRequest({ id: sender.id, to: tab.peerId, protocol: APP, bytes: cap / 2, timeoutMs: 15_000 })
    expect(under).toEqual({ answered: true, reply: { bytes: cap / 2 } })
    expect(served).toEqual([sender.peerId])
    console.info(`47-GAPS A4 over-bound app request settled as: ${JSON.stringify(over)}`)
  }, 90_000)
})

/**
 * 47-GAPS B10 on the tab tier: `BrowserNode.releaseAppEndpoint` carries `fabric-node.ts`'s body,
 * and these cases read it in a tab, against a real `FabricNode` peer from `browser-lane-peers.ts`.
 */
describe('47-GAPS B10 - BrowserNode.releaseAppEndpoint', () => {
  it('[B10] after a release a peer request fails send-failed, and the same id reopens and serves', async () => {
    const sender = await startPeer({ role: 'plain' })
    const tab = await startTab('release', { allowPrivateAddrs: true })
    const attachedBefore = tab.transport.limits.attached
    const first = await serveSizes(tab)
    await tab.dial(sender.addr)
    const ask = (bytes: number): Promise<LaneRequestOutcome> =>
      lane.laneAppRequest({ id: sender.id, to: tab.peerId, protocol: APP, bytes, timeoutMs: 15_000 })
    expect(await ask(8)).toEqual({ answered: true, reply: { bytes: 8 } })

    await tab.releaseAppEndpoint(APP)
    expect(tab.libp2p.getProtocols()).not.toContain(APP)
    // The app transport stopped and left the limits it shared with the fabric's.
    expect(tab.transport.limits.attached).toBe(attachedBefore)
    const startedAt = Date.now()
    // A protocol-not-supported answer: the tab no longer offers the id at negotiation.
    expect(await ask(9)).toEqual({ answered: false, kind: 'send-failed' })
    expect(Date.now() - startedAt).toBeLessThan(10_000)

    const again = await serveSizes(tab)
    expect(await ask(10)).toEqual({ answered: true, reply: { bytes: 10 } })
    expect(first).toEqual([sender.peerId])
    expect(again).toEqual([sender.peerId])
  }, 90_000)

  it('[B10] a release sends the reply to a request in flight, and answers one past its bound by name', async () => {
    const sender = await startPeer({ role: 'plain' })
    const tab = await startTab('drain', { allowPrivateAddrs: true })
    const endpoint = await tab.openAppEndpoint(APP)
    let open = (): void => {}
    const gate = new Promise<void>((resolve) => {
      open = resolve
    })
    const seen: number[] = []
    endpoint.serve(async (_from, body) => {
      const size = (body as { readonly blob: Uint8Array }).blob.byteLength
      seen.push(size)
      if (size === 2) return new Promise<CanonicalValue>(() => {})
      await gate
      return { bytes: size }
    })
    await tab.dial(sender.addr)
    const ask = (bytes: number): Promise<LaneRequestOutcome> =>
      lane.laneAppRequest({ id: sender.id, to: tab.peerId, protocol: APP, bytes, timeoutMs: 15_000 })
    const slow = ask(1)
    const stuck = ask(2)
    await until(() => seen.length === 2, 10_000, 'both requests to reach the handler')

    const releasedAt = Date.now()
    const release = tab.releaseAppEndpoint(APP, { drainWithinMs: 2_000 })
    await until(() => !tab.libp2p.getProtocols().includes(APP), 10_000, 'the id to be unhandled')
    open()
    expect(await slow).toEqual({ answered: true, reply: { bytes: 1 } })
    expect(await stuck).toEqual({ answered: true, reply: { error: `the app endpoint on ${APP} was released` } })
    await release
    expect(Date.now() - releasedAt).toBeLessThan(10_000)
  }, 90_000)

  it('[B10] a second HostRuntime in the tab opens the same app id after the first closes', async () => {
    const tab = await startTab('hosts')
    const capabilities: HostRuntimeNode = {
      peerId: tab.peerId,
      // Not read here: these cases send only hello and app.open.
      nodeKey: '00'.repeat(32) as PublicKeyHex,
      ownerKey: null,
      openAppEndpoint: (protocol) => tab.openAppEndpoint(protocol),
      releaseAppEndpoint: (protocol) => tab.releaseAppEndpoint(protocol),
      maxMessageBytes: tab.transport.maxMessageBytes,
      blockstore: tab.blockstore,
      sovereignCids: tab.sovereignCids,
      egress: tab.egress,
      recordIndex: tab.recordIndex,
      verifyChain: (chain, options) => verifyChain(chain, { ...options, now: Date.now() }),
      hostedRuntimes: tab.hostedRuntimes,
    }
    const openHost = (): { readonly host: HostRuntime; readonly ask: (fields: object) => Promise<Record<string, unknown>> } => {
      const channel = new MessageChannel()
      const host = new HostRuntime(capabilities, channel.port1)
      let next = 0
      const waiting = new Map<number, (reply: Record<string, unknown>) => void>()
      channel.port2.addEventListener('message', (event: MessageEvent) => {
        const reply = event.data as Record<string, unknown>
        if (typeof reply['id'] === 'number') waiting.get(reply['id'])?.(reply)
      })
      channel.port2.start()
      const ask = (fields: object): Promise<Record<string, unknown>> => {
        const id = next++
        const reply = new Promise<Record<string, unknown>>((resolve) => waiting.set(id, resolve))
        channel.port2.postMessage({ v: 1, id, ...fields })
        return reply
      }
      return { host, ask }
    }

    const first = openHost()
    expect(await first.ask({ op: 'hello', name: 'b10', version: '1' })).toMatchObject({ ok: true })
    expect(await first.ask({ op: 'app.open', protocol: APP })).toMatchObject({ ok: true })
    const second = openHost()
    expect(await second.ask({ op: 'hello', name: 'b10', version: '1' })).toMatchObject({ ok: true })
    expect(await second.ask({ op: 'app.open', protocol: APP })).toMatchObject({ ok: false, refusal: 'op-failed' })

    await first.host.close()
    expect(tab.libp2p.getProtocols()).not.toContain(APP)
    expect(await second.ask({ op: 'app.open', protocol: APP })).toMatchObject({ ok: true })
    await second.host.close()
  }, 60_000)
})

/**
 * 47-GAPS B11 (c) and (d) on the tab tier: `BrowserNode.stop` releases its app endpoints
 * through `releaseAppEndpoint`, as `fabric-node.ts`'s `stop` does, so a reply in flight is
 * sent before the transport stops, and a release that races the stop is joined.
 */
describe('47-GAPS B11 - BrowserNode.stop drains its app endpoints', () => {
  it('[47-REVIEW WR-03] a task that reaches the signing executor after stop began is refused by name, on the tab tier', async () => {
    const tab = await startTab('stop-refuses-work')
    const { CID } = await import('multiformats/cid')
    const cid = CID.parse('bafyreidykglsfhoixmivffc5uwhcgshx4j465xwqntbmu43nb2dzqwfvae')
    const task = { moduleCid: cid, inputCid: cid, partitionIndex: 0, partitionCount: 1, label: 'public' as const }
    const stoppingText = `stopping: ${tab.peerId} is stopping and takes no new work`
    // The control: before stop, the same task reaches the stack (and fails for its own reason).
    const before = await tab.signingExecutor.execute(task)
    expect(before.ok === false && before.reason).not.toBe(stoppingText)
    const stopping = tab.stop()
    expect(await tab.signingExecutor.execute(task)).toStrictEqual({ ok: false, reason: stoppingText })
    await stopping
  }, 90_000)

  it('[B11c] stop sends the reply to an app request in flight, and answers one still running past its bound by name', async () => {
    const sender = await startPeer({ role: 'plain' })
    const tab = await startTab('stop-drain', { allowPrivateAddrs: true })
    const endpoint = await tab.openAppEndpoint(APP)
    let open = (): void => {}
    const gate = new Promise<void>((resolve) => {
      open = resolve
    })
    const seen: number[] = []
    endpoint.serve(async (_from, body) => {
      const size = (body as { readonly blob: Uint8Array }).blob.byteLength
      seen.push(size)
      if (size === 2) return new Promise<CanonicalValue>(() => {})
      await gate
      return { bytes: size }
    })
    await tab.dial(sender.addr)
    const ask = (bytes: number): Promise<LaneRequestOutcome> =>
      lane.laneAppRequest({ id: sender.id, to: tab.peerId, protocol: APP, bytes, timeoutMs: 15_000 })
    const slow = ask(1)
    const stuck = ask(2)
    await until(() => seen.length === 2, 10_000, 'both requests to reach the handler')

    const stoppedAt = Date.now()
    const stopping = tab.stop()
    await until(() => !tab.libp2p.getProtocols().includes(APP), 10_000, 'the id to be unhandled')
    open()
    expect(await slow).toEqual({ answered: true, reply: { bytes: 1 } })
    expect(await stuck).toEqual({ answered: true, reply: { error: `the app endpoint on ${APP} was released` } })
    await stopping
    const stoppedMs = Date.now() - stoppedAt
    expect(stoppedMs).toBeLessThan(10_000)
    console.info(`47-GAPS B11 tab stop with a request past the stop drain bound: ${stoppedMs} ms`)
  }, 90_000)

  it('[B11d] stop joins a release already running and resolves after it; an open during stop is refused', async () => {
    const sender = await startPeer({ role: 'plain' })
    const tab = await startTab('stop-race', { allowPrivateAddrs: true })
    const endpoint = await tab.openAppEndpoint(APP)
    let reached = 0
    endpoint.serve(() => {
      reached += 1
      return new Promise<CanonicalValue>(() => {})
    })
    await tab.dial(sender.addr)
    const stuck = lane.laneAppRequest({ id: sender.id, to: tab.peerId, protocol: APP, bytes: 3, timeoutMs: 15_000 })
    await until(() => reached === 1, 10_000, 'the request to reach the handler')

    const settled: string[] = []
    const startedAt = Date.now()
    const release = tab.releaseAppEndpoint(APP, { drainWithinMs: 2_000 }).then(() => settled.push('release'))
    const opening = refusalOf(tab.openAppEndpoint('/still/opening/1.0.0'))
    const stopping = tab.stop().then(() => settled.push('stop'))
    await Promise.all([release, stopping])
    const stoppedMs = Date.now() - startedAt

    expect(settled).toEqual(['release', 'stop'])
    expect(stoppedMs).toBeGreaterThanOrEqual(1_900)
    expect(await stuck).toEqual({ answered: true, reply: { error: `the app endpoint on ${APP} was released` } })
    expect(((await opening) as Error).message).toBe('the node is stopping, so no app endpoint opens on /still/opening/1.0.0')
    await tab.releaseAppEndpoint(APP)
    console.info(`47-GAPS B11 tab stop joined a 2000 ms release: ${stoppedMs} ms`)
  }, 90_000)
})

/** Wait until `predicate` holds, or fail after `timeoutMs`. */
async function until(predicate: () => boolean, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`timed out waiting for ${what}`)
}
