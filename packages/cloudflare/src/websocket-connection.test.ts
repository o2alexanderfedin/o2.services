/**
 * The inbound connection's requirements, each asserted against the failure it prevents.
 *
 * Every case below exists because omitting the thing it checks fails **quietly** — a dial that
 * completes and then carries nothing, a node that throttles the world, a send that applies
 * backpressure nobody can drain. None of them announces itself, which is why each is measured
 * here rather than left to a deployed run to discover.
 *
 * **AMENDED 2026-11-22 (47-GAPS B15):** this read "the inbound listener's four requirements"
 * and named "a socket that refuses every frame", the `binaryType` case. That listener,
 * `acceptWebSocket`, was deleted as the superseded path, and its wiring cases went with it.
 * Frame routing is proven on the live path in `hibernatable-socket.test.ts`.
 */

import { defaultLogger } from '@libp2p/logger'
import { describe, expect, it } from 'vitest'
import {
  CLIENT_ADDRESS_HEADER,
  CloudflareWebSocketConnection,
  MissingClientAddressError,
  remoteAddrFromRequest,
} from './websocket-connection.ts'
import type { CloudflareWebSocket } from './websocket-connection.ts'

/**
 * A **complete** implementation of {@link CloudflareWebSocket} — every member has real
 * behaviour and nothing is a stub returning a fixed value.
 *
 * Complete is possible only because the interface was declared as narrowly as the adapter
 * actually uses it, and it is what lets these cases claim to model the platform. The same
 * argument `do-storage.fixture.ts` makes for its own fake.
 *
 * It records rather than asserts: what was sent, in what order, and what close code arrived,
 * so a case reads the calls the adapter made instead of its own expectations.
 *
 * **AMENDED 2026-11-22 (47-GAPS B15):** `accept` and `addEventListener` THROW. The connection
 * must call neither: acceptance and frame routing belong to its constructor's caller
 * (`HibernatableSockets.adopt`). Planting `init.socket.accept()` (or an `addEventListener` call)
 * in the constructor turns every case that builds a connection red: 5 of 8, measured.
 */
class FakeCloudflareWebSocket implements CloudflareWebSocket {
  binaryType = 'blob'
  readonly sent: ArrayBuffer[] = []
  readonly closes: { code?: number | undefined; reason?: string | undefined }[] = []

  accept(): void {
    throw new Error('the connection must never accept a socket; acceptance is the caller\'s')
  }

  send(data: ArrayBuffer): void {
    this.sent.push(data)
  }

  close(code?: number, reason?: string): void {
    this.closes.push({ code, reason })
  }

  addEventListener(): void {
    throw new Error('the connection must never register a listener; frames are routed to it')
  }
}

/**
 * A connection built the way the live path builds it: `HibernatableSockets.adopt` constructs
 * `CloudflareWebSocketConnection` directly, with no listener and no `accept()`.
 *
 * RE-SITED 2026-11-22 (47-GAPS B15). This helper drove the class through `acceptWebSocket`,
 * the superseded `socket.accept()` listener, which was deleted. The cases that read the
 * connection's own behaviour (the send path and the close codes) now run on the construction
 * the deployed listener uses. The cases that read the deleted listener's wiring went with it;
 * the per-case record is 47-GAPS B15.
 */
function connect(socket: FakeCloudflareWebSocket = new FakeCloudflareWebSocket()): {
  readonly socket: FakeCloudflareWebSocket
  readonly connection: CloudflareWebSocketConnection
} {
  const connection = new CloudflareWebSocketConnection({
    socket,
    remoteAddr: remoteAddrFromRequest(
      new Request('https://example.invalid/', { headers: { [CLIENT_ADDRESS_HEADER]: '203.0.113.7' } }),
    ),
    log: defaultLogger().forComponent('test'),
  })
  return { socket, connection }
}

describe('requirement 1 — direction is inbound, and it cannot be forgotten', () => {
  it('takes no `direction` from its caller at all', () => {
    // The stronger half: the field is fixed by the constructor, so there is no argument a
    // caller could get wrong. `Omit<…, 'direction'>` is what says so in the type, and this
    // reads it back off a constructed object so the claim is not only a declaration.
    const socket = new FakeCloudflareWebSocket()
    const built = new CloudflareWebSocketConnection({
      socket,
      remoteAddr: remoteAddrFromRequest(
        new Request('https://example.invalid/', { headers: { [CLIENT_ADDRESS_HEADER]: '198.51.100.4' } }),
      ),
      log: defaultLogger().forComponent('test'),
    })
    expect(built.direction).toBe('inbound')
  })
})

describe('requirement 2 — the remote address is the real client, or nothing', () => {
  it('derives an ip4 multiaddr from the header Cloudflare sets', () => {
    const addr = remoteAddrFromRequest(
      new Request('https://example.invalid/', { headers: { [CLIENT_ADDRESS_HEADER]: '203.0.113.7' } }),
    )
    expect(addr.toString()).toBe('/ip4/203.0.113.7/tcp/443/tls/ws')
  })

  it('derives an ip6 multiaddr, so the protocol matches the address rather than being assumed', () => {
    const addr = remoteAddrFromRequest(
      new Request('https://example.invalid/', { headers: { [CLIENT_ADDRESS_HEADER]: '2001:db8::1' } }),
    )
    expect(addr.toString()).toBe('/ip6/2001:db8::1/tcp/443/tls/ws')
  })

  it('REFUSES a request with no client address instead of defaulting to loopback', () => {
    // This is the case that carries the requirement. A loopback fallback makes every inbound
    // connection report as the same host, and libp2p's INBOUND_CONNECTION_THRESHOLD — five per
    // second, PER HOST — then rate-limits the entire internet. The consult calls it "the most
    // consequential defect found in the listener", and it is invisible below six connections a
    // second, which is a scale nothing in development reaches.
    expect(() => remoteAddrFromRequest(new Request('https://example.invalid/'))).toThrow(
      MissingClientAddressError,
    )
  })
})

describe('HOST-15 — requirement 3, the answer taken for absent backpressure, stated as a reading', () => {
  it('reports every byte sent and always room for more', () => {
    const { socket, connection } = connect()
    // Through `send`, the stream's own public surface, rather than by calling the abstract
    // `sendData` directly: that is the path libp2p takes, and it is the one that proves the
    // queue reaches the socket at all. `send` returns whether more can be written, which is
    // requirement 3's answer arriving where a caller would actually read it.
    const payload = new Uint8Array([1, 2, 3, 4, 5])
    expect(connection.send(payload)).toBe(true)

    expect(socket.sent).toHaveLength(1)
    expect([...new Uint8Array(socket.sent[0] as ArrayBuffer)]).toEqual([1, 2, 3, 4, 5])
  })

  it('does not derive the answer from a socket that HAS bufferedAmount', () => {
    /**
     * **HOST-15, criterion 4's anti-vacuity case, and without it the two readings above are
     * satisfied by a pass-through.**
     *
     * The criterion asks for a *stated* answer where the field is absent, and for a test that
     * *fails when the field is passed through raw*. Every other case here runs against a fake
     * socket with no `bufferedAmount` at all — so an implementation that simply forwarded
     * `this.#socket.bufferedAmount === 0` would answer `undefined === 0`, i.e. `false`… and
     * would never be caught, because no case supplies a socket that has the field.
     *
     * This one does, and reports a full buffer. `true` is still the required answer: the
     * decision is this adapter's stated policy — **no backpressure on this connection** —
     * and not a reading of the socket. Plant that reddens it:
     * `canSendMore: this.#socket.bufferedAmount === 0`.
     */
    const socket = new FakeCloudflareWebSocket()
    Object.assign(socket, { bufferedAmount: 1_000_000 })
    const { connection } = connect(socket)
    expect(connection.send(new Uint8Array([7]))).toBe(true)
  })

  it('hands the socket a COPY, not the caller’s view', () => {
    // `send` is asynchronous from this frame's point of view, so a view handed straight through
    // would carry whatever the caller wrote into it next. Mutating after the call is what makes
    // that observable — a missing copy passes every other case in this file.
    const { socket, connection } = connect()
    const payload = new Uint8Array([9, 9, 9])
    connection.send(payload)
    payload.set([0, 0, 0])

    expect([...new Uint8Array(socket.sent[0] as ArrayBuffer)]).toEqual([9, 9, 9])
  })
})

describe('the close codes — 1000 normal, 1011 reset', () => {
  it('closes with 1000 on a normal close and 1011 on a reset', async () => {
    const { socket, connection } = connect()
    await connection.sendClose()
    expect(socket.closes).toEqual([{ code: 1000, reason: undefined }])

    const other = connect()
    other.connection.sendReset(new Error('gone'))
    expect(other.socket.closes[0]?.code).toBe(1011)
    expect(other.socket.closes[0]?.reason).toBe('gone')
  })
})
