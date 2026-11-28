import { readFileSync } from 'node:fs'
import { loadavg } from 'node:os'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { noise } from '@chainsafe/libp2p-noise'
import { yamux } from '@chainsafe/libp2p-yamux'
import { identify } from '@libp2p/identify'
import { peerIdFromString } from '@libp2p/peer-id'
import { tcp } from '@libp2p/tcp'
import { multiaddr } from '@multiformats/multiaddr'
import { defaultLogger } from '@libp2p/logger'
import { createLibp2p } from 'libp2p'
import type { ComponentLogger, Libp2p, Logger, Stream } from '@libp2p/interface'
import { afterEach, describe, expect, it } from 'vitest'
import {
  Libp2pTransport,
  MAX_CONCURRENT_STREAMS_PER_PEER,
  MAX_INBOUND_MESSAGE_BYTES,
  MAX_INBOUND_MESSAGES_IN_FLIGHT_PER_PEER,
  O2_RPC_PROTOCOL,
  O2_RPC_PROTOCOL_V1,
  WIRE_CHUNK_BYTES,
} from '@o2/libp2p'
import type { Libp2pTransportOptions } from '@o2/libp2p'
import { SendRefused } from '@o2/core'
import { RpcEndpoint, RpcFailure } from '@o2/net'

/**
 * NET-08 and NET-09 — the two transport bounds, measured against the real stack.
 *
 * The unit under test is `Libp2pTransport` itself, so these nodes are built with
 * `createLibp2p` directly rather than through `FabricNode` — the way
 * `relaying.node.test.ts` builds its reserving peer. `FabricNode` does not thread
 * `Libp2pTransportOptions` at all today (`fabric-node.ts:344` calls
 * `Libp2pTransport.start(libp2p)` bare), so a test that went through the factory
 * would be measuring the factory.
 */

const started: { stop(): void | Promise<void> }[] = []

interface Peer {
  readonly libp2p: Libp2p
  readonly transport: Libp2pTransport
  /** Every message this peer's transport delivered, in arrival order. */
  readonly received: Uint8Array[]
}

/**
 * Every `Error` this node's libp2p logged, kept as the object rather than a string.
 *
 * `AbstractMessageStream.abort` calls `this.log.error('abort with error - %e', err)`
 * (`@libp2p/utils/dist/src/abstract-message-stream.js:133`), which is the only place
 * a muxer-level abort reason is observable from outside libp2p's public API. Same
 * injection point `reservation-watch.ts` uses, and the same `Proxy` technique — a
 * hand-written `Logger` stand-in omits `newScope` and crashes every dial.
 */
class ErrorCapture {
  readonly errors: Error[] = []

  get logger(): ComponentLogger {
    const observe = (args: readonly unknown[]): void => {
      for (const arg of args) if (arg instanceof Error) this.errors.push(arg)
    }
    const base = defaultLogger()
    const wrap = (inner: Logger): Logger =>
      new Proxy(inner, {
        apply(target, thisArg, args: unknown[]): void {
          observe(args)
          Reflect.apply(target, thisArg, args)
        },
        get(target, property, receiver): unknown {
          if (property === 'error') {
            return (formatter: unknown, ...rest: unknown[]): void => {
              observe([formatter, ...rest])
              target.error(formatter, ...rest)
            }
          }
          if (property === 'newScope') return (name: string): Logger => wrap(target.newScope(name))
          const value = Reflect.get(target, property, receiver)
          return typeof value === 'function' ? value.bind(target) : value
        },
      })
    return { forComponent: (name: string): Logger => wrap(base.forComponent(name)) }
  }
}

async function peer(
  options: Libp2pTransportOptions = {},
  capture?: ErrorCapture,
): Promise<Peer> {
  const libp2p = await createLibp2p({
    addresses: { listen: ['/ip4/127.0.0.1/tcp/0'] },
    transports: [tcp()],
    connectionEncrypters: [noise()],
    streamMuxers: [yamux()],
    services: { identify: identify() },
    ...(capture === undefined ? {} : { logger: capture.logger }),
  })
  const transport = await Libp2pTransport.start(libp2p, options)
  const received: Uint8Array[] = []
  transport.onMessage((_from, message) => {
    received.push(message)
  })
  started.push({
    async stop() {
      await transport.stop().catch(() => {})
      await libp2p.stop()
    },
  })
  return { libp2p, transport, received }
}

/** Dial `to` from `from` so `Transport.send` can reach it by peer id. */
async function dial(from: Peer, to: Peer): Promise<string> {
  const address = to.libp2p.getMultiaddrs()[0]
  if (address === undefined) throw new Error('peer bound no address')
  await from.libp2p.dial(multiaddr(address.toString()))
  return to.libp2p.peerId.toString()
}

/** A frame of `n` bytes whose contents are position-dependent, so truncation shows. */
function frame(n: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(n)
  for (let i = 0; i < n; i++) bytes[i] = (i * 31) & 0xff
  return bytes
}

/** Streams a test left part-written, aborted in teardown so no send stays parked. */
const holding: Stream[] = []

/**
 * An unsigned LEB128 (varint) encoding of `n`, the prefix `/o2/rpc/2.0.0` frames carry.
 *
 * Test-local on purpose: it writes the frames the library will not produce for a test —
 * a prefix that declares more than is sent, or a malformed one. It is pinned to the
 * library's own encoding by the NET-16 tracer case below, whose frames are written by
 * `lpStream` and read back whole.
 */
function varintPrefix(n: number): Uint8Array<ArrayBuffer> {
  const out: number[] = []
  let rest = n
  while (rest >= 0x80) {
    out.push((rest & 0x7f) | 0x80)
    rest = Math.floor(rest / 0x80)
  }
  out.push(rest)
  return Uint8Array.from(out)
}

/** Open a raw stream on `protocol`, held in {@link holding} so teardown aborts it. */
async function openRaw(from: Peer, to: string, protocol: string): Promise<Stream> {
  const stream = await from.libp2p.dialProtocol(peerIdFromString(to), protocol)
  holding.push(stream)
  return stream
}

/** Write `bytes` in wire-sized chunks, respecting backpressure, and leave write open. */
async function writeOpen(stream: Stream, bytes: Uint8Array): Promise<void> {
  for (let offset = 0; offset < bytes.byteLength; offset += WIRE_CHUNK_BYTES) {
    const chunk = bytes.subarray(offset, Math.min(offset + WIRE_CHUNK_BYTES, bytes.byteLength))
    if (!stream.send(chunk)) await stream.onDrain()
  }
}

/**
 * Record the negotiated protocol of every stream `p`'s libp2p dials from now on.
 *
 * Wraps the node's own `dialProtocol`, which is the call `Libp2pTransport.send` makes, so
 * the reading is the id multistream-select actually settled on rather than the list the
 * transport offered.
 */
function recordDials(p: Peer): string[] {
  const seen: string[] = []
  const original = p.libp2p.dialProtocol.bind(p.libp2p)
  p.libp2p.dialProtocol = (async (...args: Parameters<Libp2p['dialProtocol']>) => {
    const stream = await original(...args)
    seen.push(stream.protocol)
    return stream
  }) as Libp2p['dialProtocol']
  return seen
}

/**
 * Open a raw o2 stream, write `byteLength` bytes, and leave the write end **open**.
 *
 * `Transport.send` closes write, which is what ends a message — so nothing reachable
 * through the public port can produce the state this bound exists for: many messages
 * from one peer, each one legal, none of them finished. That state is reachable over
 * the real protocol by any peer, so the test reaches it the same way.
 *
 * **On `/o2/rpc/2.0.0` the stream opens with a prefix declaring one byte more than is
 * sent** (Phase 47.1), so the reader waits on a legal, unfinished frame. The unprefixed
 * `frame(n)` this helper wrote before starts with `0x00`, which the framed reader reads as
 * a complete empty frame — a delivery, not a hold. {@link holdOpenV1} keeps the old body
 * for the old reader.
 *
 * `byteLength` stays under yamux's 256 KiB initial stream window on purpose, so every
 * `send` completes without waiting on a drain the refused streams will never grant.
 */
async function holdOpen(from: Peer, to: string, byteLength: number): Promise<Stream> {
  const stream = await openRaw(from, to, O2_RPC_PROTOCOL)
  const prefix = varintPrefix(byteLength + 1)
  const bytes = new Uint8Array(prefix.byteLength + byteLength)
  bytes.set(prefix, 0)
  bytes.set(frame(byteLength), prefix.byteLength)
  await writeOpen(stream, bytes)
  return stream
}

/** {@link holdOpen} on `/o2/rpc/1.0.0`: unprefixed bytes, write left open, the old reader. */
async function holdOpenV1(from: Peer, to: string, byteLength: number): Promise<Stream> {
  const stream = await openRaw(from, to, O2_RPC_PROTOCOL_V1)
  await writeOpen(stream, frame(byteLength))
  return stream
}

/**
 * Force a full GC without a `--expose-gc` on the command line.
 *
 * The flag is not on `npm run test:node`, and adding it would put a V8 flag on every
 * spec in the project to serve one assertion in this file. `v8.setFlagsFromString`
 * plus a fresh context is the same collection, scoped to this module.
 */
const collect = ((): (() => void) => {
  setFlagsFromString('--expose-gc')
  const gc = runInNewContext('gc') as unknown
  setFlagsFromString('--no-expose-gc')
  return typeof gc === 'function' ? (gc as () => void) : (): void => {}
})()

/** Wait until `predicate` holds, or give up after `timeoutMs`. Returns whether it held. */
async function settles(predicate: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (predicate()) return true
    if (Date.now() > deadline) return false
    await new Promise((r) => setTimeout(r, 25))
  }
}

afterEach(async () => {
  for (const stream of holding.splice(0)) {
    try {
      stream.abort(new Error('test over'))
    } catch {
      // Already reset by the node under test — which is the point of several cases.
    }
  }
  await Promise.all(
    started.splice(0).map(async (n) => {
      try {
        await n.stop()
      } catch {
        // A node that already failed to start is not worth failing teardown over.
      }
    }),
  )
})

describe('NET-16 — the fabric rpc is length-prefixed on /o2/rpc/2.0.0', () => {
  it('a default pair negotiates /o2/rpc/2.0.0 and delivers a message byte-identical, refusing nothing', async () => {
    const [sender, receiver] = await Promise.all([peer(), peer()])
    const to = await dial(sender, receiver)
    const negotiated = recordDials(sender)

    const message = frame(8 * 1024)
    await sender.transport.send(to, message)
    expect(await settles(() => receiver.received.length === 1, 10_000)).toBe(true)

    // The id multistream-select settled on, read off the stream the transport dialled.
    expect(negotiated).toEqual([O2_RPC_PROTOCOL])
    expect(O2_RPC_PROTOCOL).toBe('/o2/rpc/2.0.0')
    expect(receiver.received[0]).toEqual(message)
    expect(receiver.transport.refusedInbound).toBe(0)
    expect(receiver.transport.refusedOverBudget).toBe(0)
    expect(receiver.transport.refusedTruncated).toBe(0)
    expect(receiver.transport.refusedTrailing).toBe(0)
  }, 60_000)
})

/** The four refusal counters of `p`'s transport, read together so a red names the arm. */
function refusals(p: Peer): Record<string, number> {
  const t = p.transport
  return {
    refusedInbound: t.refusedInbound,
    refusedOverBudget: t.refusedOverBudget,
    refusedTruncated: t.refusedTruncated,
    refusedTrailing: t.refusedTrailing,
  }
}

/** `varintPrefix(declared)` followed by `bodyBytes` bytes of {@link frame}, as one buffer. */
function rawFrame(declared: number, bodyBytes: number): Uint8Array<ArrayBuffer> {
  const prefix = varintPrefix(declared)
  const bytes = new Uint8Array(prefix.byteLength + bodyBytes)
  bytes.set(prefix, 0)
  bytes.set(frame(bodyBytes), prefix.byteLength)
  return bytes
}

/**
 * NET-16 (D-02, D-03) — what a hostile peer can write on `/o2/rpc/2.0.0`, written raw.
 *
 * `Transport.send` only ever produces a whole frame, so every case here opens the stream
 * itself and writes the bytes a peer could write. The first case pins the test-local
 * {@link varintPrefix} to the library's own encoding; without it every raw case below could
 * be measuring the helper.
 */
describe('NET-16 — /o2/rpc/2.0.0 refuses by name what it cannot deliver whole', () => {
  it('delivers a frame written raw with a varint prefix, byte-identical', async () => {
    const [sender, receiver] = await Promise.all([peer(), peer()])
    const to = await dial(sender, receiver)

    const stream = await openRaw(sender, to, O2_RPC_PROTOCOL)
    await writeOpen(stream, rawFrame(1000, 1000))
    await stream.close()

    expect(await settles(() => receiver.received.length === 1, 10_000)).toBe(true)
    expect(receiver.received).toEqual([frame(1000)])
    expect(refusals(receiver)).toEqual({
      refusedInbound: 0,
      refusedOverBudget: 0,
      refusedTruncated: 0,
      refusedTrailing: 0,
    })
  }, 60_000)

  /**
   * SC1: refused after the prefix, before any body exists to read, and by this project's
   * name. Only the prefix is written and the write side is left open, so a reader that
   * waited for the body would wait, and the 2 s settle reads that as red.
   *
   * The cap is 256 KiB, not 64 KiB: 47.1-01 measured that at 64 KiB and 128 KiB an
   * oversized frame sent whole overflows the read buffer before the prefix is decoded, so a
   * plant on the declared-length arm stays green there. Nothing but the prefix is sent here,
   * so the overflow cannot fire; the larger cap keeps the plants comparable with the log
   * case above, whose refusal text this one asserts too.
   */
  it('refuses a declared length one over the bound before reading its body', async () => {
    const cap = 256 * 1024
    const receiverErrors = new ErrorCapture()
    const [sender, receiver] = await Promise.all([
      peer(),
      peer({ maxMessageBytes: cap }, receiverErrors),
    ])
    const to = await dial(sender, receiver)

    const stream = await openRaw(sender, to, O2_RPC_PROTOCOL)
    await writeOpen(stream, varintPrefix(cap + 1))

    await settles(() => receiver.transport.refusedInbound === 1, 2_000)
    expect(refusals(receiver)).toEqual({
      refusedInbound: 1,
      refusedOverBudget: 0,
      refusedTruncated: 0,
      refusedTrailing: 0,
    })
    expect(receiver.received).toEqual([])
    expect(
      await settles(() => receiverErrors.errors.some((e) => e.name === 'InboundTooLarge'), 2_000),
    ).toBe(true)
    const named = receiverErrors.errors.filter((e) => e.name === 'InboundTooLarge')
    expect(named).toHaveLength(1)
    expect(named[0]!.message).toContain(sender.transport.localId)
    expect(named[0]!.message).toContain(`declares ${cap + 1} bytes, over the ${cap}-byte bound`)
  }, 60_000)

  /**
   * SC2 on a direct connection: each way a frame can end early is counted as a truncation,
   * is never delivered, and costs the connection nothing. The follow-up `send` is the
   * positive control on the same receiver, and `received` holding exactly it is the proof
   * that the short frame was not delivered.
   */
  async function expectTruncation(
    write: (stream: Stream) => Promise<void>,
    options: Libp2pTransportOptions = {},
  ): Promise<number> {
    const [sender, receiver] = await Promise.all([peer(), peer(options)])
    const to = await dial(sender, receiver)

    const at = Date.now()
    const stream = await openRaw(sender, to, O2_RPC_PROTOCOL)
    await write(stream)
    await settles(() => receiver.transport.refusedTruncated === 1, 5_000)
    const elapsed = Date.now() - at
    expect(refusals(receiver)).toEqual({
      refusedInbound: 0,
      refusedOverBudget: 0,
      refusedTruncated: 1,
      refusedTrailing: 0,
    })

    const small = frame(1_024)
    await sender.transport.send(to, small)
    expect(await settles(() => receiver.received.length === 1, 10_000)).toBe(true)
    expect(receiver.received).toEqual([small])
    expect(receiver.transport.refusedTruncated).toBe(1)
    return elapsed
  }

  it('refuses a body shorter than its prefix declared, as truncated', async () => {
    await expectTruncation(async (stream) => {
      await writeOpen(stream, rawFrame(1000, 500))
      await stream.close()
    })
  }, 60_000)

  it('refuses a stream that ends inside its length prefix, as truncated', async () => {
    await expectTruncation(async (stream) => {
      await writeOpen(stream, Uint8Array.from([0x80]))
      await stream.close()
    })
  }, 60_000)

  it('refuses an empty stream, as truncated', async () => {
    await expectTruncation(async (stream) => {
      await stream.close()
    })
  }, 60_000)

  it('refuses a frame its sender reset part-way, as truncated', async () => {
    await expectTruncation(async (stream) => {
      await writeOpen(stream, rawFrame(1000, 500))
      // Let the 500 bytes reach the reader before the reset, so the reset lands inside a
      // frame the handler is already reading rather than on a stream it never saw.
      await new Promise((r) => setTimeout(r, 250))
      stream.abort(new Error('the sender gave up part-way'))
    })
  }, 60_000)

  /**
   * The read deadline (T-47.1-04): a frame left unfinished with the write side open is
   * refused when the receiver's `sendTimeoutMs` runs out, and not before it.
   */
  it('refuses a frame not finished within the read deadline, as truncated', async () => {
    const elapsed = await expectTruncation(
      async (stream) => {
        await writeOpen(stream, rawFrame(1000, 500))
      },
      { sendTimeoutMs: 1_000 },
    )
    expect(elapsed).toBeGreaterThanOrEqual(900)
  }, 60_000)
})

describe('the port precondition rpc.ts’s reply correlation rests on', () => {
  /**
   * `Transport` (core/ports.ts) requires `from` and `to` to be one namespace spelled
   * identically. `RpcEndpoint` files a pending request under the `to` it was handed
   * and looks it up under the `from` the transport reported, so a transport that
   * dialled by one spelling and reported by another would turn **every** reply into a
   * timeout — an outage that presents as a broken network rather than as a spelling
   * bug, which is why it is asserted here rather than believed.
   *
   * This is the only level that can catch it. A loopback satisfies the precondition
   * by construction; `Libp2pTransport` derives `from` from `connection.remotePeer`
   * and is dialled by a `PeerId` string, and nothing but a real pair proves those two
   * derivations agree.
   */
  it('reports an answering peer under the exact string its request was addressed to', async () => {
    const [sender, receiver] = await Promise.all([peer(), peer()])
    const to = await dial(sender, receiver)

    // The responder answers with only what it was handed, which is all `RpcEndpoint`
    // has when it replies.
    const answered: string[] = []
    receiver.transport.onMessage((from) => {
      answered.push(from)
      void receiver.transport.send(from, frame(8)).catch(() => {})
    })
    const seen: string[] = []
    sender.transport.onMessage((from) => seen.push(from))

    await sender.transport.send(to, frame(8))

    // Well inside vitest's own 5 s, so a divergence fails by this name rather than as
    // an anonymous test timeout. The green round trip above is two localhost TCP hops.
    expect(await settles(() => seen.length > 0, 2_000), 'the answer never arrived').toBe(true)
    expect(seen).toEqual([to])
    expect(answered).toEqual([sender.transport.localId])
  })
})

describe('NET-08 — a peer cannot make this node allocate an unbounded buffer', () => {
  it('refuses a frame one byte over an overridden bound, and keeps serving', async () => {
    const cap = 64 * 1024
    const [sender, receiver] = await Promise.all([peer(), peer({ maxMessageBytes: cap })])
    const to = await dial(sender, receiver)

    const outcome = await sender.transport
      .send(to, frame(cap + 1))
      .then(() => 'resolved' as const, () => 'rejected' as const)

    // Measured, and pinned rather than left unstated: **at this size the sender is
    // not told.** A frame exactly one byte over the cap only crosses it on its
    // final chunk, so by the time the receiver decides to abort, the sender has
    // written everything and closed its write end, and the reset arrives with
    // nothing left to refuse.
    //
    // That is a reading about *this size*, not about the cap. Re-measured
    // 2026-07-29 across six payload sizes against a 16 KiB cap, six runs each:
    // 256 KiB resolves 6/6, and 512 KiB / 1 MiB / 2 MiB / 4 MiB / 8 MiB **reject**
    // 6/6. `resets the stream …` below is that case, and it is the test the abort
    // itself is load-bearing for.
    //
    // **Re-measured 2026-11-21 on `/o2/rpc/2.0.0` (Phase 47.1), and the pin holds:**
    // `resolved` 6/6 (5-17 ms, host one-minute load 13.57), taken with `send`'s check
    // for a stream the receiver reset in place, and 6/6 again before that check existed
    // (load 15.28). The refusal itself is the overflow arm of `InboundTooLarge` at this
    // cap, 6/6: the read buffer overflowed before the prefix was decoded. Why the reset
    // does not reach this sender while the 8 MiB + 1 one below does was not measured.
    expect(outcome).toBe('resolved')

    // The oversize frame never reaches the layer above.
    expect(await settles(() => receiver.received.length > 0, 1_000)).toBe(false)
    expect(receiver.transport.refusedInbound).toBe(1)

    // Still alive, and still serving: an in-limit frame afterwards arrives intact.
    const small = frame(1_024)
    await sender.transport.send(to, small)
    expect(await settles(() => receiver.received.length === 1, 5_000)).toBe(true)
    expect(receiver.received[0]).toEqual(small)
    expect(receiver.transport.refusedInbound).toBe(1)
  }, 60_000)

  /**
   * The other half of criterion 3: `readMessage` does not merely *throw* past the
   * cap, it calls `stream.abort(error)` — and this is what makes that call
   * observable rather than decorative.
   *
   * Deleting the single line `stream.abort(error)`
   * (`packages/libp2p/src/libp2p-transport.ts:167`) left 22 tests across three files
   * green — this file's ten, plus `admission.node.test.ts` and
   * `fabric-node.node.test.ts`. Re-run here with the line deleted: 12 green in those
   * two files, 10 green of the 12 in this one, and only the two tests below red. The
   * mutation had survived because nothing in the suite could see the abort at all.
   *
   * The mechanism, read out of `@libp2p/utils`: `AbstractMessageStream.abort` sends
   * a yamux RST (`sendReset`), the sender's stream takes `onRemoteReset` which sets
   * `writeStatus = 'closed'`, and its next `send()` then throws
   * `StreamStateError`. Without the abort the receiving handler's `finally` closes
   * the stream gracefully — write end only — and the sender's remaining writes
   * complete against a peer that has stopped reading.
   *
   * A frame one byte over the cap cannot see any of that, because the sender has
   * nothing left to write when the reset lands. This one has plenty: 1 MiB, over a
   * 16 KiB cap, against yamux's `INITIAL_STREAM_WINDOW` of 256 KiB
   * (`@chainsafe/libp2p-yamux/dist/src/constants.js:17`, reached through
   * `muxer.js:231`'s `...this.streamOptions` and `stream.js:36` — unlike
   * `maxEarlyStreams` in the NET-09 block below, which is declared and never read).
   *
   * 1 MiB rather than the smallest size that works, because the window is not
   * static: yamux reopens it on *receipt* rather than on consumption
   * (`stream.js:176`) and doubles it up to `maxStreamWindowSize` when four round
   * trips fit inside the epoch (`stream.js:233`), so how much a sender gets to push
   * before the RST lands is not a figure this test can derive. What it can say is
   * what was measured: the reading does not reverse as the payload grows — 512 KiB,
   * 1 MiB, 2 MiB, 4 MiB and 8 MiB all reject 6/6. 1 MiB is 2× the smallest
   * rejecting size and stays clear of yamux's 4 MiB `maxReadBufferLength`, which is
   * the other ceiling in reach and would abort the stream for its own reasons.
   *
   * Measured and **rejected** as an instrument, so nobody re-derives it: the muxer's
   * stream count cannot see this mutation. Both nodes read `connection.streams` empty
   * and `connection.status` `'open'` a second after the refusal, with the abort
   * present *and* with it deleted. A half-open stream is not what is left behind.
   *
   * **Re-sited 2026-11-21 for `/o2/rpc/2.0.0` (Phase 47.1), and the cap moved to 128 KiB.**
   * Two readings forced it. (1) At 16 KiB the framed writer hands the muxer the whole
   * message, the first event to arrive is larger than the 64 KiB accumulation budget
   * (4 x 16 KiB), and the read is refused by `InboundOverBudget` before the prefix is
   * decoded: `refusedInbound` 0 and `refusedOverBudget` 1, 6/6. The sender was told, but
   * not by the cap, and the abort on the cap's own arm never ran. (2) The framed write
   * can return before the receiver's reset lands, and `send` then resolved on a stream
   * already reading `status === 'reset'`, 8/8; `send` now reports that as a failure. At
   * 128 KiB with that check in place, 1 MiB is `rejected` 6/6 in 10-20 ms with
   * `refusedInbound` 1 and `refusedOverBudget` 0 (load 13.57). With the cap arm's single
   * `stream.abort(refusal)` line deleted, the same send `resolved` 4/4 on a stream that
   * read `status === 'closed'`.
   *
   * **AMENDED 2026-11-21 (Phase 47.1, plan 04).** That last reading was taken on
   * `@libp2p/utils` 7.3.0. On 7.4.5 this 1 MiB send is refused by the overflow arm, and the
   * library aborts the stream itself on a `StreamBufferError`, so the sender is told with or
   * without this project's abort line. Ledger `M3a` planted that day: this case stayed green.
   * The abort line is now seen by the shipped-default case and the log case, which take the
   * declared-length arm.
   */
  it('resets the stream, so a sender still holding a window to write is told', async () => {
    // 128 KiB since Phase 47.1, not 16 KiB; see the dated note at the end of the docblock.
    const cap = 128 * 1024
    const [sender, receiver] = await Promise.all([
      // 20 s budget so a rejection *inside* it cannot be the budget expiring.
      peer({ sendTimeoutMs: 20_000 }),
      peer({ maxMessageBytes: cap }),
    ])
    const to = await dial(sender, receiver)

    const at = Date.now()
    const outcome = await sender.transport
      .send(to, frame(1024 * 1024))
      .then(() => 'resolved' as const, (cause: unknown) => cause)
    const elapsed = Date.now() - at

    // The reading the abort produces, stated as the sender sees it.
    expect(outcome).not.toBe('resolved')
    expect(outcome).toBeInstanceOf(Error)
    // Deliberately not asserted on the error's class. The observable this test owns
    // is that the write path stops; which of libp2p's errors carries that is
    // internal to the muxer and would be a pin on a private detail. Recorded
    // instead: every one of the 30 measured rejections was
    // `StreamStateError: Cannot write to a stream that is closed`.
    //
    // Timing is what separates "the reset came back" from "the send timed out".
    // Measured 7–50 ms over 30 runs; the budget above is 20 s.
    expect(elapsed).toBeLessThan(5_000)

    // And the cap is what did it — not a dead peer, not a dial failure.
    expect(await settles(() => receiver.transport.refusedInbound === 1, 10_000)).toBe(true)

    // Nothing reached the layer above. Admissible because the paired positive
    // follows on the same receiver: it delivers when the frame is in limit.
    expect(receiver.received).toEqual([])
    const small = frame(1_024)
    await sender.transport.send(to, small)
    expect(await settles(() => receiver.received.length === 1, 10_000)).toBe(true)
    expect(receiver.received[0]).toEqual(small)
    expect(receiver.transport.refusedInbound).toBe(1)
  }, 60_000)

  /**
   * The receiver's own reading of the same call, independent of the wire.
   *
   * `AbstractMessageStream.abort` logs `this.log.error('abort with error - %e', err)`
   * with the very `InboundTooLarge` `readMessage` constructed
   * (`@libp2p/utils/dist/src/abstract-message-stream.js:133`). That log line is the
   * only local trace the abort leaves, and `ErrorCapture` above already reaches it —
   * the NET-09 block uses the same injection point for `MaxEarlyStreamsError`.
   *
   * Worth having alongside the sender-side test because it is a *different* kind of
   * evidence: it holds at cap + 1, where the wire shows nothing at all, and it names
   * the peer and the byte counts an operator would need.
   *
   * **The cap is 256 KiB, not 64 KiB, since Phase 47.1, and the reason is measured.** On
   * `/o2/rpc/2.0.0` the reader refuses by the declared length, but only once it has read
   * the prefix. When the prefix and the whole oversized body land in one muxer event,
   * that event overflows the read buffer first, and the refusal is the overflow arm of
   * `InboundTooLarge` instead. Six runs each, 2026-11-21, host load 15.28-15.36: cap + 1
   * at 64 KiB and at 128 KiB read `overflowed` 6/6; at 256 KiB, and at the shipped 8 MiB,
   * `declares` 6/6. Yamux's 256 KiB initial stream window bounds the first event, which
   * is why 256 KiB is the smallest of the measured caps where the prefix is read first.
   */
  it('records the abort reason in the receiving node’s own log, naming peer and counts', async () => {
    const cap = 256 * 1024
    const receiverErrors = new ErrorCapture()
    const [sender, receiver] = await Promise.all([
      peer(),
      peer({ maxMessageBytes: cap }, receiverErrors),
    ])
    const to = await dial(sender, receiver)

    // In-limit first. This capture reads nothing while nothing has been refused —
    // an assertion worth making only because the same object reads the abort a few
    // lines below, which is what proves it was live and looking at the right place.
    await sender.transport.send(to, frame(1_024))
    expect(await settles(() => receiver.received.length === 1, 10_000)).toBe(true)
    expect(receiverErrors.errors.filter((e) => e.name === 'InboundTooLarge')).toEqual([])

    // The sender's outcome is not this case's subject (the cases above pin it). At this cap
    // on `/o2/rpc/2.0.0` it is told, because the receiver resets the stream, so `send`
    // rejects; that rejection is absorbed here rather than read.
    await sender.transport.send(to, frame(cap + 1)).catch(() => {})
    expect(await settles(() => receiver.transport.refusedInbound === 1, 10_000)).toBe(true)
    expect(
      await settles(() => receiverErrors.errors.some((e) => e.name === 'InboundTooLarge'), 5_000),
    ).toBe(true)

    const aborted = receiverErrors.errors.filter((e) => e.name === 'InboundTooLarge')
    expect(aborted).toHaveLength(1)
    expect(aborted[0]!.message).toContain(sender.transport.localId)
    // On `/o2/rpc/2.0.0` nothing is "reached": the length is declared in the prefix and
    // refused before the body is read (Phase 47.1).
    expect(aborted[0]!.message).toContain(`declares ${cap + 1} bytes, over the ${cap}-byte bound`)
  }, 60_000)

  it('delivers a frame of exactly the bound, and counts no refusal', async () => {
    const cap = 64 * 1024
    const [sender, receiver] = await Promise.all([peer(), peer({ maxMessageBytes: cap })])
    const to = await dial(sender, receiver)

    const exact = frame(cap)
    await sender.transport.send(to, exact)
    expect(await settles(() => receiver.received.length === 1, 10_000)).toBe(true)
    expect(receiver.received[0]).toEqual(exact)
    expect(receiver.transport.refusedInbound).toBe(0)
  }, 60_000)

  it('enforces the shipped default with no override anywhere', async () => {
    const receiverErrors = new ErrorCapture()
    const [sender, receiver] = await Promise.all([peer(), peer({}, receiverErrors)])
    const to = await dial(sender, receiver)

    const outcome = await sender.transport
      .send(to, frame(MAX_INBOUND_MESSAGE_BYTES + 1))
      .then(() => 'resolved' as const, () => 'rejected' as const)
    // Same reading at the shipped bound as at the overridden one — see above.
    //
    //
    // **Re-measured 2026-11-21 on `/o2/rpc/2.0.0` (Phase 47.1), and the pin moved from
    // `resolved` to `rejected`.** Six runs read `resolved` at first (load 15.28), and on
    // each the sender's stream already read `status === 'reset'` when `send` resolved:
    // the receiver refused at the 4-byte prefix and reset, and the framed write had
    // returned before the reset landed. `send` now treats a framed stream the receiver
    // reset as a failed send, and with that check six runs read `rejected` 6/6 (23-28 ms,
    // load 13.57). The gate's content is still the assertions below this one.
    expect(outcome).toBe('rejected')
    expect(await settles(() => receiver.received.length > 0, 1_000)).toBe(false)
    expect(receiver.transport.refusedInbound).toBe(1)
    // Refused **by name** on `/o2/rpc/2.0.0`: this project's `InboundTooLarge`, naming
    // the declared length, not a library error and not a delivery of a short message
    // (Phase 47.1, the NET-17 gate content).
    expect(
      await settles(() => receiverErrors.errors.some((e) => e.name === 'InboundTooLarge'), 5_000),
    ).toBe(true)
    const named = receiverErrors.errors.filter((e) => e.name === 'InboundTooLarge')
    expect(named).toHaveLength(1)
    expect(named[0]!.message).toContain(`declares ${MAX_INBOUND_MESSAGE_BYTES + 1} bytes`)

    // The 100 KiB block `fabric-node.node.test.ts` deliberately carries, restated
    // at the layer that owns the cap.
    const block = frame(100 * 1024)
    await sender.transport.send(to, block)
    expect(await settles(() => receiver.received.length === 1, 10_000)).toBe(true)
    expect(receiver.received[0]).toEqual(block)
    expect(receiver.transport.refusedInbound).toBe(1)
  }, 60_000)
})

/**
 * NET-08's second half — the per-message cap bounds one message, not one peer.
 *
 * Every message below is comfortably inside `maxMessageBytes`, so `refusedInbound`
 * has nothing to say about any of them. What the peer is doing is holding many of
 * them part-written at once, and the sum of those accumulations is what the
 * per-message cap cannot see.
 */
describe('NET-08 — one peer cannot hold an unbounded accumulation across many streams', () => {
  const CAP = 256 * 1024
  /** Under the cap, and under yamux's initial window. Both matter — see `holdOpen`. */
  const PER_STREAM = 200 * 1024
  const BUDGET = CAP * MAX_INBOUND_MESSAGES_IN_FLIGHT_PER_PEER

  it('refuses accumulation past the budget while every single message stays in limit', async () => {
    const [sender, receiver] = await Promise.all([peer(), peer({ maxMessageBytes: CAP })])
    const to = await dial(sender, receiver)

    // Enough streams that the sum clears the budget several times over, opened one
    // at a time so no burst reaches libp2p's early-stream ceiling.
    const streams = Math.ceil((BUDGET * 3) / PER_STREAM)
    for (let i = 0; i < streams; i++) await holdOpen(sender, to, PER_STREAM)

    expect(await settles(() => receiver.transport.refusedOverBudget > 0, 20_000)).toBe(true)

    // The load-bearing pair. A per-message counter that moved here would mean the
    // cap had refused these, and it has not: each message is 200 KiB against a
    // 256 KiB cap. The two counters answer different questions and this is where
    // the difference shows.
    expect(receiver.transport.refusedInbound).toBe(0)
    expect(receiver.transport.refusedOverBudget).toBeGreaterThan(0)
  }, 60_000)

  /**
   * The corroborating reading, and deliberately the *secondary* one.
   *
   * `arrayBuffers` is noisy — libp2p's own muxer buffers land in it too — so it is
   * not what stands between the tree and a regression; the counter above is. What it
   * adds is that the counter is not merely incrementing while the bytes pile up
   * anyway, which is the failure a counter alone cannot distinguish.
   *
   * It also reads high, and knowing why keeps the threshold honest: both peers live
   * in this one process, so `arrayBuffers` counts the *sender's* yamux buffers as
   * well as the receiver's accumulation. The reading is a difference between two
   * populations, not a measurement of the budget.
   *
   * Instrument: `process.memoryUsage().arrayBuffers`, delta across the offers, with
   * `collect()` forced either side. Measured 2026-07-30, three runs each, 32 streams
   * × 1.5 MiB against a 2 MiB cap and an 8 MiB budget:
   *
   *   - with the guard:    13.7 MB / 23.9 MB / 28.3 MB
   *   - with the single `budget.charge` line deleted:  65.4 MB / 64.9 MB / 71.7 MB
   *
   * The 40 MB threshold below is placed between those two populations. It is not
   * arithmetic over the budget and must not be re-derived as any.
   *
   * **Re-measured 2026-11-21 on `/o2/rpc/2.0.0` (Phase 47.1)**, because the threshold was
   * sited on the old reader and the default dial now reaches the framed one. Same
   * arrangement, `holdOpen` now writing a prefix that declares one byte more than it
   * sends, one-minute load 9.99-10.92 before and after every run on 32 cores:
   *
   *   - with the guard:    13.2 MB / 14.7 MB / 12.4 MB
   *   - with the framed reader's single `budget.charge` line deleted (ledger M13):
   *     54.9 MB / 58.5 MB / 56.9 MB
   *
   * 40 MiB still lies between the two populations, so it is kept.
   *
   * ## Why this reading is gated on host load, and how the gate was sited
   *
   * The noise named above has a direction: the sender's yamux buffers share this
   * process, and a contended host lets more of them sit unflushed while the offers
   * are made. So the *guarded* population drifts upward with load until it crosses a
   * threshold sited against a quiet host — the test then reports a defect that is not
   * in the code. It did exactly that twice on 2026-07-31 and once on 2026-08-01.
   *
   * The gate is sited by the same method as the 40 MB line: **between two measured
   * populations, never by arithmetic.** One-minute load average at the moment of the
   * run, on 8 cores:
   *
   *   - passed:  7.70 / 8.72 / 8.86 / 10.58 / 11.55
   *   - failed:  12.4 (twice, 2026-07-31) / 18.12 (2026-08-01)
   *
   * `LOAD_CEILING` sits at 12 — above every observed pass, below every observed
   * failure. It is not a safety margin and must not be nudged; widen it only by
   * adding readings to those two lists.
   *
   * The gate **skips loudly and never silently**, because a corroborating reading
   * that quietly disappears is worse than one that fails: the counter assertion in
   * the test above is what stands between the tree and a regression, and it is not
   * gated. What this test adds is that the counter is not merely incrementing while
   * the bytes pile up anyway — and that is a question a contended host cannot answer.
   */
  it('keeps retained bytes near its budget rather than near what the peer offered', async (ctx) => {
    const LOAD_CEILING = 12
    const load = loadavg()[0] ?? 0
    if (load >= LOAD_CEILING) {
      ctx.skip(
        `host load ${load.toFixed(2)} >= ${LOAD_CEILING}: arrayBuffers counts this ` +
          `process's sender-side yamux buffers too, and a contended host inflates them ` +
          `past a threshold sited on a quiet one. The counter assertion above is ` +
          `ungated and still ran. Re-run on a quieter host to take this reading.`,
      )
      return
    }

    const cap = 2 * 1024 * 1024
    const budget = cap * MAX_INBOUND_MESSAGES_IN_FLIGHT_PER_PEER
    const perStream = 1_536 * 1024
    const streams = 32
    const THRESHOLD = 40 * 1024 * 1024

    const [sender, receiver] = await Promise.all([peer(), peer({ maxMessageBytes: cap })])
    const to = await dial(sender, receiver)

    collect()
    const before = process.memoryUsage().arrayBuffers

    // One at a time, like the case above — a 32-stream burst reaches libp2p's
    // early-stream ceiling and tears the connection down, which is the NET-09 block's
    // subject and would silently substitute for this one's. Each offer is allowed to
    // fail: once the budget is spent the receiver resets the stream, and a write
    // racing that reset is expected to throw. What matters is that the bytes were
    // offered.
    for (let i = 0; i < streams; i++) await holdOpen(sender, to, perStream).catch(() => null)

    collect()
    const retained = process.memoryUsage().arrayBuffers - before

    // **The gate is checked again here, and the reason is a measured failure.**
    //
    // `loadavg()[0]` is a one-minute *average*, so it lags the contention it is meant
    // to stand for. Inside a full `--project node` run this file starts early, while
    // that average still reflects the quiet host the suite began on, and the load
    // arrives afterwards as the other 122 files spin up. Observed 2026-08-02: the suite
    // began at load 5.20, this case read **51,452,307 bytes against a 40 MiB
    // threshold**, and the same file passed 3 of 3 immediately afterwards in isolation.
    // A gate that only samples before the work cannot see that, because at the moment
    // it sampled the host really was quiet.
    //
    // So the reading is taken, and *then* the host is asked what it was doing while the
    // reading was taken. Skipping here rather than asserting is the same disposition the
    // gate above already has — this measurement is only meaningful on a quiet host,
    // because `arrayBuffers` counts this process's sender-side yamux buffers too and a
    // contended host inflates them. The counter assertion below is ungated and still
    // runs either way, so the bound itself is never left unmeasured.
    const loadAfter = loadavg()[0] ?? 0
    const contended = loadAfter >= LOAD_CEILING

    // Sited on the two measurements in the docblock rather than on arithmetic over
    // the budget. Read before the counter is asserted on, so that with the guard
    // removed this line is what goes red rather than the settle above it.
    //
    // Held back **only** when the host was contended while the reading was taken. The
    // two assertions after it are unconditional and run either way, so this skip costs
    // the byte figure and never the bound itself — which is the difference between a
    // gate and a hole.
    if (!contended) expect(retained).toBeLessThan(THRESHOLD)
    // The peer really did offer the bytes that would have been retained — an absent
    // sender satisfies the line above perfectly.
    expect(streams * perStream).toBeGreaterThan(4 * budget)
    expect(receiver.transport.refusedOverBudget).toBeGreaterThan(0)

    if (contended) {
      ctx.skip(
        `host load rose to ${loadAfter.toFixed(2)} >= ${LOAD_CEILING} during the ` +
          `measurement (${load.toFixed(2)} before it), so the ${retained} bytes read here ` +
          `include sender-side buffers inflated by contention. The refusal counter above ` +
          `was still asserted. Re-run on a quieter host to take the byte reading.`,
      )
    }
  }, 120_000)

  it('still delivers an in-limit message from the same peer once the budget frees up', async () => {
    const [sender, receiver] = await Promise.all([peer(), peer({ maxMessageBytes: CAP })])
    const to = await dial(sender, receiver)

    const streams = Math.ceil((BUDGET * 3) / PER_STREAM)
    for (let i = 0; i < streams; i++) await holdOpen(sender, to, PER_STREAM)
    expect(await settles(() => receiver.transport.refusedOverBudget > 0, 20_000)).toBe(true)

    // Finish what is still open, so the charges those calls hold are given back.
    for (const stream of holding.splice(0)) await stream.close().catch(() => {})

    const small = frame(1_024)
    await sender.transport.send(to, small)
    expect(
      await settles(() => receiver.received.some((m) => m.byteLength === small.byteLength), 20_000),
    ).toBe(true)
    expect(receiver.transport.refusedInbound).toBe(0)
  }, 60_000)
})

/**
 * NET-16 (D-07, D-18) — the old id is still offered by every default node, and still bounded.
 *
 * Each sender here is started with `rpcVersions: 'v1-only'`, which is what a node of an
 * older build offers — the deployed hosted node until its redeploy. The receiver is a
 * default node, so the code under test is the default node's `/o2/rpc/1.0.0` handler and
 * the unchanged stream-end reader behind it. These cases are what the ledger's V1a, V1b and
 * V1c plant into, and they retire with the old id (D-08).
 */
describe('NET-16 — /o2/rpc/1.0.0 is still offered, and still bounded (D-07)', () => {
  it('resets an old-id stream past an overridden cap, so the sender is told', async () => {
    const cap = 16 * 1024
    const [sender, receiver] = await Promise.all([
      peer({ rpcVersions: 'v1-only', sendTimeoutMs: 20_000 }),
      peer({ maxMessageBytes: cap }),
    ])
    const to = await dial(sender, receiver)
    const negotiated = recordDials(sender)

    const at = Date.now()
    const outcome = await sender.transport
      .send(to, frame(1024 * 1024))
      .then(() => 'resolved' as const, (cause: unknown) => cause)
    const elapsed = Date.now() - at

    expect(negotiated).toEqual([O2_RPC_PROTOCOL_V1])
    expect(outcome).not.toBe('resolved')
    expect(outcome).toBeInstanceOf(Error)
    expect(elapsed).toBeLessThan(5_000)
    expect(await settles(() => receiver.transport.refusedInbound === 1, 10_000)).toBe(true)
    expect(receiver.received).toEqual([])
  }, 60_000)

  it('refuses 8 MiB + 1 on the old id at the shipped default, delivering nothing', async () => {
    const [sender, receiver] = await Promise.all([peer({ rpcVersions: 'v1-only' }), peer()])
    const to = await dial(sender, receiver)
    const negotiated = recordDials(sender)

    // The sender's outcome is not pinned: this case is about the receiver's bound.
    await sender.transport.send(to, frame(MAX_INBOUND_MESSAGE_BYTES + 1)).catch(() => {})
    expect(negotiated).toEqual([O2_RPC_PROTOCOL_V1])
    expect(await settles(() => receiver.transport.refusedInbound === 1, 10_000)).toBe(true)
    expect(await settles(() => receiver.received.length > 0, 1_000)).toBe(false)
    expect(receiver.transport.refusedInbound).toBe(1)

    // Still serving on the old id afterwards.
    const block = frame(100 * 1024)
    await sender.transport.send(to, block)
    expect(await settles(() => receiver.received.length === 1, 10_000)).toBe(true)
    expect(receiver.received[0]).toEqual(block)
  }, 60_000)

  it('refuses old-id accumulation past the budget while every message stays in limit', async () => {
    const CAP = 256 * 1024
    const PER_STREAM = 200 * 1024
    const BUDGET = CAP * MAX_INBOUND_MESSAGES_IN_FLIGHT_PER_PEER
    const [sender, receiver] = await Promise.all([
      peer({ rpcVersions: 'v1-only' }),
      peer({ maxMessageBytes: CAP }),
    ])
    const to = await dial(sender, receiver)

    const streams = Math.ceil((BUDGET * 3) / PER_STREAM)
    for (let i = 0; i < streams; i++) await holdOpenV1(sender, to, PER_STREAM)

    expect(await settles(() => receiver.transport.refusedOverBudget > 0, 20_000)).toBe(true)
    expect(receiver.transport.refusedInbound).toBe(0)
    expect(receiver.transport.refusedOverBudget).toBeGreaterThan(0)
  }, 60_000)
})

/**
 * NET-16 (D-06, D-17; SC3) — a default node offers both ids, so a peer that offers only
 * `/o2/rpc/1.0.0` still exchanges requests with it in both directions.
 *
 * The `rpcVersions: 'v1-only'` peer stands in for the deployed hosted node until it is
 * redeployed on the new id (D-08). No hosted node is contacted or redeployed here: every
 * peer in these cases is a loopback node this file starts.
 */
describe('NET-16 — both versions are offered, so an /o2/rpc/1.0.0-only peer still interoperates', () => {
  /** An `RpcEndpoint` on `p` that echoes every request, closed in teardown. */
  function echoing(p: Peer): RpcEndpoint {
    const rpc = new RpcEndpoint(p.transport, { timeoutMs: 10_000 })
    rpc.serve(async (_from, body) => body)
    started.push({ stop: () => rpc.close() })
    return rpc
  }

  it('a /o2/rpc/1.0.0-only peer and a default peer answer each other’s requests in both directions', async () => {
    const [old, current] = await Promise.all([peer({ rpcVersions: 'v1-only' }), peer()])
    const oldId = await dial(current, old)
    const currentId = current.libp2p.peerId.toString()
    // Both sides, because each reply is a stream its responder dials.
    const dialledByOld = recordDials(old)
    const dialledByCurrent = recordDials(current)
    const [oldRpc, currentRpc] = [echoing(old), echoing(current)]

    expect(await currentRpc.request(oldId, { from: 'current' })).toEqual({ from: 'current' })
    expect(await oldRpc.request(currentId, { from: 'old' })).toEqual({ from: 'old' })

    // A request and a reply in each direction: two streams dialled by each side, every one
    // of them negotiated on the old id.
    expect(dialledByCurrent).toEqual([O2_RPC_PROTOCOL_V1, O2_RPC_PROTOCOL_V1])
    expect(dialledByOld).toEqual([O2_RPC_PROTOCOL_V1, O2_RPC_PROTOCOL_V1])
  }, 60_000)

  it('a default node offers both ids', async () => {
    const node = await peer()
    expect(node.libp2p.getProtocols()).toContain(O2_RPC_PROTOCOL)
    expect(node.libp2p.getProtocols()).toContain(O2_RPC_PROTOCOL_V1)
  }, 60_000)

  it('a /o2/rpc/2.0.0-only peer reaches a default peer on the new id', async () => {
    const [fresh, current] = await Promise.all([peer({ rpcVersions: 'v2-only' }), peer()])
    const currentId = await dial(fresh, current)
    const dialledByFresh = recordDials(fresh)
    const dialledByCurrent = recordDials(current)
    const [freshRpc] = [echoing(fresh), echoing(current)]

    expect(await freshRpc.request(currentId, { from: 'fresh' })).toEqual({ from: 'fresh' })
    expect(dialledByFresh).toEqual([O2_RPC_PROTOCOL])
    expect(dialledByCurrent).toEqual([O2_RPC_PROTOCOL])
  }, 60_000)
})

describe('NET-09 — a per-peer send gate, and the tear-down it exists to stop', () => {
  /**
   * The tear-down, reproduced. **This is the instrument the negative reading below
   * depends on**, so it runs first and must stay non-empty.
   *
   * The `MaxEarlyStreamsError` is raised on the **receiving** node's muxer, not on
   * the sender's rejected promise — measured 2026-07-29; the sender only ever sees
   * `StreamResetError` / `UnexpectedEOFError`, which name a symptom and not its
   * cause. So the assertion is on the receiver's `ErrorCapture`.
   */
  it('tears the connection down when the gate is widened to 32', async () => {
    const senderErrors = new ErrorCapture()
    const receiverErrors = new ErrorCapture()
    const [sender, receiver] = await Promise.all([
      peer({ maxConcurrentStreamsPerPeer: 32 }, senderErrors),
      peer({}, receiverErrors),
    ])
    const to = await dial(sender, receiver)

    const results = await Promise.allSettled(
      Array.from({ length: 32 }, () => sender.transport.send(to, frame(64))),
    )
    await settles(() => receiver.received.length === 32, 3_000)

    /**
     * The instrument read something. An empty capture here would make the paired
     * assertion in the next test worth nothing at all.
     *
     * **INSTRUMENTED 2026-08-27 after a CI failure this message could not explain.** On
     * GitHub Actions `ubuntu-latest` the capture was EMPTY — `expected 0 to be greater than
     * 0` — and the bare count named nothing: not how many messages arrived, not whether any
     * send was rejected, not what errors (if any) the receiver saw instead. Locally the file
     * passes 15/15, three runs of three.
     *
     * **The cause is deliberately not written.** Two readings fit: the tear-down did not
     * happen at all on that host (32 concurrent sends over a faster loopback may have been
     * admitted within the muxer's early-stream window), or it happened and the capture was
     * read before the error landed. They call for opposite fixes — the first means the
     * fixture no longer reproduces the condition, the second means the settle is racy — and
     * this repository has already buried two hypotheses whose arithmetic fit. So the next
     * occurrence reports which, and a reader gets a finding rather than a zero.
     */
    const describeCapture = (): string =>
      `the receiver captured NO error, so the tear-down this case reproduces did not reach ` +
      `the instrument.\n` +
      `  messages received: ${String(receiver.received.length)} of 32\n` +
      `  sends rejected:    ${String(results.filter((r) => r.status === 'rejected').length)} of 32\n` +
      `  errors captured:   ${receiverErrors.errors.length === 0 ? 'none' : receiverErrors.errors.map((e) => e.name).join(', ')}\n` +
      `  reading: all 32 received with none rejected means the muxer ADMITTED them and the ` +
      `condition did not occur; some rejected with no capture means it occurred and the ` +
      `capture was read too early.`

    expect(receiverErrors.errors.length, describeCapture()).toBeGreaterThan(0)
    const early = receiverErrors.errors.filter((e) => e.name === 'MaxEarlyStreamsError')
    expect(
      early.length,
      `errors were captured but none was MaxEarlyStreamsError: ` +
        `${receiverErrors.errors.map((e) => e.name).join(', ')}`,
    ).toBeGreaterThan(0)

    // And the damage: sends died and messages did not arrive.
    expect(results.filter((r) => r.status === 'rejected').length).toBeGreaterThan(0)
    expect(receiver.received.length).toBeLessThan(32)

    // **The runtime pin on libp2p's operative `maxEarlyStreams` default.**
    // `AbstractStreamMuxer`'s `init.maxEarlyStreams ?? 10`
    // (`@libp2p/utils/dist/src/abstract-stream-muxer.js:24`) is not exported and
    // has no importable form, so the denominator of the error it throws is the
    // only runtime read of the value available anywhere in this repository. It is
    // asserted here, in the same `it` that produced the error and off the same
    // captured object, because separate vitest files share no runtime state — a
    // pin placed in `constants.node.test.ts` could only re-read the `.d.ts` or
    // yamux's unread `defaultConfig`, which is exactly what this avoids.
    // `MAX_CONCURRENT_STREAMS_PER_PEER` was chosen to sit below it.
    //
    // The reproduction *is* the pin's instrument: if this stops reproducing, the
    // pin is gone with it, and that must be reported rather than absorbed.
    const denominator = /(\d+)\/(\d+)$/.exec(early[0]!.message)
    expect(denominator).not.toBeNull()
    expect(Number(denominator![2])).toBe(10)
    expect(MAX_CONCURRENT_STREAMS_PER_PEER).toBeLessThan(Number(denominator![2]))
  }, 60_000)

  it('delivers all 32 at the shipped bound, with no tear-down and the connection intact', async () => {
    const receiverErrors = new ErrorCapture()
    const [sender, receiver] = await Promise.all([peer(), peer({}, receiverErrors)])
    const to = await dial(sender, receiver)

    await Promise.all(Array.from({ length: 32 }, () => sender.transport.send(to, frame(64))))
    expect(await settles(() => receiver.received.length === 32, 20_000)).toBe(true)

    // The paired negative: the same harness that read a `MaxEarlyStreamsError` in
    // the test above reads none here. Admissible only because that test proved it
    // reads at all.
    expect(receiverErrors.errors.filter((e) => e.name === 'MaxEarlyStreamsError')).toEqual([])

    // Still connected, and a 33rd request afterwards still works.
    expect(sender.libp2p.getPeers().map((p) => p.toString())).toContain(to)
    await sender.transport.send(to, frame(64))
    expect(await settles(() => receiver.received.length === 33, 10_000)).toBe(true)

    // A bound on *concurrency*. It is NOT a bound on the cumulative count libp2p's
    // `earlyStreams` accumulates within its pre-listener window — that array is
    // never decremented on stream close, so 32 streams were still opened in total.
    // The lower bound matters as much as the upper: `<= 8` alone would pass if the
    // burst had never happened.
    expect(sender.transport.peakStreamsTo(to)).toBeLessThanOrEqual(MAX_CONCURRENT_STREAMS_PER_PEER)
    expect(sender.transport.peakStreamsTo(to)).toBeGreaterThanOrEqual(2)
  }, 60_000)

  it('gates two peers independently, so a second peer adds throughput', async () => {
    const [sender, first, second] = await Promise.all([peer(), peer(), peer()])
    const [toFirst, toSecond] = await Promise.all([dial(sender, first), dial(sender, second)])

    await Promise.all([
      ...Array.from({ length: 32 }, () => sender.transport.send(toFirst, frame(64))),
      ...Array.from({ length: 32 }, () => sender.transport.send(toSecond, frame(64))),
    ])
    expect(
      await settles(() => first.received.length === 32 && second.received.length === 32, 20_000),
    ).toBe(true)

    for (const to of [toFirst, toSecond]) {
      expect(sender.transport.peakStreamsTo(to)).toBeLessThanOrEqual(MAX_CONCURRENT_STREAMS_PER_PEER)
      expect(sender.transport.peakStreamsTo(to)).toBeGreaterThanOrEqual(2)
    }
  }, 60_000)

  it('refuses past the queue bound at once, naming this node, rather than waiting', async () => {
    const [sender, receiver] = await Promise.all([
      peer({ maxQueuedSendsPerPeer: 4, sendTimeoutMs: 20_000 }),
      peer(),
    ])
    const to = await dial(sender, receiver)

    // 8 in flight + 4 queued = 12 admitted; the 13th onward are refused.
    const started = Date.now()
    const results = await Promise.allSettled(
      Array.from({ length: 24 }, () => sender.transport.send(to, frame(64))),
    )
    const refusals = results
      .filter((r) => r.status === 'rejected')
      .map((r) => (r as PromiseRejectedResult).reason as unknown)

    expect(refusals.length).toBeGreaterThan(0)
    for (const refusal of refusals) {
      expect(refusal).toBeInstanceOf(SendRefused)
      const named = refusal as SendRefused
      expect(named.by).toBe(sender.transport.localId)
      expect(named.to).toBe(to)
      // Names both bounds and the current depth, so an operator reads it whole.
      expect(named.message).toContain(`${MAX_CONCURRENT_STREAMS_PER_PEER}`)
      expect(named.message).toContain('4 sends queued')
    }

    // "It rejected eventually" and "it refused at once" are different guarantees
    // and only the second is a usable signal.
    //
    // Both populations, in the form the sibling at `:334` already uses. Measured
    // 2026-08-01 over 19 runs of this file alone, 1-min load 10.3→11.5 on 8 cores:
    // the whole burst settles in **8–14 ms**. One further reading of **36 ms** was
    // taken with this file sharing a vitest process with another spec — worth
    // recording, because it is 2.6× the single-file maximum and is the closest thing
    // to a tail this bound has. The other population is the 20 s send timeout
    // configured above: what this reads the day the gate starts queueing instead of
    // refusing. 5 s is ~139× the worst reading seen under contention and 4× under the
    // control, so it separates the two without sitting near either.
    expect(Date.now() - started).toBeLessThan(5_000)
  }, 60_000)

  it('does not strand a send parked behind the gate when the transport stops', async () => {
    const [sender, receiver] = await Promise.all([
      peer({ maxQueuedSendsPerPeer: 64, sendTimeoutMs: 60_000 }),
      peer(),
    ])
    const to = await dial(sender, receiver)

    // A big enough payload that the first eight are still in flight when `stop`
    // lands, so there is genuinely something parked behind the gate.
    const results = Array.from({ length: 40 }, () => sender.transport.send(to, frame(512 * 1024)))
    const settledResults = results.map((p) => p.then(() => 'ok' as const, (e: unknown) => e))
    await sender.transport.stop()

    const outcomes = await Promise.all(settledResults)
    const stopped = outcomes.filter(
      (o) => o instanceof Error && o.message === 'transport stopped',
    )
    expect(stopped.length).toBeGreaterThan(0)
    // A shutdown is not this node's admission bound refusing.
    expect(outcomes.some((o) => o instanceof SendRefused)).toBe(false)
  }, 60_000)
})

/**
 * NET-09 criterion 5, on the real stack — the refusal survives its trip through
 * `RpcEndpoint`, and the contrast case survives with it.
 *
 * The unit-level cases live in `packages/net/src/rpc.test.ts` and
 * `packages/net/src/churn.test.ts`, where the `RpcFailure` is constructed
 * directly. These two are the same distinction produced by a real transport: one
 * refusal from this node's own gate, one dial to a peer that was never dialled.
 */
describe('NET-09 — a gate refusal and a dead peer, told apart over the real transport', () => {
  it('surfaces this node’s own gate refusal as RpcFailure{send-refused}, naming this node', async () => {
    const [sender, receiver] = await Promise.all([peer({ maxQueuedSendsPerPeer: 1 }), peer()])
    const to = await dial(sender, receiver)

    // Short budget: the requests that *do* get sent have no handler to answer
    // them, so they cost their own timeout. Only the refusals are the subject.
    const rpc = new RpcEndpoint(sender.transport, { timeoutMs: 3_000 })
    try {
      const settled = await Promise.allSettled(
        Array.from({ length: 24 }, () => rpc.request(to, { probe: true })),
      )
      const refusals = settled
        .filter((r) => r.status === 'rejected')
        .map((r) => (r as PromiseRejectedResult).reason)
        .filter((e): e is RpcFailure => e instanceof RpcFailure)
        .filter((e) => e.detail.kind === 'send-refused')

      expect(refusals.length).toBeGreaterThan(0)
      for (const refusal of refusals) {
        const detail = refusal.detail
        if (detail.kind !== 'send-refused') continue
        expect(detail.by).toBe(sender.transport.localId)
        expect(detail.to).toBe(to)
      }
    } finally {
      rpc.close()
    }
  }, 60_000)

  it('keeps a request to a never-dialled peer as RpcFailure{send-failed}', async () => {
    const [sender, stranger] = await Promise.all([peer(), peer()])
    // Deliberately not dialled: `send` will reject out of `dialProtocol`, which is
    // the route a genuinely dead receiver takes. It must NOT be attributed to this
    // node — that is the misattribution criterion 5 exists to remove, pointed the
    // other way.
    const to = stranger.libp2p.peerId.toString()

    const rpc = new RpcEndpoint(sender.transport, { timeoutMs: 10_000 })
    try {
      const failure = await rpc.request(to, { probe: true }).then(
        () => null,
        (cause: unknown) => cause,
      )
      expect(failure).toBeInstanceOf(RpcFailure)
      expect((failure as RpcFailure).detail.kind).toBe('send-failed')
    } finally {
      rpc.close()
    }
  }, 60_000)
})

/**
 * NET-16 / D-19 — the five `lpStream` traps (47.1-RESEARCH "Common Pitfalls" 1-3 and 9),
 * each with its own case. `readFramed` configures around each one rather than trusting the
 * library default; each case below is the one that goes red when that mitigation is removed.
 */
describe('NET-16 — the five lpStream traps, each closed and each watched (D-19)', () => {
  /**
   * Trap 1 (Pitfall 1): the library's read buffer defaults to 4 194 304 bytes, half the
   * shipped bound, so a legal message above 4 MiB would be refused as an overflow.
   */
  it('delivers exactly MAX_INBOUND_MESSAGE_BYTES at the shipped default', async () => {
    const receiverErrors = new ErrorCapture()
    const [sender, receiver] = await Promise.all([peer(), peer({}, receiverErrors)])
    const to = await dial(sender, receiver)

    const whole = frame(MAX_INBOUND_MESSAGE_BYTES)
    const failed = await sender.transport.send(to, whole).then(
      () => null,
      (cause: unknown) => cause,
    )
    const counted = (): number =>
      Object.values(refusals(receiver)).reduce((sum, n) => sum + n, 0)
    await settles(() => receiver.received.length === 1 || counted() > 0, 20_000)
    // Read first, so a red names the refusal that fired rather than only the send outcome.
    expect(
      receiverErrors.errors.filter((e) => e.name === 'InboundTooLarge').map((e) => e.message),
    ).toEqual([])
    expect(failed).toBeNull()
    expect(refusals(receiver)).toEqual({
      refusedInbound: 0,
      refusedOverBudget: 0,
      refusedTruncated: 0,
      refusedTrailing: 0,
    })
    expect(receiver.received[0]!.byteLength).toBe(MAX_INBOUND_MESSAGE_BYTES)
    // Compared as buffers: `toEqual` walks 8 MiB element by element and took 22 s, while the
    // send and the delivery together took 94 ms (measured 2026-11-21).
    expect(Buffer.from(receiver.received[0]!).equals(Buffer.from(whole))).toBe(true)
  }, 60_000)

  /**
   * Trap 2 (Pitfall 2): the varint decoder throws `RangeError` for "incomplete" and "too
   * long" alike, and `lpStream` reads every `RangeError` as "read another byte". A run of
   * `0x80` bytes would wait for the read deadline (20 s by default), not 2 s.
   */
  it('refuses a length prefix longer than the bound can need', async () => {
    const receiverErrors = new ErrorCapture()
    const [sender, receiver] = await Promise.all([peer(), peer({}, receiverErrors)])
    const to = await dial(sender, receiver)

    const stream = await openRaw(sender, to, O2_RPC_PROTOCOL)
    await writeOpen(stream, new Uint8Array(64 * 1024).fill(0x80))

    await settles(() => receiver.transport.refusedInbound === 1, 2_000)
    expect(refusals(receiver)).toEqual({
      refusedInbound: 1,
      refusedOverBudget: 0,
      refusedTruncated: 0,
      refusedTrailing: 0,
    })
    expect(receiver.received).toEqual([])
    const named = receiverErrors.errors.filter((e) => e.name === 'InboundTooLarge')
    expect(named).toHaveLength(1)
    expect(named[0]!.message).toContain('length prefix longer than')
  }, 60_000)

  /**
   * Trap 3 (Pitfall 3): once the budget listener aborts the stream, `lp.read()` rejects
   * with the library's end-of-stream error, not with the reason. Without the local record
   * checked first, every over-budget refusal would be counted as a truncation.
   *
   * The arrangement is the accumulation case's: prefixed `holdOpen` streams, 200 KiB each
   * against a 256 KiB cap. The counters are read before teardown closes the held streams.
   */
  it('counts an accumulation it aborted itself as over budget, never as truncated', async () => {
    const CAP = 256 * 1024
    const PER_STREAM = 200 * 1024
    const BUDGET = CAP * MAX_INBOUND_MESSAGES_IN_FLIGHT_PER_PEER
    const [sender, receiver] = await Promise.all([peer(), peer({ maxMessageBytes: CAP })])
    const to = await dial(sender, receiver)

    const streams = Math.ceil((BUDGET * 3) / PER_STREAM)
    for (let i = 0; i < streams; i++) await holdOpen(sender, to, PER_STREAM)

    // Either count ends the wait, so a misclassification reads red at once, not at 20 s.
    await settles(
      () => receiver.transport.refusedOverBudget > 0 || receiver.transport.refusedTruncated > 0,
      20_000,
    )
    // One object, so a red shows the truncation count that took the refusals instead.
    const read = refusals(receiver)
    expect({ ...read, refusedOverBudget: receiver.transport.refusedOverBudget > 0 }).toEqual({
      refusedInbound: 0,
      refusedOverBudget: true,
      refusedTruncated: 0,
      refusedTrailing: 0,
    })
  }, 60_000)

  /**
   * Trap 4: `lpStream` writes `maxLengthLength` into the options object it is given, so
   * one object shared between reads, or between transports, would carry one read's
   * settings into the next. Sequential sends to one receiver, then a 64 KiB-capped and a
   * default receiver in the same process, each read with its own bound.
   */
  it('reads each framed stream with an options object of its own, which lpStream writes into', async () => {
    const cap = 64 * 1024
    const [sender, receiver, capped] = await Promise.all([
      peer(),
      peer(),
      peer({ maxMessageBytes: cap }),
    ])
    const to = await dial(sender, receiver)
    const toCapped = await dial(sender, capped)

    const outcome = async (target: string, message: Uint8Array<ArrayBuffer>): Promise<unknown> =>
      sender.transport.send(target, message).then(
        () => null,
        (cause: unknown) => cause,
      )
    const first = frame(1_024)
    const second = frame(2_048)
    const atCap = frame(cap)
    const whole = frame(MAX_INBOUND_MESSAGE_BYTES)
    const outcomes = [
      await outcome(to, first),
      await outcome(to, second),
      await outcome(toCapped, atCap),
      await outcome(to, whole),
    ]
    const counted = (p: Peer): number => Object.values(refusals(p)).reduce((s, n) => s + n, 0)
    await settles(
      () =>
        (receiver.received.length === 3 && capped.received.length === 1) ||
        counted(receiver) + counted(capped) > 0,
      20_000,
    )
    // The counters first, so a red names the arm that refused a read.
    const zero = { refusedInbound: 0, refusedOverBudget: 0, refusedTruncated: 0, refusedTrailing: 0 }
    expect({ receiver: refusals(receiver), capped: refusals(capped) }).toEqual({
      receiver: zero,
      capped: zero,
    })
    expect(outcomes).toEqual([null, null, null, null])
    expect(receiver.received.slice(0, 2)).toEqual([first, second])
    expect(capped.received).toEqual([atCap])
    expect(receiver.received).toHaveLength(3)
    expect(Buffer.from(receiver.received[2]!).equals(Buffer.from(whole))).toBe(true)
  }, 60_000)

  /**
   * Trap 5 (Pitfall 9): the reader returns at the declared length, not at the end of the
   * stream. Closing only the write side afterwards leaves the read side open, and bytes the
   * peer writes later land in a buffer whose budget was already released (probe P1:
   * 4 195 306 bytes arrived after close, `readStatus=readable`).
   *
   * The observable is the receiver's own stream: once the frame is delivered, no stream on
   * the fabric id from this sender may still read `readable`.
   */
  it('closes its read side after the frame, so a peer cannot keep writing past a released budget', async () => {
    const [sender, receiver] = await Promise.all([peer(), peer()])
    const to = await dial(sender, receiver)

    const stream = await openRaw(sender, to, O2_RPC_PROTOCOL)
    await writeOpen(stream, rawFrame(1000, 1000))
    expect(await settles(() => receiver.received.length === 1, 10_000)).toBe(true)

    const readable = (): number =>
      receiver.libp2p
        .getConnections(sender.libp2p.peerId)
        .flatMap((c) => c.streams)
        .filter((s) => s.protocol === O2_RPC_PROTOCOL && s.readStatus === 'readable').length
    expect(await settles(() => readable() === 0, 2_000)).toBe(true)

    // The sender keeps writing on the same stream. Bounded, because a write into a closed
    // read side may be refused or may wait on a window that never opens.
    await Promise.race([
      writeOpen(stream, frame(4 * 1024 * 1024)).catch(() => {}),
      new Promise((r) => setTimeout(r, 2_000)),
    ])
    await new Promise((r) => setTimeout(r, 250))
    expect(receiver.received).toHaveLength(1)
    expect(refusals(receiver)).toEqual({
      refusedInbound: 0,
      refusedOverBudget: 0,
      refusedTruncated: 0,
      refusedTrailing: 0,
    })
  }, 60_000)

  /**
   * D-05, one frame per direction: bytes that arrive with the frame, after its declared
   * end, are refused by name and the frame is not delivered (probe P4: 49 152 bytes
   * trailed). They are written in the SAME buffer as the frame, so they arrive in the
   * frame's own `message` event; bytes written after the read side closed are trap 5's.
   */
  it('refuses a frame followed by more bytes on the same stream', async () => {
    const [sender, receiver] = await Promise.all([peer(), peer()])
    const to = await dial(sender, receiver)

    const head = rawFrame(1000, 1000)
    const bytes = new Uint8Array(head.byteLength + 1_024)
    bytes.set(head, 0)
    bytes.fill(0x5a, head.byteLength)
    const stream = await openRaw(sender, to, O2_RPC_PROTOCOL)
    stream.send(bytes)
    await stream.close().catch(() => {})

    await settles(
      () =>
        receiver.received.length > 0 ||
        Object.values(refusals(receiver)).some((n) => n > 0),
      5_000,
    )
    expect(refusals(receiver)).toEqual({
      refusedInbound: 0,
      refusedOverBudget: 0,
      refusedTruncated: 0,
      refusedTrailing: 1,
    })
    expect(receiver.received).toEqual([])

    const small = frame(1_024)
    await sender.transport.send(to, small)
    expect(await settles(() => receiver.received.length === 1, 10_000)).toBe(true)
    expect(receiver.received).toEqual([small])
    expect(receiver.transport.refusedTrailing).toBe(1)
  }, 60_000)
})

/**
 * 47.1-GAPS G1 — every rejection of `send` is an `Error`, never a stream event.
 *
 * An enrolment request once failed with `rpc send … failed: [object Event]`. Several awaits
 * in `send` wait on a stream event through `pEvent` with `rejectionEvents: ['close']`, and
 * such a wait rejects with the `close` event itself when the stream closes first:
 * `lpStream`'s write (47.1-01, measured) and `AbstractStream.close()`, which waits on `idle`
 * and `drain` (read in `@libp2p/utils` 7.3.0, `abstract-stream.js`). The lane occurrence was
 * under host load and was not reproduced, so these cases drive the two shapes directly: the
 * dialled stream's `close` rejects with an event that carries an error, which is the shape
 * of `@libp2p/interface`'s `StreamCloseEvent` (`events.js`), and the dial rejects with an
 * event that carries none.
 */
describe('47.1-GAPS G1 — send rejects with an Error, never with a stream event', () => {
  it('rejects with the error a close event carries, not with the event', async () => {
    const [sender, receiver] = await Promise.all([peer(), peer()])
    const to = await dial(sender, receiver)
    const inner = new Error('the receiver reset the stream')
    const original = sender.libp2p.dialProtocol.bind(sender.libp2p)
    sender.libp2p.dialProtocol = (async (...args: Parameters<Libp2p['dialProtocol']>) => {
      const stream = await original(...args)
      stream.close = async (): Promise<void> =>
        Promise.reject(Object.assign(new Event('close'), { error: inner }))
      return stream
    }) as Libp2p['dialProtocol']

    const cause = await sender.transport.send(to, frame(1_024)).then(
      () => null,
      (c: unknown) => c,
    )
    expect(cause).toBe(inner)
  }, 60_000)

  it('names an event that carries no error, so an rpc failure never reads [object Event]', async () => {
    const [sender, receiver] = await Promise.all([peer(), peer()])
    const to = await dial(sender, receiver)
    sender.libp2p.dialProtocol = (async () =>
      Promise.reject(new Event('close'))) as unknown as Libp2p['dialProtocol']

    const cause = await sender.transport.send(to, frame(1_024)).then(
      () => null,
      (c: unknown) => c,
    )
    expect(cause).toBeInstanceOf(Error)
    expect((cause as Error).message).toContain("a 'close' event")

    const rpc = new RpcEndpoint(sender.transport, { timeoutMs: 10_000 })
    try {
      const failure = await rpc.request(to, { probe: true }).then(
        () => null,
        (c: unknown) => c,
      )
      expect(failure).toBeInstanceOf(RpcFailure)
      expect((failure as RpcFailure).message).not.toContain('[object Event]')
      expect((failure as RpcFailure).message).toContain("a 'close' event")
    } finally {
      rpc.close()
    }
  }, 60_000)
})

/**
 * NET-17 — the gate above runs on one js-libp2p family, not on two copies of its vocabulary.
 *
 * A single-package bump of a family member nests a second `@libp2p/interface` beside the
 * members that ask for a newer one than the manifests pin (measured 2026-08-31 on dependabot's
 * lone `identify` bump: 24 type errors). That is a different defect from the truncation the
 * 2026-08-31 family bump was reverted for. Before Phase 47.1 the lock held two copies of
 * `@libp2p/interface` (3.2.5 and 3.3.0) and two of `@libp2p/crypto` (5.1.22 and 5.1.23), nested
 * under `packages/cloudflare`. This case reads the lock, not `node_modules`, so it states what
 * `npm ci` installs on every host.
 */
describe('NET-17 — the gate runs on one js-libp2p family', () => {
  it('resolves one @libp2p/interface and one @libp2p/crypto, at 5.2.0 or later, across the whole install', () => {
    const lock = JSON.parse(
      readFileSync(new URL('../../../package-lock.json', import.meta.url), 'utf8'),
    ) as { packages: Record<string, { version?: string }> }
    const versionsOf = (name: string): string[] => {
      const found = new Set<string>()
      for (const [key, entry] of Object.entries(lock.packages)) {
        if (key.endsWith(`node_modules/${name}`) && entry.version !== undefined) {
          found.add(entry.version)
        }
      }
      return [...found].sort()
    }
    const iface = versionsOf('@libp2p/interface')
    const crypto = versionsOf('@libp2p/crypto')
    // 47.2-08: every moved family member asks for `@libp2p/utils ^7.4.6`, so a bump that leaves
    // the exact 7.4.5 pins behind nests a second copy. TDL1 plants one in the lock.
    const utils = versionsOf('@libp2p/utils')
    expect(iface).toHaveLength(1)
    expect(crypto).toHaveLength(1)
    expect(utils).toHaveLength(1)
    const [major = 0, minor = 0, patch = 0] = (crypto[0] ?? '0.0.0').split('.').map(Number)
    expect(major * 1e6 + minor * 1e3 + patch).toBeGreaterThanOrEqual(5 * 1e6 + 2 * 1e3)
  })
})
