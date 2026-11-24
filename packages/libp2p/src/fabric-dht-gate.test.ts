import { afterEach, describe, expect, it, vi } from 'vitest'
import { ADMITS_NO_PEER, DHT_GATE_RETRY_CAP_MS, DhtGateHookMissing, FabricDhtGate } from './fabric-dht-gate.ts'
import type { DhtMembership, DhtStanding, DhtVerdict } from './fabric-dht-gate.ts'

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

/**
 * A membership whose verdicts the test sets by hand. `admitsInbound` resolves at once.
 *
 * A refusal is definite unless set otherwise, and an acceptance lapses at its `until`, read on
 * `Date.now()` as `PeerVerifier.standing` reads its clock, so fake timers move it.
 */
function handMembership(): {
  membership: DhtMembership
  set(peerId: string, standing: DhtStanding, detail?: { definite?: boolean; until?: number }): void
  /** What a re-ask will find, as a verifier's fresh request would. */
  onReask(peerId: string, standing: DhtStanding, detail?: { definite?: boolean; until?: number }): void
  asks: string[]
  reasks: string[]
  reconsiders: string[]
  /** `Date.now()` at each re-ask, for the backoff schedule. */
  reaskTimes: number[]
} {
  type Entry = { standing: DhtStanding; definite: boolean; until: number }
  const entries = new Map<string, Entry>()
  const onReask = new Map<string, Entry>()
  const asks: string[] = []
  const reasks: string[] = []
  const reconsiders: string[] = []
  const reaskTimes: number[] = []
  const entry = (standing: DhtStanding, detail?: { definite?: boolean; until?: number }): Entry => ({
    standing,
    definite: detail?.definite ?? true,
    until: detail?.until ?? Number.POSITIVE_INFINITY,
  })
  const verdict = (peerId: string): DhtVerdict => {
    const found = entries.get(peerId)
    if (found === undefined || found.standing === 'unknown') return { kind: 'unknown' }
    if (found.standing === 'refused') return { kind: 'refused', definite: found.definite }
    return found.until > Date.now() ? { kind: 'admitted', until: found.until } : { kind: 'refused', definite: false }
  }
  const standing = (peerId: string): DhtStanding => {
    const found = verdict(peerId)
    return found.kind
  }
  const answer = (peerId: string): void => {
    const found = onReask.get(peerId)
    if (found !== undefined) entries.set(peerId, found)
  }
  return {
    membership: {
      standing,
      dhtVerdict: verdict,
      admitsInbound: async (peerId) => {
        asks.push(peerId)
        return standing(peerId) === 'admitted'
      },
      reask: (peerId) => {
        reasks.push(peerId)
        reaskTimes.push(Date.now())
        answer(peerId)
      },
      reconsider: (peerId) => {
        reconsiders.push(peerId)
        answer(peerId)
      },
    },
    set: (peerId, value, detail) => {
      entries.set(peerId, entry(value, detail))
    },
    onReask: (peerId, value, detail) => {
      onReask.set(peerId, entry(value, detail))
    },
    asks,
    reasks,
    reconsiders,
    reaskTimes,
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

    // It has not answered: the first ask is the doomed one, destroyed before the peer serves.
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

/**
 * 47-GAPS B24, owner ruling 2026-11-23 — WHEN a peer that is not admitted is asked again.
 *
 * Fake timers throughout, so a window of hours is read in milliseconds and the schedule is
 * read exactly: a definite refusal is final for the connection, silence is re-asked at 5 s
 * doubling to the cap, an identify change (not the first identify on a connection) and a new
 * connection each bring one new ask, and an accepted certificate is re-checked at its
 * `expiresAt`.
 */
describe('47-GAPS B24 — the re-ask policy', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  const HOUR_MS = 3_600_000

  function connectionOpen(events: EventTarget, peer: string, connection: string): void {
    events.dispatchEvent(new CustomEvent('connection:open', { detail: { id: connection, remotePeer: new Id(peer) } }))
  }

  function identify(events: EventTarget, peer: string, connection: string): void {
    events.dispatchEvent(new CustomEvent('peer:identify', { detail: { peerId: new Id(peer), connection: { id: connection } } }))
  }

  it('asks a definitely refused peer exactly once over an hour while it stays connected', async () => {
    vi.useFakeTimers({ now: 0 })
    const fake = fakeDht()
    const hand = handMembership()
    const gate = FabricDhtGate.install(fake.dht, { self: SELF, connected: () => true })
    gate.bind(hand.membership)
    hand.set('stranger', 'refused', { definite: true })

    const wrapped = fake.dht as Wrapped
    await wrapped.routingTable.add(new Id('stranger'))
    await vi.advanceTimersByTimeAsync(HOUR_MS / 2)
    // kad-dht offers it again (it answers a query): the standing refusal covers that too.
    await wrapped.routingTable.add(new Id('stranger'))
    await vi.advanceTimersByTimeAsync(HOUR_MS / 2)

    expect(hand.asks).toStrictEqual(['stranger'])
    expect(hand.reasks).toStrictEqual([])
    expect(fake.table.has('stranger')).toBe(false)
    gate.stop()
  })

  it('asks a silent peer again at 5 s, doubling to the cap', async () => {
    vi.useFakeTimers({ now: 0 })
    const fake = fakeDht()
    const hand = handMembership()
    const gate = FabricDhtGate.install(fake.dht, { self: SELF, connected: () => true })
    gate.bind(hand.membership)
    // `unreachable`: nobody answered.
    hand.set('silent', 'refused', { definite: false })

    await (fake.dht as Wrapped).routingTable.add(new Id('silent'))
    await vi.advanceTimersByTimeAsync(1_000_000)

    expect(DHT_GATE_RETRY_CAP_MS).toBe(300_000)
    // 5, 10, 20, 40, 80, 160, then 300 s for good.
    expect(hand.reaskTimes).toStrictEqual([5_000, 15_000, 35_000, 75_000, 155_000, 315_000, 615_000, 915_000])
    gate.stop()
  })

  it('drops the schedule of a silent peer when it disconnects, and starts again from the base on a new connection', async () => {
    vi.useFakeTimers({ now: 0 })
    const fake = fakeDht()
    const hand = handMembership()
    const events = new EventTarget()
    const gate = FabricDhtGate.install(fake.dht, { self: SELF, connected: () => true, events })
    gate.bind(hand.membership)
    connectionOpen(events, 'silent', 'c1')
    hand.set('silent', 'refused', { definite: false })
    await (fake.dht as Wrapped).routingTable.add(new Id('silent'))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(hand.reaskTimes).toStrictEqual([5_000, 15_000])

    // The verifier drops its verdicts on disconnect, and so does the gate its schedule.
    events.dispatchEvent(new CustomEvent('peer:disconnect', { detail: new Id('silent') }))
    hand.set('silent', 'unknown')
    await vi.advanceTimersByTimeAsync(HOUR_MS)
    expect(hand.reaskTimes).toStrictEqual([5_000, 15_000])

    // Reconnected: kad-dht offers it again, and the backoff is back at its base.
    connectionOpen(events, 'silent', 'c2')
    hand.set('silent', 'refused', { definite: false })
    await (fake.dht as Wrapped).routingTable.add(new Id('silent'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(hand.reaskTimes).toStrictEqual([5_000, 15_000, HOUR_MS + 25_000])
    expect(hand.reconsiders).toStrictEqual([])
    gate.stop()
  })

  it('asks a definitely refused peer once more on an identify change, and not on the first identify of a connection', async () => {
    vi.useFakeTimers({ now: 0 })
    const fake = fakeDht()
    const hand = handMembership()
    const events = new EventTarget()
    const gate = FabricDhtGate.install(fake.dht, { self: SELF, connected: () => true, events })
    gate.bind(hand.membership)

    connectionOpen(events, 'joiner', 'c1')
    hand.set('joiner', 'refused', { definite: true })
    await (fake.dht as Wrapped).routingTable.add(new Id('joiner'))
    // The connection's own first identify is not a change.
    identify(events, 'joiner', 'c1')
    await vi.advanceTimersByTimeAsync(HOUR_MS)
    expect(hand.asks).toStrictEqual(['joiner'])
    expect(hand.reconsiders).toStrictEqual([])

    // It enrols and pushes identify: one new ask, and the acceptance lands it in the table.
    hand.onReask('joiner', 'admitted')
    identify(events, 'joiner', 'c1')
    await vi.advanceTimersByTimeAsync(HOUR_MS)
    expect(hand.reconsiders).toStrictEqual(['joiner'])
    expect(hand.asks).toStrictEqual(['joiner', 'joiner'])
    expect(fake.table.has('joiner')).toBe(true)
    gate.stop()
  })

  it('asks a definitely refused peer once more when a further connection to it opens', async () => {
    vi.useFakeTimers({ now: 0 })
    const fake = fakeDht()
    const hand = handMembership()
    const events = new EventTarget()
    const gate = FabricDhtGate.install(fake.dht, { self: SELF, connected: () => true, events })
    gate.bind(hand.membership)

    connectionOpen(events, 'stranger', 'c1')
    hand.set('stranger', 'refused', { definite: true })
    await (fake.dht as Wrapped).routingTable.add(new Id('stranger'))
    await vi.advanceTimersByTimeAsync(HOUR_MS)
    expect(hand.asks).toStrictEqual(['stranger'])

    // A second connection while the first stays: the verifier keeps its verdict, so the gate
    // asks past it, once, and the same refusal is final again.
    connectionOpen(events, 'stranger', 'c2')
    await vi.advanceTimersByTimeAsync(HOUR_MS)
    expect(hand.reconsiders).toStrictEqual(['stranger'])
    expect(hand.asks).toStrictEqual(['stranger', 'stranger'])
    expect(hand.reasks).toStrictEqual([])
    gate.stop()
  })

  it('takes an admitted peer out of the routing table at the expiresAt of its certificate, and asks it once', async () => {
    vi.useFakeTimers({ now: 0 })
    const fake = fakeDht()
    const hand = handMembership()
    const gate = FabricDhtGate.install(fake.dht, { self: SELF, connected: () => true })
    gate.bind(hand.membership)
    hand.set('member', 'admitted', { until: 60_000 })

    await (fake.dht as Wrapped).routingTable.add(new Id('member'))
    await vi.advanceTimersByTimeAsync(59_999)
    expect(fake.table.has('member')).toBe(true)
    expect(hand.reasks).toStrictEqual([])

    // It renewed (both tiers renew at two thirds of the lifetime): the one ask at expiry finds
    // the new certificate, and the timer is armed again from it.
    hand.onReask('member', 'admitted', { until: 120_000 })
    await vi.advanceTimersByTimeAsync(1)
    expect(hand.reaskTimes).toStrictEqual([60_000])
    await vi.advanceTimersByTimeAsync(0)
    expect(fake.table.has('member')).toBe(true)

    // At the second expiry it has not renewed: out, and it stays out.
    hand.onReask('member', 'admitted', { until: 120_000 })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(hand.reaskTimes[1]).toBe(120_000)
    expect(fake.table.has('member')).toBe(false)
    gate.stop()
  })
})
