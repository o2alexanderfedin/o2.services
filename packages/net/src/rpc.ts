/**
 * Request/response correlation over the one-way `Transport` port.
 *
 * `Transport` is deliberately a datagram shape — `send(to, bytes)` plus an
 * `onMessage` callback — because that is the smallest thing every candidate
 * transport can implement. Request/response is built on top rather than baked in,
 * which keeps the port implementable by an in-process routing table, a libp2p
 * stream, and (in a later phase) a relayed WebRTC channel without any of them
 * needing to know what a "reply" is.
 *
 * Correlation is by a locally-issued id **within a destination**. A reply's identity
 * is (who answered, which request), never the request number alone: a frame is matched
 * only against the entry created for the peer it was requested from, so the id
 * namespace is per-destination and a peer that was never asked cannot answer. Two
 * endpoints can both issue id 1 concurrently without conflict for the same reason.
 *
 * Pure module — no platform imports beyond timers, which exist identically in
 * Node, a browser, and a Worker.
 */

import { NotEncodableError, SendRefused, decodeCanonical, encodeCanonical } from '@o2/core'
import type { CanonicalValue, SendRefusalReason, Transport } from '@o2/core'

/** Default time a request waits before giving up. */
export const DEFAULT_RPC_TIMEOUT_MS = 30_000

/**
 * 47-GAPS B10 - how long {@link RpcEndpoint.drain} waits for handlers still running before it
 * answers each of them with its refusal instead. Well under {@link DEFAULT_RPC_TIMEOUT_MS}, so a
 * peer whose request was in flight at a release learns by name rather than by its own timeout.
 */
const DEFAULT_DRAIN_WITHIN_MS = 5_000

export type RpcError =
  | { readonly kind: 'timeout'; readonly to: string; readonly afterMs: number }
  | { readonly kind: 'send-failed'; readonly to: string; readonly detail: string }
  /**
   * NET-09 — **this node** declined to send, by its own decision.
   *
   * Distinct from `send-failed`, which means the send was attempted and failed.
   * `by` is the refusing node's own peer id, so a reader learns whose bound it
   * was without inferring it from the destination.
   */
  | {
      readonly kind: 'send-refused'
      readonly to: string
      readonly by: string
      /**
       * Which bound refused, carried through as the literal the `Transport` chose.
       *
       * NET-13's reason for existing. `detail` below is the refusal's English, and a
       * caller that had only English could do nothing with it but match substrings —
       * so a job deciding whether a pair is worth re-offering compares this field to
       * `'control-only-path'` and gets an answer it can act on.
       */
      readonly reason: SendRefusalReason
      readonly detail: string
    }
  | { readonly kind: 'closed' }
  | { readonly kind: 'undecodable'; readonly from: string; readonly detail: string }

/** Thrown by `request`. Carries a typed detail so callers can branch without string matching. */
export class RpcFailure extends Error {
  readonly detail: RpcError
  constructor(detail: RpcError) {
    super(describe(detail))
    this.name = 'RpcFailure'
    this.detail = detail
  }
}

function describe(e: RpcError): string {
  switch (e.kind) {
    case 'timeout':
      return `rpc to ${e.to} timed out after ${e.afterMs}ms`
    case 'send-failed':
      return `rpc send to ${e.to} failed: ${e.detail}`
    case 'send-refused':
      return `rpc send to ${e.to} refused by ${e.by} (${e.reason}): ${e.detail}`
    case 'closed':
      return 'rpc endpoint closed'
    case 'undecodable':
      return `undecodable rpc frame from ${e.from}: ${e.detail}`
  }
}

/**
 * A reply body plus work that must not happen until the frame has settled.
 *
 * The one caller that needs this is `serveAgent`'s exec branch, which holds a
 * sovereign task's registration on the node's egress tap. That registration exists
 * to be scanned against the reply frame, so releasing it anywhere inside the handler
 * — where the guard and the label are both already in scope — would release it a
 * full frame too early and the reply would go out unscanned. `serveAgent` is the
 * only layer that knows *what* to release; this one is the only layer that knows
 * *when*. Hence the split.
 *
 * **The discriminator is safe by construction.** `CanonicalValue` is the
 * canonically-encodable set — records, arrays, strings, numbers, booleans, null,
 * `Uint8Array`, `CID` — and none of those can be a function. So
 * `typeof value.afterSent === 'function'` cannot collide with a legitimate reply
 * body, whatever a handler returns.
 *
 * **`afterSent` must not throw.** It runs inside the transport's delivery path, and
 * this module deliberately does not wrap it in a swallow: a swallow here would hide
 * a real fault in a callback that is supposed to be a `Map` delete behind a check.
 */
export interface RpcReply {
  readonly body: CanonicalValue
  /**
   * Invoked at most once, after the response frame has settled — sent, refused, or
   * abandoned because the endpoint closed. See {@link RpcReply}.
   */
  readonly afterSent: () => void
}

/**
 * Serves an inbound request body and produces the reply body.
 *
 * Returning a plain `CanonicalValue` is the ordinary case and needs nothing extra.
 * Returning an {@link RpcReply} additionally schedules a callback for after the
 * frame has left.
 */
export interface RpcHandler {
  (from: string, body: CanonicalValue): Promise<CanonicalValue | RpcReply>
}

/** Split a handler's result into the body to send and the callback to run after. */
function unwrapReply(value: CanonicalValue | RpcReply): {
  readonly body: CanonicalValue
  readonly afterSent: (() => void) | null
} {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return { body: value as CanonicalValue, afterSent: null }
  }
  const candidate = value as { readonly afterSent?: unknown; readonly body?: unknown }
  if (typeof candidate.afterSent !== 'function') {
    return { body: value as CanonicalValue, afterSent: null }
  }
  return { body: (value as RpcReply).body, afterSent: (value as RpcReply).afterSent }
}

/**
 * 47-GAPS B10 - one inbound request this endpoint took and has not answered yet: from the
 * handler call until its reply frame settles. {@link RpcEndpoint.drain} waits on these.
 */
interface Answering {
  readonly from: string
  readonly id: number
  /** The reply frame is being encoded or sent, so the drain must wait and not answer it. */
  sending: boolean
  /** The drain answered it by name at its bound, so the handler's late result is not sent. */
  preempted: boolean
  readonly done: Promise<void>
  readonly finish: () => void
}

/** The handler a draining endpoint answers new requests with: a refusal, by name. */
function refuseWith(refusal: string): RpcHandler {
  return async () => {
    throw new Error(refusal)
  }
}

interface Pending {
  readonly resolve: (body: CanonicalValue) => void
  readonly reject: (error: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

export interface RpcEndpointOptions {
  readonly timeoutMs?: number
}

/**
 * One node's RPC endpoint. Construct over a `Transport`, optionally `serve` a
 * handler, and `close` when done.
 */
export class RpcEndpoint {
  readonly #transport: Transport
  readonly #pending = new Map<string, Pending>()
  readonly #timeoutMs: number
  readonly #unsubscribe: () => void
  readonly #answering = new Set<Answering>()
  #handler: RpcHandler | null = null
  readonly #requestListeners = new Set<(from: string, body: CanonicalValue) => void>()
  /** The refusal new requests get once {@link drain} began; `null` before. */
  #draining: string | null = null
  #nextId = 1
  #closed = false

  constructor(transport: Transport, options: RpcEndpointOptions = {}) {
    this.#transport = transport
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS
    this.#unsubscribe = transport.onMessage((from, message) => {
      void this.#receive(from, message)
    })
  }

  get localId(): string {
    return this.#transport.localId
  }

  /** Install the handler for inbound requests. Replaces any previous handler. */
  serve(handler: RpcHandler): void {
    this.#handler = handler
  }

  /**
   * Call `listener` with each inbound request the served handler takes, just before it runs.
   * A request that arrives with no handler installed, or while draining, is not reported.
   * Returns the unsubscribe. `listener` must not throw (47.2-GAPS G13: a node reads from this
   * which relays asked it for `records` once it could answer).
   */
  onRequest(listener: (from: string, body: CanonicalValue) => void): () => void {
    this.#requestListeners.add(listener)
    return () => {
      this.#requestListeners.delete(listener)
    }
  }

  /**
   * What a pending request is filed under.
   *
   * NUL separator, matching `StartOutcomeLedger`'s composite key in `@o2/core`: peer
   * ids are base58 or base32, so neither half can contain one and the key is
   * unambiguous.
   */
  #pendingKey(peer: string, id: number): string {
    return `${peer}\u0000${id}`
  }

  /** Send a request and await its reply. */
  async request(to: string, body: CanonicalValue): Promise<CanonicalValue> {
    if (this.#closed) throw new RpcFailure({ kind: 'closed' })
    const id = this.#nextId++
    const key = this.#pendingKey(to, id)
    const frame = this.#encode({ k: 'req', id, body })

    return new Promise<CanonicalValue>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(key)
        reject(new RpcFailure({ kind: 'timeout', to, afterMs: this.#timeoutMs }))
      }, this.#timeoutMs)
      this.#pending.set(key, { resolve, reject, timer })

      // Register the pending entry *before* sending, so a synchronous in-process
      // transport that delivers the reply during `send` still finds it.
      this.#transport.send(to, frame).catch((cause: unknown) => {
        const entry = this.#pending.get(key)
        if (entry === undefined) return
        this.#pending.delete(key)
        clearTimeout(entry.timer)
        const detail = cause instanceof Error ? cause.message : String(cause)
        // The discrimination is on the **thrown type**, deliberately, and not on
        // `send-failed`. This `.catch` is bare — it sees every rejection of
        // `Transport.send` — and `Libp2pTransport.send` awaits `dialProtocol`,
        // which rejects when the peer is unreachable, refuses the protocol, or the
        // dial times out. So a genuinely dead *receiver* arrives here by exactly
        // the same route as this node's own gate refusal. Branching `'sender'` on
        // `send-failed` would file that peer's death under this node's fault — the
        // misattribution NET-09's criterion 5 exists to remove, pointed the other
        // way. Only a `SendRefused` means "this node decided not to send".
        reject(
          new RpcFailure(
            cause instanceof SendRefused
              ? { kind: 'send-refused', to, by: cause.by, reason: cause.reason, detail }
              : { kind: 'send-failed', to, detail },
          ),
        )
      })
    })
  }

  /**
   * 47-GAPS B10 - answer every inbound request this endpoint has taken, then resolve.
   *
   * From this call on, a new inbound request is answered at once with `{ error: refusal }`
   * instead of reaching the handler. A request whose handler is still running gets the
   * handler's reply. One still running after `withinMs` (default 5000 ms) is answered with
   * `{ error: refusal }` in its place, and its late result is not sent. A reply already being
   * sent at the bound is waited for; twice the transport's own send timeout bounds it, because
   * a failed reply send is sent once more (47.2-GAPS G10).
   *
   * Resolves with the number of requests the bound answered. It does not close the endpoint:
   * the caller closes it after this resolves, because {@link close} drops a reply that has
   * not left yet, and 47-14 measured what that costs a remote peer (its whole 30 s timeout).
   */
  async drain(options: { readonly refusal: string; readonly withinMs?: number | undefined }): Promise<number> {
    if (this.#closed) return 0
    this.#draining = options.refusal
    const deadline = Date.now() + (options.withinMs ?? DEFAULT_DRAIN_WITHIN_MS)
    // A loop, not one wait: a request that arrives during the wait is answered too.
    while (this.#answering.size > 0) {
      const left = deadline - Date.now()
      if (left <= 0) break
      let timer: ReturnType<typeof setTimeout> | undefined
      const atBound = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, left)
      })
      await Promise.race([Promise.all([...this.#answering].map((answering) => answering.done)), atBound])
      clearTimeout(timer)
    }
    const late = [...this.#answering].filter((answering) => !answering.sending)
    for (const answering of late) {
      answering.preempted = true
      this.#answering.delete(answering)
      answering.finish()
    }
    await Promise.all([
      ...late.map((answering) => this.#sendQuietly(answering.from, this.#encodeReply(answering.id, { error: options.refusal }))),
      ...[...this.#answering].map((answering) => answering.done),
    ])
    return late.length
  }

  /** Send one reply frame, and once more as {@link #sendAgain} rules, and never throw. */
  async #sendQuietly(to: string, frame: Uint8Array<ArrayBuffer>): Promise<void> {
    if (this.#closed) return
    try {
      await this.#transport.send(to, frame)
    } catch (cause) {
      try {
        await this.#sendAgain(to, frame, cause)
      } catch {
        // As in `#receive`: throwing here would surface in the transport's delivery path.
      }
    }
  }

  /**
   * 47.2-GAPS G10 - after a reply frame's first send failed with `cause`, send it once more,
   * unless the failure was this node's own refusal.
   *
   * The requester cannot learn that a reply was lost: `Transport` is a datagram port, so the
   * reply travels on a stream this node opens, and the requester holds only a pending entry
   * and a timer. Measured in lane 6 at `c54d99de`: 16 `commit` replies failed with
   * `StreamResetError` when their connection was aborted mid-send, and each requester waited
   * out its 30 s timeout. A second send dials again, and a fresh connection carries it. A
   * duplicate is harmless, because the requester drops a `res` with no pending entry in
   * silence (the `late or duplicate reply` line in `#receive`).
   *
   * A refusal by this node is final: a `SendRefused` is a bound and an `EgressRefusal` is the
   * egress tap, and a second attempt would only be refused, or counted, again. The name is
   * read rather than the class, because `egress.ts` wraps this endpoint's transport and this
   * module does not import it.
   *
   * Two sends at most, so a requester that is gone costs one more send, bounded by the
   * transport's own send timeout.
   *
   * **Only the second send is here; each caller makes the first one itself.** The first
   * version wrapped both sends in one async method, which put one more promise hop between a
   * successful send and `afterSent` in `#receive`. On a transport that delivers inside `send`
   * the requester then read its reply before this node released the sovereign hold the reply
   * was scanned against: `sovereign-egress.test.ts` was red 3 of 6, deterministically, at
   * `a766aa88` (47.2-GAPS G12). A successful first send now settles exactly as it did before
   * G10.
   */
  async #sendAgain(to: string, frame: Uint8Array<ArrayBuffer>, cause: unknown): Promise<void> {
    if (cause instanceof SendRefused) throw cause
    if (cause instanceof Error && cause.name === 'EgressRefusal') throw cause
    if (this.#closed) throw cause
    await this.#transport.send(to, frame)
  }

  /** Reject every in-flight request and stop listening. */
  close(): void {
    if (this.#closed) return
    this.#closed = true
    this.#unsubscribe()
    for (const [, entry] of this.#pending) {
      clearTimeout(entry.timer)
      entry.reject(new RpcFailure({ kind: 'closed' }))
    }
    this.#pending.clear()
  }

  #encode(frame: { k: 'req' | 'res'; id: number; body: CanonicalValue }): Uint8Array<ArrayBuffer> {
    const encoded = encodeCanonical(frame)
    if (!encoded.ok) {
      // A control frame that cannot be encoded is a programming error in this
      // package, not a peer's fault — fail loudly rather than send a partial frame.
      throw new NotEncodableError('rpc frame', encoded.error)
    }
    return encoded.bytes
  }

  async #receive(from: string, message: Uint8Array<ArrayBuffer>): Promise<void> {
    let frame: CanonicalValue
    try {
      frame = decodeCanonical(message)
    } catch {
      // A peer that sends garbage is ignored, not allowed to throw inside the
      // transport's delivery loop.
      return
    }
    if (frame === null || typeof frame !== 'object' || Array.isArray(frame)) return
    const record = frame as { readonly [k: string]: CanonicalValue }
    const id = record['id']
    const kind = record['k']
    if (typeof id !== 'number' || !Number.isInteger(id)) return
    const body = record['body']
    if (body === undefined) return

    if (kind === 'res') {
      const key = this.#pendingKey(from, id)
      const entry = this.#pending.get(key)
      // A reply from a peer this id was never requested from misses here, and falls
      // into the same line as a late or duplicate one — no new branch, and the real
      // destination's answer is still expected.
      //
      // **This line is the only production path on which a reply that arrives after its
      // request gave up can be received at all**, and since 2026-08-04 a spec depends on
      // the drop being silent. `packages/node/src/late-combine.node.test.ts` produces a
      // genuinely late one: a `bin/agent.ts` process is SIGSTOPped, its request times out
      // and deletes the entry above, the process is resumed while the transport's send
      // budget is still open, and its answer lands here with nothing left to correlate
      // against. `executeReduce` has long since walked past it.
      //
      // What that spec reads, and why the disposition is load-bearing rather than tidy:
      // `#receive` is subscribed as `void this.#receive(...)`, so anything this branch
      // throws has no caller left to catch it — the request it belonged to was rejected
      // by the timeout — and becomes an unhandled rejection in the requestor's process.
      // Replacing this `return` with a `throw` was planted and watched turning that spec
      // red, in both its cases. Keep it a bare return, and keep it silent.
      if (entry === undefined) return // late or duplicate reply
      this.#pending.delete(key)
      clearTimeout(entry.timer)
      entry.resolve(body)
      return
    }

    if (kind !== 'req') return
    // 47-GAPS B10: once a drain began, a new request is refused by name, never dropped.
    const handler = this.#draining === null ? this.#handler : refuseWith(this.#draining)
    if (handler === null) return
    if (this.#draining === null) for (const listener of this.#requestListeners) listener(from, body)

    let finish = (): void => {}
    const done = new Promise<void>((resolve) => {
      finish = resolve
    })
    const answering: Answering = { from, id, sending: false, preempted: false, done, finish }
    this.#answering.add(answering)
    let result: CanonicalValue | RpcReply
    try {
      result = await handler(from, body)
    } catch (cause) {
      result = { error: cause instanceof Error ? cause.message : String(cause) }
    }
    const { body: reply, afterSent } = unwrapReply(result)
    // The `finally` exists for four exits, and all four are exits the frame has
    // settled on: the send succeeded, the send was refused by this node's own
    // egress tap, the endpoint closed between the handler returning and the frame
    // going out, and the reply could not be encoded so a named refusal went in its
    // place. The `#closed` check therefore lives *inside* the `try` rather than as a
    // bare return above it — a registration that leaked whenever an endpoint closed
    // mid-reply would be the same unbounded growth with a rarer trigger.
    //
    // This module deliberately does not know what `afterSent` does. The layer that
    // knows the label is `serveAgent`; the layer that knows the frame has settled
    // is this one. Neither can do the other's half.
    //
    // **The send `catch` is nested, and that nesting is the fix for a real defect.**
    // `#encode` throws by design — its own comment says a frame that cannot be
    // encoded is a programming error in this package and must fail loudly rather than
    // go out partial. It used to sit inside a `catch` written for a *send* failure,
    // two lines from where that comment promised the opposite, and was swallowed
    // there. The requester then waited out the whole budget — 60 s in the demo tier —
    // and got `kind: 'timeout'`, so a reply this node could not encode was filed as
    // network latency; and this module is pure and has no logger, so nothing anywhere
    // recorded it. The `catch` now sees `transport.send` and nothing else.
    try {
      if (this.#closed) return
      // B10: the drain already answered this request by name at its bound.
      if (answering.preempted) return
      answering.sending = true
      const frame = this.#encodeReply(id, reply)
      try {
        // The first send directly, not through a helper: see `#sendAgain` (G12).
        await this.#transport.send(from, frame)
      } catch (cause) {
        try {
          await this.#sendAgain(from, frame, cause)
        } catch {
          // Sent twice and failed twice, or refused by this node (G10): the requester will
          // time out. Nothing useful to do here — and throwing
          // would surface inside the transport's delivery path. These `catch`es cover
          // `transport.send` alone: `Transport.send` is declared to return a promise
          // but nothing forbids a synchronous throw, so it stays a `try`/`catch` rather
          // than a `.catch()`, which would see only the rejection.
        }
      }
    } finally {
      this.#answering.delete(answering)
      answering.finish()
      afterSent?.()
    }
  }

  /**
   * The response frame, or a named refusal when the reply will not encode.
   *
   * A handler's reply is not a control frame this package authored, so an
   * unencodable one is not treated as unrecoverable: the body is replaced with the
   * same `{error}` shape a throwing handler already produces, and the requester
   * learns *by name, immediately* that its answer could not be encoded — instead of
   * waiting out the full timeout and being told the network was slow.
   *
   * Only a failure to encode **that** is beyond help. It is a record of one short
   * string, so `encodeCanonical` cannot reject it; if it ever did, the throw is the
   * honest outcome and `afterSent` still runs, because the caller's `finally` wraps
   * this call.
   *
   * **How far "by name" reaches, stated rather than assumed.** `request` resolves
   * with this body, so a caller reading the reply directly sees the account in full.
   * A caller that runs it through `parseResponse` does not: `{error}` carries no
   * `kind`, so it takes that function's `default` arm and arrives as `null`, the same
   * as any other unrecognised frame. That is pre-existing and deliberate — it is
   * where a throwing handler's reply has always landed, five lines above — and this
   * module cannot improve on it without learning `AgentResponse`'s vocabulary, which
   * is `protocol.ts`'s to own and not a transport's. What is fixed here is the part
   * that was wrong: the requester is answered, promptly, instead of being told 60 s
   * later that the network was slow.
   */
  #encodeReply(id: number, reply: CanonicalValue): Uint8Array<ArrayBuffer> {
    try {
      return this.#encode({ k: 'res', id, body: reply })
    } catch (cause) {
      if (!(cause instanceof NotEncodableError)) throw cause
      return this.#encode({ k: 'res', id, body: { error: `reply ${cause.message}` } })
    }
  }
}
