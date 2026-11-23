import { describe, expect, it } from 'vitest'
import { ADMITS_NO_PEER, DhtGateHookMissing, FabricDhtGate } from './fabric-dht-gate.ts'
import type { DhtMembership, DhtStanding } from './fabric-dht-gate.ts'

/**
 * 47-GAPS B24 — the fabric DHT gate's two halves, read against a stand-in for the three
 * `KadDHT` members it wraps: routing-table admission (`routingTable.add`) and what a reply
 * names (`peerRouting.getClosestPeersOffline`, `providers.getProviders`).
 *
 * Plain `.test.ts`, so it runs under Node and in the browser engines: the module has no
 * platform in it, and both tiers install it. The process-level reading is clause 3 of
 * `admission-agents.node.test.ts`; this file pins the predicate's edges, which a live fabric
 * reaches only by timing.
 */

const SELF = 'self-peer'

class Id {
  readonly value: string
  constructor(value: string) {
    this.value = value
  }
  toString(): string {
    return this.value
  }
}

/** A `KadDHT` stand-in with exactly the members the gate wraps, and a record of what reached them. */
function fakeDht(): {
  dht: unknown
  table: Map<string, Id>
  closest: Id[]
  providers: Id[]
} {
  const table = new Map<string, Id>()
  const state = { closest: [] as Id[], providers: [] as Id[] }
  const dht = {
    routingTable: {
      add: async (peerId: Id): Promise<void> => {
        table.set(peerId.toString(), peerId)
      },
      remove: async (peerId: Id): Promise<void> => {
        table.delete(peerId.toString())
      },
      kb: { toIterable: () => [...table.values()].map((peerId) => ({ peerId })) },
    },
    peerRouting: {
      getClosestPeersOffline: async (): Promise<{ id: Id }[]> => state.closest.map((id) => ({ id })),
    },
    providers: {
      getProviders: async (): Promise<Id[]> => state.providers,
    },
  }
  return {
    dht,
    table,
    get closest() {
      return state.closest
    },
    set closest(value: Id[]) {
      state.closest = value
    },
    get providers() {
      return state.providers
    },
    set providers(value: Id[]) {
      state.providers = value
    },
  }
}

type Wrapped = {
  routingTable: { add(peerId: Id): Promise<void> }
  peerRouting: { getClosestPeersOffline(key: Uint8Array): Promise<{ id: Id }[]> }
  providers: { getProviders(key: unknown): Promise<Id[]> }
}

/** A membership whose verdicts the test sets by hand. `admitsInbound` resolves when told to. */
function handMembership(): {
  membership: DhtMembership
  set(peerId: string, standing: DhtStanding): void
  /** What a re-ask will find, as a verifier's fresh request would. */
  onReask(peerId: string, standing: DhtStanding): void
  asks: string[]
  reasks: string[]
} {
  const standings = new Map<string, DhtStanding>()
  const onReask = new Map<string, DhtStanding>()
  const asks: string[] = []
  const reasks: string[] = []
  return {
    membership: {
      standing: (peerId) => standings.get(peerId) ?? 'unknown',
      admitsInbound: async (peerId) => {
        asks.push(peerId)
        return standings.get(peerId) === 'admitted'
      },
      reask: (peerId) => {
        reasks.push(peerId)
        const found = onReask.get(peerId)
        if (found !== undefined) standings.set(peerId, found)
      },
    },
    set: (peerId, standing) => {
      standings.set(peerId, standing)
    },
    onReask: (peerId, standing) => {
      onReask.set(peerId, standing)
    },
    asks,
    reasks,
  }
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

async function until(predicate: () => boolean, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

describe('47-GAPS B24 — routing-table admission', () => {
  it('adds an admitted peer, and never adds a refused or unverified one', async () => {
    const fake = fakeDht()
    const hand = handMembership()
    const gate = FabricDhtGate.install(fake.dht, { self: SELF, connected: () => false, retryMs: 60_000 })
    gate.bind(hand.membership)
    hand.set('member', 'admitted')
    hand.set('stranger', 'refused')

    const wrapped = fake.dht as Wrapped
    await wrapped.routingTable.add(new Id('member'))
    await wrapped.routingTable.add(new Id('stranger'))
    await wrapped.routingTable.add(new Id('unverified'))
    await settle()

    expect([...fake.table.keys()]).toStrictEqual(['member'])
    // The two that were not admitted were asked, off the queue, and the answer was no.
    expect(hand.asks.sort()).toStrictEqual(['stranger', 'unverified'])
    gate.stop()
  })

  it('adds a peer whose certificate is learnt after it connects, once the acceptance lands', async () => {
    const fake = fakeDht()
    const hand = handMembership()
    const gate = FabricDhtGate.install(fake.dht, { self: SELF, connected: () => true, retryMs: 20 })
    gate.bind(hand.membership)

    await (fake.dht as Wrapped).routingTable.add(new Id('late'))
    await settle()
    expect(fake.table.has('late')).toBe(false)

    // The peer enrols while connected. Nothing in kad-dht would offer it again, and the
    // verifier's first ask is the doomed one; the gate's own retry asks again through `reask`.
    hand.onReask('late', 'admitted')
    await until(() => fake.table.has('late'), 2_000, 'the late-certified peer to be added')
    expect(hand.reasks).toContain('late')
    gate.stop()
  })

  it('does not retry a peer that is no longer connected', async () => {
    const fake = fakeDht()
    const hand = handMembership()
    const gate = FabricDhtGate.install(fake.dht, { self: SELF, connected: () => false, retryMs: 10 })
    gate.bind(hand.membership)
    await (fake.dht as Wrapped).routingTable.add(new Id('gone'))
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(hand.reasks).toStrictEqual([])
    expect(hand.asks).toStrictEqual(['gone'])
    gate.stop()
  })

  it('holds adds made before bind, names nobody but itself, and offers the held peers at bind', async () => {
    const fake = fakeDht()
    const hand = handMembership()
    const gate = FabricDhtGate.install(fake.dht, { self: SELF, connected: () => false, retryMs: 60_000 })
    const wrapped = fake.dht as Wrapped
    hand.set('member', 'admitted')
    fake.closest = [new Id('member'), new Id(SELF)]

    await wrapped.routingTable.add(new Id('member'))
    expect(fake.table.size).toBe(0)
    expect((await wrapped.peerRouting.getClosestPeersOffline(new Uint8Array())).map((p) => p.id.toString())).toStrictEqual([SELF])

    gate.bind(hand.membership)
    await until(() => fake.table.has('member'), 2_000, 'the held peer to be added at bind')
    gate.stop()
  })

  it('takes a peer that was in the table before bind out, and puts it back only on an acceptance', async () => {
    const fake = fakeDht()
    const hand = handMembership()
    fake.table.set('restored-stranger', new Id('restored-stranger'))
    fake.table.set('restored-member', new Id('restored-member'))
    const gate = FabricDhtGate.install(fake.dht, { self: SELF, connected: () => false, retryMs: 60_000 })
    hand.set('restored-member', 'admitted')
    hand.set('restored-stranger', 'refused')
    gate.bind(hand.membership)
    await settle()
    expect([...fake.table.keys()]).toStrictEqual(['restored-member'])
    gate.stop()
  })
})

describe('47-GAPS B24 — what a reply names', () => {
  it('names admitted peers and itself, and leaves out refused and unverified ones', async () => {
    const fake = fakeDht()
    const hand = handMembership()
    const gate = FabricDhtGate.install(fake.dht, { self: SELF, connected: () => false })
    gate.bind(hand.membership)
    hand.set('member', 'admitted')
    hand.set('stranger', 'refused')
    fake.closest = [new Id('member'), new Id('stranger'), new Id('unverified'), new Id(SELF)]
    fake.providers = [new Id('member'), new Id('stranger'), new Id(SELF)]

    const wrapped = fake.dht as Wrapped
    const closer = (await wrapped.peerRouting.getClosestPeersOffline(new Uint8Array())).map((p) => p.id.toString())
    const providers = (await wrapped.providers.getProviders('cid')).map((id) => id.toString())

    expect(closer).toStrictEqual(['member', SELF])
    expect(providers).toStrictEqual(['member', SELF])
    gate.stop()
  })

  it('stops naming a peer the instant it stands refused, and takes it out of the routing table', async () => {
    const fake = fakeDht()
    const hand = handMembership()
    const gate = FabricDhtGate.install(fake.dht, { self: SELF, connected: () => false })
    gate.bind(hand.membership)
    hand.set('member', 'admitted')
    const wrapped = fake.dht as Wrapped
    await wrapped.routingTable.add(new Id('member'))
    fake.closest = [new Id('member')]
    expect((await wrapped.peerRouting.getClosestPeersOffline(new Uint8Array())).length).toBe(1)

    // Its certificate lapses: `PeerVerifier.standing` reads the clock and answers `refused`.
    hand.set('member', 'refused')
    expect(await wrapped.peerRouting.getClosestPeersOffline(new Uint8Array())).toStrictEqual([])
    await settle()
    expect(fake.table.has('member')).toBe(false)
    gate.stop()
  })

  it('admits nobody through ADMITS_NO_PEER, the posture of a gate with no issuer', async () => {
    const fake = fakeDht()
    const gate = FabricDhtGate.install(fake.dht, { self: SELF, connected: () => true, retryMs: 60_000 })
    gate.bind(ADMITS_NO_PEER)
    fake.closest = [new Id('anyone'), new Id(SELF)]
    const wrapped = fake.dht as Wrapped
    await wrapped.routingTable.add(new Id('anyone'))
    await settle()
    expect(fake.table.size).toBe(0)
    expect((await wrapped.peerRouting.getClosestPeersOffline(new Uint8Array())).map((p) => p.id.toString())).toStrictEqual([SELF])
    gate.stop()
  })
})

describe('47-GAPS B24 — the gate refuses to install over a library that moved', () => {
  it('throws DhtGateHookMissing naming the member, rather than gating nothing', () => {
    const fake = fakeDht()
    const dht = fake.dht as { providers: unknown }
    dht.providers = {}
    expect(() => FabricDhtGate.install(dht, { self: SELF, connected: () => false })).toThrow(DhtGateHookMissing)
    expect(() => FabricDhtGate.install(dht, { self: SELF, connected: () => false })).toThrow('providers.getProviders')
  })
})
