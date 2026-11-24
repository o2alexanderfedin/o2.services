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
 * ## When a peer that is not admitted is asked again (owner ruling 2026-11-23)
 *
 * Measured on the first run of this gate (`admission-agents.node.test.ts` clause 3, a probe of
 * every `PEER_RESPONSE`): the gated relay named **nobody**, not even the enrolled member. A
 * `FabricNode` dials its `relayAddrs` straight after `createLibp2p`, before it serves `records`,
 * so the relay's first ask is usually **destroyed** rather than answered, and the memoised ask
 * waits out the whole 30 s RPC budget: the member was first named about 35 s after it joined.
 * The first fix asked every connected, uncertified peer again every 5 s for as long as it
 * stayed. The owner asked why a peer with no certificate would have one 5 s later, and ruled:
 *
 * - **A definite refusal is final for that connection.** No certificate (`no-records`), an
 *   invalid one, an untrusted issuer: the peer answered, and the answer will not change while
 *   it stays connected. It is not asked again until a **new connection** to it opens
 *   (`connection:open`) or it sends an **identify change** (an identify-push, read as
 *   `peer:identify` on a connection whose first identify has already been read).
 * - **No answer, or a timeout, is asked again with backoff**: {@link FabricDhtGateOptions.retryMs}
 *   (5 s) doubling to {@link FabricDhtGateOptions.retryCapMs} (5 min), reset on a new
 *   connection. That keeps the lost-first-ask recovery: an ask still unanswered at 5 s is
 *   re-issued through `reask`, which does not wait for the doomed one.
 * - **Expiry is re-checked when the certificate's validity ends**, on one timer armed from its
 *   `expiresAt`, not by polling. At that instant the peer leaves the routing table and is
 *   asked once; a renewed certificate (both tiers renew at two thirds of the lifetime) puts it
 *   back and re-arms the timer. `expired` and `not-yet-valid` are statements about a clock, not
 *   about the document, so they are re-asked with backoff, as `PeerVerifier`'s `FINAL` set
 *   already reads them.
 * - **The gate never closes a connection.** It decides DHT membership. Who may connect is the
 *   relay admission gate's job, and for a tab the uncertified peer is its relay.
 *
 * **The limit, stated.** "Asked once" is a property of this gate, not of the node:
 * `PeerVerifier.verifiedPeers` still re-asks a retryable refusal at its own 5 s floor whenever a
 * block fetch reads it, as it did before this file. `no-records` is retryable there.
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

/**
 * What the gate needs to know about a settled verdict to decide WHEN to ask again (owner ruling
 * 2026-11-23). `until` is the accepted certificate's `expiresAt`; `definite` is a refusal the
 * peer gave and will not change on this connection (see the module comment).
 */
export type DhtVerdict =
  | { readonly kind: 'admitted'; readonly until: number }
  | { readonly kind: 'refused'; readonly definite: boolean }
  | { readonly kind: 'unknown' }

/** The one predicate the gate reads. `PeerVerifier` satisfies it on both tiers. */
export interface DhtMembership {
  /** A pure read. Never issues a request, never writes a verdict. */
  standing(peerId: string): DhtStanding
  /** A pure read, as `standing`, with what the re-ask schedule needs. See `PeerVerifier.dhtVerdict`. */
  dhtVerdict(peerId: string): DhtVerdict
  /** Settle the peer's verdict if it is not settled, and answer whether it is admitted. */
  admitsInbound(peerId: string): Promise<boolean>
  /** Ask again now, within the verifier's own floor and `FINAL` set. See `PeerVerifier.reask`. */
  reask(peerId: string): void
  /** Ask again now, past the floor and `FINAL`: a new connection or an identify change. */
  reconsider(peerId: string): void
}

/** A membership that admits nobody — a gated node with no issuer to check against. */
export const ADMITS_NO_PEER: DhtMembership = {
  standing: () => 'refused',
  dhtVerdict: () => ({ kind: 'refused', definite: true }),
  admitsInbound: async () => false,
  reask: () => {},
  reconsider: () => {},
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

/** Where the re-ask backoff stops doubling: about five minutes, owner ruling 2026-11-23. */
export const DHT_GATE_RETRY_CAP_MS = 300_000

/** The longest delay `setTimeout` honours (2^31 - 1 ms). A longer expiry is re-armed. */
const MAX_TIMER_MS = 2_147_483_647

/**
 * The connection events the gate reads. Structural, so a test can hand it a plain
 * `EventTarget`; on both tiers it is the libp2p node itself.
 */
export interface DhtGateEvents {
  addEventListener(type: string, listener: (event: Event) => void): void
  removeEventListener(type: string, listener: (event: Event) => void): void
}

export interface FabricDhtGateOptions {
  /** This node's own peer id. Never filtered out of a reply. */
  readonly self: string
  /** Whether this node holds a connection to the peer now. Gates the retry. */
  readonly connected: (peerId: string) => boolean
  /**
   * `connection:open`, `peer:disconnect` and `peer:identify`: what resets a definite refusal
   * (a new connection, an identify change) and what drops a peer's schedule (a disconnect).
   * Without it a definite refusal stands until the gate stops.
   */
  readonly events?: DhtGateEvents
  /**
   * The first re-ask delay for a peer that has not answered. Defaults to
   * `DEFAULT_VERDICT_RETRY_FLOOR_MS`, the verifier's own floor, below which a re-ask could not
   * cause a new request anyway.
   */
  readonly retryMs?: number
  /** Where the doubling stops. Defaults to {@link DHT_GATE_RETRY_CAP_MS}. */
  readonly retryCapMs?: number
  /** The clock for the sweep floor and the expiry timer. `Date.now` in production. */
  readonly now?: () => number
}

/** One peer's re-ask schedule. Dropped on disconnect; replaced on a new connection. */
interface PeerSchedule {
  readonly peerId: PeerIdLike
  /** The next backoff delay. */
  delay: number
  /** Pending only while the peer has not answered, or answered only with silence. */
  backoff: ReturnType<typeof setTimeout> | undefined
  /** Armed from an accepted certificate's `expiresAt`. */
  expiry: ReturnType<typeof setTimeout> | undefined
  /** Asks issued by this schedule that have not landed. */
  asking: number
  /** A definite refusal stands: no ask until a new connection or an identify change. */
  final: boolean
  /** Connections whose first identify has not been read yet: that one is not a change. */
  readonly fresh: Set<string>
}

interface ConnectionLike {
  readonly id: string
  readonly remotePeer: PeerIdLike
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
  readonly #events: DhtGateEvents | undefined
  readonly #retryMs: number
  readonly #retryCapMs: number
  readonly #schedules = new Map<string, PeerSchedule>()
  readonly #add: GatedDhtShape['routingTable']['add']
  #membership: DhtMembership | null = null
  readonly #held = new Map<string, PeerIdLike>()
  #lastSweep = Number.NEGATIVE_INFINITY
  #stopped = false

  readonly #onConnectionOpen = (event: Event): void => {
    const connection = (event as CustomEvent<ConnectionLike>).detail
    this.#connectionOpened(connection.remotePeer, connection.id)
  }

  readonly #onDisconnect = (event: Event): void => {
    this.#forget((event as CustomEvent<PeerIdLike>).detail.toString())
  }

  readonly #onIdentify = (event: Event): void => {
    const result = (event as CustomEvent<{ readonly peerId: PeerIdLike; readonly connection?: ConnectionLike }>).detail
    this.#identified(result.peerId, result.connection?.id)
  }

  private constructor(dht: GatedDhtShape, options: FabricDhtGateOptions) {
    this.#dht = dht
    this.#self = options.self
    this.#now = options.now ?? (() => Date.now())
    this.#connected = options.connected
    this.#events = options.events
    this.#retryMs = options.retryMs ?? DEFAULT_VERDICT_RETRY_FLOOR_MS
    this.#retryCapMs = Math.max(options.retryCapMs ?? DHT_GATE_RETRY_CAP_MS, this.#retryMs)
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

    options.events?.addEventListener('connection:open', gate.#onConnectionOpen)
    options.events?.addEventListener('peer:disconnect', gate.#onDisconnect)
    options.events?.addEventListener('peer:identify', gate.#onIdentify)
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
      if (membership.standing(id) === 'admitted') {
        this.#armExpiry(peer.peerId)
        continue
      }
      void this.#dht.routingTable.remove(peer.peerId).catch(() => {})
      this.#defer(peer.peerId)
    }
  }

  /** Stop admitting. A verification still in flight adds nothing when it lands. */
  stop(): void {
    this.#stopped = true
    this.#held.clear()
    for (const schedule of this.#schedules.values()) this.#clear(schedule)
    this.#schedules.clear()
    this.#events?.removeEventListener('connection:open', this.#onConnectionOpen)
    this.#events?.removeEventListener('peer:disconnect', this.#onDisconnect)
    this.#events?.removeEventListener('peer:identify', this.#onIdentify)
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
      this.#armExpiry(peerId)
      return
    }
    // Off the routing table's queue: a records request can take an RPC budget, and the queue
    // must not wait on one peer that never answers.
    this.#defer(peerId)
  }

  #schedule(peerId: PeerIdLike): PeerSchedule {
    const id = peerId.toString()
    let schedule = this.#schedules.get(id)
    if (schedule === undefined) {
      schedule = {
        peerId,
        delay: this.#retryMs,
        backoff: undefined,
        expiry: undefined,
        asking: 0,
        final: false,
        fresh: new Set(),
      }
      this.#schedules.set(id, schedule)
    }
    return schedule
  }

  /**
   * Offer a peer that is not admitted now, unless its schedule already covers it: an ask in
   * flight, a backoff pending, or a definite refusal standing. One schedule per peer.
   */
  #defer(peerId: PeerIdLike): void {
    if (this.#membership === null || this.#stopped) return
    const schedule = this.#schedule(peerId)
    if (schedule.final || schedule.backoff !== undefined || schedule.asking > 0) return
    this.#ask(schedule)
  }

  /** Ask once (sharing an ask already in flight), and arm the backoff in case nobody answers. */
  #ask(schedule: PeerSchedule): void {
    const membership = this.#membership
    if (membership === null || this.#stopped) return
    const id = schedule.peerId.toString()
    schedule.asking += 1
    void membership
      .admitsInbound(id)
      .catch(() => false)
      .then(() => {
        schedule.asking -= 1
        this.#land(schedule)
      })
    if (schedule.backoff !== undefined) clearTimeout(schedule.backoff)
    schedule.backoff = setTimeout(() => this.#unanswered(schedule), schedule.delay)
  }

  /** An ask landed. Read what now stands, which is the newest answer any ask has settled. */
  #land(schedule: PeerSchedule): void {
    const membership = this.#membership
    const id = schedule.peerId.toString()
    if (membership === null || this.#stopped || this.#schedules.get(id) !== schedule) return
    const verdict = membership.dhtVerdict(id)
    if (verdict.kind === 'admitted') {
      if (schedule.backoff !== undefined) clearTimeout(schedule.backoff)
      schedule.backoff = undefined
      schedule.delay = this.#retryMs
      schedule.final = false
      // Read again at landing: an acceptance that has already lapsed is not one to act on.
      if (membership.standing(id) !== 'admitted') return
      void this.#add(schedule.peerId).catch(() => {})
      this.#armExpiry(schedule.peerId)
      return
    }
    // A definite refusal is final for this connection, unless a newer ask is still out.
    if (verdict.kind === 'refused' && verdict.definite && schedule.asking === 0) {
      if (schedule.backoff !== undefined) clearTimeout(schedule.backoff)
      schedule.backoff = undefined
      schedule.final = true
    }
    // Silence, or an answer about a clock: the pending backoff asks again.
  }

  /** The backoff fired: nothing answered, or only silence did. Ask again, and double. */
  #unanswered(schedule: PeerSchedule): void {
    schedule.backoff = undefined
    const membership = this.#membership
    const id = schedule.peerId.toString()
    if (membership === null || this.#stopped || this.#schedules.get(id) !== schedule) return
    if (membership.standing(id) === 'admitted') {
      this.#land(schedule)
      return
    }
    if (!this.#connected(id)) {
      this.#forget(id)
      return
    }
    membership.reask(id)
    schedule.delay = Math.min(schedule.delay * 2, this.#retryCapMs)
    this.#ask(schedule)
  }

  /** Arm the one timer for when an accepted certificate stops being valid. Not a poll. */
  #armExpiry(peerId: PeerIdLike): void {
    const membership = this.#membership
    if (membership === null || this.#stopped) return
    const verdict = membership.dhtVerdict(peerId.toString())
    if (verdict.kind !== 'admitted' || !Number.isFinite(verdict.until)) return
    const schedule = this.#schedule(peerId)
    if (schedule.expiry !== undefined) clearTimeout(schedule.expiry)
    const wait = Math.min(Math.max(verdict.until - this.#now(), 0), MAX_TIMER_MS)
    schedule.expiry = setTimeout(() => this.#expired(schedule, verdict.until), wait)
  }

  /** `notAfter` reached: out of the routing table now, and asked once for a renewal. */
  #expired(schedule: PeerSchedule, until: number): void {
    schedule.expiry = undefined
    const membership = this.#membership
    const id = schedule.peerId.toString()
    if (membership === null || this.#stopped || this.#schedules.get(id) !== schedule) return
    // A clamped timer fired early: re-arm for the rest.
    if (until > this.#now()) {
      this.#armExpiry(schedule.peerId)
      return
    }
    void this.#dht.routingTable.remove(schedule.peerId).catch(() => {})
    if (!this.#connected(id)) {
      this.#forget(id)
      return
    }
    membership.reask(id)
    schedule.delay = this.#retryMs
    schedule.final = false
    this.#ask(schedule)
  }

  /** A new connection to the peer: whatever was decided about the last one is reset. */
  #connectionOpened(peerId: PeerIdLike, connectionId: string): void {
    const membership = this.#membership
    if (this.#stopped) return
    const id = peerId.toString()
    const previous = this.#schedules.get(id)
    if (previous !== undefined) this.#clear(previous)
    this.#schedules.delete(id)
    const schedule = this.#schedule(peerId)
    schedule.fresh.add(connectionId)
    if (membership === null) return
    // A first connection has no settled verdict, and the verifier asks on `peer:connect` and
    // kad-dht offers the peer when it speaks the protocol. An admitted peer keeps its expiry. A
    // further connection to a peer that stands refused is asked again here, past `FINAL`,
    // because nothing else would.
    const verdict = membership.dhtVerdict(id).kind
    if (verdict === 'admitted') this.#armExpiry(peerId)
    if (verdict !== 'refused') return
    membership.reconsider(id)
    this.#ask(schedule)
  }

  /** An identify message. The first on a connection is not a change; a later one is. */
  #identified(peerId: PeerIdLike, connectionId: string | undefined): void {
    const membership = this.#membership
    if (membership === null || this.#stopped) return
    const schedule = this.#schedules.get(peerId.toString())
    if (schedule === undefined) return
    if (connectionId !== undefined && schedule.fresh.delete(connectionId)) return
    if (!schedule.final) return
    schedule.final = false
    schedule.delay = this.#retryMs
    membership.reconsider(peerId.toString())
    this.#ask(schedule)
  }

  #forget(id: string): void {
    const schedule = this.#schedules.get(id)
    if (schedule === undefined) return
    this.#clear(schedule)
    this.#schedules.delete(id)
  }

  #clear(schedule: PeerSchedule): void {
    if (schedule.backoff !== undefined) clearTimeout(schedule.backoff)
    if (schedule.expiry !== undefined) clearTimeout(schedule.expiry)
    schedule.backoff = undefined
    schedule.expiry = undefined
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
