import type { PeerId } from '@libp2p/interface'

/**
 * Ask a gated relay for a reservation again once this node can prove who it is — 47-GAPS B25.
 *
 * ## The defect
 *
 * A tab dials its relays before it holds a certificate and before `serveAgent` answers a
 * `records` request: the relay dial comes first, then `resolveCertificate`, then `serveAgent`.
 * The dial is what makes libp2p send RESERVE, so a relay that pins issuers asks for `records`
 * while the tab cannot answer yet. Its gate keeps asking for `RELAY_ADMISSION_DEADLINE_MS`
 * (3.5 s) and then refuses. libp2p's client never asks that relay again on the same
 * connection (`enrol-through-a-closed-door.node.test.ts` measures that), and its one
 * reservation slot goes to the next relay it meets, which for an enrolling tab is the
 * provider. So a tab whose enrolment took more than 3.5 s held a certificate and was never
 * reserved on the relay it was configured with.
 *
 * `FabricNode.start` had the same order and the same defect (47-GAPS B26): a Node joiner whose
 * enrolment was held 4.5 s through a TCP hop was refused by a relay pinning its issuer, and
 * never reserved there. It calls this class after `serveAgent` too.
 *
 * Measured 2026-11-23 against the real `bin/seed.ts`: the RESERVE-to-confirmation span was
 * 817-924 ms on a host at load 17-18 (32 cores). A 4 s hold planted before the tab's
 * `resolveCertificate` gave `denied by connection gater` 4.0 s after the RESERVE and
 * `timed out waiting for the --admit-issuer seed to advertise the enrolled tab` 90 s later;
 * the tab's own log read `reservation failed with status PERMISSION_DENIED`, then `created
 * reservation on relay peer <the provider>`.
 *
 * ## The repair
 *
 * After `serveAgent`, with a certificate held, each configured relay is asked through the
 * transport's own `addRelay`:
 *
 * 1. as `'discovered'` — the path the first RESERVE took, so its addresses become this node's
 *    listen addresses. It joins a RESERVE still queued for the peer, returns a reservation
 *    already held, or sends a new one. If the attempt it joined fails, it is asked once more;
 * 2. as `'configured'` when the transport answers that it has all the relays it wants —
 *    another relay took the one slot after the refusal. A configured reservation needs no
 *    slot, so the relay this node was told to use holds it again.
 *
 * **At most three asks per relay per start, each bounded, and never without a certificate.**
 * The relay's gate decides every RESERVE exactly as before: this changes when a node is asked,
 * never who is admitted.
 *
 * Each ask is bounded by {@link REASK_BOUND_MS} because a queued `addRelay` can never settle:
 * when a reservation fills the last slot the store calls `reserveQueue.clear()`, and
 * `@libp2p/utils`' `clear()` splices waiting jobs out without settling them (read
 * 2026-11-23, `dist/src/queue/index.js`). Measured: a re-ask queued behind the provider's
 * reservation did not settle in 90 s.
 *
 * ## A dropped ask is not a refusal (47-GAPS B21, Phase 47.2, 2026-11-26)
 *
 * The paragraph above made the bound the only way a cleared ask ended, and `reask` then read
 * that bound as final: it fell back to `'configured'` only on `HadEnoughRelaysError`. Seen
 * 2026-11-26 in one red run of `enrolment-residual.node.test.ts` with libp2p's relay logs on
 * (47.2-06): the door refused RESERVE 1, the second `'discovered'` ask queued a new door job
 * behind the provider's, the provider's reservation filled the slot, `have discovered enough
 * relays` cleared the queue, and the second ask ended on the 10 s bound as `refused`. No
 * RESERVE reached the door again.
 *
 * The store dispatches `relay:found-enough-relays` right after that `clear()`
 * (`#checkReservationCount`, `dist/src/transport/reservation-store.js`). Each ask now listens
 * for it. If it fires while the ask is pending and this node holds no reservation on that
 * relay, the ask was dropped without a door answer: it settles at once as
 * {@link DROPPED} and goes to `'configured'`, as `HadEnoughRelaysError` does. When this node's
 * own job filled the slot, `reservations.set` ran before the event, so `hasReservation` is true
 * and the event is ignored. A second ask that ends on the bound also never got a door answer,
 * so it goes to `'configured'` too. A door's own answer (`PERMISSION_DENIED`) on the second ask
 * is still final for the connection, the 47-GAPS B24 rule.
 *
 * **A stated limit:** the event says that the queue was cleared, not which job it cleared. With
 * the default reservation concurrency of 1, the job running at `clear()` is the one that filled
 * the slot, so a pending door job was a waiting one. With a higher concurrency, a door job
 * running beside it would be read as dropped, and the `'configured'` ask could reach the door
 * before that job's answer. Neither tier sets the concurrency.
 *
 * ## A refusal after the door read the certificate is final (47.2-GAPS G13, 2026-11-26)
 *
 * The B21 repair made a dropped second ask go to `'configured'`. A node whose first ask the door
 * refused *on its certificate* (an issuer the door does not pin) then sent a third RESERVE and was
 * refused again. Measured 2026-11-26 with a temporary trace on `admission-agents.node.test.ts`'s
 * wrong-issuer arm: ask 1 `discovered` `PERMISSION_DENIED` (+738 ms), ask 2 `discovered`
 * dropped (+10 ms, the other provider filled the slot), ask 3 `configured` `PERMISSION_DENIED`.
 * From the asks alone that is the B21 order (refused, dropped, configured), so the discriminator
 * comes from outside: {@link RelayReask.reask}'s `answered` says whether this node's endpoint took
 * a `records` request from that relay. If it did when the first ask is refused, the door could
 * read the certificate, the refusal is final, and no second ask is sent.
 *
 * **A stated limit, closed for a door built from this tree:** taking a request is not the door
 * receiving the answer in its budget. 47.2-11 narrowed it on this side (a relay that asked twice
 * was not read as answered); that was backed out in 47.2-12, because the door now says so itself.
 *
 * ## The door says "undecided" (47.2-GAPS G13 (1'), owner ruling 2026-11-27)
 *
 * The owner's ruling, answered to the orchestrator on 2026-11-27, *"Door says 'undecided'"*: a
 * gated relay whose admission budget ran out before it decided answers
 * {@link RELAY_UNDECIDED_STATUS} (`RESOURCE_LIMIT_EXCEEDED`), not `PERMISSION_DENIED`, and this
 * class asks again on it. A door that decided (an unpinned issuer, no certificate) still answers
 * `PERMISSION_DENIED`, so those two peers stay indistinguishable. The answer says only that the
 * door did not hear this node in time. An undecided first ask goes to the second ask whatever
 * `answered` says; an undecided second ask goes to `'configured'`, as a bound does. The cap of
 * three asks is unchanged, and an undecided `'configured'` ask ends `refused`.
 *
 * So `answered` now decides only a `PERMISSION_DENIED` that a door sent without asking for
 * `records` (a door built before this ruling, which answers out-of-budget with
 * `PERMISSION_DENIED`, or a gate that refuses without asking): a relay that asked at least once is
 * read as answered ({@link RecordsAsks}). **A stated limit:** against a door built before this
 * ruling, a member that took the door's asks and answered them late still reads the
 * out-of-budget `PERMISSION_DENIED` as final.
 *
 * ## Stopping (47-GAPS B30)
 *
 * The re-ask is not awaited by a node's start, so it can still be running when the node
 * stops. With two relays the transport sends one RESERVE at a time, the second relay's ask
 * waits in its queue, and the transport's own `stop()` clears that queue without settling it:
 * the ask could then end only on its {@link REASK_BOUND_MS} timer, and further asks followed.
 * Measured 2026-11-24 before this repair: a process exited 9.9 s after its last `stop()`
 * instead of 1.0 s, and `enrol-through-a-closed-door.node.test.ts` read a re-ask timer still
 * live 500 ms after `FabricNode.stop()` resolved. {@link RelayReask.stop} settles every
 * pending ask at once, clears its timer, and asks nothing more. Both tiers call it first in
 * their `stop()`. The timer is also unref'd where the host has `unref`, as a backstop only.
 *
 * ## Why the transport is held, not reached into
 *
 * `@libp2p/circuit-relay-v2` exports only the factory, so {@link RelayReask.wrap} wraps it and
 * keeps the instance libp2p builds. The members read, `reservationStore.addRelay` and
 * `hasReservation`, and the store's `addEventListener` for `relay:found-enough-relays`
 * (2026-11-26), are public on the installed declaration (`dist/src/transport/index.d.ts`,
 * `reservation-store.d.ts`). A release that drops them makes {@link RelayReask.ready} false,
 * and `relay-reask.node.test.ts` fails on that.
 */
export interface ReservationAsker {
  addRelay: (peerId: PeerId, type: 'discovered' | 'configured') => Promise<unknown>
  hasReservation: (peerId: PeerId) => boolean
  /**
   * Call `listener` each time the store has cleared its reservation queue because it holds all
   * the discovered relays it wants (`relay:found-enough-relays`). Returns the unsubscribe.
   */
  onFoundEnough: (listener: () => void) => () => void
}

/**
 * How long one `addRelay` is given. Two of libp2p's 5 s reservation-completion ceilings
 * (`DEFAULT_RESERVATION_COMPLETION_TIMEOUT`): one for an attempt already in flight, one for
 * the RESERVE this ask sends.
 */
const REASK_BOUND_MS = 10_000

/** What one relay's re-ask came to — the reading a test or a log line needs. */
export type ReaskOutcome =
  | { readonly relay: string; readonly kind: 'held' }
  | { readonly relay: string; readonly kind: 'held-on-second-ask' }
  | { readonly relay: string; readonly kind: 'held-as-configured' }
  | { readonly relay: string; readonly kind: 'refused'; readonly reason: string }
  | { readonly relay: string; readonly kind: 'no-transport' }
  | { readonly relay: string; readonly kind: 'stopped' }

type Asked = { readonly ok: true } | { readonly ok: false; readonly name: string; readonly message: string }

/** The transport's answer that it wants no more discovered relays. Not a refusal by a relay. */
const HAD_ENOUGH = 'HadEnoughRelaysError'

/** What an ask settles to when the store cleared its queue with the ask in it. Not a refusal. */
const DROPPED = 'ReaskDroppedError'

/** The status a door refuses this node with by name (libp2p's message carries it). */
const DENIED = 'PERMISSION_DENIED'

/**
 * The hop status a gated relay answers a RESERVE with when its admission budget ran out before it
 * decided (47.2-GAPS G13 (1'), owner ruling 2026-11-27). Not a decision: ask again.
 *
 * Chosen from `@libp2p/circuit-relay-v2`'s own `Status` enum (no new wire code). The installed
 * relay server writes it on no reservation path: `handleReserve` writes `PERMISSION_DENIED` for a
 * gater refusal or a relayed connection, and the server's store answers only `OK` or
 * `RESERVATION_REFUSED`, which is the capacity answer (`at-capacity`), so neither of those could
 * carry it without recreating the NET-05 ambiguity between "how many" and "who". The client reads
 * any status but `OK` as `reservation failed with status <name>` and treats none specially.
 */
export const RELAY_UNDECIDED_STATUS = 'RESOURCE_LIMIT_EXCEEDED'

/** What an ask settles to when {@link REASK_BOUND_MS} ran out. No door answer either. */
const BOUND = 'ReaskBoundError'

function askerOf(transport: unknown): ReservationAsker | null {
  if (transport === null || typeof transport !== 'object') return null
  const store = (transport as { reservationStore?: unknown }).reservationStore
  if (store === null || typeof store !== 'object') return null
  const { addRelay, hasReservation, addEventListener, removeEventListener } = store as {
    addRelay?: unknown
    hasReservation?: unknown
    addEventListener?: unknown
    removeEventListener?: unknown
  }
  if (typeof addRelay !== 'function' || typeof hasReservation !== 'function') return null
  if (typeof addEventListener !== 'function' || typeof removeEventListener !== 'function') return null
  return {
    addRelay: async (peerId, type) => addRelay.call(store, peerId, type) as Promise<unknown>,
    hasReservation: (peerId) => hasReservation.call(store, peerId) === true,
    onFoundEnough: (listener) => {
      addEventListener.call(store, 'relay:found-enough-relays', listener)
      return () => {
        removeEventListener.call(store, 'relay:found-enough-relays', listener)
      }
    },
  }
}

/** What an ask settles to when {@link RelayReask.stop} ran first. Not a refusal by a relay. */
const STOPPED = 'ReaskStoppedError'

async function ask(
  asker: ReservationAsker,
  peerId: PeerId,
  type: 'discovered' | 'configured',
  boundMs: number,
  stop: AbortSignal,
): Promise<Asked> {
  const stopped: Asked = { ok: false, name: STOPPED, message: 'the re-ask was stopped' }
  if (stop.aborted) return stopped
  let timer: ReturnType<typeof setTimeout> | undefined
  let onStop: (() => void) | undefined
  let unsubscribe: (() => void) | undefined
  const bound = new Promise<Asked>((resolve) => {
    timer = setTimeout(() => {
      resolve({ ok: false, name: BOUND, message: `no answer within ${boundMs}ms` })
    }, boundMs)
    // 47-GAPS B21: the store cleared its queue. If this node holds no reservation on the relay,
    // the ask was dropped unsettled and will get no door answer.
    unsubscribe = asker.onFoundEnough(() => {
      if (!asker.hasReservation(peerId)) {
        resolve({ ok: false, name: DROPPED, message: 'the reservation queue was cleared with the ask in it' })
      }
    })
    // A backstop only, where the host has it: `stop` below is what releases the timer.
    if (typeof timer === 'object' && typeof (timer as { unref?: unknown }).unref === 'function') {
      ;(timer as { unref: () => void }).unref()
    }
    onStop = () => {
      resolve(stopped)
    }
    stop.addEventListener('abort', onStop, { once: true })
  })
  try {
    return await Promise.race([
      asker.addRelay(peerId, type).then(
        (): Asked => ({ ok: true }),
        (error: unknown): Asked =>
          error instanceof Error
            ? { ok: false, name: error.name, message: error.message }
            : { ok: false, name: '', message: String(error) },
      ),
      bound,
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    if (onStop !== undefined) stop.removeEventListener('abort', onStop)
    if (unsubscribe !== undefined) unsubscribe()
  }
}

/**
 * The relays that asked this node for `records` since it began serving: what a tier passes to
 * {@link RelayReask.reask} as `answered` (47.2-GAPS G13).
 *
 * A tier calls {@link took} for each `records` request its served handler takes.
 *
 * **At least once, again (47.2-12).** 47.2-11 counted a relay only while it had asked exactly
 * once, because a door that refused for want of an answer said `PERMISSION_DENIED` too. A door
 * built from this tree says {@link RELAY_UNDECIDED_STATUS} then, so its `PERMISSION_DENIED` is a
 * decision however many asks it took. Counted exactly once, a door that asked twice and then
 * decided on the certificate was asked again and refused a second time: the wrong-issuer outsider
 * of `admission-agents.node.test.ts:1062` would print two refusal lines against the stranger's
 * one. See the module docblock for the limit against a door built before the ruling.
 */
export class RecordsAsks {
  readonly #asked = new Set<string>()

  /** Note a `records` request this node's served handler took from `relay`. */
  took(relay: string): void {
    this.#asked.add(relay)
  }

  /** Whether `relay` asked at least once. */
  has(relay: string): boolean {
    return this.#asked.has(relay)
  }

  /** How many relays asked. */
  get size(): number {
    return this.#asked.size
  }
}

export class RelayReask {
  #asker: ReservationAsker | null = null
  readonly #boundMs: number
  readonly #stop = new AbortController()

  constructor(options: { readonly boundMs?: number } = {}) {
    this.#boundMs = options.boundMs ?? REASK_BOUND_MS
  }

  /** Wrap `circuitRelayTransport()`'s factory so the instance libp2p builds is held here. */
  wrap<C, T>(factory: (components: C) => T): (components: C) => T {
    return (components: C): T => {
      const transport = factory(components)
      this.#asker = askerOf(transport)
      return transport
    }
  }

  /** Whether the wrapped transport was built and exposes the two members read. */
  get ready(): boolean {
    return this.#asker !== null
  }

  /**
   * Ask each configured relay for a reservation, as the module docblock describes.
   *
   * Never rejects. Call it after `serveAgent` and only on a node that holds a certificate.
   *
   * `answered(relay)` says whether this node's served endpoint took a `records` request from
   * that relay ({@link RecordsAsks}, 47.2-GAPS G13). It is read once, when the
   * first ask ends with the door's own refusal. If it is true, the door could read this node's certificate before it refused, so
   * the refusal is final and nothing more is sent: the B24 rule, one ask earlier. If it is
   * false, the refusal was decided without an answer (the B25/B26 window) and the asks go on
   * as before. Leaving it out is the reading of a node that cannot tell, which is the
   * behaviour before G13.
   */
  async reask(
    relays: readonly PeerId[],
    answered: (relay: PeerId) => boolean = () => false,
  ): Promise<readonly ReaskOutcome[]> {
    const asker = this.#asker
    const boundMs = this.#boundMs
    const stop = this.#stop.signal
    return Promise.all(
      relays.map(async (peerId): Promise<ReaskOutcome> => {
        const relay = peerId.toString()
        if (asker === null) return { relay, kind: 'no-transport' }
        if (stop.aborted) return { relay, kind: 'stopped' }
        if (asker.hasReservation(peerId)) return { relay, kind: 'held' }
        const configured = async (): Promise<ReaskOutcome> => {
          const third = await ask(asker, peerId, 'configured', boundMs, stop)
          if (third.ok) return { relay, kind: 'held-as-configured' }
          if (third.name === STOPPED) return { relay, kind: 'stopped' }
          return { relay, kind: 'refused', reason: third.message }
        }
        const first = await ask(asker, peerId, 'discovered', boundMs, stop)
        if (first.ok) return { relay, kind: 'held' }
        if (first.name === STOPPED) return { relay, kind: 'stopped' }
        if (first.name === HAD_ENOUGH) return configured()
        if (first.name === DROPPED) return configured()
        // 47.2-GAPS G13: a door that read this node's certificate and refused it refused by name.
        // An undecided answer (RELAY_UNDECIDED_STATUS) is not a refusal and goes on to the second ask.
        if (first.message.includes(DENIED) && answered(peerId)) return { relay, kind: 'refused', reason: first.message }
        const second = await ask(asker, peerId, 'discovered', boundMs, stop)
        if (second.ok) return { relay, kind: 'held-on-second-ask' }
        if (second.name === STOPPED) return { relay, kind: 'stopped' }
        if (second.name === HAD_ENOUGH) return configured()
        if (second.name === DROPPED) return configured()
        if (second.name === BOUND) return configured()
        if (second.message.includes(RELAY_UNDECIDED_STATUS)) return configured()
        return { relay, kind: 'refused', reason: second.message }
      }),
    )
  }

  /**
   * Settle every ask still pending, clear its timer, and ask nothing more — 47-GAPS B30.
   *
   * Idempotent. A `reask` begun after this returns `'stopped'` for every relay without asking.
   * A node calls it first in its `stop()`, before the transport clears its own queue.
   */
  stop(): void {
    this.#stop.abort()
  }
}
