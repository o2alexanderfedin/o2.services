import { MemoryNetwork, SendRefused, decodeCanonical, encodeCanonical } from '@o2/core'
import type { CanonicalValue, Transport } from '@o2/core'
import { describe, expect, it } from 'vitest'
import { EgressRefusal } from './egress.ts'
import { RpcEndpoint, RpcFailure } from './rpc.ts'

/**
 * NET-09 — `RpcEndpoint.request` discriminates on the *thrown type*, not on
 * `send-failed`.
 *
 * `RpcEndpoint` has had no spec file of its own; its `send-failed` behaviour is
 * asserted inside `egress.test.ts`, which must stay green because an
 * `EgressRefusal` keeps classifying `send-failed` under this plan. This file
 * exists for the one distinction that plan adds: a `SendRefused` — the marker a
 * `Transport` raises to say *this node* declined — becomes `send-refused`, and
 * every other rejection of `Transport.send` stays `send-failed`.
 *
 * The reason the discriminator cannot be `send-failed` itself is mechanical:
 * `request`'s `.catch` is bare, and `Libp2pTransport.send` awaits `dialProtocol`,
 * so a dead receiver arrives by exactly the same route as a gate refusal.
 */

/** A transport whose `send` always rejects with whatever it was given. */
function rejectingTransport(cause: unknown): Transport {
  return {
    localId: 'local',
    send: async () => {
      throw cause
    },
    onMessage: () => () => {},
    peers: [],
  }
}

async function failureOf(transport: Transport, body: CanonicalValue): Promise<unknown> {
  const rpc = new RpcEndpoint(transport, { timeoutMs: 5_000 })
  try {
    return await rpc.request('remote', body).then(
      () => null,
      (cause: unknown) => cause,
    )
  } finally {
    rpc.close()
  }
}

describe('RpcEndpoint.request — send rejections, by kind', () => {
  it('reports a SendRefused as send-refused, carrying the refusing node', async () => {
    const refusal = new SendRefused('local refused a send to remote: gate full', {
      to: 'remote',
      by: 'local',
      reason: 'per-peer-stream-budget',
    })
    const failure = await failureOf(rejectingTransport(refusal), { hello: 'world' })

    expect(failure).toBeInstanceOf(RpcFailure)
    const detail = (failure as RpcFailure).detail
    expect(detail.kind).toBe('send-refused')
    if (detail.kind !== 'send-refused') return
    expect(detail.to).toBe('remote')
    expect(detail.by).toBe('local')
    // NET-13 — the literal survives the flattening. `detail` below is English and a
    // caller can only substring-match it; this field is what a caller branches on.
    expect(detail.reason).toBe('per-peer-stream-budget')
    expect(detail.detail).toContain('gate full')
    // The rendered message names the refusing node, so a log line is readable.
    expect((failure as RpcFailure).message).toContain('local')
  })

  it('reports every other send rejection as send-failed, unchanged', async () => {
    const failure = await failureOf(
      rejectingTransport(new Error('Can not dial remote: no valid addresses')),
      { hello: 'world' },
    )

    expect(failure).toBeInstanceOf(RpcFailure)
    const detail = (failure as RpcFailure).detail
    // This is the dead-peer case. `Libp2pTransport.send` awaits `dialProtocol`,
    // so an unreachable peer rejects here — and it must NOT be attributed to this
    // node. Widening the branch onto `send-failed` would do exactly that.
    expect(detail.kind).toBe('send-failed')
    if (detail.kind !== 'send-failed') return
    expect(detail.to).toBe('remote')
    expect(detail.detail).toContain('no valid addresses')
  })

  it('reports a non-Error rejection as send-failed too', async () => {
    const failure = await failureOf(rejectingTransport('nope'), { hello: 'world' })
    expect((failure as RpcFailure).detail.kind).toBe('send-failed')
  })
})

/**
 * A transport whose delivery side the test drives.
 *
 * `rejectingTransport` above cannot express any of this: it never delivers, so it
 * cannot say *who* a frame came from. Correlation is the whole subject here, and the
 * sender's identity is the half the endpoint used to discard.
 */
interface ScriptedTransport extends Transport {
  /** Frames handed to `send`, in order. */
  readonly sent: readonly { readonly to: string; readonly bytes: Uint8Array<ArrayBuffer> }[]
  /** Deliver `frame` to the endpoint as if it arrived from `from`. */
  deliver(from: string, frame: CanonicalValue): void
}

function scriptedTransport(): ScriptedTransport {
  let handler: ((from: string, message: Uint8Array<ArrayBuffer>) => void) | null = null
  const sent: { to: string; bytes: Uint8Array<ArrayBuffer> }[] = []
  return {
    localId: 'A',
    sent,
    send: async (to, bytes) => {
      sent.push({ to, bytes })
    },
    onMessage: (installed) => {
      handler = installed
      return () => {
        handler = null
      }
    },
    peers: [],
    deliver(from, frame) {
      const encoded = encodeCanonical(frame)
      if (!encoded.ok) throw new Error(`test frame not encodable: ${JSON.stringify(encoded.error)}`)
      handler?.(from, encoded.bytes)
    },
  }
}

/** The id the endpoint issued for its most recent request, read off the wire. */
function idOfLastRequest(transport: ScriptedTransport): number {
  const last = transport.sent.at(-1)
  if (last === undefined) throw new Error('no request was sent')
  const frame = decodeCanonical(last.bytes) as { readonly [k: string]: CanonicalValue }
  return frame['id'] as number
}

/**
 * A reply's identity is (who answered, which request) — never the request number
 * alone.
 *
 * Ids are a per-endpoint counter, and every `RemoteExecutor` in a job shares one
 * endpoint, so a sibling's id is one increment away and guessing one is trivial. When
 * correlation was keyed on the id alone, any peer that could reach this node could
 * answer a request it was never sent, and first frame won — enough to forge N-version
 * agreement out of one machine.
 */
describe('RpcEndpoint — a reply is matched against the peer it was requested from', () => {
  it('ignores a res frame from a peer other than the request destination', async () => {
    const transport = scriptedTransport()
    const rpc = new RpcEndpoint(transport, { timeoutMs: 5_000 })
    try {
      const pending = rpc.request('B', { ask: 'sum' })
      const id = idOfLastRequest(transport)

      transport.deliver('C', { k: 'res', id, body: 'FORGED-BY-C' })
      transport.deliver('B', { k: 'res', id, body: 'ANSWERED-BY-B' })

      // A positive assertion, so it cannot pass by everything having gone quiet.
      expect(await pending).toBe('ANSWERED-BY-B')
    } finally {
      rpc.close()
    }
  })

  it('times out rather than resolving with a forgery when the destination stays silent', async () => {
    const transport = scriptedTransport()
    const rpc = new RpcEndpoint(transport, { timeoutMs: 25 })
    try {
      const pending = rpc.request('B', { ask: 'sum' })
      transport.deliver('C', { k: 'res', id: idOfLastRequest(transport), body: 'FORGED-BY-C' })

      const failure = await pending.then(
        (value: CanonicalValue) => value,
        (cause: unknown) => cause,
      )
      expect(failure).toBeInstanceOf(RpcFailure)
      const detail = (failure as RpcFailure).detail
      expect(detail.kind).toBe('timeout')
      if (detail.kind !== 'timeout') return
      expect(detail.to).toBe('B')
    } finally {
      rpc.close()
    }
  })

  it('still resolves an ordinary round trip, so the key stays reachable', async () => {
    const transport = scriptedTransport()
    const rpc = new RpcEndpoint(transport, { timeoutMs: 5_000 })
    try {
      const pending = rpc.request('B', { ask: 'sum' })
      transport.deliver('B', { k: 'res', id: idOfLastRequest(transport), body: { sum: 42 } })
      expect(await pending).toEqual({ sum: 42 })
    } finally {
      rpc.close()
    }
  })
})

/**
 * A reply this node could not encode, answered rather than left to expire.
 *
 * `#encode`'s own comment says a frame that cannot be encoded is a programming error
 * in this package and must **fail loudly rather than send a partial frame**. It sat
 * inside a `catch` written for a *send* failure, two lines below that comment, and
 * was swallowed there. Nothing was sent, nothing was recorded — the module is pure
 * and has no logger — and the requester waited out its whole budget and was told the
 * request had timed out. A defect in this node's own encoder, filed as the network
 * being slow.
 *
 * The budget here is deliberately short. It is not a timing bound: the assertion is
 * that the request **resolves** rather than rejecting, and 150 ms only decides how
 * long the failing case takes to prove itself. `timeoutMs` at the default 30 s would
 * assert exactly the same thing and take 200× longer to do it.
 */
describe('RpcEndpoint — a reply that will not encode comes back named, not as a timeout', () => {
  /** A pair of endpoints on one in-process network. B serves, A asks. */
  function pair(timeoutMs: number) {
    const network = new MemoryNetwork()
    const server = new RpcEndpoint(network.connect('B'), { timeoutMs: 5_000 })
    const client = new RpcEndpoint(network.connect('A'), { timeoutMs })
    return {
      server,
      client,
      close: () => {
        client.close()
        server.close()
      },
    }
  }

  it('answers with the encoder\'s own account of what it refused, naming the field', async () => {
    const { server, client, close } = pair(150)
    // A handler that did its job and produced a value DAG-CBOR will not accept. The
    // spec is explicit that NaN and the infinities "must not be accepted", so this is
    // the ordinary shape of the defect rather than a contrived one.
    server.serve(async () => ({ total: Number.POSITIVE_INFINITY, rows: 3 }))
    try {
      const reply = await client.request('B', { ask: 'sum' }).then(
        (value: CanonicalValue) => value,
        (cause: unknown) => cause,
      )

      // Not an `RpcFailure{kind:'timeout'}` — that is the defect, and it is what this
      // line fails on when the encode throw goes back inside the send `catch`.
      expect(reply).not.toBeInstanceOf(RpcFailure)

      const record = reply as { readonly error?: unknown }
      expect(typeof record.error).toBe('string')
      const text = String(record.error)
      // The text, not merely the shape. Each clause is a different question a reader
      // has at 3am: whose fault, what kind of fault, and which field.
      expect(text).toContain('reply')
      expect(text).toContain('rpc frame not encodable')
      expect(text).toContain('non-finite-float')
      expect(text).toContain('body.total')
      expect(text).toContain('Infinity')
    } finally {
      close()
    }
  })

  it('still releases afterSent, because the frame has settled either way', async () => {
    const { server, client, close } = pair(150)
    let released = 0
    server.serve(async () => ({
      body: { total: Number.NaN } as CanonicalValue,
      afterSent: () => {
        released += 1
      },
    }))
    try {
      // Deliberately indifferent to how the request settles. This case is only about
      // the callback, so that the two claims fail separately and each names its own
      // subject rather than one masking the other.
      await client.request('B', { ask: 'sum' }).catch(() => undefined)

      // `serveAgent` holds a sovereign task's egress registration on this callback. A
      // reply that could not be encoded is a frame that has settled — it will never
      // go out — so the registration must be released, or an unencodable reply becomes
      // an unbounded leak with a rare trigger.
      expect(released).toBe(1)
    } finally {
      close()
    }
  })

  it('leaves an encodable reply untouched', async () => {
    const { server, client, close } = pair(150)
    server.serve(async () => ({ total: 7, rows: 3 }))
    try {
      expect(await client.request('B', { ask: 'sum' })).toEqual({ total: 7, rows: 3 })
    } finally {
      close()
    }
  })
})

/**
 * 47-GAPS B9(b): a reply that arrives after its request timed out is dropped in silence.
 *
 * `#receive` is subscribed as `void this.#receive(...)`, so anything it throws on a late frame
 * has no caller left and becomes an unhandled rejection (`rpc.ts`, the `late or duplicate
 * reply` line). `late-combine.node.test.ts` reads that with real paused processes, and every
 * one of its readings can be skipped on a loaded host. This case reads the same line with no
 * process and no clock race: the request times out first, and only then is its reply delivered.
 *
 * The listener is the runtime's own: `process` in Node, the global `unhandledrejection` event in
 * a browser engine. Each rejection's reason is recorded as `String(reason)`, the form
 * `late-combine` asserts, so ledger R1 renders the same text in both files.
 */
function watchUnhandled(): { readonly seen: readonly string[]; stop: () => void } {
  const seen: string[] = []
  const host = globalThis as unknown as {
    process?: { on(event: string, f: (reason: unknown) => void): void; off(event: string, f: (reason: unknown) => void): void }
    addEventListener?: (event: string, f: (event: { reason: unknown; preventDefault(): void }) => void) => void
    removeEventListener?: (event: string, f: (event: { reason: unknown; preventDefault(): void }) => void) => void
  }
  const onNode = (reason: unknown): void => {
    seen.push(String(reason))
  }
  const onBrowser = (event: { reason: unknown; preventDefault(): void }): void => {
    seen.push(String(event.reason))
    event.preventDefault()
  }
  if (typeof host.process?.on === 'function') host.process.on('unhandledRejection', onNode)
  else host.addEventListener?.('unhandledrejection', onBrowser)
  return {
    seen,
    stop: () => {
      if (typeof host.process?.off === 'function') host.process.off('unhandledRejection', onNode)
      else host.removeEventListener?.('unhandledrejection', onBrowser)
    },
  }
}

describe('RpcEndpoint — a reply after its timeout (47-GAPS B9(b))', () => {
  it('drops a reply that arrives after its request timed out, and raises nothing', async () => {
    const transport = scriptedTransport()
    const rpc = new RpcEndpoint(transport, { timeoutMs: 25 })
    const unhandled = watchUnhandled()
    try {
      const pending = rpc.request('B', { ask: 'sum' })
      const id = idOfLastRequest(transport)
      const failure = await pending.then(
        () => null,
        (cause: unknown) => cause,
      )
      // The precondition: the request gave up before its reply existed.
      expect((failure as RpcFailure).detail.kind).toBe('timeout')

      // The genuine destination, the genuine id, after the entry was deleted: a late reply.
      transport.deliver('B', { k: 'res', id, body: 'LATE' })
      // An unhandled rejection is reported after the microtask queue drains; two macrotask
      // turns cover Node's process tick and a browser's rejection-tracking checkpoint.
      await new Promise((resolve) => setTimeout(resolve, 0))
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(unhandled.seen).toEqual([])

      // Alive afterwards: the endpoint still correlates the next request.
      const next = rpc.request('B', { ask: 'again' })
      transport.deliver('B', { k: 'res', id: idOfLastRequest(transport), body: 'ON-TIME' })
      expect(await next).toBe('ON-TIME')
    } finally {
      unhandled.stop()
      rpc.close()
    }
  })
})

/**
 * 47.2-GAPS G10: a reply whose send failed is sent once more.
 *
 * `Transport` is a datagram port, so a reply travels on a stream the responder opens toward the
 * requester. The requester holds no read that the reply's failure could reject: it holds only a
 * pending entry and a timer. So when the responder's reply send failed (lane 6 at `c54d99de`:
 * 16 `commit` replies, each `StreamResetError` after a connection abort), the requester learned
 * only by its own 30 s timeout. The fix is on the side that saw the failure: the responder sends
 * the frame once more, which a fresh connection carries. A duplicate is harmless by
 * construction, because the requester drops a `res` with no pending entry in silence.
 *
 * A refusal by this node is final and is not sent again: a `SendRefused` (a bound) or an
 * `EgressRefusal` (the egress tap), whose second attempt would only be refused, or counted,
 * twice.
 */
interface LinkedPair {
  readonly requester: RpcEndpoint
  readonly responder: RpcEndpoint
  /** Each reply send the responder attempted, in order: `failed` or `sent`. */
  readonly attempts: string[]
}

/** Two endpoints joined in process. The responder's first `failures` sends reject with `cause`. */
function linkedPair(failures: number, cause: unknown): LinkedPair {
  const handlers = new Map<string, (from: string, message: Uint8Array<ArrayBuffer>) => void>()
  const attempts: string[] = []
  let failuresLeft = failures
  const transport = (localId: string, failing: boolean): Transport => ({
    localId,
    send: async (to, bytes) => {
      if (failing) {
        if (failuresLeft > 0) {
          failuresLeft -= 1
          attempts.push('failed')
          throw cause
        }
        attempts.push('sent')
      }
      const deliver = handlers.get(to)
      setTimeout(() => deliver?.(localId, bytes), 0)
    },
    onMessage: (handler) => {
      handlers.set(localId, handler)
      return () => handlers.delete(localId)
    },
    peers: [],
  })
  return {
    requester: new RpcEndpoint(transport('Q', false), { timeoutMs: 5_000 }),
    responder: new RpcEndpoint(transport('R', true), { timeoutMs: 5_000 }),
    attempts,
  }
}

/** `settling`, or `'silent'` when it has not settled inside a bound well under the timeout. */
function within<T>(settling: Promise<T>, ms = 1_000): Promise<T | 'silent'> {
  return Promise.race([settling, new Promise<'silent'>((resolve) => setTimeout(() => resolve('silent'), ms))])
}

describe('RpcEndpoint — a reply whose send failed is sent once more (47.2-GAPS G10)', () => {
  it('[G10] answers the requester when the first reply send fails with a reset, not at its timeout', async () => {
    const pair = linkedPair(1, new Error('StreamResetError: The stream has been reset'))
    try {
      pair.responder.serve(async (_from, body) => ({ answered: body }))
      const outcome = await within(pair.requester.request('R', 'commit'))
      expect(outcome).toEqual({ answered: 'commit' })
      expect(pair.attempts).toEqual(['failed', 'sent'])
    } finally {
      pair.requester.close()
      pair.responder.close()
    }
  })

  it('[G10] answers by name when the first send of a drain refusal fails', async () => {
    const pair = linkedPair(1, new Error('StreamResetError: The stream has been reset'))
    try {
      let reached = false
      pair.responder.serve(() => {
        reached = true
        return new Promise<CanonicalValue>(() => {})
      })
      const asked = pair.requester.request('R', 'stuck')
      while (!reached) await new Promise((resolve) => setTimeout(resolve, 5))
      expect(await pair.responder.drain({ refusal: 'R was released', withinMs: 20 })).toBe(1)
      expect(await within(asked)).toEqual({ error: 'R was released' })
      expect(pair.attempts).toEqual(['failed', 'sent'])
    } finally {
      pair.requester.close()
      pair.responder.close()
    }
  })

  it('[G10] sends a reply once only when the first send was refused by this node', async () => {
    const refusals: unknown[] = [
      new SendRefused('R refused a send to Q: gate full', { to: 'Q', by: 'R', reason: 'per-peer-stream-budget' }),
      new EgressRefusal({ to: 'Q', violation: 'sovereign:owner', bytes: 64 }),
    ]
    for (const refusal of refusals) {
      const pair = linkedPair(1, refusal)
      try {
        pair.responder.serve(async (_from, body) => ({ answered: body }))
        // Refused, so nothing reaches the requester and it waits: the bound only shows that.
        expect(await within(pair.requester.request('R', 'commit'), 200)).toBe('silent')
        expect(pair.attempts).toEqual(['failed'])
      } finally {
        pair.requester.close()
        pair.responder.close()
      }
    }
  })

  it('[G10] sends a failed reply twice at most, so a peer that is gone costs one more send', async () => {
    const pair = linkedPair(5, new Error('Can not dial Q: no valid addresses'))
    try {
      pair.responder.serve(async (_from, body) => ({ answered: body }))
      expect(await within(pair.requester.request('R', 'commit'), 200)).toBe('silent')
      expect(pair.attempts).toEqual(['failed', 'failed'])
    } finally {
      pair.requester.close()
      pair.responder.close()
    }
  })
})

/**
 * 47.2-GAPS G13 — `onRequest` reports the requests the served handler takes, and only those.
 * A node reads from it which relays asked it for `records` once it could answer, so a request
 * that arrived before `serve` (the B25/B26 window) must not be reported.
 */
describe('RpcEndpoint.onRequest (47.2-GAPS G13)', () => {
  it('[G13] reports a request the served handler takes, and not one that came before serve', async () => {
    const transport = scriptedTransport()
    const rpc = new RpcEndpoint(transport, { timeoutMs: 5_000 })
    const seen: string[] = []
    const unsubscribe = rpc.onRequest((from, body) => {
      seen.push(`${from} ${JSON.stringify(body)}`)
    })
    try {
      transport.deliver('early', { k: 'req', id: 1, body: { kind: 'records' } })
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(seen).toEqual([])
      rpc.serve(async () => ({ ok: true }))
      transport.deliver('relay', { k: 'req', id: 2, body: { kind: 'records' } })
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(seen).toEqual(['relay {"kind":"records"}'])
      unsubscribe()
      transport.deliver('relay', { k: 'req', id: 3, body: { kind: 'records' } })
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(seen).toHaveLength(1)
    } finally {
      rpc.close()
    }
  })
})
