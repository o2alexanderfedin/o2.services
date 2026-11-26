import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_CERTIFICATE_LIFETIME_MS, encodeCanonical } from '@o2/core'
import type { CanonicalValue } from '@o2/core'
import {
  AppProtocolRefusedError,
  MAX_CONCURRENT_STREAMS_PER_PEER,
  MAX_INBOUND_MESSAGE_BYTES,
  MAX_INBOUND_MESSAGES_IN_FLIGHT_PER_PEER,
  SEED_BYTES,
} from '@o2/libp2p'
import type { PeerVerdict } from '@o2/libp2p'
import { RpcFailure, blockCid, encodeRequest, parseResponse } from '@o2/net'
import { peerIdFromString } from '@libp2p/peer-id'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// Test-only relative import, the same one `execution-deadline.node.test.ts` takes.
import { MODULE_ECHOES_INPUT } from '../../core/src/executor/fixtures.ts'
import { FabricNode } from './fabric-node.ts'

/**
 * APP-01 (o2 #60), the node half: an app gets its own protocol id beside the fabric's.
 *
 * Before this, an app had one way to talk to a peer, `node.rpc.serve(...)`, and that call
 * replaces the endpoint's only handler. The fabric's exec, block fetch and enrolment answer
 * on that handler, so the app silently stopped the node serving the fabric. The cases below
 * hold #60's node-side acceptance criteria at real `FabricNode`s on loopback, started the
 * way `execution-deadline.node.test.ts` starts its pair.
 */

/** The photo app's protocol id, from o2alexanderfedin/photo-compression#19. */
const APP = '/spic/rpc/1.0.0'

const USER_SEED = new Uint8Array(SEED_BYTES).fill(0xa7)

/**
 * Wait until `predicate` holds, or fail after `timeoutMs`. Local for the reason
 * `peer-gate.node.test.ts` gives: importing it from another spec would run that spec twice.
 */
async function until(predicate: () => boolean, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error(`timed out waiting for ${what}`)
}

/**
 * An unsigned LEB128 (varint) encoding of `n`, the length prefix an app endpoint's frames
 * carry since Phase 47.1. Local for the reason {@link until} is.
 */
function varintPrefix(n: number): Uint8Array {
  const out: number[] = []
  let rest = n
  while (rest >= 0x80) {
    out.push((rest & 0x7f) | 0x80)
    rest = Math.floor(rest / 0x80)
  }
  out.push(rest)
  return Uint8Array.from(out)
}

/** What a failed request settled with, or `null` when it was answered. */
async function failureOf(request: Promise<unknown>): Promise<unknown> {
  return request.then(
    () => null,
    (cause: unknown) => cause,
  )
}

let workdir: string
const running: FabricNode[] = []

beforeEach(async () => {
  workdir = await mkdtemp(join(tmpdir(), 'o2-app-endpoint-'))
})

afterEach(async () => {
  await Promise.all(running.splice(0).map((node) => node.stop().catch(() => {})))
  // After the nodes stop, so none of them reads a clock that jumps back under it (A6's case).
  vi.restoreAllMocks()
  await rm(workdir, { recursive: true, force: true })
})

async function startNode(name: string, extra: Record<string, unknown> = {}): Promise<FabricNode> {
  const node = await FabricNode.start({
    relayAdmission: 'admits-any-peer',
    startReporting: 'reports-its-own-start',
    blockstoreDir: join(workdir, name),
    listen: ['/ip4/127.0.0.1/tcp/0'],
    // DET-03: the fabric exec below runs an unsigned fixture module, and the subject here
    // is that the fabric keeps executing beside an app endpoint, not artifact provenance.
    trustAnchors: 'runs-unsigned-artifacts',
    ...extra,
  })
  running.push(node)
  return node
}

/** One fabric exec from `from` to `to` over `node.rpc`, the path an app used to displace. */
async function fabricExec(from: FabricNode, to: FabricNode): Promise<boolean> {
  // The module echoes its input, and the executor requires DAG-CBOR output, so the input is
  // a canonical encoding.
  const input = encodeCanonical({ shard: 'beside-an-app' })
  if (!input.ok) throw new Error('fixture input does not encode')
  const moduleCid = await from.store.put(MODULE_ECHOES_INPUT)
  const inputCid = await from.store.put(input.bytes)
  const reply = parseResponse(
    await from.rpc.request(
      to.peerId,
      encodeRequest({
        kind: 'exec',
        task: { moduleCid, inputCid, partitionIndex: 0, partitionCount: 1, label: 'public' },
      }),
    ),
  )
  return reply?.kind === 'exec' && reply.outcome.ok
}

/** The byte length of the reply frame `RpcEndpoint` sends for request `id`. */
function replyFrameBytes(id: number, body: CanonicalValue): number {
  const encoded = encodeCanonical({ k: 'res', id, body })
  if (!encoded.ok) throw new Error('reply frame does not encode')
  return encoded.bytes.byteLength
}

describe('APP-01 - an app endpoint beside the fabric (o2 #60)', () => {
  it('carries one app request on its own protocol id, and the fabric still executes beside it', async () => {
    const [a, b] = await Promise.all([startNode('a'), startNode('b')])
    await b.dial(a.multiaddrs[0]!)

    const served = await a.openAppEndpoint(APP)
    const asking = await b.openAppEndpoint(APP)
    // The endpoint is the app's own, never the fabric's one under another name.
    expect(served).not.toBe(a.rpc)
    expect(asking).not.toBe(b.rpc)

    let handled = 0
    served.serve(async (_from, body) => {
      handled += 1
      return body
    })

    // An odd size on purpose: A's manifest also holds fabric frames to B, so the entry is
    // identified by the exact length of this one reply frame and not by its destination.
    const body: CanonicalValue = { echo: new Uint8Array(1237).fill(0x5a) }
    const reply = await asking.request(a.peerId, body)
    expect(reply).toEqual(body)
    expect(handled).toBe(1)

    // A pins no issuers, so it admitted B, which holds no certificate, without computing a
    // verdict at all: the open posture `verifiedPeers` has, and no records request sent.
    expect(a.verdictFor(b.peerId)).toBeUndefined()

    // The app's outbound reply is in A's ONE manifest. B's endpoint is fresh, so its first
    // request carries id 1, and A's reply frame is `{k:'res', id:1, body}`.
    expect(a.egress.manifest.entries).toContainEqual({ to: b.peerId, bytes: replyFrameBytes(1, body) })

    // The fabric handler was not displaced: an exec over `node.rpc` still runs.
    expect(await fabricExec(b, a)).toBe(true)
  }, 60_000)

  it('refuses any /o2/ protocol id by name, before a transport is started for it', async () => {
    const [a, b] = await Promise.all([startNode('a'), startNode('b')])
    await b.dial(a.multiaddrs[0]!)
    const before = [...a.libp2p.getProtocols()].sort()

    for (const id of ['/o2/rpc/1.0.0', '/o2/rpc/2.0.0', '/o2/anything']) {
      const refusal = await a.openAppEndpoint(id).then(
        () => null,
        (cause: unknown) => cause,
      )
      expect(refusal).toBeInstanceOf(AppProtocolRefusedError)
      expect((refusal as AppProtocolRefusedError).protocol).toBe(id)
      expect((refusal as Error).message).toContain(id)
    }

    // Nothing was registered, and the fabric's own registration is the one still serving.
    expect([...a.libp2p.getProtocols()].sort()).toEqual(before)
    expect(a.libp2p.getProtocols()).not.toContain('/o2/anything')
    expect(await fabricExec(b, a)).toBe(true)
  }, 60_000)

  /**
   * D-16 (and D-04): an app endpoint is length-prefixed on the id the app chose, and that is
   * the only id it registers. No old-framing app peer exists anywhere, so there is no
   * fallback id. The raw streams below write what any peer can write on that id: a framed
   * request, which is served, and a valid request frame whose prefix declares ten bytes more
   * than are sent, which a reader that delivered what arrived would serve too.
   *
   * The raw requests carry ids far from 1, because `b`'s own endpoint numbers its requests
   * from 1 and a stray reply must not resolve one of them.
   */
  it('NET-16 — an app endpoint frames on its own id and registers no second one', async () => {
    const [a, b] = await Promise.all([startNode('a'), startNode('b')])
    await b.dial(a.multiaddrs[0]!)
    const before = new Set(a.libp2p.getProtocols())

    const served = await a.openAppEndpoint(APP)
    expect(a.libp2p.getProtocols().filter((id) => !before.has(id))).toEqual([APP])
    let handled = 0
    served.serve(async (_from, body) => {
      handled += 1
      return body
    })
    const asking = await b.openAppEndpoint(APP)

    const requestFrame = (id: number): Uint8Array => {
      const encoded = encodeCanonical({ k: 'req', id, body: { raw: id } })
      if (!encoded.ok) throw new Error('request frame does not encode')
      return encoded.bytes
    }
    const rawStream = async (declared: number, body: Uint8Array): Promise<void> => {
      const stream = await b.libp2p.dialProtocol(peerIdFromString(a.peerId), APP)
      const prefix = varintPrefix(declared)
      const bytes = new Uint8Array(prefix.byteLength + body.byteLength)
      bytes.set(prefix, 0)
      bytes.set(body, prefix.byteLength)
      stream.send(bytes)
      await stream.close()
    }

    const whole = requestFrame(1_000_001)
    await rawStream(whole.byteLength, whole)
    await until(() => handled === 1, 10_000, 'the raw framed request to be served')

    const cut = requestFrame(1_000_002)
    await rawStream(cut.byteLength + 10, cut)

    // The connection still serves the app afterwards, and the cut request was not served.
    expect(await asking.request(a.peerId, { after: 'the cut' })).toEqual({ after: 'the cut' })
    expect(handled).toBe(2)
  }, 60_000)

  it('opens one endpoint per protocol id per node, and refuses a second by name', async () => {
    const a = await startNode('a')
    await a.openAppEndpoint(APP)
    const second = await a.openAppEndpoint(APP).then(
      () => null,
      (cause: unknown) => cause,
    )
    expect(second).toBeInstanceOf(AppProtocolRefusedError)
    expect((second as AppProtocolRefusedError).protocol).toBe(APP)
  }, 60_000)

  it('delivers to a peer the pinned issuer certified, waiting for its verdict, and never to one it did not', async () => {
    const provider = await startNode('provider', { issuesCertificates: 'issues-without-an-aggregate-budget' })
    const a = await startNode('a', { trustedIssuers: [provider.issuerKey as string] })
    const b = await startNode('b')
    const c = await startNode('c', {
      enrollment: { userPrivateKey: USER_SEED, providerAddr: provider.multiaddrs[0]! },
    })
    expect(c.certificate).not.toBeNull()
    expect(b.certificate).toBeNull()

    const served = await a.openAppEndpoint(APP)
    const delivered: { readonly from: string; readonly verdict: PeerVerdict | undefined }[] = []
    served.serve(async (from, body) => {
      delivered.push({ from, verdict: a.verdictFor(from) })
      return body
    })
    const fromC = await c.openAppEndpoint(APP)
    const fromB = await b.openAppEndpoint(APP, { timeoutMs: 3_000 })

    // Each asks the moment its dial resolves, so its request can arrive while A's records
    // round trip for it is still in flight. That is the window the wait exists for.
    await c.dial(a.multiaddrs[0]!)
    const cPendingAtSend = a.verdictFor(c.peerId) === undefined
    const cReply = fromC.request(a.peerId, { from: 'c' })
    await b.dial(a.multiaddrs[0]!)
    const bPendingAtSend = a.verdictFor(b.peerId) === undefined
    const bFailure = failureOf(fromB.request(a.peerId, { from: 'b' }))

    // C's request waited for its verdict and was then delivered: not early, not dropped.
    // Read before B's outcome, so a gate that delivers before the verdict fails here.
    expect(await cReply).toEqual({ from: 'c' })
    expect(delivered[0]?.from).toBe(c.peerId)
    expect(delivered[0]?.verdict?.ok).toBe(true)
    // B's request reached nothing. It is dropped, so B learns only by its own timeout.
    const refused = await bFailure
    expect(refused).toBeInstanceOf(RpcFailure)
    expect((refused as RpcFailure).detail.kind).toBe('timeout')

    await until(() => a.verdictFor(b.peerId) !== undefined, 15_000, "A's verdict on B")
    expect(a.verdictFor(b.peerId)?.ok).toBe(false)
    expect(delivered.map((d) => d.from)).toEqual([c.peerId])
    // The window is reported rather than assumed: whether each request left before A's
    // verdict on its sender existed is a race this case does not control.
    console.info(`APP-01 verdict pending at send: c=${cPendingAtSend} b=${bPendingAtSend}`)
  }, 60_000)

  it('refuses an app message over the bound the fabric transport applies, and the connection survives', async () => {
    // A small cap, so the case ships kilobytes: the app transport must apply THIS node's
    // configured bound, which a second default would not.
    const cap = 64 * 1024
    const [small, plain, b] = await Promise.all([
      startNode('small', { maxMessageBytes: cap }),
      startNode('plain'),
      startNode('b'),
    ])
    expect(small.transport.maxMessageBytes).toBe(cap)
    expect(plain.transport.maxMessageBytes).toBe(MAX_INBOUND_MESSAGE_BYTES)

    let handled = 0
    for (const node of [small, plain]) {
      const served = await node.openAppEndpoint(APP)
      served.serve(async (_from, body) => {
        handled += 1
        return { bytes: (body as { readonly blob: Uint8Array }).blob.byteLength }
      })
    }
    const asking = await b.openAppEndpoint(APP, { timeoutMs: 2_000 })
    await b.dial(small.multiaddrs[0]!)
    await b.dial(plain.multiaddrs[0]!)

    // Over the small node's cap, and over the shipped default on the plain one.
    const refusals = await Promise.all([
      failureOf(asking.request(small.peerId, { blob: new Uint8Array(cap + 1) })),
      failureOf(asking.request(plain.peerId, { blob: new Uint8Array(MAX_INBOUND_MESSAGE_BYTES + 1) })),
    ])
    for (const refused of refusals) expect(refused).toBeInstanceOf(RpcFailure)
    expect(handled).toBe(0)

    // An in-limit message sent straight after a refusal is delivered, as on the fabric
    // protocol in `transport-bounds.node.test.ts`.
    expect(await asking.request(small.peerId, { blob: new Uint8Array(cap / 2) })).toEqual({ bytes: cap / 2 })
    expect(handled).toBe(1)
  }, 60_000)

  it('counts app and fabric streams toward one peer against one ceiling', async () => {
    const [a, b] = await Promise.all([startNode('a'), startNode('b')])
    await b.dial(a.multiaddrs[0]!)
    const served = await a.openAppEndpoint(APP)
    served.serve(async (_from, body) => body)
    const asking = await b.openAppEndpoint(APP)
    const shared = b.transport

    // App requests alone: the FABRIC transport's peak reading records their streams, which it
    // could not if the app transport had a limits object of its own.
    const burst = MAX_CONCURRENT_STREAMS_PER_PEER * 3
    await Promise.all(Array.from({ length: burst }, (_, i) => asking.request(a.peerId, { i })))
    expect(shared.peakStreamsTo(a.peerId)).toBe(MAX_CONCURRENT_STREAMS_PER_PEER)

    // Both protocols at once: every request is answered, so no connection was aborted, and
    // the combined streams toward A never passed the one ceiling.
    const offers = Array.from({ length: burst }, (_, i) =>
      b.rpc.request(a.peerId, encodeRequest({ kind: 'offer', shardId: `beside-the-app-${i}` })),
    )
    const apps = Array.from({ length: burst }, (_, i) => asking.request(a.peerId, { i }))
    const answered = await Promise.all([...offers, ...apps])
    expect(answered).toHaveLength(burst * 2)
    expect(answered.slice(0, burst).map((reply) => parseResponse(reply)?.kind)).toEqual(
      Array.from({ length: burst }, () => 'offer'),
    )
    expect(shared.peakStreamsTo(a.peerId)).toBe(MAX_CONCURRENT_STREAMS_PER_PEER)
  }, 60_000)

  it('[47-GAPS A5] drops an app message past the bytes a sender may hold for a pending verdict, and counts it by name', async () => {
    // An issuer nobody holds: A pins it, so A computes a verdict on every sender.
    const a = await startNode('a', { trustedIssuers: ['a1'.repeat(32)], maxMessageBytes: 16 * 1024, rpcTimeoutMs: 30_000 })
    const b = await startNode('b')
    // B never answers A's records request, so A's verdict on B stays pending for A's whole
    // RPC budget. That is the peer the bound exists for. Replaced before the dial, because A
    // asks at `peer:connect`.
    b.rpc.serve(() => new Promise(() => {}))

    const served = await a.openAppEndpoint(APP)
    let handled = 0
    served.serve(async (_from, body) => {
      handled += 1
      return body
    })
    const asking = await b.openAppEndpoint(APP, { timeoutMs: 2_000 })
    await b.dial(a.multiaddrs[0]!)

    // The bound is the app transport's backlog budget: its per-message cap times the in-flight
    // count. Each frame carries a body 200 bytes under a quarter of it, so four fit and the
    // fifth and sixth do not, whatever the frame's own few bytes of overhead are.
    const bound = a.transport.maxMessageBytes * MAX_INBOUND_MESSAGES_IN_FLIGHT_PER_PEER
    const each = bound / 4 - 200
    const frame = encodeCanonical({ k: 'req', id: 6, body: { blob: new Uint8Array(each) } })
    if (!frame.ok) throw new Error('request frame does not encode')
    expect(frame.bytes.byteLength * 4).toBeLessThanOrEqual(bound)
    expect(frame.bytes.byteLength * 5).toBeGreaterThan(bound)
    expect(a.appRefusedAwaitingVerdict(APP)).toBe(0)
    expect(a.appRefusedAwaitingVerdict('/spic/not-open/1.0.0')).toBeUndefined()

    // One after another, not in a burst: a burst could trip the transport's own backlog budget
    // on unfinished reads, which is a different bound of the same size.
    const failures: Promise<unknown>[] = []
    for (let i = 0; i < 6; i++) {
      failures.push(failureOf(asking.request(a.peerId, { blob: new Uint8Array(each) })))
      await new Promise((r) => setTimeout(r, 150))
    }
    await until(() => (a.appRefusedAwaitingVerdict(APP) ?? 0) >= 2, 10_000, "A's count of messages past the wait bound")
    await new Promise((r) => setTimeout(r, 300))
    expect(a.appRefusedAwaitingVerdict(APP)).toBe(2)
    // Read while the wait is real: A has still not settled a verdict on B, so the four held
    // messages are held and not refused, and nothing was delivered.
    expect(a.verdictFor(b.peerId)).toBeUndefined()
    expect(handled).toBe(0)
    for (const failure of await Promise.all(failures)) expect(failure).toBeInstanceOf(RpcFailure)
  }, 60_000)

  it('[47-GAPS A6] refuses the next app message from a peer whose certificate lapsed after it was admitted', async () => {
    // FabricNode takes no clock and no certificate lifetime (`fabric-node.ts` records why), and
    // its verifier binds `Date.now` when it is built. So the clock is moved here, under every
    // node, before any of them starts.
    const realNow = Date.now.bind(Date)
    let skewMs = 0
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + skewMs)

    const provider = await startNode('provider', { issuesCertificates: 'issues-without-an-aggregate-budget' })
    const a = await startNode('a', { trustedIssuers: [provider.issuerKey as string] })
    const c = await startNode('c', {
      enrollment: { userPrivateKey: USER_SEED, providerAddr: provider.multiaddrs[0]! },
    })
    expect(c.certificate).not.toBeNull()

    const served = await a.openAppEndpoint(APP)
    let handled = 0
    served.serve(async (_from, body) => {
      handled += 1
      return body
    })
    const fromC = await c.openAppEndpoint(APP, { timeoutMs: 3_000 })
    await c.dial(a.multiaddrs[0]!)

    // Admitted first: C's certificate chains to the issuer A pins.
    expect(await fromC.request(a.peerId, { n: 1 })).toEqual({ n: 1 })
    expect(handled).toBe(1)
    expect(a.verdictFor(c.peerId)?.ok).toBe(true)

    // The provider leaves, so C cannot renew, and the clock passes C's certificate's expiry.
    await provider.stop()
    skewMs = DEFAULT_CERTIFICATE_LIFETIME_MS + 60_000
    expect((c.certificate as { readonly expiresAt: number }).expiresAt).toBeLessThan(Date.now())

    // The same peer, on the same connection, is now refused: dropped, so C learns by timeout.
    const refused = await failureOf(fromC.request(a.peerId, { n: 2 }))
    expect(refused).toBeInstanceOf(RpcFailure)
    expect((refused as RpcFailure).detail.kind).toBe('timeout')
    expect(handled).toBe(1)
    const verdict = a.verdictFor(c.peerId)
    expect(verdict?.ok).toBe(false)
    expect(verdict !== undefined && !verdict.ok ? verdict.failure.kind : null).toBe('expired')
    expect(a.transport.peers).toContain(c.peerId)
  }, 60_000)
})

/**
 * 47-GAPS B10: a node gives an app id back. Before this, `openAppEndpoint` held the id until
 * `stop()`, so a `HostRuntime` that closed could not hand it to a second one. The release
 * drains first (`RpcEndpoint.drain`), because 47-14 measured what closing at once costs: the
 * remote waited out its whole 30 s timeout for a reply that was dropped.
 */
describe('47-GAPS B10 - FabricNode.releaseAppEndpoint', () => {
  it('[B10] after a release a peer dialing the id fails send-failed at once, and the same id reopens and serves', async () => {
    const [a, b] = await Promise.all([startNode('a'), startNode('b')])
    await b.dial(a.multiaddrs[0]!)
    const attachedBefore = a.transport.limits.attached
    const first = await a.openAppEndpoint(APP)
    first.serve(async (_from, body) => ({ first: body }))
    const asking = await b.openAppEndpoint(APP)
    expect(await asking.request(a.peerId, 1)).toEqual({ first: 1 })

    // An id the node does not hold is a no-op, and one still opening is refused by name.
    await a.releaseAppEndpoint('/not/held/1.0.0')
    const opening = a.openAppEndpoint('/still/opening/1.0.0')
    const early = await failureOf(a.releaseAppEndpoint('/still/opening/1.0.0'))
    expect((early as AppProtocolRefusedError).reason).toBe('still-opening')
    await opening

    await a.releaseAppEndpoint(APP)
    expect(a.libp2p.getProtocols()).not.toContain(APP)
    // The app transport stopped and left the shared limits: '/still/opening/1.0.0' is the
    // only app transport still attached beside the fabric's.
    expect(a.transport.limits.attached).toBe(attachedBefore + 1)
    const startedAt = Date.now()
    const refused = await failureOf(asking.request(a.peerId, 2))
    const refusedMs = Date.now() - startedAt
    expect(refused).toBeInstanceOf(RpcFailure)
    // A protocol-not-supported answer: A no longer offers the id at negotiation.
    expect((refused as RpcFailure).detail.kind).toBe('send-failed')
    expect((refused as Error).message).toContain(`could not negotiate ${APP}`)
    expect(refusedMs).toBeLessThan(10_000)
    console.info(`47-GAPS B10 request after release: ${refusedMs} ms, ${(refused as Error).message}`)

    const again = await a.openAppEndpoint(APP)
    expect(again).not.toBe(first)
    again.serve(async (_from, body) => ({ again: body }))
    expect(await asking.request(a.peerId, 3)).toEqual({ again: 3 })
  }, 60_000)

  it('[B10] a release sends the reply to a request in flight, and answers one past its bound and one that arrives meanwhile by name', async () => {
    const [a, b] = await Promise.all([startNode('a'), startNode('b')])
    await b.dial(a.multiaddrs[0]!)
    const served = await a.openAppEndpoint(APP)
    let open = (): void => {}
    const gate = new Promise<void>((resolve) => {
      open = resolve
    })
    const seen: CanonicalValue[] = []
    served.serve(async (_from, body) => {
      seen.push(body)
      if (body === 'stuck') return new Promise<CanonicalValue>(() => {})
      await gate
      return { answered: body }
    })
    const asking = await b.openAppEndpoint(APP)
    const slow = asking.request(a.peerId, 'slow')
    const stuck = asking.request(a.peerId, 'stuck')
    await until(() => seen.length === 2, 10_000, 'both requests to reach the handler')
    // A stream negotiated before the release, written after the id is unhandled: its request
    // reaches a draining endpoint, which must answer it, not drop it.
    const raw = await b.libp2p.dialProtocol(peerIdFromString(a.peerId), APP)

    const releasedAt = Date.now()
    const release = a.releaseAppEndpoint(APP, { drainWithinMs: 2_000 })
    await until(() => !a.libp2p.getProtocols().includes(APP), 10_000, 'the id to be unhandled')
    const frame = encodeCanonical({ k: 'req', id: 2_000_001, body: 'meanwhile' })
    if (!frame.ok) throw new Error('request frame does not encode')
    const prefix = varintPrefix(frame.bytes.byteLength)
    const bytes = new Uint8Array(prefix.byteLength + frame.bytes.byteLength)
    bytes.set(prefix, 0)
    bytes.set(frame.bytes, prefix.byteLength)
    raw.send(bytes)
    await raw.close()
    open()

    expect(await slow).toEqual({ answered: 'slow' })
    const refusal = { error: `the app endpoint on ${APP} was released` }
    expect(await stuck).toEqual(refusal)
    await release
    const releasedMs = Date.now() - releasedAt
    // The refusal frame went out through A's tap, so it was sent and not dropped.
    expect(a.egress.manifest.entries).toContainEqual({
      to: b.peerId,
      bytes: replyFrameBytes(2_000_001, refusal),
    })
    expect(seen).toEqual(['slow', 'stuck'])
    expect(releasedMs).toBeLessThan(10_000)
    console.info(`47-GAPS B10 release with a request past its 2000 ms bound: ${releasedMs} ms`)
  }, 60_000)
})

/**
 * 47-GAPS B11 (c) and (d): `stop()` releases app endpoints through `releaseAppEndpoint`, the
 * path a host's close takes, so a reply already in flight is sent before the transport stops.
 * Until then `stop` closed each endpoint at once, and the reply was dropped with the connection.
 * A release that races `stop` is joined, and `stop` resolves only after it has.
 */
describe('47-GAPS B11 - FabricNode.stop drains its app endpoints', () => {
  it('[B11c] stop sends the reply to an app request in flight, and answers one still running past its bound by name', async () => {
    const [a, b] = await Promise.all([startNode('a'), startNode('b')])
    await b.dial(a.multiaddrs[0]!)
    const served = await a.openAppEndpoint(APP)
    let open = (): void => {}
    const gate = new Promise<void>((resolve) => {
      open = resolve
    })
    const seen: CanonicalValue[] = []
    served.serve(async (_from, body) => {
      seen.push(body)
      if (body === 'stuck') return new Promise<CanonicalValue>(() => {})
      await gate
      return { answered: body }
    })
    const asking = await b.openAppEndpoint(APP)
    const slow = asking.request(a.peerId, 'slow')
    const stuck = asking.request(a.peerId, 'stuck')
    await until(() => seen.length === 2, 10_000, 'both requests to reach the handler')

    const stoppedAt = Date.now()
    const stopping = a.stop()
    // The handler answers only after the stop began, so the reply is one the stop let out.
    await until(() => !a.libp2p.getProtocols().includes(APP), 10_000, 'the id to be unhandled')
    open()
    expect(await failureOf(slow)).toBeNull()
    expect(await slow).toEqual({ answered: 'slow' })
    expect(await stuck).toEqual({ error: `the app endpoint on ${APP} was released` })
    await stopping
    const stoppedMs = Date.now() - stoppedAt
    expect(stoppedMs).toBeLessThan(10_000)
    console.info(`47-GAPS B11 stop with a request past the stop drain bound: ${stoppedMs} ms`)
  }, 60_000)

  it('[B11c] the fabric keeps answering while stop drains an app endpoint', async () => {
    const [a, b] = await Promise.all([startNode('a'), startNode('b')])
    await b.dial(a.multiaddrs[0]!)
    const served = await a.openAppEndpoint(APP)
    let reached = 0
    served.serve(() => {
      reached += 1
      return new Promise<CanonicalValue>(() => {})
    })
    const asking = await b.openAppEndpoint(APP)
    const stuck = asking.request(a.peerId, 'stuck')
    await until(() => reached === 1, 10_000, 'the request to reach the handler')

    const stopping = a.stop()
    await until(() => !a.libp2p.getProtocols().includes(APP), 10_000, 'the id to be unhandled')
    // The app drain holds the stop for its bound. A fabric request sent inside it must be
    // answered, not dropped by a fabric endpoint the stop already closed.
    const askedAt = Date.now()
    const fabric = await failureOf(
      b.rpc.request(a.peerId, encodeRequest({ kind: 'providers', cid: await blockCid(new Uint8Array([0x47])) })),
    )
    const fabricMs = Date.now() - askedAt
    console.info(`47-GAPS B11 fabric request during the app drain: ${fabric === null ? 'answered' : String(fabric)} in ${fabricMs} ms`)
    expect(fabric).toBeNull()
    expect(await stuck).toEqual({ error: `the app endpoint on ${APP} was released` })
    await stopping
  }, 60_000)

  it('[47-REVIEW WR-03] an exec that arrives while stop drains is refused by name at once, and runs nothing', async () => {
    const [a, b] = await Promise.all([startNode('a'), startNode('b')])
    await b.dial(a.multiaddrs[0]!)
    // The control: before stop, the same exec runs and succeeds.
    expect(await fabricExec(b, a)).toBe(true)
    const served = await a.openAppEndpoint(APP)
    let reached = 0
    served.serve(() => {
      reached += 1
      return new Promise<CanonicalValue>(() => {})
    })
    const asking = await b.openAppEndpoint(APP)
    void asking.request(a.peerId, 'stuck').catch(() => {})
    await until(() => reached === 1, 10_000, 'the request to reach the handler')

    const stopping = a.stop()
    await until(() => !a.libp2p.getProtocols().includes(APP), 10_000, 'the id to be unhandled')
    const input = encodeCanonical({ shard: 'during-the-stop-drain' })
    if (!input.ok) throw new Error('fixture input does not encode')
    const moduleCid = await b.store.put(MODULE_ECHOES_INPUT)
    const inputCid = await b.store.put(input.bytes)
    const askedAt = Date.now()
    const reply = parseResponse(
      await b.rpc.request(
        a.peerId,
        encodeRequest({ kind: 'exec', task: { moduleCid, inputCid, partitionIndex: 0, partitionCount: 1, label: 'public' } }),
      ),
    )
    const askedMs = Date.now() - askedAt
    console.info(`47-REVIEW WR-03 exec during the stop drain: ${JSON.stringify(reply)} in ${askedMs} ms`)
    expect(reply).toStrictEqual({ kind: 'exec', outcome: { ok: false, reason: `stopping: ${a.peerId} is stopping and takes no new work` } })
    await stopping
  }, 60_000)

  it('[B11b] a frame on a stream negotiated before a release, read after the release ended, is dropped unanswered', async () => {
    const [a, b] = await Promise.all([startNode('a'), startNode('b')])
    await b.dial(a.multiaddrs[0]!)
    const served = await a.openAppEndpoint(APP)
    served.serve(async (_from, body) => ({ answered: body }))
    const raw = await b.libp2p.dialProtocol(peerIdFromString(a.peerId), APP)
    await a.releaseAppEndpoint(APP)

    const frame = encodeCanonical({ k: 'req', id: 2_000_002, body: 'late' })
    if (!frame.ok) throw new Error('request frame does not encode')
    const prefix = varintPrefix(frame.bytes.byteLength)
    const bytes = new Uint8Array(prefix.byteLength + frame.bytes.byteLength)
    bytes.set(prefix, 0)
    bytes.set(frame.bytes, prefix.byteLength)
    const sendThrew = await failureOf(
      (async () => {
        raw.send(bytes)
        await raw.close()
      })(),
    )
    await new Promise((resolve) => setTimeout(resolve, 1_500))
    const replied = a.egress.manifest.entries.some(
      (entry) => entry.to === b.peerId && entry.bytes === replyFrameBytes(2_000_002, { answered: 'late' }),
    )
    const refused = a.egress.manifest.entries.some(
      (entry) => entry.to === b.peerId && entry.bytes === replyFrameBytes(2_000_002, { error: `the app endpoint on ${APP} was released` }),
    )
    const observed = { sendThrew: sendThrew === null ? null : String(sendThrew), status: raw.status, replied, refused }
    console.info(`47-GAPS B11b a late frame after the release: ${JSON.stringify(observed)}`)
    // A stated limit, pinned: the sender's write and close succeed and the stream reads
    // `closed`, not reset, and no frame of any kind goes back, so the sender learns only by its
    // own request timeout. A change that answers it, or resets it, turns this red on purpose.
    expect(observed).toEqual({ sendThrew: null, status: 'closed', replied: false, refused: false })
  }, 60_000)

  it('[B11d] stop joins a release already running and resolves after it; an open during stop is refused, and a release after stop is a no-op', async () => {
    const [a, b] = await Promise.all([startNode('a'), startNode('b')])
    await b.dial(a.multiaddrs[0]!)
    const served = await a.openAppEndpoint(APP)
    let reached = 0
    served.serve(() => {
      reached += 1
      return new Promise<CanonicalValue>(() => {})
    })
    const asking = await b.openAppEndpoint(APP)
    const stuck = asking.request(a.peerId, 'stuck')
    await until(() => reached === 1, 10_000, 'the request to reach the handler')

    const settled: string[] = []
    const startedAt = Date.now()
    // A release with its own 2000 ms bound, then a stop while it drains, then an open whose
    // transport is still starting when the stop begins.
    const release = a.releaseAppEndpoint(APP, { drainWithinMs: 2_000 }).then(() => settled.push('release'))
    const opening = failureOf(a.openAppEndpoint('/still/opening/1.0.0'))
    const stopping = a.stop().then(() => settled.push('stop'))
    await Promise.all([release, stopping])
    const stoppedMs = Date.now() - startedAt

    // Joined, so the release's own bound held, not the stop's shorter one.
    expect(settled).toEqual(['release', 'stop'])
    expect(stoppedMs).toBeGreaterThanOrEqual(1_900)
    expect(await stuck).toEqual({ error: `the app endpoint on ${APP} was released` })
    const refusedOpen = await opening
    expect(refusedOpen).toBeInstanceOf(Error)
    expect((refusedOpen as Error).message).toBe('the node is stopping, so no app endpoint opens on /still/opening/1.0.0')
    expect((await failureOf(a.openAppEndpoint('/after/stop/1.0.0')) as Error).message).toContain('the node is stopping')
    // A release after the stop finds nothing held.
    await a.releaseAppEndpoint(APP)
    console.info(`47-GAPS B11 stop joined a 2000 ms release: ${stoppedMs} ms`)
  }, 60_000)
})

/**
 * 47.2-GAPS G3: `stop` drains the fabric endpoint before it closes it, as a release drains an
 * app endpoint. Until then `stop` closed it at once when the app drain ended, so a fabric
 * handler still running got no reply and a request that arrived next was dropped, and either
 * sender waited out its whole 30 s timeout. The node here has no app endpoint, so the stop
 * reaches the fabric endpoint at once. The handler is the fixture's own, served on `a.rpc`
 * in place of the fabric's: the subject is the stop's order, not what the fabric answers.
 */
describe('47.2-GAPS G3 - FabricNode.stop drains its fabric endpoint', () => {
  it('[G3] stop sends the reply to a fabric request in flight, and answers one past its bound and one that arrives meanwhile by name', async () => {
    const [a, b] = await Promise.all([startNode('a'), startNode('b')])
    await b.dial(a.multiaddrs[0]!)
    let open = (): void => {}
    const gate = new Promise<void>((resolve) => {
      open = resolve
    })
    const seen: CanonicalValue[] = []
    a.rpc.serve(async (_from, body) => {
      seen.push(body)
      if (body === 'stuck') return new Promise<CanonicalValue>(() => {})
      await gate
      return { answered: body }
    })
    const slow = failureOf(b.rpc.request(a.peerId, 'slow'))
    const stuck = b.rpc.request(a.peerId, 'stuck')
    await until(() => seen.length === 2, 10_000, 'both requests to reach the handler')

    const stoppedAt = Date.now()
    const stopping = a.stop()
    // Sent after the stop began: it arrives at a fabric endpoint that is draining.
    const late = b.rpc.request(a.peerId, 'late')
    // The handler answers only after the stop began, so the reply is one the stop let out.
    await new Promise((resolve) => setTimeout(resolve, 100))
    open()
    // A local bound, well under the 30 s request timeout: a reply the stop dropped would
    // show here as `silent`, not as a 30 s wait.
    const within = <T>(settling: Promise<T>): Promise<T | 'silent'> =>
      Promise.race([settling, new Promise<'silent'>((resolve) => setTimeout(() => resolve('silent'), 10_000))])
    const refusal = { error: `${a.peerId} is stopping, so its fabric endpoint answers no new request` }
    const observed = {
      slow: await within(slow),
      stuck: await within(stuck.catch((cause: unknown) => String(cause))),
      late: await within(late.catch((cause: unknown) => String(cause))),
    }
    console.info(`47.2-GAPS G3 fabric requests across a stop: ${JSON.stringify(observed)}`)
    expect(observed).toEqual({ slow: null, stuck: refusal, late: refusal })
    expect(await slow).toBeNull()
    await stopping
    const stoppedMs = Date.now() - stoppedAt
    expect(stoppedMs).toBeLessThan(10_000)
    console.info(`47.2-GAPS G3 stop with a fabric request past the stop drain bound: ${stoppedMs} ms`)
  }, 60_000)
})

/**
 * 47.2-GAPS G10: a reply whose connection is aborted while its stream is open.
 *
 * Read in traced lane 6 at `c54d99de`: 16 `commit` replies were handled, and each send failed
 * with `StreamResetError`, so each requester waited out its 30 s timeout. The requester holds
 * no read that could see it, because a reply travels on a stream the responder opens. Here the
 * responder's first reply stream opens, and then the connection under it is aborted, as
 * libp2p's connection monitor aborts a connection whose ping failed. That the monitor did it in
 * lane 6, and from which side, is a candidate and is not shown.
 *
 * - **Aborted by the responder:** the reply send fails, `RpcEndpoint` sends it once more, and a
 *   fresh connection carries it. That is the fix.
 * - **Aborted by the requester:** a stated limit, pinned. The responder's write and close
 *   resolve before the reset reaches it, so the transport reports the reply sent. The
 *   requester's aborted muxer drops it, and the requester learns only by its own timeout. No
 *   second send is made, because nothing failed. A change that answers it turns this red on
 *   purpose.
 */
describe('47.2-GAPS G10 - a reply whose connection was aborted mid-send', () => {
  it('[G10] a reply whose send failed when the responder aborted the connection is sent again; one the requester aborted under is lost', async () => {
    const observed: Record<string, unknown> = {}
    const rpcDials: Record<string, number> = {}
    for (const side of ['responder', 'requester'] as const) {
      const [a, b] = await Promise.all([startNode(`${side}-a`), startNode(`${side}-b`)])
      await b.dial(a.multiaddrs[0]!)
      let open = (): void => {}
      const gate = new Promise<void>((resolve) => {
        open = resolve
      })
      a.rpc.serve(async (_from, body) => {
        await gate
        return { answered: body }
      })
      const dialProtocol = a.libp2p.dialProtocol.bind(a.libp2p)
      rpcDials[side] = 0
      // The first fabric rpc stream a opens is its reply. Its connection is aborted once it is open.
      a.libp2p.dialProtocol = (async (...args: Parameters<typeof dialProtocol>) => {
        const stream = await dialProtocol(...args)
        if (String(args[1]).includes('/o2/rpc/')) {
          rpcDials[side] = (rpcDials[side] ?? 0) + 1
          if (rpcDials[side] === 1) {
            const victims =
              side === 'requester'
                ? b.libp2p.getConnections(peerIdFromString(a.peerId))
                : a.libp2p.getConnections(peerIdFromString(b.peerId))
            for (const connection of victims) connection.abort(new Error('planted ping failure'))
          }
        }
        return stream
      }) as typeof a.libp2p.dialProtocol
      const asked = b.rpc.request(a.peerId, 'commit')
      await new Promise((resolve) => setTimeout(resolve, 100))
      open()
      // A local bound, well under the 30 s request timeout: a lost reply shows as `silent`.
      observed[side] = await Promise.race([
        asked.catch((cause: unknown) => String(cause)),
        new Promise<'silent'>((resolve) => setTimeout(() => resolve('silent'), side === 'requester' ? 3_000 : 10_000)),
      ])
    }
    console.info(`47.2-GAPS G10 replies across an aborted connection: ${JSON.stringify({ observed, rpcDials })}`)
    expect({ observed, rpcDials }).toEqual({
      observed: { responder: { answered: 'commit' }, requester: 'silent' },
      rpcDials: { responder: 2, requester: 1 },
    })
  }, 60_000)
})
