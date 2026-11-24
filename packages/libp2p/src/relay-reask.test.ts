import { peerIdFromString } from '@libp2p/peer-id'
import { describe, expect, it } from 'vitest'
import { RelayReask } from './relay-reask.ts'
import type { ReservationAsker } from './relay-reask.ts'

/**
 * 47-GAPS B25 — the re-ask's decisions, against a reservation store whose answers are scripted.
 *
 * The real transport is read by `packages/node/src/relay-reask.node.test.ts` (that the members
 * exist) and by `visitor-enrolment.e2e.test.ts` (that a refused tab is admitted). This file
 * holds the order of the asks and the bound, which neither of those can isolate.
 */

const RELAY = peerIdFromString('12D3KooWDV6SN9CaqTXKMosNbzWq77KjWmZNaJ9wVMN8rMG4iYow')

type Answer = 'ok' | 'refused' | 'had-enough' | 'never'

function named(name: string, message: string): Error {
  const error = new Error(message)
  error.name = name
  return error
}

/** A store that answers each `addRelay` with the next scripted answer, and records the asks. */
function scripted(answers: readonly Answer[], held = false): {
  readonly reask: RelayReask
  readonly asks: string[]
} {
  const asks: string[] = []
  const queue = [...answers]
  const store: ReservationAsker = {
    hasReservation: () => held,
    addRelay: async (_peerId, type) => {
      asks.push(type)
      const answer = queue.shift() ?? 'refused'
      if (answer === 'ok') return {}
      if (answer === 'never') return new Promise<never>(() => {})
      if (answer === 'had-enough') throw named('HadEnoughRelaysError', 'do not need any more relays')
      throw new Error('reservation failed with status PERMISSION_DENIED')
    },
  }
  const reask = new RelayReask({ boundMs: 50 })
  reask.wrap(() => ({ reservationStore: store }))(undefined)
  return { reask, asks }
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

  it('reports a relay that refuses every ask, after two', async () => {
    const { reask, asks } = scripted(['refused', 'refused', 'ok'])
    expect((await reask.reask([RELAY]))[0]).toEqual({
      relay: RELAY.toString(),
      kind: 'refused',
      reason: 'reservation failed with status PERMISSION_DENIED',
    })
    expect(asks).toEqual(['discovered', 'discovered'])
  })

  it('says so when no transport was wrapped, or the one wrapped has no reservation store', async () => {
    const unwrapped = new RelayReask()
    expect(unwrapped.ready).toBe(false)
    expect(await unwrapped.reask([RELAY])).toEqual([{ relay: RELAY.toString(), kind: 'no-transport' }])

    const bare = new RelayReask()
    const transport = { name: 'not a relay transport' }
    expect(bare.wrap(() => transport)(undefined)).toBe(transport)
    expect(bare.ready).toBe(false)
  })
})
