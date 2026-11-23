/**
 * 47-GAPS B24 — the fabric DHT (`/o2/kad/1.0.0`) holds and names certified peers only.
 *
 * ## The ruling, and the defect it closes
 *
 * Owner ruling, 2026-11-23: *"gate the fabric DHT on a certificate, on both tiers: a peer
 * enters a routing table and appears in replies only if it holds a valid certificate."*
 * Before it, nothing did. `passthroughMapper` (rightly) stopped kad-dht stripping loopback
 * and LAN addresses, and with it every routing table took every peer that spoke the
 * protocol. Measured in B24: a gated relay refused a peer a reservation and then served the
 * same peer's direct address in its own `FIND_NODE` replies, so a third node's self-query
 * dialled the refused peer about 1 s after it started.
 *
 * ## The predicate is the node's own, never a second one
 *
 * This file decides nothing about certificates. It is handed a {@link DhtMembership}, which
 * on both tiers is a `PeerVerifier` (`peer-verifier.ts`): the same records request, the same
 * `verifyCertificate` against the same pinned issuers, the same expiry reading. A node that
 * pins nobody gets no gate at all, so its DHT is byte-identical to the tree before this file.
 *
 * ## Hook points, read in `@libp2p/kad-dht@16.4.9`
 *
 * `peerInfoMapper` is NOT the hook, and the reason is measured from the source rather than
 * supposed. It runs in `onPeerConnect` (`src/kad-dht.ts:401`) and on the `FIND_NODE` and
 * `GET_PROVIDERS` replies (`rpc/handlers/find-node.ts:72`, `get-providers.ts:78,85`), and it
 * misses three paths:
 *
 * - `query/manager.ts:224` queues **every peer that answers a query** into the routing table
 *   with no mapper at all;
 * - `routing-table/index.ts:233-246` restores the routing table from the peer store on start,
 *   again with no mapper;
 * - `rpc/handlers/get-value.ts:96-101` answers `closer` with no mapper.
 *
 * It is also synchronous, and a peer's certificate is learnt *after* it connects, so a mapper
 * that refused a peer at connect time would refuse it for good: nothing in kad-dht offers a
 * peer to the routing table a second time.
 *
 * So the gate wraps three members of the `KadDHT` instance, all `public` on the class
 * (`src/kad-dht.ts:125-128`):
 *
 * 1. **`routingTable.add`** (`routing-table/index.ts:537`). Every admission path ends there —
 *    `queueRoutingTableUpdate` (`:279-301`, which `onPeerConnect` and the query manager both
 *    call) and the peer-store restore (`:246`). A peer that is not admitted now is not added;
 *    its verification is awaited off the queue and the original `add` runs only on an
 *    acceptance. That is the timing half of the ruling: never in a table before it is verified.
 * 2. **`peerRouting.getClosestPeersOffline`** (`peer-routing/index.ts:342`). Its only callers
 *    are the three reply handlers (`find-node.ts:51`, `get-value.ts:87`, `get-providers.ts:70`),
 *    so filtering it filters every `closer` list this node sends and nothing it asks. It also
 *    has a direct peer-store hit for a key that names a peer (`:345-356`), which is the
 *    FindPeer answer, and that is filtered by the same predicate.
 * 3. **`providers.getProviders`** (`src/providers.ts:57`). The `GET_PROVIDERS` reply's provider
 *    list (`get-providers.ts:61`) and this node's own local provider read
 *    (`content-routing/index.ts:185`) both come from it.
 *
 * This node's own id is never filtered: `find-node.ts:59-64` appends it to a reply outside
 * `getClosestPeersOffline`, and an uncertified relay must still be able to say where it is.
 *
 * ## A peer refused at connect time is asked again while it stays connected
 *
 * Measured on the first run of this gate (`admission-agents.node.test.ts` clause 3, a probe of
 * every `PEER_RESPONSE`): the gated relay named **nobody**, not even the enrolled member. A
 * `FabricNode` dials its `relayAddrs` straight after `createLibp2p`, before it holds a
 * certificate and before it serves `records`, so the relay's first ask is refused with a
 * retryable kind, and nothing in kad-dht offers that peer again. Worse, the first ask is
 * usually **destroyed** rather than answered (the request lands before the peer serves it),
 * so the refusal itself takes the whole 30 s RPC budget to land: measured, the member was
 * first named about 35 s after it joined. So a deferred peer that is not admitted and is
 * **still connected** is asked again every {@link FabricDhtGateOptions.retryMs}, through
 * `PeerVerifier.reask`, which does not wait for the doomed ask. The verifier's own floor and
 * its `FINAL` set bound the cost: a `FINAL` refusal is answered from memory with no request,
 * and any other is asked at most once per floor, the rate `verifiedPeers` already allows.
 * So an uncertified peer that stays connected costs one `records` request per floor, for as
 * long as it stays. A peer that disconnects is not asked again until it reconnects.
 *
 * ## Removal
 *
 * A peer whose verdict becomes a refusal, or whose accepted certificate lapses, is taken out
 * of the routing table the next time the gate runs — on any add, and on any reply — and it is
 * out of every reply from the instant it stands refused, because the reply filter reads
 * {@link DhtMembership.standing} each time. A peer with **no** verdict (a disconnect drops it)
 * is kept in the table and left out of replies until it is verified again: no verdict is not
 * a refusal, and fail-closed is about what this node says, not about forgetting a peer.
 *
 * ## The stated limit
 *
 * A responder names a peer only while it holds a standing acceptance for it, and
 * `PeerVerifier` drops verdicts on disconnect. So a certified peer that is no longer connected
 * to this node is not named by it, even if it was certified a minute ago. That is the price
 * of answering from evidence rather than from memory.
 */

import { DEFAULT_VERDICT_RETRY_FLOOR_MS } from './peer-verifier.ts'

/** Where a peer stands with this node's certificate check. See `PeerVerifier.standing`. */
export type DhtStanding = 'admitted' | 'refused' | 'unknown'

/** The one predicate the gate reads. `PeerVerifier` satisfies it on both tiers. */
export interface DhtMembership {
  /** A pure read. Never issues a request, never writes a verdict. */
  standing(peerId: string): DhtStanding
  /** Settle the peer's verdict if it is not settled, and answer whether it is admitted. */
  admitsInbound(peerId: string): Promise<boolean>
  /** Ask again now, within the verifier's own floor and `FINAL` set. See `PeerVerifier.reask`. */
  reask(peerId: string): void
}

/** A membership that admits nobody — a gated node with no issuer to check against. */
export const ADMITS_NO_PEER: DhtMembership = {
  standing: () => 'refused',
  admitsInbound: async () => false,
  reask: () => {},
}

interface PeerIdLike {
  toString(): string
}

interface PeerInfoLike {
  readonly id: PeerIdLike
}

/**
 * The members of a `KadDHT` instance the gate wraps. Structural, because `@libp2p/kad-dht`'s
 * exported `KadDHT` interface does not declare them, and the class it builds does
 * (`src/kad-dht.ts:125-128`). {@link FabricDhtGate.install} checks each is a function and
 * throws by name if the library moves one, rather than gating nothing.
 */
interface GatedDhtShape {
  routingTable: {
    add(peerId: PeerIdLike, options?: unknown): Promise<void>
    remove(peerId: PeerIdLike, options?: unknown): Promise<void>
    kb?: { toIterable(): Iterable<{ readonly peerId: PeerIdLike }> } | null
  }
  peerRouting: {
    getClosestPeersOffline(key: Uint8Array, options?: unknown): Promise<PeerInfoLike[]>
  }
  providers: {
    getProviders(key: unknown, options?: unknown): Promise<PeerIdLike[]>
  }
}

/** The library moved a member the gate wraps. Thrown at start, never swallowed. */
export class DhtGateHookMissing extends Error {
  constructor(member: string) {
    super(
      `@libp2p/kad-dht no longer exposes ${member} as a function, so the fabric DHT's ` +
        'certificate gate (47-GAPS B24) cannot be installed. Refusing to start ungated.',
    )
    this.name = 'DhtGateHookMissing'
  }
}

/** How often a sweep of the whole routing table may run, at most. Piggybacks on activity. */
export const DHT_GATE_SWEEP_FLOOR_MS = 1_000

export interface FabricDhtGateOptions {
  /** This node's own peer id. Never filtered out of a reply. */
  readonly self: string
  /** Whether this node holds a connection to the peer now. Gates the retry. */
  readonly connected: (peerId: string) => boolean
  /**
   * How long after a refusal a still-connected peer is offered again. Defaults to
   * `DEFAULT_VERDICT_RETRY_FLOOR_MS`, the verifier's own floor, below which a re-offer could
   * not cause a new request anyway.
   */
  readonly retryMs?: number
  /** The clock for the sweep floor. `Date.now` in production. */
  readonly now?: () => number
}

/**
 * The installed gate. Fail-closed until {@link bind}: before the node's verifier exists, no
 * peer is added (it is held and offered again at bind) and no peer is named.
 */
export class FabricDhtGate {
  readonly #dht: GatedDhtShape
  readonly #self: string
  readonly #now: () => number
  readonly #connected: (peerId: string) => boolean
  readonly #retryMs: number
  readonly #retries = new Map<string, ReturnType<typeof setTimeout>>()
  readonly #add: GatedDhtShape['routingTable']['add']
  #membership: DhtMembership | null = null
  readonly #held = new Map<string, PeerIdLike>()
  #lastSweep = Number.NEGATIVE_INFINITY
  #stopped = false

  private constructor(dht: GatedDhtShape, options: FabricDhtGateOptions) {
    this.#dht = dht
    this.#self = options.self
    this.#now = options.now ?? Date.now
    this.#connected = options.connected
    this.#retryMs = options.retryMs ?? DEFAULT_VERDICT_RETRY_FLOOR_MS
    this.#add = dht.routingTable.add.bind(dht.routingTable)
  }

  /** Wrap the three hook points on `dht` (a `KadDHT` instance). See the module comment. */
  static install(dht: unknown, options: FabricDhtGateOptions): FabricDhtGate {
    const shape = dht as Partial<GatedDhtShape> | null | undefined
    if (typeof shape?.routingTable?.add !== 'function') throw new DhtGateHookMissing('routingTable.add')
    if (typeof shape.routingTable.remove !== 'function') throw new DhtGateHookMissing('routingTable.remove')
    if (typeof shape.peerRouting?.getClosestPeersOffline !== 'function') {
      throw new DhtGateHookMissing('peerRouting.getClosestPeersOffline')
    }
    if (typeof shape.providers?.getProviders !== 'function') throw new DhtGateHookMissing('providers.getProviders')
    const full = shape as GatedDhtShape
    const gate = new FabricDhtGate(full, options)

    const closest = full.peerRouting.getClosestPeersOffline.bind(full.peerRouting)
    const providers = full.providers.getProviders.bind(full.providers)

    full.routingTable.add = async (peerId, addOptions) => gate.#admit(peerId, addOptions)
    full.peerRouting.getClosestPeersOffline = async (key, closestOptions) =>
      gate.#namable(await closest(key, closestOptions), (info) => info.id)
    full.providers.getProviders = async (key, providerOptions) =>
      gate.#namable(await providers(key, providerOptions), (id) => id)
    return gate
  }

  /** Hand the gate the node's predicate. Offers every held peer, and sweeps the table. */
  bind(membership: DhtMembership): void {
    if (this.#membership !== null) throw new Error('FabricDhtGate.bind called twice')
    this.#membership = membership
    const held = [...this.#held.values()]
    this.#held.clear()
    for (const peerId of held) void this.#admit(peerId)
    // A peer the restore or an early query put in before the wrap took effect is re-offered
    // through the gate, never kept on trust.
    for (const peer of this.#table()) {
      const id = peer.peerId.toString()
      if (membership.standing(id) === 'admitted') continue
      void this.#dht.routingTable.remove(peer.peerId).catch(() => {})
      this.#defer(peer.peerId)
    }
  }

  /** Stop admitting. A verification still in flight adds nothing when it lands. */
  stop(): void {
    this.#stopped = true
    this.#held.clear()
    for (const timer of this.#retries.values()) clearTimeout(timer)
    this.#retries.clear()
  }

  async #admit(peerId: PeerIdLike, addOptions?: unknown): Promise<void> {
    if (this.#stopped) return
    const membership = this.#membership
    const id = peerId.toString()
    if (membership === null) {
      this.#held.set(id, peerId)
      return
    }
    this.#sweep(membership)
    if (membership.standing(id) === 'admitted') {
      await this.#add(peerId, addOptions)
      return
    }
    // Off the routing table's queue: a records request can take an RPC budget, and the queue
    // must not wait on one peer that never answers.
    this.#defer(peerId)
  }

  /**
   * Offer a peer that is not admitted now: verify it off the routing table's queue, add it on
   * an acceptance, and while it stays connected and unadmitted ask again every
   * {@link FabricDhtGateOptions.retryMs}. One cycle per peer; see the module comment.
   */
  #defer(peerId: PeerIdLike): void {
    if (this.#membership === null || this.#stopped || this.#retries.has(peerId.toString())) return
    this.#cycle(peerId)
  }

  #cycle(peerId: PeerIdLike): void {
    const membership = this.#membership
    if (membership === null) return
    const id = peerId.toString()
    // Off the routing table's queue: a records request can take an RPC budget, and the queue
    // must not wait on one peer that never answers.
    void membership
      .admitsInbound(id)
      .catch(() => false)
      .then(async (admitted) => {
        // Read again at landing: an acceptance that has already lapsed is not one to act on.
        if (!admitted || this.#stopped || membership.standing(id) !== 'admitted') return
        await this.#add(peerId).catch(() => {})
      })
    const timer = setTimeout(() => {
      this.#retries.delete(id)
      if (this.#stopped) return
      if (membership.standing(id) === 'admitted') {
        // Idempotent in k-bucket: an existing contact is moved, not duplicated.
        void this.#add(peerId).catch(() => {})
        return
      }
      if (!this.#connected(id)) return
      membership.reask(id)
      this.#cycle(peerId)
    }, this.#retryMs)
    this.#retries.set(id, timer)
  }

  #namable<T>(items: readonly T[], idOf: (item: T) => PeerIdLike): T[] {
    const membership = this.#membership
    if (membership !== null) this.#sweep(membership)
    return items.filter((item) => {
      const id = idOf(item).toString()
      if (id === this.#self) return true
      if (membership === null) return false
      const standing = membership.standing(id)
      if (standing === 'refused') void this.#dht.routingTable.remove(idOf(item)).catch(() => {})
      return standing === 'admitted'
    })
  }

  /** Take every refused or lapsed peer out of the routing table, at most once per floor. */
  #sweep(membership: DhtMembership): void {
    const now = this.#now()
    if (now - this.#lastSweep < DHT_GATE_SWEEP_FLOOR_MS) return
    this.#lastSweep = now
    for (const peer of this.#table()) {
      if (membership.standing(peer.peerId.toString()) !== 'refused') continue
      void this.#dht.routingTable.remove(peer.peerId).catch(() => {})
    }
  }

  #table(): Iterable<{ readonly peerId: PeerIdLike }> {
    const kb = this.#dht.routingTable.kb
    return kb === null || kb === undefined ? [] : [...kb.toIterable()]
  }
}
