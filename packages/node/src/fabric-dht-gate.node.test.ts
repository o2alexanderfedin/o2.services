import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { peerIdFromString } from '@libp2p/peer-id'
import { multiaddr } from '@multiformats/multiaddr'
import { ed25519 } from '@noble/curves/ed25519.js'
import { toHex } from '@o2/core'
import type { PublicKeyHex } from '@o2/core'
import { SEED_BYTES, identityFromSeed } from '@o2/libp2p'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FabricNode } from './fabric-node.ts'
import type { FabricNodeOptions } from './fabric-node.ts'

/**
 * 47-GAPS B24 on the Node tier — which nodes `fabric-node.ts` gives a fabric DHT gate.
 *
 * The gate's edges are `packages/libp2p/src/fabric-dht-gate.test.ts`; the process-level
 * reading is clause 3 of `admission-agents.node.test.ts`. This file reads the factory's
 * choice of issuers, which those two do not separate: a node gates when it pins issuers in
 * EITHER place — `trustedIssuers`, or a pinned `relayAdmission` (B24's relay pinned only the
 * second) — and a node that pins neither installs nothing.
 *
 * Read through the reply path, for the reason `fabric-dht-gate.browser.test.ts` gives: a key
 * that names a peer is answered from the peer store (`peer-routing/index.ts:345-356`), so a
 * peer this node has never met and cannot have verified is named by an open node and by no
 * gated one, with no network involved.
 */

const ISSUER = '63'.repeat(32) as PublicKeyHex
const PUBLISHER = toHex(ed25519.getPublicKey(new Uint8Array(32).fill(0x62))) as PublicKeyHex

let workdir: string
const nodes: FabricNode[] = []

beforeEach(async () => {
  workdir = await mkdtemp(join(tmpdir(), 'o2-dht-gate-'))
})

afterEach(async () => {
  await Promise.all(nodes.splice(0).map((node) => node.stop().catch(() => {})))
  await rm(workdir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
}, 30_000)

async function start(options: Partial<FabricNodeOptions>): Promise<FabricNode> {
  const node = await FabricNode.start({
    relayAdmission: 'admits-any-peer',
    startReporting: 'reports-its-own-start',
    listen: ['/ip4/127.0.0.1/tcp/0'],
    // A pinned publisher key, not the opt-out: this node runs no artifact, and the opt-out is
    // counted by `trust-anchors.node.test.ts`.
    trustAnchors: [PUBLISHER],
    ...options,
  })
  nodes.push(node)
  return node
}

interface PeerRoutingView {
  readonly peerRouting: {
    getClosestPeersOffline(key: Uint8Array): Promise<readonly { readonly id: { toString(): string } }[]>
  }
}

describe('47-GAPS B24 — the Node factory gates its fabric DHT when it pins an issuer anywhere', () => {
  it('names an unverified peer from an open node, and from neither a trusting nor an admitting one', async () => {
    const stranger = peerIdFromString((await identityFromSeed(new Uint8Array(SEED_BYTES).fill(0x64))).peerId)
    const [open, trusting, admitting] = await Promise.all([
      start({}),
      start({ trustedIssuers: [ISSUER] }),
      start({ relayAdmission: new Set([ISSUER]) }),
    ])
    for (const node of [open, trusting, admitting]) {
      await node.libp2p.peerStore.merge(stranger, { multiaddrs: [multiaddr('/ip4/192.0.2.1/tcp/4001')] })
    }
    const named = async (node: FabricNode): Promise<string[]> =>
      (await (node.libp2p.services as { readonly dht: PeerRoutingView }).dht.peerRouting.getClosestPeersOffline(
        stranger.toMultihash().bytes,
      )).map((peer) => peer.id.toString())

    // The presence half first: without it, an empty answer below is also a lookup that never works.
    expect(await named(open)).toContain(stranger.toString())
    expect(await named(trusting)).not.toContain(stranger.toString())
    expect(await named(admitting)).not.toContain(stranger.toString())
  }, 60_000)
})
