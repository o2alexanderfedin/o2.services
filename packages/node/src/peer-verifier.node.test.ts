import type { CertificateCache } from '@o2/libp2p'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { peerIdFromString } from '@libp2p/peer-id'
import { EnrollmentAuthority, MemoryNetwork, publishCapabilities, requestEnrollment } from '@o2/core'
import type { NodeCertificate, NodeRecords, PublicKeyHex } from '@o2/core'
// `PeerVerifier` moved from `./peer-verifier.ts` to `@o2/libp2p` on 2026-08-14, so the
// browser tier could construct one. This spec stayed here rather than following it: three
// `mutation-ledger.ts` rows name it in `caughtBy` and `AUTH-02` names it in the
// requirements ledger's witness list, and both are read off disk by path.
import { DEFAULT_VERDICT_RETRY_FLOOR_MS, PeerVerifier, SEED_BYTES, identityFromSeed } from '@o2/libp2p'
import { RpcEndpoint, encodeResponse, parseRequest } from '@o2/net'
import type { Libp2p } from '@libp2p/interface'
import { FabricNode } from './fabric-node.ts'
import type { FabricNodeOptions } from './fabric-node.ts'

/**
 * AUTH-02 — a node verifies a peer's provider-signed certificate offline.
 *
 * Two instruments, used for different things and never interchangeably.
 *
 * **Real `FabricNode`s over real libp2p** are used wherever the subject is a production
 * path: that a certificate really is fetchable from a running node, that an unpinned
 * issuer really is refused, that a node passing the `'serves-no-records'` sentinel really
 * yields `no-records` rather than something else, and — the one that matters most — that
 * verification succeeds with the **provider process stopped**.
 *
 * **A hand-built `records` answer over `MemoryNetwork`** is used wherever the subject is
 * how `PeerVerifier` handles an answer it is given. Those cases need a peer that lies, and
 * a lying mode on `FabricNode` would be a test-only branch in production code —
 * 17-CONTEXT.md is explicit that no `--forge` flag is added to any binary. So the answer
 * is built directly and served from one place, reused by six cases.
 *
 * **The address that machinery serves at is load-bearing, not incidental.** `verify`'s
 * first step runs `nodeKeyForPeerId` over the peer id before anything else, so the serving
 * address must be a real Ed25519 peer id or every case lands on `unidentifiable-peer`
 * instead. This file **CHOOSES** the address — `MemoryNetwork.connect()` takes an
 * arbitrary `localId` string — so it derives one throwaway identity and uses
 * `identity.peerId` as both the `connect()` address and the argument to `verify()`, with
 * all fixture certificates minted for `identity.nodeKey`. One identity, both ends; the
 * invariant is a line rather than an accident.
 *
 * Three of the six hand-built cases must **satisfy** the `nodeKey` check so the refusal
 * under test is reached at all, and one — the borrowed certificate — exists precisely to
 * **violate** it. Same machinery, opposite fixture. They are next to each other on purpose
 * and must not be confused.
 */

/** Fixed patterns, not random — a failing run must be reproducible. */
const FIXTURE_SEED = new Uint8Array(SEED_BYTES).fill(0xd7)
const BORROWED_SEED = new Uint8Array(SEED_BYTES).fill(0xd8)
const UNSERVED_SEED = new Uint8Array(SEED_BYTES).fill(0xd9)
const PROVIDER_SEED = new Uint8Array(SEED_BYTES).fill(0xda)
const USER_SEED = new Uint8Array(SEED_BYTES).fill(0xc1)
const OTHER_USER_SEED = new Uint8Array(SEED_BYTES).fill(0xc2)

/** Wait until `predicate` holds, or fail after `timeoutMs`. */
async function until(predicate: () => boolean, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error(`timed out waiting for ${what}`)
}

// ---------------------------------------------------------------------------------
// The hand-built answer, written once and reused.
// ---------------------------------------------------------------------------------

interface HandBuilt {
  readonly verifier: PeerVerifier
  /** The address the answer is served at, and the argument every `verify()` call takes. */
  readonly peerId: string
  /** The node key that peer id implies — what a certificate must name to pass step 3. */
  readonly nodeKey: PublicKeyHex
  /** `records` requests this serving side has answered. */
  readonly requests: () => number
  /** Fire a `peer:connect` for an arbitrary peer id, as libp2p would. */
  readonly connect: (peerId: string) => void
  /** Fire the matching `peer:disconnect`. */
  readonly disconnect: (peerId: string) => void
  readonly stop: () => void
}

/**
 * Serve one hand-built `records` answer and point a `PeerVerifier` at it.
 *
 * `rpc.serve` directly rather than through `serveAgent`: the subject here is what
 * `PeerVerifier` does with an answer, and the answer still goes through the same
 * `parseRequest`/`encodeResponse` pair production uses, so nothing about the frame is
 * simulated. `serveAgent` would add six required hooks that none of these cases reads.
 *
 * `libp2p` is a bare `EventTarget`. `PeerVerifier` uses exactly two members of it —
 * `addEventListener` and `removeEventListener` — so a real node adds nothing a test could
 * observe here, and a stub is what makes the `stop()` reading below possible at all.
 */
async function servedBy(options: {
  /**
   * May return a promise, and one case below returns one that never settles — that is how
   * a **timed-out re-ask** is produced without a sleep and without a second transport.
   */
  answer: (nodeKey: PublicKeyHex) => NodeRecords | null | Promise<NodeRecords | null>
  trustedIssuers: ReadonlySet<PublicKeyHex>
  /** Defaults to the served peer, which is what makes `start`'s seeding loop fire. */
  peers?: (peerId: string) => readonly string[]
  /**
   * Left at the production default unless a case is *about* the floor.
   *
   * The re-ask cases below pass `0` so that "asks again" is observable without a test
   * sleeping through a real interval, and one case passes a large value precisely to
   * measure that the floor holds. A case that passes neither is asserting the shipped
   * behaviour, which is what most of this file wants.
   */
  retryFloorMs?: number
  /**
   * The verifier's clock, as `PeerVerifierOptions.now` takes it.
   *
   * Absent everywhere except the expiry cases, which advance it rather than sleep — the
   * whole point of the option being a thunk. Left absent, this is `Date.now` and nothing
   * about any other case changes.
   */
  now?: () => number
  /**
   * The *client* RPC timeout. Only the timed-out-re-ask case sets it, and it sets it low
   * so that the timeout is a 200 ms reading rather than a 30 s one.
   */
  clientTimeoutMs?: number
  /**
   * A certificate cache — W4. Absent everywhere except the cache cases.
   *
   * Handed in as a bare object rather than the datastore-backed implementation, because
   * what these cases are about is the **verifier's** treatment of a cached answer and not
   * the store's fidelity: `certificate-cache.node.test.ts` covers the store, and a real one
   * here would make it impossible to hand the verifier a certificate a real store would
   * never hold — which is exactly the input worth testing.
   */
  certificates?: CertificateCache
  /**
   * The object handed to the verifier as its `libp2p`. Defaults to a fresh, conforming
   * `EventTarget`. Only the `#stopped` pin passes one: an emitter whose
   * `removeEventListener` removes nothing, which is the shape `main-event@1.0.4` had.
   */
  events?: EventTarget
}): Promise<HandBuilt> {
  const identity = await identityFromSeed(FIXTURE_SEED)
  const network = new MemoryNetwork()
  const serverRpc = new RpcEndpoint(network.connect(identity.peerId))
  const clientRpc = new RpcEndpoint(
    network.connect('the-verifier'),
    options.clientTimeoutMs === undefined ? {} : { timeoutMs: options.clientTimeoutMs },
  )

  let requests = 0
  serverRpc.serve(async (_from, body) => {
    const request = parseRequest(body)
    if (request === null || request.kind !== 'records') {
      return encodeResponse({ kind: 'error', reason: `unexpected request ${String(request?.kind)}` })
    }
    requests += 1
    return encodeResponse({ kind: 'records', records: await options.answer(request.nodeKey) })
  })

  const events = options.events ?? new EventTarget()
  const verifier = PeerVerifier.start({
    libp2p: events as unknown as Libp2p,
    rpc: clientRpc,
    peers: () => (options.peers ?? ((id: string) => [id]))(identity.peerId),
    trustedIssuers: options.trustedIssuers,
    ...(options.retryFloorMs === undefined ? {} : { retryFloorMs: options.retryFloorMs }),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.certificates === undefined ? {} : { certificates: options.certificates }),
  })

  return {
    verifier,
    peerId: identity.peerId,
    nodeKey: identity.nodeKey,
    requests: () => requests,
    connect: (peerId: string) => {
      events.dispatchEvent(new CustomEvent('peer:connect', { detail: peerIdFromString(peerId) }))
    },
    disconnect: (peerId: string) => {
      events.dispatchEvent(new CustomEvent('peer:disconnect', { detail: peerIdFromString(peerId) }))
    },
    stop: () => {
      verifier.stop()
      serverRpc.close()
      clientRpc.close()
    },
  }
}

/** A certificate for `subjectSeed`, issued by the fixture provider at a chosen instant. */
async function certificateFor(
  subjectSeed: Uint8Array,
  userSeed: Uint8Array,
  at: number,
  lifetimeMs = 30 * 24 * 3_600_000,
): Promise<{ readonly authority: EnrollmentAuthority; readonly certificate: NodeCertificate }> {
  const authority = new EnrollmentAuthority({
    providerPrivateKey: PROVIDER_SEED,
    certificateLifetimeMs: lifetimeMs,
    maxIssuedPerWindow: 'issues-without-an-aggregate-budget',
    issuance: 'remembers-only-within-this-process',
  })
  const result = authority.enrol(
    await requestEnrollment(subjectSeed, userSeed, {
      discoverability: 'seed',
      relayIds: [],
    }),
    at,
  )
  if (!result.ok) throw new Error(`fixture enrollment refused: ${result.reason}`)
  return { authority, certificate: result.certificate }
}

/** Wrap a certificate as the `NodeRecords` a `records` answer carries. */
function recordsOf(certificate: NodeCertificate, subjectSeed: Uint8Array): NodeRecords {
  return {
    certificate,
    capabilities: publishCapabilities(subjectSeed, {
      features: [],
      sovereignFor: [],
      issuedAt: certificate.issuedAt,
      expiresAt: certificate.expiresAt,
      extensions: [],
    }),
  }
}

/** The pinned issuer set every hand-built case uses. */
const PINNED = new Set<PublicKeyHex>([
  (await certificateFor(FIXTURE_SEED, USER_SEED, Date.now())).authority.issuerKey,
])

// ---------------------------------------------------------------------------------
// Real nodes.
// ---------------------------------------------------------------------------------

let workdir: string
const nodes: FabricNode[] = []
const cleanups: (() => void)[] = []

beforeEach(async () => {
  workdir = await mkdtemp(join(tmpdir(), 'o2-verifier-'))
})

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  await Promise.all(nodes.splice(0).map((n) => n.stop().catch(() => {})))
  await rm(workdir, { recursive: true, force: true })
}, 20_000)

const start = async (options: Partial<FabricNodeOptions> = {}): Promise<FabricNode> => {
  const node = await FabricNode.start({
    relayAdmission: 'admits-any-peer',
    startReporting: 'reports-its-own-start',
    listen: ['/ip4/127.0.0.1/tcp/0'],
    trustAnchors: 'runs-unsigned-artifacts',
    rpcTimeoutMs: 10_000,
    ...options,
  })
  nodes.push(node)
  return node
}

/** Stop one node out of turn — the offline reading below needs the provider gone. */
const stop = async (node: FabricNode): Promise<void> => {
  const at = nodes.indexOf(node)
  if (at >= 0) nodes.splice(at, 1)
  await node.stop()
}

const addrOf = (node: FabricNode): string => {
  const addr = node.multiaddrs.find((ma) => ma.includes('/tcp/') && !ma.includes('/p2p-circuit'))
  if (addr === undefined) throw new Error(`no dialable address on ${node.peerId}`)
  return addr
}

/** A `PeerVerifier` over a real node's own libp2p and rpc. */
const verifierOn = (node: FabricNode, trustedIssuers: readonly (PublicKeyHex | null)[]): PeerVerifier => {
  const verifier = PeerVerifier.start({
    libp2p: node.libp2p,
    rpc: node.rpc,
    peers: () => node.transport.peers,
    trustedIssuers: new Set(trustedIssuers.filter((key): key is PublicKeyHex => key !== null)),
  })
  cleanups.push(() => verifier.stop())
  return verifier
}

describe('AUTH-02 — a peer with a pinned issuer’s certificate is verified, offline', () => {
  /**
   * The offline property, **measured rather than inspected**: the provider process is
   * stopped before the verifier ever runs. If a live authority were being consulted this
   * could not pass, and that is cheaper and stronger than reading the source for the
   * absence of a network call.
   *
   * **No deletion turns this red, and it is written down rather than claimed.**
   * `verifyCertificate` takes its anchors as an argument and has nothing to reach out to
   * (`core/src/enrollment.ts:339-343`); there is no network call to delete. What this item
   * measures is that no *future* one was added.
   */
  it('verifies a peer’s certificate with the provider stopped, and lists it as verified', async () => {
    const p1 = await start({ blockstoreDir: join(workdir, 'p1'), issuesCertificates: 'issues-without-an-aggregate-budget' })
    const a = await start({
      blockstoreDir: join(workdir, 'a'),
      enrollment: {
        userPrivateKey: USER_SEED,
        providerAddr: addrOf(p1),
      },
    })
    const b = await start({ blockstoreDir: join(workdir, 'b') })
    await b.dial(addrOf(a))

    const verifier = verifierOn(b, [p1.issuerKey])

    // Gone before a single verdict is computed.
    await stop(p1)

    const verdict = await verifier.verify(a.peerId)
    expect(verdict.ok).toBe(true)
    expect(verdict.ok ? verdict.certificate : null).toStrictEqual(a.certificate)
    expect(verifier.verifiedPeers).toContain(a.peerId)
  }, 40_000)

  /**
   * Reddened by deleting the `if (!trustedIssuers.has(certificate.issuer))` guard at
   * `core/src/enrollment.ts:344`.
   *
   * The exclusion is asserted **next to** the connection, so "absent" reads as a filter
   * and not as an empty list.
   */
  it('refuses a certificate from an unpinned issuer by name, and excludes only that peer', async () => {
    const p1 = await start({ blockstoreDir: join(workdir, 'p1'), issuesCertificates: 'issues-without-an-aggregate-budget' })
    const p2 = await start({ blockstoreDir: join(workdir, 'p2'), issuesCertificates: 'issues-without-an-aggregate-budget' })
    const a = await start({
      blockstoreDir: join(workdir, 'a'),
      enrollment: { userPrivateKey: USER_SEED, providerAddr: addrOf(p1) },
    })
    const c = await start({
      blockstoreDir: join(workdir, 'c'),
      enrollment: { userPrivateKey: OTHER_USER_SEED, providerAddr: addrOf(p2) },
    })
    const b = await start({ blockstoreDir: join(workdir, 'b') })
    await b.dial(addrOf(a))
    await b.dial(addrOf(c))

    const verifier = verifierOn(b, [p1.issuerKey])
    expect(p2.issuerKey).not.toBe(p1.issuerKey)

    const verdict = await verifier.verify(c.peerId)
    expect(verdict.ok).toBe(false)
    expect(verdict.ok ? null : verdict.failure).toStrictEqual({
      kind: 'untrusted-issuer',
      issuer: p2.issuerKey,
    })

    // The instrument is shown reading both ways: A is verified, C is not.
    expect((await verifier.verify(a.peerId)).ok).toBe(true)
    expect(b.transport.peers).toContain(c.peerId)
    expect(verifier.verifiedPeers).not.toContain(c.peerId)
    expect(verifier.verifiedPeers).toContain(a.peerId)
  }, 60_000)

  /**
   * "I could not ask" and "it answered badly" must not be the same verdict — both in one
   * test, against two different peers, because being distinguishable is the whole point.
   *
   * Reddened by replacing the direct `rpc.request` in `#decide` with
   * `new RpcRecordIndex(rpc, () => [peerId]).recordsFor(expected)`: both become
   * `no-records`, which is exactly why that adapter is not used.
   */
  it('tells a peer that answered “no records” apart from one it could not ask at all', async () => {
    const p1 = await start({ blockstoreDir: join(workdir, 'p1'), issuesCertificates: 'issues-without-an-aggregate-budget' })
    // A perfectly healthy node that never enrolled — it passes the `'serves-no-records'`
    // sentinel and answers `records: null`.
    const silent = await start({ blockstoreDir: join(workdir, 'silent') })
    const b = await start({ blockstoreDir: join(workdir, 'b') })
    await b.dial(addrOf(silent))

    const verifier = verifierOn(b, [p1.issuerKey])

    const answered = await verifier.verify(silent.peerId)
    expect(answered.ok ? null : answered.failure.kind).toBe('no-records')

    // A syntactically real Ed25519 peer id that nothing is serving, so the send itself
    // fails and `RpcFailure`'s typed detail survives into `detail`.
    const nobody = (await identityFromSeed(UNSERVED_SEED)).peerId
    const unasked = await verifier.verify(nobody)
    expect(unasked.ok).toBe(false)
    expect(unasked.ok ? null : unasked.failure).toMatchObject({
      kind: 'unreachable',
      peerId: nobody,
      detail: expect.any(String),
    })
    expect(unasked.ok ? '' : (unasked.failure as { detail: string }).detail.length).toBeGreaterThan(0)
  }, 60_000)
})

describe('AUTH-02 — the kernel’s four refusal names arrive through this class unchanged', () => {
  /**
   * Without these three, a `PeerVerifier` whose failure path hardcoded
   * `{kind: 'untrusted-issuer', issuer: certificate.issuer}` instead of calling
   * `verifyCertificate` at all would leave every other assertion in this file green.
   *
   * All three fixtures satisfy **both** predecessor checks or the refusal under test is
   * never reached: each certificate is issued by the PINNED provider (or
   * `untrusted-issuer` fires first, `enrollment.ts:344`), and each names the `nodeKey` the
   * serving peer id implies (or step 3's `nodeKey-mismatch` fires before
   * `verifyCertificate` is called at all). This is the **opposite** of the borrowed-
   * certificate case below, which reuses the same machinery precisely in order to violate
   * the second condition.
   *
   * All three are reddened by replacing `#decide`'s `verifyCertificate` call with a
   * hardcoded `{kind: 'untrusted-issuer', …}`.
   */
  it('refuses a tampered signature as bad-signature, naming the certificate’s node key', async () => {
    const { certificate } = await certificateFor(FIXTURE_SEED, USER_SEED, Date.now())
    const last = certificate.signature.slice(-1)
    const tampered: NodeCertificate = {
      ...certificate,
      signature: certificate.signature.slice(0, -1) + (last === '0' ? '1' : '0'),
    }

    const served = await servedBy({ answer: () => recordsOf(tampered, FIXTURE_SEED), trustedIssuers: PINNED })
    cleanups.push(served.stop)

    const verdict = await served.verifier.verify(served.peerId)
    expect(verdict.ok).toBe(false)
    expect(verdict.ok ? null : verdict.failure).toMatchObject({
      kind: 'bad-signature',
      nodeKey: served.nodeKey,
    })
  })

  it('refuses an expired certificate as expired, with both expiresAt and now populated', async () => {
    const issuedAt = Date.now() - 60_000
    const { certificate } = await certificateFor(FIXTURE_SEED, USER_SEED, issuedAt, 1_000)
    expect(certificate.expiresAt).toBeLessThan(Date.now())

    const served = await servedBy({
      answer: () => recordsOf(certificate, FIXTURE_SEED),
      trustedIssuers: PINNED,
    })
    cleanups.push(served.stop)

    const verdict = await served.verifier.verify(served.peerId)
    expect(verdict.ok).toBe(false)
    const failure = verdict.ok ? null : (verdict.failure as { kind: string; expiresAt: number; now: number })
    expect(failure?.kind).toBe('expired')
    expect(failure?.expiresAt).toBe(certificate.expiresAt)
    expect(failure?.now).toBeGreaterThan(certificate.expiresAt)
  })

  it('refuses a not-yet-valid certificate as not-yet-valid, with both issuedAt and now populated', async () => {
    const issuedAt = Date.now() + 600_000
    const { certificate } = await certificateFor(FIXTURE_SEED, USER_SEED, issuedAt)
    expect(certificate.issuedAt).toBeGreaterThan(Date.now())

    const served = await servedBy({
      answer: () => recordsOf(certificate, FIXTURE_SEED),
      trustedIssuers: PINNED,
    })
    cleanups.push(served.stop)

    const verdict = await served.verifier.verify(served.peerId)
    expect(verdict.ok).toBe(false)
    const failure = verdict.ok ? null : (verdict.failure as { kind: string; issuedAt: number; now: number })
    expect(failure?.kind).toBe('not-yet-valid')
    expect(failure?.issuedAt).toBe(certificate.issuedAt)
    expect(failure?.now).toBeLessThan(certificate.issuedAt)
  })
})

describe('AUTH-02 — the five peer-level refusals', () => {
  /**
   * The borrowed certificate: genuinely signed by the pinned provider, unexpired, and for
   * somebody else. The **opposite fixture** to the three above, over the same machinery —
   * this one deliberately violates the `nodeKey` condition they all satisfy.
   *
   * Reddened by deleting the `certificate.nodeKey === expected` check in `#decide`. Without
   * it the verifier would accept any valid certificate from any peer, which is not
   * verification, it is a signature test. This is Plan 17-05's Mutation B.
   */
  it('refuses a certificate borrowed from another node as nodeKey-mismatch, naming both keys', async () => {
    const borrower = await identityFromSeed(BORROWED_SEED)
    const { certificate } = await certificateFor(BORROWED_SEED, USER_SEED, Date.now())
    expect(certificate.nodeKey).toBe(borrower.nodeKey)

    const served = await servedBy({
      answer: () => recordsOf(certificate, BORROWED_SEED),
      trustedIssuers: PINNED,
    })
    cleanups.push(served.stop)
    expect(borrower.nodeKey).not.toBe(served.nodeKey)

    const verdict = await served.verifier.verify(served.peerId)
    expect(verdict.ok).toBe(false)
    expect(verdict.ok ? null : verdict.failure).toStrictEqual({
      kind: 'nodeKey-mismatch',
      expected: served.nodeKey,
      presented: borrower.nodeKey,
    })
  })

  /** A peer id that names no Ed25519 key. `nodeKeyForPeerId` answers `null` and step 1 refuses. */
  it('refuses a peer id that names no Ed25519 key as unidentifiable-peer', async () => {
    // `peers: () => []` so `start`'s seeding loop issues nothing, and the counter below
    // reads only what `verify('not-a-peer-id')` caused. With the default thunk it reads 1
    // — which is the seeding loop working, and would make the assertion meaningless.
    const served = await servedBy({ answer: () => null, trustedIssuers: PINNED, peers: () => [] })
    cleanups.push(served.stop)

    const verdict = await served.verifier.verify('not-a-peer-id')
    expect(verdict.ok ? null : verdict.failure).toStrictEqual({
      kind: 'unidentifiable-peer',
      peerId: 'not-a-peer-id',
    })
    // And nothing was asked: there was no key to ask about.
    expect(served.requests()).toBe(0)
  })

  /** An answer of the wrong kind is named, not silently treated as an absence. */
  it('refuses an answer that is not a records frame as unanswerable-peer', async () => {
    const identity = await identityFromSeed(FIXTURE_SEED)
    const network = new MemoryNetwork()
    const serverRpc = new RpcEndpoint(network.connect(identity.peerId))
    const clientRpc = new RpcEndpoint(network.connect('the-verifier'))
    serverRpc.serve(async () => encodeResponse({ kind: 'error', reason: 'nope' }))
    const verifier = PeerVerifier.start({
      libp2p: new EventTarget() as unknown as Libp2p,
      rpc: clientRpc,
      peers: () => [],
      trustedIssuers: PINNED,
    })
    cleanups.push(() => {
      verifier.stop()
      serverRpc.close()
      clientRpc.close()
    })

    const verdict = await verifier.verify(identity.peerId)
    expect(verdict.ok).toBe(false)
    expect(verdict.ok ? null : verdict.failure).toMatchObject({
      kind: 'unanswerable-peer',
      peerId: identity.peerId,
    })
  })
})

describe('AUTH-02 — a node that pins nobody does no verification work at all', () => {
  /**
   * Decision 9's third row, made a **measurement** rather than a race.
   *
   * The zero is what turns the `undefined` assertion into a reading. If `start` subscribed
   * unconditionally, `verdictFor` would become defined — `untrusted-issuer`, because
   * `verifyCertificate` refuses against an empty anchor set at `enrollment.ts:344` — as
   * soon as the in-flight RPC landed, and the `undefined` assertion would pass only by
   * finishing first. The zero is paired with a known positive in the same test, so it is a
   * reading and not a counter nobody incremented.
   *
   * Reddened by deleting the `if (options.trustedIssuers.size === 0) return verifier` line
   * in `start`.
   */
  it('issues zero records requests and has no verdicts, beside a pinning verifier that issues one', async () => {
    const { certificate } = await certificateFor(FIXTURE_SEED, USER_SEED, Date.now())

    const pinsNobody = await servedBy({
      answer: () => recordsOf(certificate, FIXTURE_SEED),
      trustedIssuers: new Set<PublicKeyHex>(),
    })
    cleanups.push(pinsNobody.stop)

    // A verifier that pins nobody treats every connected peer as usable, exactly as every
    // node in this repository did before this phase.
    expect(pinsNobody.verifier.verifiedPeers).toStrictEqual([pinsNobody.peerId])
    expect(pinsNobody.verifier.verdictFor(pinsNobody.peerId)).toBeUndefined()
    expect(pinsNobody.requests()).toBe(0)

    const pins = await servedBy({
      answer: () => recordsOf(certificate, FIXTURE_SEED),
      trustedIssuers: PINNED,
    })
    cleanups.push(pins.stop)
    await until(
      () => pins.verifier.verdictFor(pins.peerId) !== undefined,
      5_000,
      'the pinning verifier’s seeded verdict',
    )

    // The same counter, on the same machinery, reading one.
    expect(pins.requests()).toBe(1)
    expect(pins.verifier.verdictFor(pins.peerId)?.ok).toBe(true)

    // And the zero above has not moved while that ran.
    expect(pinsNobody.requests()).toBe(0)
    expect(pinsNobody.verifier.verdictFor(pinsNobody.peerId)).toBeUndefined()
  })
})

describe('AUTH-02 — one verification per connection', () => {
  /**
   * Reddened by deleting the memo lookup at the top of `verify`.
   *
   * `start`'s seeding loop has already issued one request by the time this runs, so the
   * count below is the total for three routes into `verify` — the seed and two explicit
   * calls — and it is one.
   */
  it('computes a verdict once per peer and returns the same object', async () => {
    const { certificate } = await certificateFor(FIXTURE_SEED, USER_SEED, Date.now())
    const served = await servedBy({
      answer: () => recordsOf(certificate, FIXTURE_SEED),
      trustedIssuers: PINNED,
    })
    cleanups.push(served.stop)

    const first = await served.verifier.verify(served.peerId)
    const second = await served.verifier.verify(served.peerId)
    expect(second).toBe(first)
    expect(served.requests()).toBe(1)
  })

  /**
   * A verdict dropped on disconnect, so a peer that reconnects is verified again rather
   * than trusted from memory.
   *
   * Reddened by deleting the `#verdicts.delete` / `#inFlight.delete` pair in the
   * disconnect handler.
   */
  it('drops the cached verdict on peer:disconnect and verifies again on reconnect', async () => {
    const { certificate } = await certificateFor(FIXTURE_SEED, USER_SEED, Date.now())
    const served = await servedBy({
      answer: () => recordsOf(certificate, FIXTURE_SEED),
      trustedIssuers: PINNED,
      peers: () => [],
    })
    cleanups.push(served.stop)

    served.connect(served.peerId)
    await until(() => served.verifier.verdictFor(served.peerId) !== undefined, 5_000, 'the first verdict')
    expect(served.requests()).toBe(1)

    served.disconnect(served.peerId)
    expect(served.verifier.verdictFor(served.peerId)).toBeUndefined()

    served.connect(served.peerId)
    await until(() => served.verifier.verdictFor(served.peerId) !== undefined, 5_000, 'the second verdict')
    expect(served.requests()).toBe(2)
  })
})

describe('AUTH-02 — a peer connected before the verifier existed still gets a verdict', () => {
  /**
   * The relay case. `FabricNode.#compose` dials every `relayAddrs` entry before `rpc` and
   * therefore before any verifier exists, so those `peer:connect` events fire with nobody
   * listening. Without the seeding loop, a node configured with both `relayAddrs` and
   * `trustedIssuers` could never fetch a block from the one peer it is reachable through,
   * permanently, with no error anywhere.
   *
   * Reddened by deleting `for (const peer of options.peers()) void verifier.verify(peer)`
   * from `start`.
   */
  it('verifies a peer already present in peers() at construction, with no connect event', async () => {
    const { certificate } = await certificateFor(FIXTURE_SEED, USER_SEED, Date.now())
    const served = await servedBy({
      answer: () => recordsOf(certificate, FIXTURE_SEED),
      trustedIssuers: PINNED,
    })
    cleanups.push(served.stop)

    // No `connect()` call anywhere in this test: the peer was already in the thunk.
    await until(
      () => served.verifier.verdictFor(served.peerId) !== undefined,
      5_000,
      'a verdict for an already-connected peer',
    )
    expect(served.verifier.verdictFor(served.peerId)?.ok).toBe(true)
    expect(served.verifier.verifiedPeers).toStrictEqual([served.peerId])
  })
})

describe('AUTH-02 — a peer that enrols after connecting stops being excluded', () => {
  /**
   * **The defect this whole section exists for**, and the only one in Phase 17's merged
   * tree that needed an owner ruling rather than a fix.
   *
   * `verify` memoised a verdict for the life of the connection, so a node that enrolled
   * *after* a peer had already connected to it was excluded by that peer permanently, with
   * nothing reporting it. It was observed rather than reasoned about: a gate dialled a tab
   * before the tab's `serveAgent` was up, the `records` request went unanswered for the
   * whole 30 s RPC budget, and the refusal that eventually settled would have stood for
   * ever even though the tab held a valid certificate from the pinned issuer throughout.
   *
   * The fixture is the same peer answering differently over time — `holdsCertificate`
   * starts false, which is exactly a node that has not enrolled yet. Nothing about the
   * connection changes; only the answer does. That is the real sequence, and it is the one
   * a memo cannot survive.
   *
   * Reddened by deleting the `#refresh` call from the `verifiedPeers` getter: the first two
   * assertions still pass, and the poll then times out at `no-records` — the exact shape of
   * the production failure.
   */
  it('re-asks a peer whose refusal could change, and takes it once it holds a certificate', async () => {
    const { certificate } = await certificateFor(FIXTURE_SEED, USER_SEED, Date.now())
    let holdsCertificate = false
    const served = await servedBy({
      answer: () => (holdsCertificate ? recordsOf(certificate, FIXTURE_SEED) : null),
      trustedIssuers: PINNED,
      retryFloorMs: 0,
    })
    cleanups.push(served.stop)

    // Before enrolment: refused by name, and excluded. Both readings matter — a peer that
    // was excluded for some *other* reason would satisfy the second alone.
    await until(() => served.verifier.verdictFor(served.peerId) !== undefined, 5_000, 'the first verdict')
    const before = served.verifier.verdictFor(served.peerId)
    expect(before?.ok === false ? before.failure.kind : 'no verdict').toBe('no-records')
    expect(served.verifier.verifiedPeers).not.toContain(served.peerId)

    // The node enrols. Same peer, same connection, same verifier.
    holdsCertificate = true

    await until(
      () => served.verifier.verifiedPeers.includes(served.peerId),
      5_000,
      'the enrolled peer to be taken as a block source',
    )
    expect(served.verifier.verdictFor(served.peerId)?.ok).toBe(true)
  })

  /**
   * The same getter, the opposite guarantee: a refusal that *cannot* change is asked once.
   *
   * Without this, the fix above would trade a permanent exclusion for an unbounded request
   * rate — one RPC per peer per interval, for ever, aimed at a peer that already answered
   * dishonestly. `nodeKey-mismatch` is the borrowed-certificate case from the refusals
   * block above, and it is in `FINAL` for exactly that reason.
   *
   * `retryFloorMs: 0` is what makes this a reading of `FINAL` rather than of the floor —
   * with the floor disabled, the only thing that can be holding the count at 1 is the kind
   * check. Reddened by removing `'nodeKey-mismatch'` from `FINAL`, which takes the count to
   * one per read.
   */
  it('never re-asks a refusal that cannot change, however often the gate is read', async () => {
    const borrower = await identityFromSeed(BORROWED_SEED)
    const { certificate } = await certificateFor(BORROWED_SEED, USER_SEED, Date.now())
    const served = await servedBy({
      answer: () => recordsOf(certificate, BORROWED_SEED),
      trustedIssuers: PINNED,
      retryFloorMs: 0,
    })
    cleanups.push(served.stop)
    expect(borrower.nodeKey).not.toBe(served.nodeKey)

    await until(() => served.verifier.verdictFor(served.peerId) !== undefined, 5_000, 'the verdict')
    expect(served.requests()).toBe(1)

    for (let read = 0; read < 20; read += 1) {
      expect(served.verifier.verifiedPeers).not.toContain(served.peerId)
    }
    // Still one. The reads went through `#refresh` twenty times and it declined every time.
    expect(served.requests()).toBe(1)
  })

  /**
   * The floor is what bounds the retryable case, and it is measured rather than assumed.
   *
   * `no-records` is retryable, so the previous test's guard does not apply here and the
   * only thing standing between a per-block fetch loop and a per-block RPC is the
   * interval. The floor is set far above the test's own duration so that "did not re-ask"
   * cannot be a race with a timer.
   *
   * Reddened by deleting the `Date.now() - ... < this.#retryFloorMs` line.
   */
  it('holds a retryable refusal for the floor, so a hot read loop cannot become a request loop', async () => {
    const served = await servedBy({
      answer: () => null,
      trustedIssuers: PINNED,
      retryFloorMs: 600_000,
    })
    cleanups.push(served.stop)

    await until(() => served.verifier.verdictFor(served.peerId) !== undefined, 5_000, 'the verdict')
    expect(served.requests()).toBe(1)

    for (let read = 0; read < 50; read += 1) {
      expect(served.verifier.verifiedPeers).not.toContain(served.peerId)
    }
    expect(served.requests()).toBe(1)
  })

  /**
   * A peer in `peers()` that this verifier never saw connect is asked, rather than sitting
   * unasked for ever.
   *
   * Distinct from the seeding loop's case and not covered by it: `start` reads `peers()`
   * **once**, so a peer arriving after that read and before the listener takes effect
   * belongs to neither path. `peers` here returns the peer only after `start` has run,
   * which reproduces that window exactly — the seeding loop sees an empty list and no
   * `connect()` is ever fired.
   *
   * Reddened by deleting the `if (!this.#inFlight.has(peerId)) void this.verify(peerId)`
   * branch from `#refresh`.
   */
  it('asks about a peer that appeared in peers() without a connect event', async () => {
    const { certificate } = await certificateFor(FIXTURE_SEED, USER_SEED, Date.now())
    let visible = false
    const served = await servedBy({
      answer: () => recordsOf(certificate, FIXTURE_SEED),
      trustedIssuers: PINNED,
      peers: (peerId) => (visible ? [peerId] : []),
    })
    cleanups.push(served.stop)

    // The seeding loop saw nothing, and nothing dispatched a connect event.
    expect(served.requests()).toBe(0)
    expect(served.verifier.verdictFor(served.peerId)).toBeUndefined()

    visible = true
    await until(
      () => served.verifier.verifiedPeers.includes(served.peerId),
      5_000,
      'a verdict for a peer that only ever appeared in the thunk',
    )
  })
})

describe('AUTH-02 — an acceptance stops being one when the certificate under it expires', () => {
  /**
   * **The missing half of the asymmetry**, and the defect these two cases exist for.
   *
   * `#refresh` bounded its re-asking with three guards, and the first of them — *"a settled
   * acceptance is never re-asked"* — was written as though verification were monotone. It is
   * not. `expired` was deliberately left **out** of {@link FINAL} so that a refusal could be
   * promoted when a peer renewed, which is exactly the right reading of a clock-dependent
   * fact; but nothing anywhere read that clock in the other direction. So a peer accepted
   * once stayed accepted for as long as the connection lived, and the effective window in
   * which a lapsed certificate stopped being usable was the **connection** lifetime, not the
   * **certificate** lifetime. On the backbone a connection lives for days.
   *
   * Two sibling comments already record the doubt this closes, both of them describing a
   * property the code did not have: `relay-admission.ts` — *"`expired` staying out of
   * `PeerVerifier`'s `FINAL` set **should** mean a lapsed peer fails at its next renewal
   * rather than being cached as permanently refused"* — and `fabric-node.ts`'s
   * `reservationTtlMs` docblock, which says the same thing in the same words. Both were
   * true only of a peer that had already been *refused*.
   *
   * **Nothing here is revocation and nothing here builds any.** There is no CRL, no OCSP and
   * no revocation state in this repository; a certificate withdrawn before its `expiresAt`
   * is still honoured until that instant. This closes the expiry half only.
   *
   * **The clock is advanced, never slept through.** `PeerVerifierOptions.now` is a thunk for
   * this reason, following `authorizeCapability`. Every instant below is derived from `T0`,
   * so a failing run reproduces exactly.
   */
  const T0 = 1_800_000_000_000
  const LIFETIME_MS = 60_000

  /**
   * The core reading: demotion is **synchronous**, and it happens before the re-ask it
   * triggers can possibly answer.
   *
   * That ordering is the whole guarantee. Demoting only when a *replacement* verdict lands
   * would leave the acceptance standing for one round trip — and for ever if that round trip
   * never completes, which is the case measured immediately below.
   *
   * Reddened by deleting the `#demoteIfExpired` call from `#refresh` (or by making that
   * method return its argument unchanged): the first three assertions stay green, and the
   * `not.toContain` at the expired clock fails with the peer still in the verified set.
   */
  it('drops a settled acceptance out of the verified set the instant its expiresAt passes, and re-asks', async () => {
    const first = (await certificateFor(FIXTURE_SEED, USER_SEED, T0, LIFETIME_MS)).certificate
    // A renewal the peer obtains **without reconnecting** — same node key, same pinned
    // issuer, a later window. This is the sequence `FINAL`'s docblock already describes.
    const renewed = (await certificateFor(FIXTURE_SEED, USER_SEED, first.expiresAt, LIFETIME_MS)).certificate
    expect(first.expiresAt).toBe(T0 + LIFETIME_MS)
    expect(renewed.expiresAt).toBeGreaterThan(first.expiresAt)

    let now = T0
    let held = first
    const served = await servedBy({
      answer: () => recordsOf(held, FIXTURE_SEED),
      trustedIssuers: PINNED,
      now: () => now,
    })
    cleanups.push(served.stop)

    // 1. Accepted, at a clock inside the certificate's own window.
    await until(() => served.verifier.verdictFor(served.peerId) !== undefined, 5_000, 'the first verdict')
    expect(served.verifier.verdictFor(served.peerId)?.ok).toBe(true)
    expect(served.verifier.verifiedPeers).toContain(served.peerId)
    // Reading the gate against a live certificate costs nothing extra — the acceptance is
    // still an acceptance, so no request was issued.
    expect(served.requests()).toBe(1)

    // 2. The certificate lapses. Nothing disconnects, nothing about the conversation
    //    changes, the peer is still answering; only the clock moves — to the exact instant
    //    the kernel calls expired, since its predicate is `expiresAt <= now`
    //    (`core/src/enrollment.ts`).
    now = first.expiresAt

    // **Synchronous, in the same tick as the read.** No `await` between the getter and these
    // assertions, so no answer to the re-ask this call issued can have landed.
    expect(served.verifier.verifiedPeers).not.toContain(served.peerId)
    const demoted = served.verifier.verdictFor(served.peerId)
    expect(demoted?.ok).toBe(false)
    // The kernel's own name and the kernel's own fields, because the demotion is
    // `verifyCertificate`'s verdict rather than this class's opinion about a clock.
    expect(demoted?.ok === false ? demoted.failure : null).toStrictEqual({
      kind: 'expired',
      expiresAt: first.expiresAt,
      now: first.expiresAt,
    })

    // 3. Re-asked, not merely dropped — the promote-a-refusal behaviour is untouched, which
    //    is what `expired`'s absence from `FINAL` has always been for. The peer renews and
    //    is taken again, on the same connection.
    held = renewed
    now = first.expiresAt + DEFAULT_VERDICT_RETRY_FLOOR_MS + 1
    await until(
      () => served.verifier.verifiedPeers.includes(served.peerId),
      5_000,
      'the renewed peer to be taken as a block source again',
    )
    expect(served.verifier.verdictFor(served.peerId)?.ok).toBe(true)
    expect(served.requests()).toBeGreaterThan(1)
  })

  /**
   * What happens when the re-ask **cannot be answered**, which is the case a demotion that
   * waited for a replacement verdict would get wrong.
   *
   * Both halves are asserted, because each alone is satisfiable by a wrong implementation:
   *
   *   - **Not silently still accepted.** The peer is out of the verified set from the first
   *     read at the expired clock, stays out while the re-ask hangs, and is still out once
   *     that ask settles as `unreachable`. A design that demoted on the *answer* would keep
   *     serving blocks from a lapsed peer for the whole RPC budget — 30 s on a default
   *     `FabricNode` — and for ever if the peer simply never answers again.
   *   - **Not dropped on a transient either.** `unreachable` is not in {@link FINAL}, so the
   *     peer keeps being asked at the floor, and a renewal presented later is taken. This is
   *     the repository's own measured precedent: a gate request landing between
   *     `libp2p.handle` and `serveAgent` is destroyed in an empty handler set rather than
   *     delayed, and the correct verdict is reached **by re-asking** — ask 1 timed out after
   *     701 ms, ask 2 answered in 4 ms.
   *
   * The timeout is real rather than simulated: the server parks the second answer on a
   * promise this test resolves, and the client's own `timeoutMs` is 200 ms, so the
   * `unreachable` verdict is produced by `RpcEndpoint`'s timer on the production path.
   */
  it('keeps an expired acceptance out of the verified set when the re-ask times out, and takes the peer back when it answers again', async () => {
    const first = (await certificateFor(FIXTURE_SEED, USER_SEED, T0, LIFETIME_MS)).certificate
    const renewed = (await certificateFor(FIXTURE_SEED, USER_SEED, first.expiresAt, LIFETIME_MS)).certificate

    let releaseParkedAnswer = (): void => {}
    const parked = new Promise<NodeRecords | null>((resolve) => {
      releaseParkedAnswer = () => {
        resolve(null)
      }
    })
    cleanups.push(() => releaseParkedAnswer())

    let now = T0
    let phase: 'accept' | 'park' | 'renew' = 'accept'
    const served = await servedBy({
      answer: () => {
        if (phase === 'accept') return recordsOf(first, FIXTURE_SEED)
        if (phase === 'park') return parked
        return recordsOf(renewed, FIXTURE_SEED)
      },
      trustedIssuers: PINNED,
      now: () => now,
      clientTimeoutMs: 200,
    })
    cleanups.push(served.stop)

    await until(() => served.verifier.verdictFor(served.peerId) !== undefined, 5_000, 'the first verdict')
    expect(served.verifier.verifiedPeers).toContain(served.peerId)

    // The certificate lapses and the peer goes quiet in the same moment.
    now = first.expiresAt
    phase = 'park'

    expect(served.verifier.verifiedPeers).not.toContain(served.peerId)
    expect(served.verifier.verdictFor(served.peerId)?.ok).toBe(false)

    // The re-ask hangs and then times out. Throughout, and afterwards, excluded.
    await until(
      () => {
        const verdict = served.verifier.verdictFor(served.peerId)
        return verdict?.ok === false && verdict.failure.kind === 'unreachable'
      },
      5_000,
      'the parked re-ask to time out',
    )
    expect(served.verifier.verifiedPeers).not.toContain(served.peerId)
    expect(served.requests()).toBe(2)

    // A transient is not a death sentence: the peer answers again, with a renewal, and is
    // taken back on the same connection.
    phase = 'renew'
    now = first.expiresAt + DEFAULT_VERDICT_RETRY_FLOOR_MS + 1
    await until(
      () => served.verifier.verifiedPeers.includes(served.peerId),
      5_000,
      'the peer to be taken back once it answers again',
    )
    expect(served.verifier.verdictFor(served.peerId)?.ok).toBe(true)
  })
})

describe('AUTH-02 — a slow answer cannot overwrite a newer one', () => {
  /**
   * Re-asking made a settled answer able to arrive **late**, and this is the case that
   * makes that dangerous rather than merely untidy.
   *
   * Before re-verification existed, only one ask per peer could ever be outstanding, so
   * "the answer that arrives is the answer for the current connection" was true for free.
   * It is not true any more: a disconnect drops the in-flight entry, and the reconnect
   * issues a second ask while the first is still waiting on the wire. If the first then
   * finishes second, a stale refusal lands on top of a fresh acceptance — a peer that is
   * verified right now, excluded because of an answer about a connection that is over.
   *
   * **This test found a real flaw and is the reason the counter is per verifier rather than
   * per peer.** The obvious shape — a counter kept beside each peer's entry — resets when
   * `#onDisconnect` deletes that entry, so the ask issued after the reconnect is handed the
   * same generation as the one still in flight from before it, and the guard compares equal
   * on two different asks. That version fails here.
   *
   * The gate is a promise the test resolves by hand, so the ordering is chosen rather than
   * raced: ask 1 cannot answer until ask 2 already has.
   *
   * Reddened by either weakening the guard to `#lastAsk.has(peerId)` — the pre-retry
   * semantics — or by keying the counter off the peer's own entry.
   */
  it('discards an answer from an ask that a disconnect and reconnect superseded', async () => {
    const identity = await identityFromSeed(FIXTURE_SEED)
    const { certificate } = await certificateFor(FIXTURE_SEED, USER_SEED, Date.now())
    const network = new MemoryNetwork()
    const serverRpc = new RpcEndpoint(network.connect(identity.peerId))
    const clientRpc = new RpcEndpoint(network.connect('the-verifier'))

    let asks = 0
    let releaseFirstAsk = (): void => {}
    const firstAskMayAnswer = new Promise<void>((resolve) => {
      releaseFirstAsk = resolve
    })

    serverRpc.serve(async () => {
      asks += 1
      if (asks === 1) {
        // The stale answer: held until the test says so, and a refusal when it lands.
        await firstAskMayAnswer
        return encodeResponse({ kind: 'records', records: null })
      }
      return encodeResponse({ kind: 'records', records: recordsOf(certificate, FIXTURE_SEED) })
    })

    const events = new EventTarget()
    const verifier = PeerVerifier.start({
      libp2p: events as unknown as Libp2p,
      rpc: clientRpc,
      peers: () => [identity.peerId],
      trustedIssuers: PINNED,
    })
    cleanups.push(() => {
      releaseFirstAsk()
      verifier.stop()
      serverRpc.close()
      clientRpc.close()
    })

    // Ask 1 is issued by the seeding loop and is now parked inside the server handler.
    await until(() => asks === 1, 5_000, 'the first ask to reach the server')
    expect(verifier.verdictFor(identity.peerId)).toBeUndefined()

    // The connection drops and comes back. Ask 2 is issued and answers immediately.
    events.dispatchEvent(new CustomEvent('peer:disconnect', { detail: peerIdFromString(identity.peerId) }))
    events.dispatchEvent(new CustomEvent('peer:connect', { detail: peerIdFromString(identity.peerId) }))
    await until(() => verifier.verdictFor(identity.peerId)?.ok === true, 5_000, 'the second ask to verify')
    expect(asks).toBe(2)

    // Now let the stale answer land. It is about a connection that no longer exists.
    releaseFirstAsk()
    await new Promise((resolve) => setTimeout(resolve, 100))

    expect(verifier.verdictFor(identity.peerId)?.ok).toBe(true)
    expect(verifier.verifiedPeers).toContain(identity.peerId)
  })
})

describe('AUTH-02 — stopping removes the listeners', () => {
  /**
   * The absence is paired with a presence, so an inert instrument cannot pass: a connect
   * event **before** `stop` produces a verdict, and the same event after it does not.
   * Asserting only that `verifiedPeers` is empty after `stop` would be satisfied by a
   * verifier that never worked.
   *
   * **Which reading this is.** The plan offers dispatching `peer:connect` by hand on a real
   * libp2p object, or driving the same pair through `PeerVerifier` with a stub
   * `EventTarget`. This file takes the second: `PeerVerifier` uses exactly
   * `addEventListener` and `removeEventListener`, so a real node adds nothing observable,
   * and hand-dispatching a synthetic `peer:connect` on a live libp2p object would also be
   * seen by libp2p's own internal listeners.
   *
   * Reddened by making `stop()` a no-op — the second peer acquires a verdict too.
   */
  it('produces a verdict for a connect before stop, and none for a connect after it', async () => {
    const { certificate } = await certificateFor(FIXTURE_SEED, USER_SEED, Date.now())
    const served = await servedBy({
      answer: () => recordsOf(certificate, FIXTURE_SEED),
      trustedIssuers: PINNED,
      peers: () => [],
    })
    cleanups.push(served.stop)

    served.connect(served.peerId)
    await until(
      () => served.verifier.verdictFor(served.peerId) !== undefined,
      5_000,
      'a verdict for the peer that connected before stop',
    )

    served.verifier.stop()

    // A second, different peer id. Nothing serves it, so if the listener were still
    // attached the verdict would be `unreachable` — defined, which is the reading.
    const after = (await identityFromSeed(UNSERVED_SEED)).peerId
    served.connect(after)
    await new Promise((r) => setTimeout(r, 200))
    expect(served.verifier.verdictFor(after)).toBeUndefined()

    // And the earlier verdict, taken before stop, is still there — so this is not a
    // verifier that never worked.
    expect(served.verifier.verdictFor(served.peerId)?.ok).toBe(true)
  })

  /**
   * The stub above is a **conforming** `EventTarget`, and saying so is the point: this
   * reading passes whether or not `stop()` carries its flag, because `removeEventListener`
   * genuinely removes a listener here. The reading that falsifies `stop()` needs a real
   * libp2p object, and lives in `peer-gate.node.test.ts` next to the pin for why.
   *
   * **AMENDED 2026-11-21 (Phase 47.1, gap G2).** The last sentence stopped being true when
   * the js-libp2p family bump moved `main-event` to 1.0.5, which removes the wrapper it
   * registered. A real libp2p object now removes a listener as this stub does, so the
   * real-libp2p reading in `peer-gate.node.test.ts` also passes with the flag gone. The case
   * after this one is what falsifies a `stop()` without its flag now.
   */
  it('removes a listener from a conforming EventTarget, which is what makes the reading above weaker than the real one', () => {
    const plain = new EventTarget()
    let calls = 0
    const listener = (): void => {
      calls += 1
    }
    plain.addEventListener('peer:connect', listener)
    plain.dispatchEvent(new CustomEvent('peer:connect', { detail: 'one' }))
    plain.removeEventListener('peer:connect', listener)
    plain.dispatchEvent(new CustomEvent('peer:connect', { detail: 'two' }))
    expect(calls).toBe(1)
  })

  /**
   * Pins `PeerVerifier`'s `#stopped` flag, kept as defence in depth by ruling (47.1-GAPS G2).
   *
   * No other case can see the flag any more. Every emitter the verifier meets now removes a
   * listener on request, so with the flag deleted a stopped verifier still hears nothing.
   * This case hands it an emitter that keeps every listener, which is the shape
   * `main-event@1.0.4` had, so the flag is the only thing between a stopped verifier and an
   * event. Both halves are paired with a presence: the connect before `stop` gives a
   * verdict, and that verdict must survive a disconnect sent after `stop`.
   *
   * Reddened twice, by deleting `if (this.#stopped) return` from `#onConnect` (the unserved
   * peer gets a verdict) and, separately, from `#onDisconnect` (the served peer's verdict
   * is dropped).
   */
  it('ignores events after stop even when the emitter never removes a listener', async () => {
    class KeepsEveryListener extends EventTarget {
      override removeEventListener(): void {}
    }
    const leaky = new KeepsEveryListener()
    const { certificate } = await certificateFor(FIXTURE_SEED, USER_SEED, Date.now())
    const served = await servedBy({
      answer: () => recordsOf(certificate, FIXTURE_SEED),
      trustedIssuers: PINNED,
      peers: () => [],
      events: leaky,
    })
    cleanups.push(served.stop)

    served.connect(served.peerId)
    await until(
      () => served.verifier.verdictFor(served.peerId) !== undefined,
      5_000,
      'a verdict for the peer that connected before stop',
    )

    served.verifier.stop()

    const after = (await identityFromSeed(UNSERVED_SEED)).peerId
    served.connect(after)
    served.disconnect(served.peerId)
    await new Promise((r) => setTimeout(r, 200))

    expect(served.verifier.verdictFor(after)).toBeUndefined()
    expect(served.verifier.verdictFor(served.peerId)?.ok).toBe(true)
  })
})

describe('W4 — a cached certificate is a hint and can never widen what is accepted', () => {
  /** A cache that answers with exactly what it is given, however unreasonable. */
  function holding(certificate: NodeCertificate | undefined): CertificateCache {
    return {
      load: async () => certificate,
      save: async () => {},
    }
  }

  it('skips the round trip when the cached certificate verifies', async () => {
    // The benefit half. Without a cache this costs one RPC per peer per process, paid
    // again on every restart even for a peer verified minutes earlier.
    const subject = new Uint8Array(SEED_BYTES).fill(0xa1)
    const identity = await identityFromSeed(FIXTURE_SEED)
    const { authority, certificate } = await certificateFor(identity.seed, subject, Date.now())

    const rig = await servedBy({
      answer: async () => recordsOf(certificate, identity.seed),
      trustedIssuers: new Set([authority.issuerKey]),
      certificates: holding(certificate),
    })
    try {
      rig.connect(rig.peerId)
      await vi.waitFor(() => expect(rig.verifier.verifiedPeers).toContain(rig.peerId))
      // **Nothing was asked.** This is the whole point of the cache, and asserting the
      // verdict alone would pass with the cache doing nothing at all.
      expect(rig.requests(), 'the peer was asked despite a usable cached certificate').toBe(0)
    } finally {
      rig.stop()
    }
  })

  it('refuses a cached certificate for a different node, and asks instead', async () => {
    // The attack the whole verifier exists for, moved into the cache: a certificate that
    // is perfectly valid and belongs to somebody else. If the cache were believed, a
    // poisoned or mis-keyed entry would admit any peer.
    const identity = await identityFromSeed(FIXTURE_SEED)
    const other = await certificateFor(new Uint8Array(SEED_BYTES).fill(0xa2), new Uint8Array(SEED_BYTES).fill(0xa3), Date.now())
    const mine = await certificateFor(identity.seed, new Uint8Array(SEED_BYTES).fill(0xa4), Date.now())

    const rig = await servedBy({
      answer: async () => recordsOf(mine.certificate, identity.seed),
      trustedIssuers: new Set([mine.authority.issuerKey, other.authority.issuerKey]),
      certificates: holding(other.certificate),
    })
    try {
      rig.connect(rig.peerId)
      await vi.waitFor(() => expect(rig.verifier.verifiedPeers).toContain(rig.peerId))
      // It fell through and asked — so the acceptance came from the wire, not the cache.
      expect(rig.requests(), 'a certificate for another node was taken from the cache').toBe(1)
      expect(rig.verifier.verdictFor(rig.peerId)).toMatchObject({
        ok: true,
        certificate: { nodeKey: mine.certificate.nodeKey },
      })
    } finally {
      rig.stop()
    }
  })

  it('refuses a cached certificate no pinned issuer signed, and asks instead', async () => {
    // The issuer set is read at the moment of the check, not at the moment of the write.
    // A node that un-pinned an issuer must stop accepting its certificates immediately,
    // including ones it had already cached — otherwise un-pinning would take a wipe.
    const identity = await identityFromSeed(FIXTURE_SEED)
    const stranger = await certificateFor(identity.seed, new Uint8Array(SEED_BYTES).fill(0xa5), Date.now())
    const pinned = await certificateFor(identity.seed, new Uint8Array(SEED_BYTES).fill(0xa6), Date.now())

    const rig = await servedBy({
      answer: async () => recordsOf(pinned.certificate, identity.seed),
      trustedIssuers: new Set([pinned.authority.issuerKey]),
      certificates: holding({ ...stranger.certificate, issuer: 'f'.repeat(64) }),
    })
    try {
      rig.connect(rig.peerId)
      await vi.waitFor(() => expect(rig.verifier.verifiedPeers).toContain(rig.peerId))
      expect(rig.requests(), 'a certificate from an unpinned issuer was taken from the cache').toBe(1)
    } finally {
      rig.stop()
    }
  })

  it('asks when the cached certificate has expired, because the peer has probably renewed', async () => {
    // At a one-hour lifetime this is the ORDINARY case, not an unusual one. Returning the
    // cached refusal would turn a stale copy into a verdict the peer could not correct.
    const identity = await identityFromSeed(FIXTURE_SEED)
    const stale = await certificateFor(identity.seed, new Uint8Array(SEED_BYTES).fill(0xa7), Date.now() - 7_200_000, 3_600_000)
    const fresh = await certificateFor(identity.seed, new Uint8Array(SEED_BYTES).fill(0xa8), Date.now())

    const rig = await servedBy({
      answer: async () => recordsOf(fresh.certificate, identity.seed),
      trustedIssuers: new Set([stale.authority.issuerKey, fresh.authority.issuerKey]),
      certificates: holding(stale.certificate),
    })
    try {
      rig.connect(rig.peerId)
      await vi.waitFor(() => expect(rig.verifier.verifiedPeers).toContain(rig.peerId))
      expect(rig.requests(), 'an expired cached certificate was accepted').toBe(1)
    } finally {
      rig.stop()
    }
  })
})

describe('47-GAPS B24 — the two reads the fabric DHT gate takes', () => {
  /**
   * `reask` exists because the gate's first measured run named nobody: a node dials its relay
   * before it serves `records`, so the relay's first ask is destroyed and the memo keeps every
   * caller on it for the whole RPC budget. Produced here with a first answer that is parked by
   * hand, so "the first ask never answers in time" is chosen rather than raced.
   *
   * Reddened by making `reask` a no-op while an ask is in flight (the `#inFlight.delete` line):
   * the second ask is never issued and the peer stands `unknown`.
   */
  it('asks again while the first ask is parked, and the parked answer landing second writes nothing', async () => {
    const { certificate } = await certificateFor(FIXTURE_SEED, USER_SEED, Date.now())
    let release = (): void => {}
    const parked = new Promise<void>((resolve) => {
      release = resolve
    })
    let answers = 0
    const served = await servedBy({
      answer: async () => {
        answers += 1
        if (answers === 1) {
          await parked
          return null
        }
        return recordsOf(certificate, FIXTURE_SEED)
      },
      trustedIssuers: PINNED,
      retryFloorMs: 0,
    })
    cleanups.push(() => {
      release()
      served.stop()
    })

    await until(() => served.requests() === 1, 5_000, 'the first ask to reach the peer')
    expect(served.verifier.standing(served.peerId)).toBe('unknown')

    served.verifier.reask(served.peerId)
    await until(() => served.verifier.standing(served.peerId) === 'admitted', 2_000, 'the re-ask to admit')
    expect(served.requests()).toBe(2)

    release()
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(served.verifier.standing(served.peerId)).toBe('admitted')
  })

  it('asks nothing inside the floor, and nothing at all of a refusal that cannot change', async () => {
    const { certificate } = await certificateFor(BORROWED_SEED, USER_SEED, Date.now())
    const served = await servedBy({
      answer: () => recordsOf(certificate, BORROWED_SEED),
      trustedIssuers: PINNED,
      retryFloorMs: 60_000,
    })
    cleanups.push(served.stop)
    await until(() => served.verifier.verdictFor(served.peerId) !== undefined, 5_000, 'the verdict')
    expect(served.verifier.standing(served.peerId)).toBe('refused')
    for (let ask = 0; ask < 10; ask += 1) served.verifier.reask(served.peerId)
    expect(served.requests()).toBe(1)
  })

  /**
   * `standing` is read on every DHT reply, so it must not write. It reads the clock, so a
   * lapsed acceptance stands `refused` before anything demotes it, and the settled verdict is
   * left as it was. Reddened by dropping the `expiresAt > now` comparison from `standing`.
   */
  it('reads a lapsed acceptance as refused, and writes nothing while reading it', async () => {
    const T0 = 1_800_000_000_000
    const { certificate } = await certificateFor(FIXTURE_SEED, USER_SEED, T0, 60_000)
    let now = T0
    const served = await servedBy({
      answer: () => recordsOf(certificate, FIXTURE_SEED),
      trustedIssuers: PINNED,
      now: () => now,
    })
    cleanups.push(served.stop)
    await until(() => served.verifier.verdictFor(served.peerId) !== undefined, 5_000, 'the verdict')
    expect(served.verifier.standing(served.peerId)).toBe('admitted')

    now = certificate.expiresAt
    expect(served.verifier.standing(served.peerId)).toBe('refused')
    // Pure: the acceptance is still the settled verdict, and no request was issued.
    expect(served.verifier.verdictFor(served.peerId)?.ok).toBe(true)
    expect(served.requests()).toBe(1)
  })

  it('stands every peer admitted, and asks nobody, on a node that pins no issuer', async () => {
    const served = await servedBy({ answer: () => null, trustedIssuers: new Set() })
    cleanups.push(served.stop)
    served.verifier.reask(served.peerId)
    expect(served.verifier.standing(served.peerId)).toBe('admitted')
    expect(served.verifier.standing('anybody')).toBe('admitted')
    expect(served.requests()).toBe(0)
  })
})

describe('47-GAPS B24 — what the DHT gate reads to schedule a re-ask (owner ruling 2026-11-23)', () => {
  /**
   * A refusal the peer gave is definite; silence and a clock are not. Reddened by making every
   * refusal definite (the `NOT_DEFINITE` read): the silent peer reads definite and the gate
   * would hold it as final after one destroyed ask.
   */
  it('reads no certificate as definite, a timed-out ask as not, and an acceptance with its expiresAt', async () => {
    const none = await servedBy({ answer: () => null, trustedIssuers: PINNED })
    cleanups.push(none.stop)
    await until(() => none.verifier.verdictFor(none.peerId) !== undefined, 5_000, 'the no-records verdict')
    expect(none.verifier.dhtVerdict(none.peerId)).toStrictEqual({ kind: 'refused', definite: true })

    const silent = await servedBy({
      answer: () => new Promise<null>(() => {}),
      trustedIssuers: PINNED,
      clientTimeoutMs: 200,
    })
    cleanups.push(silent.stop)
    await until(() => silent.verifier.verdictFor(silent.peerId) !== undefined, 5_000, 'the timed-out verdict')
    expect(silent.verifier.verdictFor(silent.peerId)).toMatchObject({ ok: false, failure: { kind: 'unreachable' } })
    expect(silent.verifier.dhtVerdict(silent.peerId)).toStrictEqual({ kind: 'refused', definite: false })

    const T0 = 1_800_000_000_000
    const { certificate } = await certificateFor(FIXTURE_SEED, USER_SEED, T0, 60_000)
    let now = T0
    const member = await servedBy({ answer: () => recordsOf(certificate, FIXTURE_SEED), trustedIssuers: PINNED, now: () => now })
    cleanups.push(member.stop)
    await until(() => member.verifier.verdictFor(member.peerId) !== undefined, 5_000, 'the acceptance')
    expect(member.verifier.dhtVerdict(member.peerId)).toStrictEqual({ kind: 'admitted', until: certificate.expiresAt })
    now = certificate.expiresAt
    expect(member.verifier.dhtVerdict(member.peerId)).toStrictEqual({ kind: 'refused', definite: false })
  })

  /**
   * `reconsider` is the one ask past `FINAL` and the floor, for a new connection or an identify
   * change. Reddened by routing it through `reask` (the floor and `FINAL` swallow it).
   */
  it('asks a peer whose refusal cannot change again when reconsidered, once per call, and no more', async () => {
    const { certificate } = await certificateFor(BORROWED_SEED, USER_SEED, Date.now())
    const served = await servedBy({
      answer: () => recordsOf(certificate, BORROWED_SEED),
      trustedIssuers: PINNED,
      retryFloorMs: 60_000,
    })
    cleanups.push(served.stop)
    await until(() => served.verifier.verdictFor(served.peerId) !== undefined, 5_000, 'the verdict')
    served.verifier.reask(served.peerId)
    expect(served.requests()).toBe(1)
    served.verifier.reconsider(served.peerId)
    await until(() => served.requests() === 2, 2_000, 'the reconsidered ask')
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(served.requests()).toBe(2)
    expect(served.verifier.dhtVerdict(served.peerId)).toStrictEqual({ kind: 'refused', definite: true })
  })
})
