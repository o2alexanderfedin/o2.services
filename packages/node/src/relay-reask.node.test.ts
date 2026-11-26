import { circuitRelayTransport } from '@libp2p/circuit-relay-v2'
import { identify } from '@libp2p/identify'
import { noise } from '@chainsafe/libp2p-noise'
import { yamux } from '@chainsafe/libp2p-yamux'
import { peerIdFromString } from '@libp2p/peer-id'
import { tcp } from '@libp2p/tcp'
import { createLibp2p } from 'libp2p'
import { describe, expect, it } from 'vitest'
import { RelayReask } from '@o2/libp2p'

/**
 * 47-GAPS B25 — `RelayReask` reads two members of `@libp2p/circuit-relay-v2`'s transport that
 * the package declares but does not document, so this pins them against the installed release.
 *
 * A release that renames `reservationStore`, `addRelay` or `hasReservation` leaves the tab's
 * re-ask inert, and the only other reading of that is a slow-enrolment e2e case. This one is
 * cheap and says which member went.
 *
 * 47-GAPS B21, 2026-11-26: the store's `addEventListener` is read too, for
 * `relay:found-enough-relays`. Without it a re-ask dropped by the store's `clear()` is read
 * only on its bound, as a refusal, and `ready` is false here.
 */
describe('RelayReask against the installed circuit relay transport', () => {
  it('holds the transport libp2p builds, and reads its reservation store', async () => {
    const reask = new RelayReask()
    const node = await createLibp2p({
      addresses: { listen: [] },
      transports: [tcp(), reask.wrap(circuitRelayTransport())],
      connectionEncrypters: [noise()],
      streamMuxers: [yamux()],
      services: { identify: identify() },
    })
    try {
      expect(reask.ready, 'the wrapped transport exposes no reservationStore.addRelay/hasReservation/addEventListener').toBe(true)
      // A relay nobody is connected to holds no reservation, so the first question is answered
      // without an ask, and the ask that follows fails fast rather than hanging.
      const stranger = peerIdFromString('12D3KooWDV6SN9CaqTXKMosNbzWq77KjWmZNaJ9wVMN8rMG4iYow')
      const [outcome] = await reask.reask([stranger])
      expect(outcome?.kind).not.toBe('no-transport')
      expect(outcome?.kind).not.toBe('held')
    } finally {
      await node.stop()
    }
  }, 60_000)
})
