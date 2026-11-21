import { AppProtocolRefusedError } from '@o2/libp2p'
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
