import { peerIdFromString } from '@libp2p/peer-id'
import { describe, expect, it } from 'vitest'
import { RecordsAsks, RelayReask } from './relay-reask.ts'
import type { ReservationAsker } from './relay-reask.ts'

/**
 * 47-GAPS B25 — the re-ask's decisions, against a reservation store whose answers are scripted.
 *
 * The real transport is read by `packages/node/src/relay-reask.node.test.ts` (that the members
 * exist) and by `visitor-enrolment.e2e.test.ts` (that a refused tab is admitted). This file
 * holds the order of the asks and the bound, which neither of those can isolate.
 */

const RELAY = peerIdFromString('12D3KooWDV6SN9CaqTXKMosNbzWq77KjWmZNaJ9wVMN8rMG4iYow')

/**
 * `cleared` is the 47-GAPS B21 ordering: the ask's job waits in the queue, another relay's
 * reservation fills the last slot, and the store clears the queue (the job is dropped and
 * never settles) and then dispatches `relay:found-enough-relays`. `own-fill` is this node's own
 * job filling the slot: the reservation is held before the event, as in the real store.
 */
type Answer = 'ok' | 'refused' | 'undecided' | 'had-enough' | 'never' | 'cleared' | 'own-fill'

function named(name: string, message: string): Error {
  const error = new Error(message)
  error.name = name
  return error
}

/** A store that answers each `addRelay` with the next scripted answer, and records the asks. */
function scripted(answers: readonly Answer[], held = false, boundMs = 50): {
  readonly reask: RelayReask
  readonly asks: string[]
  readonly listeners: ReadonlySet<() => void>
} {
  const asks: string[] = []
  const queue = [...answers]
  const listeners = new Set<() => void>()
  let holds = held
  const foundEnough = (): void => {
    for (const listener of [...listeners]) listener()
  }
  // The store's own shape, which `RelayReask.wrap` adapts: `addEventListener` and
  // `removeEventListener` for `relay:found-enough-relays`, as `ReservationStore` has them.
  const store: Omit<ReservationAsker, 'onFoundEnough'> & {
    addEventListener: (name: string, listener: () => void) => void
    removeEventListener: (name: string, listener: () => void) => void
  } = {
    hasReservation: () => holds,
    addEventListener: (name, listener) => {
      if (name === 'relay:found-enough-relays') listeners.add(listener)
    },
    removeEventListener: (name, listener) => {
      if (name === 'relay:found-enough-relays') listeners.delete(listener)
    },
    addRelay: async (_peerId, type) => {
      asks.push(type)
      const answer = queue.shift() ?? 'refused'
      if (answer === 'ok') return {}
      if (answer === 'never') return new Promise<never>(() => {})
      if (answer === 'cleared') {
        setTimeout(foundEnough, 5)
        return new Promise<never>(() => {})
      }
      if (answer === 'own-fill') {
        holds = true
        foundEnough()
        return {}
      }
      if (answer === 'had-enough') throw named('HadEnoughRelaysError', 'do not need any more relays')
      if (answer === 'undecided') throw new Error('reservation failed with status RESOURCE_LIMIT_EXCEEDED')
      throw new Error('reservation failed with status PERMISSION_DENIED')
    },
  }
  const reask = new RelayReask({ boundMs })
  reask.wrap(() => ({ reservationStore: store }))(undefined)
  return { reask, asks, listeners }
}

describe('RelayReask', () => {
  it('asks nothing of a relay that already holds this node', async () => {
    const { reask, asks } = scripted([], true)
    expect(await reask.reask([RELAY])).toEqual([{ relay: RELAY.toString(), kind: 'held' }])
    expect(asks).toEqual([])
  })

  it('stops at the first ask when it is granted', async () => {
    const { reask, asks } = scripted(['ok'])
    expect((await reask.reask([RELAY]))[0]?.kind).toBe('held')
    expect(asks).toEqual(['discovered'])
  })

  it('asks once more when the attempt the first ask joined was refused', async () => {
    const { reask, asks } = scripted(['refused', 'ok'])
    expect((await reask.reask([RELAY]))[0]?.kind).toBe('held-on-second-ask')
    expect(asks).toEqual(['discovered', 'discovered'])
  })

  it('asks as configured when another relay took the one discovered slot', async () => {
    const { reask, asks } = scripted(['had-enough', 'ok'])
    expect((await reask.reask([RELAY]))[0]?.kind).toBe('held-as-configured')
    expect(asks).toEqual(['discovered', 'configured'])
  })

  it('gives up on an ask that never settles, and goes on', async () => {
    const { reask, asks } = scripted(['never', 'had-enough', 'ok'])
    expect((await reask.reask([RELAY]))[0]?.kind).toBe('held-as-configured')
    expect(asks).toEqual(['discovered', 'discovered', 'configured'])
  })

  // 47-GAPS B21, 2026-11-26. The bound is a minute, so a case that ends in this case's time
  // ended because the dropped ask was read from the store's event, not from the timer.
  it('asks as configured when the store cleared its queue with the second ask in it', async () => {
    const { reask, asks, listeners } = scripted(['refused', 'cleared', 'ok'], false, 60_000)
    const startedAt = Date.now()
    expect((await reask.reask([RELAY]))[0]?.kind).toBe('held-as-configured')
    expect(asks).toEqual(['discovered', 'discovered', 'configured'])
    expect(Date.now() - startedAt).toBeLessThan(1_000)
    expect(listeners.size).toBe(0)
  })

  it('asks as configured when the store cleared its queue with the first ask in it', async () => {
    const { reask, asks } = scripted(['cleared', 'ok'], false, 60_000)
    expect((await reask.reask([RELAY]))[0]?.kind).toBe('held-as-configured')
    expect(asks).toEqual(['discovered', 'configured'])
  })

  it('reads the event as its own when this node holds the relay that filled the slot', async () => {
    const { reask, asks } = scripted(['own-fill'], false, 60_000)
    expect((await reask.reask([RELAY]))[0]?.kind).toBe('held')
    expect(asks).toEqual(['discovered'])
  })

  it('asks as configured when the second ask got no answer within its bound', async () => {
    const { reask, asks } = scripted(['refused', 'never', 'ok'])
    expect((await reask.reask([RELAY]))[0]?.kind).toBe('held-as-configured')
    expect(asks).toEqual(['discovered', 'discovered', 'configured'])
  })

  it('reports a relay that refuses every ask, after two', async () => {
    const { reask, asks } = scripted(['refused', 'refused', 'ok'])
    expect((await reask.reask([RELAY]))[0]).toEqual({
      relay: RELAY.toString(),
      kind: 'refused',
      reason: 'reservation failed with status PERMISSION_DENIED',
    })
    expect(asks).toEqual(['discovered', 'discovered'])
  })

  // 47.2-GAPS G13, 2026-11-26. The order measured on `admission-agents.node.test.ts`'s
  // wrong-issuer arm: the door refused the first ask on the certificate, the second ask was
  // dropped, and before this the third (`configured`) RESERVE was refused a second time.
  it('[G13] sends nothing more when the door refused after it asked this node for its records', async () => {
    const { reask, asks, listeners } = scripted(['refused', 'cleared', 'refused'], false, 60_000)
    expect(await reask.reask([RELAY], (relay) => relay.equals(RELAY))).toEqual([
      { relay: RELAY.toString(), kind: 'refused', reason: 'reservation failed with status PERMISSION_DENIED' },
    ])
    expect(asks).toEqual(['discovered'])
    expect(listeners.size).toBe(0)
  })

  it('[G13] asks on, as B21 does, when the records request came from another relay only', async () => {
    const other = peerIdFromString('12D3KooWQYhTNQdmr3ArTeUHRYzFg94BKyTkoWBDWez9kSCVe2Xo')
    const { reask, asks } = scripted(['refused', 'cleared', 'ok'], false, 60_000)
    expect((await reask.reask([RELAY], (relay) => relay.equals(other)))[0]?.kind).toBe('held-as-configured')
    expect(asks).toEqual(['discovered', 'discovered', 'configured'])
  })

  it('[G13] asks on after a first ask that got no door answer, even from a relay that asked', async () => {
    const { reask, asks } = scripted(['never', 'had-enough', 'ok'])
    expect((await reask.reask([RELAY], () => true))[0]?.kind).toBe('held-as-configured')
    expect(asks).toEqual(['discovered', 'discovered', 'configured'])
  })

  // 47.2-GAPS G13 (1'), owner ruling 2026-11-27, "Door says 'undecided'": a door whose budget
  // ran out before it decided answers RESOURCE_LIMIT_EXCEEDED, and that is not a refusal. The
  // ordering 47.2-11 measured on a member whose answers were held at the door: it took the door's
  // `records` asks (so `answered` is true) and the door refused for want of an answer.
  it('[G13f] asks again, and ends held, when the door said it did not decide, though it asked this node', async () => {
    const { reask, asks } = scripted(['undecided', 'ok'])
    expect(await reask.reask([RELAY], () => true)).toEqual([{ relay: RELAY.toString(), kind: 'held-on-second-ask' }])
    expect(asks).toEqual(['discovered', 'discovered'])
  })

  it('[G13f] asks as configured when the second ask is undecided too, and stops at three asks', async () => {
    const held = scripted(['undecided', 'undecided', 'ok'])
    expect((await held.reask.reask([RELAY], () => true))[0]?.kind).toBe('held-as-configured')
    expect(held.asks).toEqual(['discovered', 'discovered', 'configured'])
    const never = scripted(['undecided', 'undecided', 'undecided', 'ok'])
    expect(await never.reask.reask([RELAY], () => true)).toEqual([
      { relay: RELAY.toString(), kind: 'refused', reason: 'reservation failed with status RESOURCE_LIMIT_EXCEEDED' },
    ])
    expect(never.asks).toEqual(['discovered', 'discovered', 'configured'])
  })

  // 47.2-12: back to "at least once". A door built from this tree says "undecided" when it did not
  // hear this node, so its PERMISSION_DENIED is a decision however many asks it took.
  it('[G13f] counts a relay that asked at least once', () => {
    const asked = new RecordsAsks()
    const relay = RELAY.toString()
    const other = '12D3KooWQYhTNQdmr3ArTeUHRYzFg94BKyTkoWBDWez9kSCVe2Xo'
    expect(asked.has(relay)).toBe(false)
    expect(asked.size).toBe(0)
    asked.took(relay)
    asked.took(relay)
    expect(asked.has(relay)).toBe(true)
    expect(asked.has(other)).toBe(false)
    expect(asked.size).toBe(1)
  })

  it('[G13f] sends nothing more when the door refused by name after it asked this node twice', async () => {
    const asked = new RecordsAsks()
    asked.took(RELAY.toString())
    asked.took(RELAY.toString())
    const { reask, asks } = scripted(['refused', 'ok'])
    expect(await reask.reask([RELAY], (relay) => asked.has(relay.toString()))).toEqual([
      { relay: RELAY.toString(), kind: 'refused', reason: 'reservation failed with status PERMISSION_DENIED' },
    ])
    expect(asks).toEqual(['discovered'])
  })

  it('says so when no transport was wrapped, or the one wrapped has no reservation store', async () => {
    const unwrapped = new RelayReask()
    expect(unwrapped.ready).toBe(false)
    expect(await unwrapped.reask([RELAY])).toEqual([{ relay: RELAY.toString(), kind: 'no-transport' }])

    const bare = new RelayReask()
    const transport = { name: 'not a relay transport' }
    expect(bare.wrap(() => transport)(undefined)).toBe(transport)
    expect(bare.ready).toBe(false)

    // 47-GAPS B21: without the store's event the dropped ask is read only on the bound again.
    const deaf = new RelayReask()
    deaf.wrap(() => ({ reservationStore: { addRelay: async () => ({}), hasReservation: () => false } }))(undefined)
    expect(deaf.ready).toBe(false)
  })

  // 47-GAPS B30. The bound is a minute here, so an ask that settles in this case's time
  // settled because of `stop`, not on its timer.
  it('settles an ask still pending when stopped, and asks nothing more', async () => {
    const { reask, asks } = scripted(['never', 'ok'], false, 60_000)
    const pending = reask.reask([RELAY])
    await new Promise((r) => setTimeout(r, 10))
    expect(asks).toEqual(['discovered'])
    const stoppedAt = Date.now()
    reask.stop()
    expect(await pending).toEqual([{ relay: RELAY.toString(), kind: 'stopped' }])
    expect(Date.now() - stoppedAt).toBeLessThan(1_000)
    expect(asks).toEqual(['discovered'])
  })

  it('asks nothing when stopped before it begins', async () => {
    const { reask, asks } = scripted(['ok'])
    reask.stop()
    reask.stop()
    expect(await reask.reask([RELAY])).toEqual([{ relay: RELAY.toString(), kind: 'stopped' }])
    expect(asks).toEqual([])
  })
})
