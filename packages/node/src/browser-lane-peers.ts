import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CanonicalValue } from '@o2/core'
import { SEED_BYTES } from '@o2/libp2p'
import { RpcFailure } from '@o2/net'
import type { RpcEndpoint } from '@o2/net'
import { FabricNode } from './fabric-node.ts'

/**
 * Real `FabricNode`s a browser-lane spec can reach, started from the Vitest process — 47-GAPS A4.
 *
 * **This module is test-only**, on `e2e-browser-launch.ts`'s terms and for its reason: it is
 * loaded by `vitest.config.ts`'s browser `commands`, by path, and is deliberately **not**
 * re-exported from `packages/node/src/index.ts`, so it hands the reachability guard no export.
 *
 * ## Why it exists
 *
 * A browser-lane spec runs inside one tab, and a tab cannot listen: two `BrowserNode`s in one
 * page have no way to reach each other without a relay, and this lane has none. So a case that
 * needs a remote peer sending to `BrowserNode.openAppEndpoint` — a refused peer, an oversized
 * message — had no peer to send from, and APP-01's "same admission" and "same bounds" were held
 * only at `FabricNode` (47-03, 47-08). Vitest browser commands run in the Node process that
 * drives the browser, so the peers live here and the tab dials them over `/ws` on loopback,
 * as the e2e tabs dial their relay.
 *
 * Every argument and answer is JSON: a command crosses a WebSocket to the page. A request is
 * therefore described by its body **size**, and its body is built here.
 */

/** What a spec gets back for a started peer. */
export interface LanePeer {
  readonly id: string
  readonly peerId: string
  /** The `/ws` address a tab on this host dials. */
  readonly addr: string
  /** The provider's issuer key, for a `provider` peer; `null` otherwise. */
  readonly issuerKey: string | null
  /** Whether this peer holds a certificate. */
  readonly certified: boolean
}

/**
 * `plain`: no certificate. `provider`: issues certificates. `enrolled`: enrols against the
 * provider `providerId` names before it is returned.
 */
export type LanePeerRole =
  | { readonly role: 'plain' }
  | { readonly role: 'provider' }
  | { readonly role: 'enrolled'; readonly providerId: string }

/** How an app request a peer sent to a tab settled. */
export type LaneRequestOutcome =
  | { readonly answered: true; readonly reply: CanonicalValue }
  | { readonly answered: false; readonly kind: string }

interface Held {
  readonly node: FabricNode
  readonly dir: string
  readonly apps: Map<string, Promise<RpcEndpoint>>
}

const held = new Map<string, Held>()
let sequence = 0

const USER_SEED = new Uint8Array(SEED_BYTES).fill(0xa7)

function peerOf(id: string): Held {
  const found = held.get(id)
  if (found === undefined) throw new Error(`browser-lane peer ${id} is not running`)
  return found
}

export async function startLanePeer(spec: LanePeerRole): Promise<LanePeer> {
  const dir = await mkdtemp(join(tmpdir(), 'o2-browser-lane-peer-'))
  const extra: Record<string, unknown> =
    spec.role === 'provider'
      ? { issuesCertificates: 'issues-without-an-aggregate-budget' }
      : spec.role === 'enrolled'
        ? { enrollment: { userPrivateKey: USER_SEED, providerAddr: peerOf(spec.providerId).node.multiaddrs[0]! } }
        : {}
  let node: FabricNode
  try {
    node = await FabricNode.start({
      relayAdmission: 'admits-any-peer',
      startReporting: 'reports-its-own-start',
      blockstoreDir: dir,
      // TCP for a peer that enrols against this one, `/ws` for the tab.
      listen: ['/ip4/127.0.0.1/tcp/0', '/ip4/127.0.0.1/tcp/0/ws'],
      // DET-03: an empty anchor set, so this peer would refuse every artifact. Nothing here
      // executes a module; the subject is who reaches a tab's app endpoint.
      trustAnchors: [],
      ...extra,
    })
  } catch (cause) {
    await rm(dir, { recursive: true, force: true })
    throw cause
  }
  const addr = node.browserDialableAddrs[0]
  if (addr === undefined) {
    await node.stop().catch(() => {})
    await rm(dir, { recursive: true, force: true })
    throw new Error('browser-lane peer produced no browser-dialable address')
  }
  const id = `peer-${sequence++}`
  held.set(id, { node, dir, apps: new Map() })
  return {
    id,
    peerId: node.peerId,
    addr,
    issuerKey: spec.role === 'provider' ? (node.issuerKey as string) : null,
    certified: node.certificate !== null,
  }
}

/**
 * Peer `id` sends one app request on `protocol` to the tab `to`, whose body is
 * `{ blob: <bytes zero bytes> }`, and reports how it settled.
 */
export async function laneAppRequest(request: {
  readonly id: string
  readonly to: string
  readonly protocol: string
  readonly bytes: number
  readonly timeoutMs: number
}): Promise<LaneRequestOutcome> {
  const peer = peerOf(request.id)
  let endpoint = peer.apps.get(request.protocol)
  if (endpoint === undefined) {
    endpoint = peer.node.openAppEndpoint(request.protocol, { timeoutMs: request.timeoutMs })
    peer.apps.set(request.protocol, endpoint)
  }
  try {
    const reply = await (await endpoint).request(request.to, { blob: new Uint8Array(request.bytes) })
    return { answered: true, reply }
  } catch (cause) {
    return { answered: false, kind: cause instanceof RpcFailure ? cause.detail.kind : String(cause) }
  }
}

/** Whether peer `id` holds an open connection to `to`. */
export function laneConnectedTo(id: string, to: string): boolean {
  return peerOf(id).node.transport.peers.includes(to)
}

export async function stopLanePeers(ids: readonly string[]): Promise<void> {
  await Promise.all(
    ids.map(async (id) => {
      const peer = held.get(id)
      if (peer === undefined) return
      held.delete(id)
      await peer.node.stop().catch(() => {})
      // No retry. A plant run on webkit (47-gaps-2) raised `ENOTEMPTY ... rmdir
      // '<dir>/.datastore'` here, and this line retried it. The writer was libp2p's address
      // manager, whose debounced `/peers/<self>` write lands about 1000 ms after `stop()`
      // began. Since c92151e7 `FabricNode.stop()` closes the datastore it created, so that
      // write is refused and nothing reaches this directory after `stop()` resolves. Measured
      // on these peers, 2026-11-21, two writes per pair after `stop()` resolved: all refused,
      // quiet and with 64 disk writers running; with the close planted out, all of them went
      // to the directory (here after `rm` had finished, so `ENOENT`; during `rm` it is the
      // `ENOTEMPTY` above). 47-GAPS-4-REPORT.md, A14. A retry here would hide a regression of
      // that close; `datastore-persistence.node.test.ts`'s 47-GAPS A14 case goes red without it.
      await rm(peer.dir, { recursive: true, force: true })
    }),
  )
}
