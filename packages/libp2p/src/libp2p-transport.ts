/**
 * `Transport` over libp2p — the adapter this phase exists to prove.
 *
 * The kernel is unchanged by its arrival, which is the whole claim: `MemoryNetwork`
 * and this class implement the same three-member interface, and nothing above them
 * knows which one it has.
 *
 * ## One stream per message
 *
 * Each `send` opens a fresh stream, writes the message, and closes its write end.
 * The reader therefore knows a message is complete when the stream's readable end
 * ends — no length prefix, no framing state machine, no partial-message parsing.
 * Streams are cheap on an established connection (yamux multiplexes them), and the
 * alternative — a long-lived stream carrying delimited messages — buys throughput
 * at the cost of the exact framing bug class this design cannot have.
 *
 * Responses travel the same way, on a stream opened in the other direction over
 * the same connection, so `Transport` stays a one-way datagram port and
 * request/response correlation stays in `@o2/net` where it is transport-agnostic.
 *
 * NET-09 adds a per-destination gate over how many of those streams may be open at
 * once. That bounds *concurrency*; it does not reintroduce a framing state machine,
 * so the argument above stands unchanged — each message still gets a whole stream
 * to itself and still ends by closing the write end.
 *
 * ## No deadlock
 *
 * A reader will ask, so: the gate cannot block its own drain. `Transport` is a
 * one-way datagram port — `send` resolves when `stream.close()` completes, never on
 * a reply — and a reply travels on a stream opened in the *other* direction, which
 * passes through the *other* node's gate. The two gates are independent state, so a
 * full gate can delay a send but can never be waiting on something that is itself
 * waiting behind it.
 *
 * ## libp2p v3
 *
 * v3 streams are `EventTarget`s: `.send(bytes)` returns `false` when the buffer is
 * full and `onDrain()` resolves when it is writable again. They are also
 * `AsyncIterable`, which is what the read path uses. Any v1/v2 example using
 * `.source` / `.sink` will not compile against this version.
 */

import { peerIdFromString } from '@libp2p/peer-id'
import type { Connection, Libp2p, Stream } from '@libp2p/interface'
import { SendRefused } from '@o2/core'
import type { Transport } from '@o2/core'
import {
  MAX_CONCURRENT_STREAMS_PER_PEER,
  MAX_INBOUND_MESSAGE_BYTES,
  MAX_INBOUND_MESSAGES_IN_FLIGHT_PER_PEER,
  MAX_QUEUED_SENDS_PER_PEER,
  WIRE_CHUNK_BYTES,
  relayedBudgetPerDirection,
} from './constants.ts'

/**
 * NET-13 — what this node's connections to one peer are good for.
 *
 * Three answers rather than two, because "connected" is the word that caused the
 * defect. `libp2p.getPeers()` counts a peer whose only connection is a relayed
 * circuit, and a relayed circuit is a **control** path: one bidirectional data
 * counter for the whole connection, so a symmetric exchange gets 64 KiB each way and
 * a job's worth of bytes is not merely slow over it, it is cut. Reporting that pair
 * as connected and reporting it as able to carry work are different claims, and this
 * type is what keeps them different.
 */
export type PeerPath =
  /** At least one open, **unlimited** connection exists. Work may be dispatched. */
  | 'carries-work'
  /**
   * Open connections exist and every one of them is limited — the pair fell all the
   * way through to a relay. Small control traffic still crosses it; bulk data does
   * not.
   */
  | 'control-only'
  /** No open connection at all. */
  | 'unconnected'

/**
 * Whether one connection is a control path rather than a data path.
 *
 * **A positive test on `limits` being present**, which is libp2p's own answer and the
 * same predicate the browser tier reads (`browser-node.ts`'s `carries` map). Measured
 * on two unrelated relays — a hosted one on 2026-08-24 (consult §15) and a local
 * `circuitRelayServer()` on 2026-09-02 — `connection.limits` on a relayed connection
 * is `{}`: an object, present, and **empty**. So the presence of the object is a sound
 * reading of the connection's *class* on both, and its contents are a sound reading of
 * nothing; the budget has to come from {@link relayedBudgetPerDirection} instead. A
 * direct connection reports `undefined`, measured in the same run.
 *
 * **Why the remote address is not consulted as a second opinion.** The obvious belt —
 * "does the address contain `/p2p-circuit`" — is wrong on the case that matters most:
 * a pair that successfully upgraded to WebRTC keeps a remote address of the form
 * `<relay>/p2p-circuit/webrtc/p2p/<peer>`, so a substring test files the *successful*
 * upgrade as control-only. Distinguishing the two needs `Circuit.exactMatch`, and
 * `@multiformats/multiaddr-matcher` is not a dependency of this package. A hand-rolled
 * approximation of it here would be the `dial-plan.ts` substring defect a second time.
 */
function isControlPath(connection: Connection): boolean {
  return connection.limits !== undefined
}

/** The fabric's own protocol id, versioned so a later wire change is negotiable. */
export const O2_RPC_PROTOCOL = '/o2/rpc/1.0.0'

/**
 * APP-01 (o2 #60) - why a node would not open an app endpoint on a protocol id.
 *
 * `'reserved-for-the-fabric'`: the id starts with `/o2/`. That prefix is the fabric's, and an
 * app endpoint registered on `/o2/rpc/1.0.0` would replace the handler the node serves exec,
 * block fetch and enrolment on, which is the defect #60 reports. `'already-open'`: this node
 * already holds an app endpoint on that id. Two endpoints over one protocol would each see the
 * other's frames and collide on request ids, so the second is refused rather than shared.
 */
export type AppProtocolRefusal = 'reserved-for-the-fabric' | 'already-open'

/**
 * APP-01 - the refusal `openAppEndpoint` raises, carrying the id it refused.
 *
 * Raised before anything is registered with libp2p, so a refused id leaves the node exactly
 * as it was. Declared here, beside {@link O2_RPC_PROTOCOL}, because the prefix it protects is
 * this file's, and both node factories raise the same class.
 */
export class AppProtocolRefusedError extends Error {
  readonly protocol: string
  readonly reason: AppProtocolRefusal

  constructor(protocol: string, reason: AppProtocolRefusal) {
    super(
      reason === 'reserved-for-the-fabric'
        ? `app protocol ${protocol} refused: ids starting with /o2/ belong to the fabric`
        : `app protocol ${protocol} refused: this node already has an app endpoint on it`,
    )
    this.name = 'AppProtocolRefusedError'
    this.protocol = protocol
    this.reason = reason
  }
}

/** Default time a single message transfer may take before it is abandoned. */
export const DEFAULT_SEND_TIMEOUT_MS = 20_000

type Handler = (from: string, message: Uint8Array<ArrayBuffer>) => void

export interface Libp2pTransportOptions {
  readonly sendTimeoutMs?: number
  /**
   * APP-01 - the protocol id this transport registers, dials and deregisters.
   *
   * Defaults to {@link O2_RPC_PROTOCOL}, so every caller that passes nothing gets the fabric's
   * protocol exactly as before. An app endpoint passes its own id and a shared {@link limits};
   * the refusal of `/o2/` ids is the node factory's, raised before this transport starts.
   */
  readonly protocol?: string
  /**
   * APP-01 - the per-peer state this transport counts against.
   *
   * Defaults to a fresh {@link PeerLimits}. A second transport on the same libp2p node is
   * started with the first one's object (read through {@link Libp2pTransport.limits}), so the
   * two count their streams toward one peer together. Two independent gates of eight would
   * together exceed the muxer's pre-listener ceiling of ten, which aborts the whole connection;
   * see the note at `MAX_CONCURRENT_STREAMS_PER_PEER`.
   */
  readonly limits?: PeerLimits
  /**
   * Concurrent inbound streams permitted per connection.
   *
   * One stream per message means a job's shards and their block fetches are
   * concurrent streams, so the libp2p default of 32 is reachable with a modest
   * shard count. Exceeding it surfaces as reset streams under load — a failure
   * that looks like packet loss and is not.
   */
  readonly maxInboundStreams?: number
  readonly maxOutboundStreams?: number
  /**
   * NET-08 — largest single inbound message this transport will accumulate.
   *
   * Defaults to {@link MAX_INBOUND_MESSAGE_BYTES}. It exists as an option so a
   * test can shrink it to a few KiB and reproduce the abort in milliseconds
   * rather than shipping megabytes through a suite —
   * `packages/node/src/transport-bounds.node.test.ts` does exactly that, and then
   * proves separately that the shipped default is the enforced value and not only
   * the override.
   *
   * Plan 13.1-05 threads it from both node factories. Today neither passes
   * `Libp2pTransportOptions` at all (`fabric-node.ts` and `browser-node.ts` both
   * call `Libp2pTransport.start(libp2p)` bare), so this is the first option that
   * needs threading.
   */
  readonly maxMessageBytes?: number
  /**
   * NET-09 — outbound streams held open toward one peer at a time.
   *
   * Defaults to {@link MAX_CONCURRENT_STREAMS_PER_PEER}. It exists as an option so
   * a test can plant the mutation: setting it to 32 reproduces
   * `MaxEarlyStreamsError` on the *receiving* node's muxer, which is what proves
   * the gate is load-bearing rather than decorative.
   *
   * Plan 13.1-05 deliberately does **not** expose this knob on the node factories.
   * It is a protocol-safety bound sited against libp2p's own `maxEarlyStreams`, not
   * a deployment choice, and exposing it would invite somebody to raise it past 10
   * and reintroduce the cliff.
   */
  readonly maxConcurrentStreamsPerPeer?: number
  /**
   * NET-09 — sends allowed to wait behind the per-peer gate before one is refused.
   *
   * Defaults to {@link MAX_QUEUED_SENDS_PER_PEER}. A test overrides it low to reach
   * the refusal without dispatching hundreds of sends.
   */
  readonly maxQueuedSendsPerPeer?: number
}

/** One waiter parked behind a destination's gate. */
export interface Waiter {
  readonly resolve: () => void
  readonly reject: (error: Error) => void
  /**
   * The transport that parked it. A gate's queue is shared by every transport over one
   * {@link PeerLimits}, and a transport that stops rejects its own waiters and nobody else's.
   */
  readonly owner: object
}

/** Per-destination send state: streams in flight, plus everyone waiting for one. */
export interface Gate {
  active: number
  readonly queue: Waiter[]
}

/**
 * APP-01 - the per-peer state one libp2p node's transports share.
 *
 * Before APP-01 these three maps were fields of `Libp2pTransport`, which was right while a
 * node ran one transport. An app endpoint is a second transport on the same libp2p node and
 * the same connections, and the bounds these maps carry are bounds on a CONNECTION's peer, not
 * on a protocol: the stream gate exists because the remote muxer aborts the whole connection
 * past its early-stream ceiling, and the inbound backlog exists because one peer's unfinished
 * reads are one peer's memory whichever protocol they arrived on. So the state is one object
 * per libp2p node, and every transport on that node is started with it.
 *
 * Only the state moved. The checks that read it stay in `Libp2pTransport`, with the bound
 * values each transport was started with; both transports a node opens are started with the
 * same values, so a shared map is never read against two different ceilings.
 *
 * The maps are exposed for the transports in this file. Nothing outside it should write them.
 */
export class PeerLimits {
  /** Live gates. An entry exists only while a destination has streams or waiters. */
  readonly gates: Map<string, Gate> = new Map()
  /** The instrument. Retained per destination; see `Libp2pTransport.peakStreamsTo`. */
  readonly peakStreams: Map<string, number> = new Map()
  /** Bytes each peer is holding across its unfinished reads. Zero entries are dropped. */
  readonly inboundBacklog: Map<string, number> = new Map()
  /** Transports started over this object and not yet stopped. */
  attached = 0
}

/**
 * The cap's own refusal, distinguishable from every other way a read can fail.
 *
 * Module-private on purpose: nothing outside needs to catch it, and the counter it
 * feeds is the public reading.
 */
class InboundTooLarge extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InboundTooLarge'
  }
}

/**
 * The accumulation budget's own refusal. Same shape, same reason, different question.
 *
 * `InboundTooLarge` says one message was too big. This says one peer is holding too
 * much at once while every message it sent was legal.
 */
class InboundOverBudget extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InboundOverBudget'
  }
}

/**
 * One `readMessage` call's claim on its peer's accumulation budget.
 *
 * Minted per call so the amount to give back is held by the caller that took it —
 * the same reasoning `EgressGuard`'s holds are values rather than a shared count.
 */
interface Budget {
  /** Take `bytes` against the peer's running total, or refuse the whole read. */
  charge(bytes: number): void
  /** Give back everything this call took, whatever exit path it is leaving by. */
  release(): void
}

/**
 * Collect one whole message from a stream that ends when the sender closes write.
 *
 * NET-08: `total` is bounded **during** accumulation. A cap applied after the loop
 * has already paid for the allocation it exists to prevent — the peer chose how
 * many chunks to send and how big the sum would be, and both `chunks` and the
 * `new Uint8Array(total)` below are that choice made concrete. Checking after the
 * fact would report the overrun having already suffered it, which is the whole
 * content of the requirement.
 *
 * `budget` is that same argument counted across every concurrent read from one peer.
 * A peer that never closes write holds its accumulation for as long as it likes, and
 * `max` alone bounds each of those and none of their sum.
 */
async function readMessage(
  stream: Stream,
  max: number,
  from: string,
  budget: Budget,
): Promise<Uint8Array<ArrayBuffer>> {
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for await (const chunk of stream) {
      // v3 yields `Uint8Array | Uint8ArrayList`; the list form is a rope over
      // several buffers and `subarray()` flattens it.
      const flat = chunk instanceof Uint8Array ? chunk : chunk.subarray()
      // Charged before the push, for the reason the docblock gives about `total`:
      // these bytes are retained from the next line onward.
      budget.charge(flat.byteLength)
      chunks.push(flat)
      total += flat.byteLength
      if (total > max) {
        // Named so an operator reads the refusal without a debugger: who sent it,
        // what the declared bound was, and how far the accumulation had got.
        const error = new InboundTooLarge(
          `inbound message from ${from} exceeds ${max} bytes (reached ${total}) — stream aborted`,
        )
        stream.abort(error)
        throw error
      }
    }
    const message = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      message.set(chunk, offset)
      offset += chunk.byteLength
    }
    return message
  } catch (cause) {
    // A peer told to stop is a peer that stops sending. Without this the refused
    // stream's unread bytes pile up in the muxer's own read buffer instead, which
    // moves the retention rather than bounding it.
    if (cause instanceof InboundOverBudget) stream.abort(cause)
    throw cause
  } finally {
    budget.release()
  }
}

export class Libp2pTransport implements Transport {
  readonly localId: string
  readonly #libp2p: Libp2p
  readonly #handlers = new Set<Handler>()
  readonly #sendTimeoutMs: number
  readonly #maxMessageBytes: number
  readonly #maxBacklogBytes: number
  readonly #maxStreamsPerPeer: number
  readonly #maxQueuedSends: number
  /** APP-01 - the protocol id this transport speaks. See `Libp2pTransportOptions.protocol`. */
  readonly #protocol: string
  /**
   * The gates, the peak instrument and the inbound backlog, possibly shared with another
   * transport on the same libp2p node. See {@link PeerLimits}.
   */
  readonly #limits: PeerLimits
  #refusedInbound = 0
  #refusedOverBudget = 0
  #stopped = false

  private constructor(
    libp2p: Libp2p,
    sendTimeoutMs: number,
    maxMessageBytes: number,
    maxStreamsPerPeer: number,
    maxQueuedSends: number,
    protocol: string,
    limits: PeerLimits | undefined,
  ) {
    this.#libp2p = libp2p
    this.#protocol = protocol
    // The default is constructed here, with the transport, so a transport started with no
    // `limits` option owns a fresh object and one started with a peer's shares that one.
    this.#limits = limits ?? new PeerLimits()
    this.#sendTimeoutMs = sendTimeoutMs
    this.#maxMessageBytes = maxMessageBytes
    // Derived rather than declared, so shrinking the per-message cap shrinks the
    // budget with it and a budget below one legal message cannot be expressed.
    this.#maxBacklogBytes = maxMessageBytes * MAX_INBOUND_MESSAGES_IN_FLIGHT_PER_PEER
    this.#maxStreamsPerPeer = maxStreamsPerPeer
    this.#maxQueuedSends = maxQueuedSends
    this.localId = libp2p.peerId.toString()
  }

  /** Register the o2 protocol on a running libp2p node and return the port view. */
  static async start(
    libp2p: Libp2p,
    options: Libp2pTransportOptions = {},
  ): Promise<Libp2pTransport> {
    const transport = new Libp2pTransport(
      libp2p,
      options.sendTimeoutMs ?? DEFAULT_SEND_TIMEOUT_MS,
      options.maxMessageBytes ?? MAX_INBOUND_MESSAGE_BYTES,
      options.maxConcurrentStreamsPerPeer ?? MAX_CONCURRENT_STREAMS_PER_PEER,
      options.maxQueuedSendsPerPeer ?? MAX_QUEUED_SENDS_PER_PEER,
      options.protocol ?? O2_RPC_PROTOCOL,
      options.limits,
    )

    await libp2p.handle(
      transport.#protocol,
      async (stream, connection) => {
        const from = connection.remotePeer.toString()
        try {
          let message: Uint8Array<ArrayBuffer>
          try {
            // Minted here because this is the only place the remote peer is known.
            message = await readMessage(
              stream,
              transport.#maxMessageBytes,
              from,
              transport.#budgetFor(from),
            )
          } catch (cause) {
            // NET-08: `readMessage` has already aborted the *stream*, and the
            // connection is expected to survive. Measured 2026-07-29 in
            // `transport-bounds.node.test.ts`: an in-limit message sent
            // immediately after a refusal is still delivered.
            //
            // This `catch` is here to make the refusal countable and to keep a
            // rejected handler promise out of libp2p's delivery path, **not**
            // because letting it escape kills the connection — that was checked by
            // replacing this body with a bare rethrow, and all three cases stayed
            // green.
            //
            // Only the cap's own refusal is counted. A peer that dies mid-message
            // also lands here, and counting that would make `refusedInbound` a
            // reading nobody could interpret.
            if (cause instanceof InboundTooLarge) transport.#refusedInbound += 1
            else if (cause instanceof InboundOverBudget) transport.#refusedOverBudget += 1
            return
          }
          transport.#dispatch(from, message)
        } finally {
          // Best effort: the peer may already have gone away, and a failure to
          // close a stream we are done with is not worth propagating.
          await stream.close().catch(() => {})
        }
      },
      {
        maxInboundStreams: options.maxInboundStreams ?? 256,
        maxOutboundStreams: options.maxOutboundStreams ?? 256,
        // Required for the protocol to negotiate at all over a relayed
        // connection. Without it a browser peer reached via /p2p-circuit can
        // connect and still fail to speak this protocol — a confusing failure
        // that costs more to diagnose later than to opt into now.
        runOnLimitedConnection: true,
      },
    )
    // Counted only once registration succeeded, so a refused `handle` leaves no attachment
    // behind for `stop` to undo.
    transport.#limits.attached += 1

    return transport
  }

  async send(to: string, message: Uint8Array<ArrayBuffer>): Promise<void> {
    if (this.#stopped) throw new Error('transport stopped')

    // NET-13 — refuse, by name, before spending anything on a send the relay will cut.
    //
    // Checked ahead of the gate and the dial so the refusal is immediate: a caller that
    // is going to be turned away learns now rather than at the far end of a timeout,
    // which is the whole difference between a refusal and a stall.
    //
    // **Both conditions, never the path alone.** Rendezvous, offers and every other
    // small control exchange negotiate over limited connections on purpose — that is
    // what the `runOnLimitedConnection` flag below is for — so a gate keyed on the path
    // class alone would silence discovery across the whole fabric. Only a message that
    // cannot fit its own direction is refused.
    //
    // The flag is named here without its value on purpose: `relayed-job.node.test.ts`
    // counts that flag's `true` literals in this file and requires exactly two, one
    // inside `handle` and one inside `dialProtocol`. A third occurrence in prose makes
    // the count read three, and the guard stops being able to tell a missing
    // registration from a comment. Measured — this comment's first draft spelled the
    // literal out while explaining not to, and reddened that case.
    //
    // The budget is the default this node would itself serve, because the connection
    // does not state its own: `limits` on a relayed connection is measured to be an
    // empty object. A relay whose operator raised `defaultDataLimit` will therefore
    // see some sends refused that it would in fact have carried — conservative in the
    // direction that costs a named refusal rather than a cut circuit.
    const perDirection = relayedBudgetPerDirection()
    if (BigInt(message.byteLength) > perDirection && this.pathTo(to) === 'control-only') {
      throw new SendRefused(
        `${this.localId} refused a send to ${to}: the only path to it is a relayed ` +
          `circuit, whose budget is ${perDirection} bytes in each direction, and this ` +
          `message is ${message.byteLength} bytes`,
        { to, by: this.localId, reason: 'control-only-path' },
      )
    }

    // Created **before** the gate is taken, deliberately. The bounded wait behind
    // the gate is part of what this send costs, so it has to sit inside the same
    // budget as the dial and the write — a signal created after the wait would
    // leave the queueing untimed and a saturated gate would look like a hang.
    const signal = AbortSignal.timeout(this.#sendTimeoutMs)
    await this.#acquire(to, signal)

    try {
      const stream = await this.#libp2p.dialProtocol(peerIdFromString(to), this.#protocol, {
        signal,
        runOnLimitedConnection: true,
      })

      try {
        for (let offset = 0; offset < message.byteLength; offset += WIRE_CHUNK_BYTES) {
          const chunk = message.subarray(offset, Math.min(offset + WIRE_CHUNK_BYTES, message.byteLength))
          if (!stream.send(chunk)) {
            // Buffer full — wait for it to drain rather than growing it without
            // bound. This is the one place backpressure has to be respected.
            await stream.onDrain({ signal })
          }
        }
        // Closing the write end is what tells the reader the message is complete.
        await stream.close({ signal })
      } catch (cause) {
        stream.abort(cause instanceof Error ? cause : new Error(String(cause)))
        throw cause
      }
    } finally {
      this.#release(to)
    }
  }

  /**
   * High-water mark of concurrently-open outbound streams toward `to`.
   *
   * Same reasoning as `LocalCapacity.peakInFlight`: a bound nobody can read is a
   * bound nobody can test. This is a reading of *concurrency* and must not be
   * reported as a bound on libp2p's cumulative `earlyStreams` count — see
   * {@link MAX_CONCURRENT_STREAMS_PER_PEER}.
   *
   * Unlike the gate entries, which are dropped as soon as a destination goes idle,
   * this map retains one integer per destination ever sent to. That is a deliberate
   * cost accepted for an instrument, not an oversight.
   */
  peakStreamsTo(to: string): number {
    return this.#limits.peakStreams.get(to) ?? 0
  }

  /**
   * APP-01 - the per-peer state this transport counts against.
   *
   * Read by a node factory to start a second transport on the same libp2p node with the
   * same object, so the two share one stream gate and one inbound backlog per peer. Since
   * that sharing, {@link peakStreamsTo} reads streams over every transport on the object.
   */
  get limits(): PeerLimits {
    return this.#limits
  }

  /**
   * NET-08 - the per-message inbound cap this transport was started with.
   *
   * Read by a node factory so an app transport on the same node applies the fabric's own
   * bound rather than a second default that could drift from it.
   */
  get maxMessageBytes(): number {
    return this.#maxMessageBytes
  }

  onMessage(handler: Handler): () => void {
    this.#handlers.add(handler)
    return () => {
      this.#handlers.delete(handler)
    }
  }

  /**
   * NET-08 — inbound messages this node refused for exceeding its declared cap.
   *
   * The house style this project keeps returning to: `FetchingBlockstore.rejected`
   * is asserted in `fabric-node.node.test.ts` for the same reason. A guard that
   * silently starts refusing *everything* is indistinguishable from a quiet
   * network, and a counter is what makes the difference readable. It counts the
   * cap's refusals only — a peer that dies mid-message is not a refusal.
   */
  get refusedInbound(): number {
    return this.#refusedInbound
  }

  /**
   * NET-08 — reads this node refused because the peer was already holding too much.
   *
   * A **different question** from {@link refusedInbound}, kept as a second number
   * because the two lead to different actions: that one says a peer sent one message
   * that was too big, this one says a peer is holding too many legal messages
   * unfinished at once. Summing them would produce a reading nobody could act on.
   */
  get refusedOverBudget(): number {
    return this.#refusedOverBudget
  }

  /** Currently connected peers. Reflects live connections, not a static list. */
  get peers(): readonly string[] {
    return this.#libp2p.getPeers().map((peer) => peer.toString())
  }

  /**
   * NET-13 — what this node's connections to `to` are good for, right now.
   *
   * Read live rather than cached, for {@link DialPlanner.stalled}'s reason one tier
   * over: the answer is about *now*, and a pair that has since upgraded or gone away
   * must not still be reported by its last verdict.
   *
   * An unparseable peer id answers `'unconnected'` rather than throwing. This is a
   * report, and {@link send} consults it before doing anything else — raising here
   * would turn a malformed destination into a different error than the dial already
   * raises for it, which is a behaviour change nobody asked for.
   */
  pathTo(to: string): PeerPath {
    let open: Connection[]
    try {
      open = this.#libp2p.getConnections(peerIdFromString(to)).filter((c) => c.status === 'open')
    } catch {
      return 'unconnected'
    }
    if (open.length === 0) return 'unconnected'
    return open.some((c) => !isControlPath(c)) ? 'carries-work' : 'control-only'
  }

  /**
   * NET-13 — every connected peer this node reaches over nothing but a relay.
   *
   * The reading a fabric otherwise does not have. Every surface downstream of
   * `peers` counts these as compute peers, and the relay's own budget forbids them
   * from carrying the work — a condition nobody reports is a condition nobody can
   * act on. The browser tier already reports its own version of this
   * (`TabApi.relayedOnly`); this is the same claim at the transport both tiers share.
   */
  get controlOnlyPeers(): readonly string[] {
    return this.peers.filter((peer) => this.pathTo(peer) === 'control-only')
  }

  /** Deregister the protocol. Does not stop the underlying libp2p node. */
  async stop(): Promise<void> {
    if (this.#stopped) return
    this.#stopped = true
    this.#handlers.clear()
    const limits = this.#limits
    limits.attached -= 1
    // A send parked behind the gate would otherwise hang until its own timeout,
    // which is a shutdown that looks like a stall. It rejects with the same error
    // `send` raises when called after `stop` — not with `SendRefused`, because a
    // shutdown is not this node's admission bound refusing.
    //
    // APP-01: only this transport's own waiters. The queue is shared with every other
    // transport over `limits`, and stopping an app endpoint must not reject the fabric's
    // queued sends.
    for (const gate of limits.gates.values()) {
      const own = gate.queue.filter((waiter) => waiter.owner === this)
      for (const waiter of own) {
        gate.queue.splice(gate.queue.indexOf(waiter), 1)
        waiter.reject(new Error('transport stopped'))
      }
    }
    // The shared maps are cleared by the last transport to leave, and left alone while
    // another is still counting against them: its in-flight sends and reads give their
    // own slots and bytes back as they finish.
    if (limits.attached <= 0) {
      limits.gates.clear()
      // Unlike `peakStreams`, which is keyed on destinations this node chose to dial
      // and is deliberately retained as an instrument, this map is keyed on peer ids an
      // attacker mints. Retaining it would be a second, quieter unbounded growth.
      limits.inboundBacklog.clear()
    }
    await this.#libp2p.unhandle(this.#protocol)
  }

  /** This peer's claim on the accumulation budget, for the lifetime of one read. */
  #budgetFor(peer: string): Budget {
    const backlog = this.#limits.inboundBacklog
    const ceiling = this.#maxBacklogBytes
    let held = 0
    return {
      charge(bytes: number): void {
        const running = (backlog.get(peer) ?? 0) + bytes
        if (running > ceiling) {
          throw new InboundOverBudget(
            `inbound accumulation from ${peer} exceeds ${ceiling} bytes (reached ${running}) — stream aborted`,
          )
        }
        backlog.set(peer, running)
        held += bytes
      },
      release(): void {
        const remaining = (backlog.get(peer) ?? 0) - held
        if (remaining > 0) backlog.set(peer, remaining)
        else backlog.delete(peer)
        held = 0
      },
    }
  }

  #dispatch(from: string, message: Uint8Array<ArrayBuffer>): void {
    // Snapshot: a handler may unsubscribe during delivery.
    for (const handler of [...this.#handlers]) handler(from, message)
  }

  /**
   * Take one of this destination's stream slots, waiting FIFO if none is free.
   *
   * Refuses immediately — with a {@link SendRefused}, not by waiting — once the
   * queue is at its bound. A caller that is going to be turned away is better off
   * learning at once: a refusal it can act on beats latency it cannot distinguish
   * from a slow peer.
   */
  async #acquire(to: string, signal: AbortSignal): Promise<void> {
    const gates = this.#limits.gates
    let gate = gates.get(to)
    if (gate === undefined) {
      gate = { active: 0, queue: [] }
      gates.set(to, gate)
    }

    if (gate.active < this.#maxStreamsPerPeer) {
      gate.active += 1
      this.#recordPeak(to, gate.active)
      return
    }

    if (gate.queue.length >= this.#maxQueuedSends) {
      throw new SendRefused(
        `${this.localId} refused a send to ${to}: ${gate.active} of ${this.#maxStreamsPerPeer} ` +
          `streams in use and ${gate.queue.length} of ${this.#maxQueuedSends} sends queued`,
        { to, by: this.localId, reason: 'per-peer-stream-budget' },
      )
    }

    const queue = gate.queue
    await new Promise<void>((resolve, reject) => {
      let waiter: Waiter | null = null
      const onAbort = (): void => {
        if (waiter !== null) {
          const at = queue.indexOf(waiter)
          if (at !== -1) queue.splice(at, 1)
        }
        // A timeout and a shutdown are not this node's admission bound refusing,
        // so they reject with the ordinary errors they already reject with —
        // never with `SendRefused`.
        const reason: unknown = signal.reason
        reject(reason instanceof Error ? reason : new Error(String(reason)))
      }
      if (signal.aborted) {
        onAbort()
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
      waiter = {
        resolve: () => {
          signal.removeEventListener('abort', onAbort)
          resolve()
        },
        reject: (error: Error) => {
          signal.removeEventListener('abort', onAbort)
          reject(error)
        },
        owner: this,
      }
      queue.push(waiter)
    })
  }

  /** Give the slot back — to the next waiter if there is one, otherwise to the pool. */
  #release(to: string): void {
    const gates = this.#limits.gates
    const gate = gates.get(to)
    if (gate === undefined) return
    const next = gate.queue.shift()
    if (next !== undefined) {
      // The slot transfers straight to the waiter, so `active` is unchanged. The
      // peak is re-recorded rather than assumed: the transfer keeps concurrency at
      // its current level, and an instrument that only reads on the increment path
      // would be silent for the whole drain.
      this.#recordPeak(to, gate.active)
      next.resolve()
      return
    }
    gate.active -= 1
    if (gate.active <= 0) gates.delete(to)
  }

  #recordPeak(to: string, active: number): void {
    const peaks = this.#limits.peakStreams
    const seen = peaks.get(to) ?? 0
    if (active > seen) peaks.set(to, active)
  }
}
