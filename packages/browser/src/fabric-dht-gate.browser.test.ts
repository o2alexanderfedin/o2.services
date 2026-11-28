import { ed25519 } from '@noble/curves/ed25519.js'
import { peerIdFromString } from '@libp2p/peer-id'
import { multiaddr } from '@multiformats/multiaddr'
import { toHex } from '@o2/core'
import type { PublicKeyHex } from '@o2/core'
import { SEED_BYTES, identityFromSeed } from '@o2/libp2p'
import { afterEach, describe, expect, it } from 'vitest'
import { BrowserNode } from './browser-node.ts'
import TaskExecutorWorker from './task-executor.worker.ts?worker'

/**
 * 47-GAPS B24 on the tab tier — `browser-node.ts` installs the fabric DHT gate when the tab
 * pins an issuer, and installs nothing when it pins none.
 *
 * The gate's own edges are `packages/libp2p/src/fabric-dht-gate.test.ts`, which runs in these
 * engines too; the process-level reading is clause 3 of `admission-agents.node.test.ts`. What
 * neither reaches is this file's subject: that the TAB's factory wires it, against the tab's
 * own kad-dht instance. Read through the instance's own routing table, with a peer the tab
 * has never met and cannot have verified, so the only thing that can keep it out is the gate.
 */

const started: BrowserNode[] = []

afterEach(async () => {
  await Promise.all(started.splice(0).map((node) => node.stop().catch(() => {})))
})

let seq = 0

/** A publisher key the tab pins, for `trust-anchors.node.test.ts`'s reason (see host-runtime). */
const PUBLISHER_PUB = toHex(ed25519.getPublicKey(new Uint8Array(32).fill(0x62)))
/** An issuer the gated tab pins. Nobody holds a certificate from it here. */
const PINNED_ISSUER = toHex(ed25519.getPublicKey(new Uint8Array(32).fill(0x63))) as PublicKeyHex

async function startTab(label: string, trustedIssuers: readonly PublicKeyHex[]): Promise<BrowserNode> {
  const node = await BrowserNode.start({
    relayAddrs: [],
    createWorker: (): Worker => new TaskExecutorWorker(),
    blockstoreName: `o2-b24-${label}-${seq++}`,
    trustAnchors: [PUBLISHER_PUB],
    whenSeedIsGone: 'mints-a-new-identity',
    identityProtection: { kind: 'writes-no-new-secret' },
    startReporting: 'reports-its-own-start',
    ...(trustedIssuers.length === 0 ? {} : { trustedIssuers }),
  })
  started.push(node)
  return node
}

interface PeerRoutingView {
  readonly peerRouting: {
    getClosestPeersOffline(key: Uint8Array): Promise<readonly { readonly id: { toString(): string } }[]>
  }
}

describe('47-GAPS B24 — the tab factory gates its fabric DHT on a certificate', () => {
  /**
   * Read through the reply path, not the routing table: k-bucket pings a new contact before it
   * adds it (`routing-table/k-bucket.ts:256`), so an add of a peer nobody can reach is refused
   * on both tabs and says nothing about the gate. `getClosestPeersOffline` is what every reply
   * handler calls, and for a key that names a peer it answers straight from the peer store
   * (`peer-routing/index.ts:345-356`), the FindPeer answer, with no network at all.
   */
  it('leaves a peer it has not verified out of a pinning tab’s DHT replies, and an open tab names it', async () => {
    const stranger = peerIdFromString((await identityFromSeed(new Uint8Array(SEED_BYTES).fill(0x64))).peerId)
    const address = multiaddr('/ip4/192.0.2.1/tcp/4001')

    const gated = await startTab('gated', [PINNED_ISSUER])
    const open = await startTab('open', [])
    for (const tab of [gated, open]) await tab.libp2p.peerStore.merge(stranger, { multiaddrs: [address] })

    const named = async (tab: BrowserNode): Promise<string[]> =>
      (await (tab.libp2p.services as { readonly dht: PeerRoutingView }).dht.peerRouting.getClosestPeersOffline(
        stranger.toMultihash().bytes,
      )).map((peer) => peer.id.toString())

    // The presence half first: without it, an empty answer below is also a lookup that never works.
    expect(await named(open)).toContain(stranger.toString())
    expect(await named(gated)).not.toContain(stranger.toString())
  })

  /**
   * The re-ask policy (owner ruling 2026-11-23) reads the tab's connection events: a new
   * connection or an identify change resets a definite refusal, and a disconnect drops the
   * schedule. A tab cannot listen, so no second connection is made here; what is read is that
   * the gated tab's libp2p carries exactly one more listener for each of the three events than
   * an open tab's, and the one more is the gate's. Reddened by dropping `events: libp2p` from
   * `browser-node.ts`'s install. The schedule itself is `fabric-dht-gate.test.ts`, in these
   * engines too.
   */
  it('hands the gate the tab’s connection, disconnect and identify events, and an open tab has no gate to hand them to', async () => {
    const gated = await startTab('events-gated', [PINNED_ISSUER])
    const open = await startTab('events-open', [])
    const count = (tab: BrowserNode, type: string): number => tab.libp2p.listenerCount(type)
    expect(count(gated, 'connection:open') - count(open, 'connection:open')).toBe(1)
    expect(count(gated, 'peer:identify') - count(open, 'peer:identify')).toBe(1)
    // `peer:disconnect` also has the verifier's own listener, which an open tab never adds.
    expect(count(gated, 'peer:disconnect') - count(open, 'peer:disconnect')).toBe(2)
  })
})
