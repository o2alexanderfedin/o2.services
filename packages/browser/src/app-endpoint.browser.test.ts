import { AppProtocolRefusedError } from '@o2/libp2p'
import { afterEach, describe, expect, it } from 'vitest'
import { BrowserNode } from './browser-node.ts'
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
 * no relay, because nothing here leaves the tab.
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

async function startTab(label: string): Promise<BrowserNode> {
  const node = await BrowserNode.start({
    relayAddrs: [],
    createWorker: (): Worker => new TaskExecutorWorker(),
    blockstoreName: `o2-app01-${label}-${seq++}`,
    trustAnchors: 'runs-unsigned-artifacts',
    whenSeedIsGone: 'mints-a-new-identity',
    identityProtection: { kind: 'writes-no-new-secret' },
    startReporting: 'reports-its-own-start',
  })
  started.push(node)
  return node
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
})
