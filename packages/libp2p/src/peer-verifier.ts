/**
 * AUTH-02 — one named verdict per peer, computed offline against pinned issuer keys.
 *
 * `verifyCertificate` (`@o2/core`) has been complete since Phase 6 with no production
 * caller. This is that caller. It turns "a peer presents a certificate" into a per-peer
 * fact a gate can read, and it does so **offline by construction**: the trust anchors are
 * an argument to `verifyCertificate`, so there is nothing for the verification step to
 * reach out to. The only network call this class makes is the `records` request that
 * *fetches* the certificate; deciding whether to believe it touches nothing.
 *
 * ## Why the five extra failure kinds are here and not in the kernel
 *
 * `CertificateFailure` is about a **certificate**. Its kinds — `untrusted-issuer`,
 * `bad-signature`, `not-yet-valid`, `expired`, and since 2026-08-11 the four the X.509
 * profile's gate adds (`x509-not-hex`, `x509-profile-refused`, `x509-mismatch`,
 * `x509-bad-signature`) — are all statements about a signed document, and they pass
 * through this class unchanged so that a caller reads exactly the name `enrollment.ts`
 * produced. **No count is written here on purpose**: the sentence one paragraph down
 * carries a number because it enumerates a union declared in this file, which a reader
 * can check against the screen; this one describes a union declared in another package,
 * where a number would be a claim with an expiry date.
 *
 * The five added below are about a **conversation**: the mismatch (`nodeKey-mismatch`),
 * the silence (`no-records`), the peer id that names no Ed25519 key
 * (`unidentifiable-peer`), the unparseable answer (`unanswerable-peer`) and the
 * unreachability (`unreachable`). None of them is a fact about the signed statement, so
 * none of them belongs in `@o2/core`. **Five** is the count of non-`CertificateFailure`
 * members of {@link PeerFailure}; if a member is added, this sentence is what has to
 * change with it. That number is exempt from this phase's "measure before you write it
 * down" rule for a stated reason: it enumerates union members declared a few lines below,
 * so a reader checks it by counting what is on the screen and `tsc` sees both. It
 * describes the *type*, never the runtime.
 *
 * ## Why this class issues its own request rather than reusing `RpcRecordIndex`
 *
 * The obvious reuse is `new RpcRecordIndex(rpc, () => [peerId]).recordsFor(expected)` — a
 * single-element thunk does ask exactly one peer. It is wrong, and it looks right until
 * two of that class's lines are read side by side. `#ask` wraps `rpc.request` in a
 * `try/catch` that returns `null` with the comment *"unreachable peer — ask the next
 * one"* (`net/src/discovery.ts:62-68`), and `recordsFor` then falls out of its loop as
 * `undefined` (`:53-60`). So an unreachable peer and a peer answering `records: null` are
 * the same value, and there is no surviving error object for an `unreachable` verdict's
 * `detail` to come from — that arm is not constructible through the class at all.
 * Skip-and-continue is correct for a multi-peer lookup and wrong for a per-peer verdict.
 * `encodeRequest`/`parseResponse` are already on the `@o2/net` barrel, so issuing the
 * frame here costs one import and no new surface.
 *
 * ## Why a node that pins nobody does no work at all
 *
 * `verifyCertificate` refuses against an empty anchor set — `trustedIssuers.has(...)` is
 * its first check — so a verifier that subscribed unconditionally would compute and cache
 * a verdict (`untrusted-issuer`, or `no-records`) for every peer every node in this
 * repository ever connects to, and would emit an unrequested `records` request through
 * `EgressGuard` for a result nothing reads. Not one `FabricNode` in this repository
 * configures an anchor. Gating the subscription is what makes "a node with no trust
 * anchors has no verdicts" true *by construction* — `verdictFor` is undefined because
 * nothing ever computed a verdict, not because a caller asked before the RPC landed. The
 * empty-anchor case then costs exactly nothing, which is the reason this is safe to land.
 *
 * ## Why an already-connected peer is seeded
 *
 * `FabricNode.#compose` dials every `relayAddrs` entry immediately after `createLibp2p`,
 * long before `rpc` and therefore long before this class exists — so every one of those
 * `peer:connect` events fires with no listener attached, and any inbound connection
 * arriving in the same window does the same. The only production consumer of
 * `verifiedPeers` reads the list and never triggers verification. Without the seeding
 * loop, a node configured with both `relayAddrs` and `trustedIssuers` — the browser
 * topology `relayAddrs` exists for — could never fetch a block from the one peer it is
 * reachable through, permanently, with nothing reporting it.
 *
 * ## Why a verdict is re-asked, and what stops that being unbounded
 *
 * Seeding covers a peer that was already connected. It does **not** cover a peer whose
 * *answer* changes afterwards, and that turned out to be the more common case: a node that
 * enrols after a peer has connected to it was excluded by that peer for the life of the
 * connection, silently. It was found by measurement rather than review — a gate dialled a
 * browser tab before the tab's `serveAgent` was up, and the refusal that settled would have
 * stood for ever even though the tab held a valid certificate from the pinned issuer
 * throughout. The same window exists on the Node tier, where `FabricNode` dials its
 * provider inside `resolveCertificate`, also before `serveAgent`.
 *
 * So `verifiedPeers` re-asks. Which verdicts it will re-ask is decided by {@link FINAL},
 * and that split is the same one this comment already draws above: a fact about a **signed
 * document** cannot change while the connection lives, and a fact about the **conversation**
 * can. Two guards keep the cost bounded — a `FINAL` refusal is never re-asked, and nothing
 * is re-asked inside {@link DEFAULT_VERDICT_RETRY_FLOOR_MS}. The ceiling is therefore one
 * request per connected peer per interval, paid only while something is actually fetching
 * blocks.
 *
 * **This is a fabric-wide behaviour, not a local fix**, which is why it was held for an
 * owner ruling rather than patched when it was found (2026-08-01).
 *
 * ## The half of that asymmetry which was missing, and is not any more
 *
 * A third guard stood beside those two and read *"a settled acceptance is never re-asked:
 * verification is monotone here — nothing below revokes"*. The premise was true and the
 * conclusion did not follow from it. A certificate is not open-ended; it names its own
 * `expiresAt`, and honouring an acceptance past that instant made the window in which a
 * lapsed peer stopped being usable the **connection** lifetime rather than the
 * **certificate** lifetime. On the backbone a connection lives for days.
 *
 * The shape of the mistake is worth keeping, because it was a half-applied insight rather
 * than an oversight: `expired` was deliberately kept **out** of {@link FINAL} precisely
 * because it is a statement about a clock, so a *refusal* could be promoted when the peer
 * renewed — and nothing anywhere demoted an *acceptance* on the same reading of the same
 * clock. {@link PeerVerifier.#demoteIfExpired} is the missing direction; the promotion is
 * untouched.
 *
 * **It is expiry, and it is not revocation.** No CRL, no OCSP, no revocation state exists
 * anywhere in this repository, and this adds none. A certificate withdrawn by its issuer
 * before `expiresAt` is still honoured until that instant, and closing *that* gap is a
 * separate design question involving an owner. What is closed here is only the half where
 * the signed document itself says it has stopped being valid.
 *
 * ## Packaging — the paragraph that stood here described a gap, and the gap is closed
 *
 * It read: *"It lives in `@o2/node` because that is where Plan 17-04 put it, and
 * `@o2/browser` does not depend on `@o2/node` — so **the browser tier still cannot
 * construct one, and browser-tier verification is still UNMEASURED**"*. That was accurate
 * for as long as the file sat in `@o2/node`, and on 2026-08-14 the file moved here. The
 * sentence is quoted rather than deleted because the *reasoning* under it is what chose
 * this directory, and a reader who finds the move surprising needs the argument that made
 * it the only destination.
 *
 * The clause it turned on is unchanged and still true: this is a **packaging** fact, not a
 * capability one. Nothing here reads what kind of node a peer is; there is no field to
 * branch on. That is why the fix was a `git mv` and two barrel lines rather than a browser
 * implementation of anything.
 *
 * ### `@o2/net` was named first and is impossible — measured 2026-08-04, still true
 *
 * An earlier draft read: *"moving this file to `@o2/net` is a barrel change with no code
 * change"*. That is **false**, and it was false for a reason the sentence did not consider:
 * it checked *"nothing Node-only"*, and `@o2/net`'s bar is stricter than that.
 *
 * `purity.node.test.ts` lists `net` in `PORTABLE` and refuses the specifier pattern
 * `/^@libp2p\//` there outright — *"libp2p modules belong in an adapter package"* — because
 * the portable tier must also work over the in-process `MemoryNetwork` transport, not
 * merely in a browser. This module imports `@libp2p/interface`, so that move would redden
 * the guard by name. Four separate comments in `packages/net` already say the same thing
 * about the sibling half (`reduce-job.ts`: *"that derivation lives in `@o2/libp2p`, which
 * `@o2/net` may not import"*; also `discover-candidates.ts`, `capability-authorizer.ts`,
 * `start-report.test.ts`, the last of which calls the edge *"the wrong direction"*). **Do
 * not "tidy" this file down one tier.**
 *
 * ### Why here, and what it cost
 *
 * `@o2/libp2p` is the dual-target middle tier — permitted to use libp2p, forbidden `node:`
 * and `@o2/node` (`purity.node.test.ts`'s `DUAL_TARGET`) — and *both* `@o2/node` and
 * `@o2/browser` already depend on it, so it delivers what the move was for without
 * `@o2/browser` acquiring `@o2/node`. `nodeKeyForPeerId` is a sibling here, so that import
 * is relative rather than a package specifier.
 *
 * The two prices were named in advance and both were paid, not avoided:
 *
 *   - **`@o2/libp2p` gained a dependency on `@o2/net`**, a package edge that did not exist
 *     before. It is acyclic — nothing under `packages/net/src` imports `@o2/libp2p`, only
 *     names it in prose, which is what the four comments above are — and it is the
 *     permitted direction. It is still a new edge and not a barrel line.
 *   - **Three `mutation-ledger.ts` entries (`M33`, `M34`, `M35`) are keyed on this file's
 *     path** and were repointed with the move. `mutation-guard.node.test.ts` reads each
 *     `entry.file` off disk and each `find` string out of it, so a move without the repoint
 *     reddens that guard — which is the intended behaviour and was watched happening.
 *
 * ### The instrument that sees a bad destination, which is not `tsc`
 *
 * Recorded because the obvious check does not work and somebody will otherwise rely on it.
 * Planting an `@o2/node` import into `browser-node.ts` and running `npx tsc --noEmit` exits
 * **0** — hoisted `node_modules` resolves the specifier whatever `packages/browser/package
 * .json` declares. The instrument that refuses it is `purity.node.test.ts`, which reports
 * *"packages/browser/src/browser-node.ts imports \"@o2/node\" — a dual-target package must
 * not depend on the Node adapters"*. A before/after reading of this move taken with `tsc`
 * alone would have passed in both directions and established nothing.
 *
 * **The paragraph above names the specifier in prose and never as syntax, and writing the
 * syntax back reddens the very guard it describes.** It used to spell the plant out as a
 * one-line ES import — the `import { … }` keyword, the `from` keyword, and the specifier in
 * quotes — which was fine while this file sat in `@o2/node`, a package
 * `purity.node.test.ts` scans neither as `PORTABLE` nor as `DUAL_TARGET`. Arriving here put
 * the file inside a scanned root, and `specifiersOf` is a regex over raw text with no
 * notion of a comment: the example matched `/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/` and
 * this module was reported as importing the Node adapters on the first run after the move.
 * Twice, in fact — the second time from the sentence quoting the first. That is the scanner
 * being conservative rather than wrong: a text scan that tried to skip comments would be a
 * parser, and the failure mode of getting *that* wrong is a forbidden import hiding behind
 * a `//`.
 */

import { verifyCertificate } from '@o2/core'
import type { CanonicalValue, CertificateFailure, NodeCertificate, PublicKeyHex } from '@o2/core'
import { nodeKeyForPeerId } from './identity.ts'
import { RpcFailure, encodeRequest, parseResponse } from '@o2/net'
import type { RpcEndpoint } from '@o2/net'
import type { Libp2p, PeerId } from '@libp2p/interface'
import type { DhtVerdict } from './fabric-dht-gate.ts'

/**
 * Why a peer is not a verified peer.
 *
 * The `CertificateFailure` kinds arrive from `@o2/core` unchanged. The five below
 * are facts about the conversation rather than about the signed statement — see the
 * module comment for why they are not in the kernel, and for why the count in that
 * sentence has to move if this union does.
 */
export type PeerFailure =
  | CertificateFailure
  /** The certificate names a key other than the one this peer authenticated with. */
  | { readonly kind: 'nodeKey-mismatch'; readonly expected: PublicKeyHex; readonly presented: PublicKeyHex }
  /** The peer answered, and said it holds no records. */
  | { readonly kind: 'no-records'; readonly nodeKey: PublicKeyHex }
  /** The peer id names no Ed25519 key, so no `nodeKey` could be expected of it. */
  | { readonly kind: 'unidentifiable-peer'; readonly peerId: string }
  /** The peer answered with something that is not a `records` frame. */
  | { readonly kind: 'unanswerable-peer'; readonly peerId: string; readonly detail: string }
  /** The request never got an answer. Distinct from every kind above: nothing was said. */
  | { readonly kind: 'unreachable'; readonly peerId: string; readonly detail: string }

export type PeerVerdict =
  | { readonly ok: true; readonly certificate: NodeCertificate }
  | { readonly ok: false; readonly failure: PeerFailure; readonly reason: string }

/**
 * The refusals that cannot become an acceptance while this connection lives.
 *
 * The split is the same one the module comment draws between a fact about a **signed
 * document** and a fact about a **conversation**, and it is the whole of what bounds the
 * re-asking below. Each member is here for its own reason, not by category:
 *
 * - `unidentifiable-peer` — a statement about the peer id itself, which is fixed for the
 *   connection. A peer id that names no Ed25519 key cannot start naming one.
 * - `nodeKey-mismatch` — the peer presented a certificate for somebody else's key. This is
 *   the impersonation step 3 exists to catch; re-asking would spend an RPC per interval,
 *   forever, on a peer that already answered dishonestly.
 * - `bad-signature` — the document does not verify. A peer that could produce one that did
 *   would have sent it.
 * - `untrusted-issuer` — signed by a provider this node does not pin. The anchor set is
 *   fixed at construction, so this cannot change without a new verifier.
 * - the four X.509 kinds (`x509-not-hex`, `x509-profile-refused`, `x509-mismatch`,
 *   `x509-bad-signature`), added 2026-08-11 with the profile's wiring. They are here for
 *   `bad-signature`'s reason exactly: each is a fact about the document that was
 *   presented, and a peer that could produce a certificate whose X.509 form held up would
 *   have sent that one. Leaving them retryable would have spent one RPC per interval,
 *   for the life of the connection, re-asking a peer that has already answered with a
 *   certificate whose two halves say different things.
 *
 * **`expired` and `not-yet-valid` are deliberately absent**, though they are
 * `CertificateFailure`s like the last two. Both are statements about a clock rather than
 * about the document's validity: a not-yet-valid certificate becomes valid by waiting, and
 * an expired one is replaced by a renewal the peer can obtain without reconnecting.
 *
 * That reading is now used in both directions rather than one. It always meant an `expired`
 * **refusal** could be promoted; since {@link PeerVerifier.#demoteIfExpired} it also means an
 * **acceptance** is demoted to `expired` the moment the certificate under it lapses — same
 * clock, same name, opposite direction. A set that governs only promotion would have made
 * this class's guarantee "verified at some point during this connection", which is not what
 * a gate deciding who to fetch a block from *right now* can act on.
 *
 * A disconnect clears everything regardless — {@link PeerVerifier} drops both maps on
 * `peer:disconnect` — so "final" means *for this connection*, never *forever*.
 */
const FINAL: ReadonlySet<PeerFailure['kind']> = new Set<PeerFailure['kind']>([
  'unidentifiable-peer',
  'nodeKey-mismatch',
  'bad-signature',
  'untrusted-issuer',
  'x509-not-hex',
  'x509-profile-refused',
  'x509-mismatch',
  'x509-bad-signature',
])

/**
 * 47-GAPS B24 — the refusals the fabric DHT gate re-asks with backoff rather than holding as
 * final for the connection (see {@link PeerVerifier.dhtVerdict}): nobody answered, or the
 * answer was about a clock.
 */
const NOT_DEFINITE: ReadonlySet<PeerFailure['kind']> = new Set<PeerFailure['kind']>([
  'unreachable',
  'expired',
  'not-yet-valid',
])

/**
 * How long a retryable refusal stands before a read of {@link PeerVerifier.verifiedPeers}
 * asks again.
 *
 * This is the only thing bounding the re-ask rate, so it is a real cost knob and not a
 * tuning detail: with N connected peers all holding retryable refusals, this node issues at
 * most N requests per interval, and only while something is actually asking for blocks.
 *
 * Chosen against the value it has to beat rather than by preference. `FabricNode`'s default
 * `rpcTimeoutMs` is 30 s, which is how long the `unreachable` case takes to settle in the
 * worst case; a floor materially longer than that would make a peer that was merely dialled
 * early wait multiples of a timeout it already paid once. Five seconds is short enough that
 * the second ask lands promptly after a peer finishes starting, and long enough that a
 * fetch loop reading this getter per block cannot turn it into a request per block.
 */
export const DEFAULT_VERDICT_RETRY_FLOOR_MS = 5_000

export interface PeerVerifierOptions {
  readonly libp2p: Libp2p
  readonly rpc: RpcEndpoint
  /** The peers currently connected. A thunk, so a peer that arrives later is included. */
  readonly peers: () => readonly string[]
  /**
   * Provider keys this node pins.
   *
   * A set of **issuers**, never of peers: pinning is about who signed, never about who is
   * talking. Empty means this node verifies nobody — see the module comment.
   */
  readonly trustedIssuers: ReadonlySet<PublicKeyHex>
  /**
   * How long a retryable refusal stands before it is asked again.
   *
   * Defaults to {@link DEFAULT_VERDICT_RETRY_FLOOR_MS}. A documented default rather than a
   * named-absence sentinel, following `maxConcurrentTasks`: this is a rate, and every value
   * including zero is meaningful, so there is no absent case for a sentinel to name.
   */
  readonly retryFloorMs?: number
  /**
   * The clock this verifier reads. A thunk, and deliberately not a value.
   *
   * The idiom is `authorizeCapability`'s, word for word and for the same reason
   * (`net/src/capability-authorizer.ts:59-67`): `verifyCertificate` takes `now` as a
   * **value** and states why — *"Injected so verification is deterministic in tests and has
   * no clock port"* — and keeping the indirection one layer up preserves that property. The
   * kernel still sees a number; only this class knows where the number came from.
   *
   * It is one clock for all three readings this class takes — the expiry check in
   * {@link PeerVerifier.#refresh}, the retry floor, and the `now` handed to
   * `verifyCertificate` — because two clocks would let a frozen test advance past a
   * certificate's expiry without advancing past the floor, and the demotion below would
   * then be observable only by luck.
   *
   * Optional, defaulting to `Date.now`, so no existing caller changes. Every production
   * caller takes the default.
   */
  readonly now?: () => number
  /**
   * Somewhere to remember the certificates this node has already been shown — DATA-08.
   *
   * ## It is a hint and never a decision
   *
   * A cached certificate takes exactly the same path as one that just arrived over the
   * wire: it must name the key this peer authenticated with, and it must satisfy
   * `verifyCertificate` against **the issuers pinned right now** and **the current clock**.
   * So a cache cannot widen what this node accepts. It can only save the round trip that
   * would have produced the same answer.
   *
   * That is not a claim about this class being careful — it is a property of the design
   * this repository already committed to. Revocation here is non-renewal on the
   * certificate's own clock, not a list, so verification reaches nothing and a stale copy
   * cannot be *more* acceptable than a fresh one. Caching would be unsafe in a system with
   * an online status check; here it is safe by construction.
   *
   * ## A cached certificate that does not verify is not a refusal
   *
   * It falls through to asking the peer, because the most likely reason a cached
   * certificate fails is that it expired and the peer has since **renewed** — which at a
   * one-hour lifetime is the ordinary case rather than an unusual one. Returning the
   * cached refusal would turn a stale copy into a verdict the peer could not correct.
   *
   * Optional: a node with nowhere durable to write has no cache, and asks.
   */
  readonly certificates?: CertificateCache
}

/**
 * Somewhere to keep certificates between runs.
 *
 * Deliberately narrow — no delete, no enumeration, no expiry sweep. A certificate expires
 * on its own clock and a cached one that has is simply not used, so a store that never
 * forgets is wrong only in how much room it takes, and that is the implementation's
 * problem rather than this interface's.
 */
export interface CertificateCache {
  /** The certificate last seen for this node key, if any. Never trusted — always re-checked. */
  load(nodeKey: PublicKeyHex): Promise<NodeCertificate | undefined>
  /** Remember one. Failure must not be raised: a cache that cannot write is still a cache. */
  save(certificate: NodeCertificate): Promise<void>
}

function refuse(failure: PeerFailure, reason: string): PeerVerdict {
  return { ok: false, failure, reason }
}

/** Per-peer certificate verdicts, cached, driven by libp2p connect/disconnect. */
export class PeerVerifier {
  readonly #libp2p: Libp2p
  readonly #rpc: RpcEndpoint
  readonly #peers: () => readonly string[]
  readonly #trustedIssuers: ReadonlySet<PublicKeyHex>
  /** One in-flight or settled promise per peer. This is what makes a verdict computed once. */
  readonly #inFlight = new Map<string, Promise<PeerVerdict>>()
  /** The settled verdicts, which is what {@link verdictFor} and {@link verifiedPeers} read. */
  readonly #verdicts = new Map<string, PeerVerdict>()
  /** See {@link PeerVerifierOptions.certificates}. A hint, never a decision. */
  readonly #certificates: CertificateCache | undefined
  /**
   * The most recent ask per peer: when it was issued, and which ask it was.
   *
   * `at` is stamped when the request is **issued** rather than when it returns, so an ask
   * still in flight already holds off the next one — that, and not a separate flag, is what
   * stops a hot read loop from stacking requests on a peer whose answer is slow.
   *
   * `generation` exists because re-asking made a settled promise able to arrive *late*. Two
   * asks for one peer can be in flight at once, they can settle in either order, and without
   * something to tell them apart the older answer would overwrite the newer verdict. Only
   * the ask whose generation is still current writes. Deleting the entry on disconnect makes
   * every outstanding ask non-current at once, which is how the original "a disconnect that
   * landed mid-request must not resurrect a verdict" rule survives.
   *
   * **The counter is per verifier, not per peer, and that is the whole of why it works.**
   * A per-peer counter is the obvious shape and it is wrong: `#onDisconnect` deletes the
   * entry, so the next ask for that peer starts again at 1 and *collides with the ask still
   * in flight from before the disconnect* — precisely the pair this is meant to separate.
   * Measured, not reasoned about: with a per-peer counter, an ask issued before a disconnect
   * overwrites the verdict of an ask issued after the reconnect. Monotone across the whole
   * verifier, a generation is never reissued and the collision cannot occur.
   */
  readonly #lastAsk = new Map<string, { readonly generation: number; readonly at: number }>()
  /** Monotone for the life of this verifier. See {@link PeerVerifier.#lastAsk}. */
  #generations = 0
  readonly #retryFloorMs: number
  /** See {@link PeerVerifierOptions.now}. `Date.now` on every production node. */
  readonly #now: () => number
  #subscribed = false
  #stopped = false

  readonly #onConnect = (event: CustomEvent<PeerId>): void => {
    // Until 2026-11-21 this guard was the whole of what made `stop()` work against a real
    // libp2p. Since `main-event` 1.0.5 it is defence in depth, kept by ruling. See {@link stop}.
    if (this.#stopped) return
    // `verify` resolves for every outcome including failure — the catch is inside it — so
    // there is no rejection here to leave unhandled.
    void this.verify(event.detail.toString())
  }

  readonly #onDisconnect = (event: CustomEvent<PeerId>): void => {
    if (this.#stopped) return
    // All three maps, deliberately. Dropping only the verdict would leave a settled promise
    // memoised, so a peer that reconnected would be trusted from memory rather than
    // verified again — and leaving `#askedAt` behind would make the first ask after a
    // reconnect look like a repeat and be held off by the retry floor.
    const peerId = event.detail.toString()
    this.#inFlight.delete(peerId)
    this.#verdicts.delete(peerId)
    this.#lastAsk.delete(peerId)
  }

  private constructor(options: PeerVerifierOptions) {
    this.#libp2p = options.libp2p
    this.#rpc = options.rpc
    this.#peers = options.peers
    this.#trustedIssuers = options.trustedIssuers
    this.#certificates = options.certificates
    this.#retryFloorMs = options.retryFloorMs ?? DEFAULT_VERDICT_RETRY_FLOOR_MS
    this.#now = options.now ?? Date.now
  }

  /**
   * Build a verifier and, unless this node pins nobody, start verifying.
   *
   * The first step is a **return, not a subscription** — see the module comment's
   * "a node that pins nobody does no work at all". The seeding loop runs *after* the
   * listeners are attached, so a connection arriving in between is caught by one or the
   * other; both paths funnel into the same memoised {@link verify}, so a peer seen twice
   * is verified once.
   */
  static start(options: PeerVerifierOptions): PeerVerifier {
    const verifier = new PeerVerifier(options)
    if (options.trustedIssuers.size === 0) return verifier
    verifier.#subscribe()
    for (const peer of options.peers()) void verifier.verify(peer)
    return verifier
  }

  #subscribe(): void {
    this.#libp2p.addEventListener('peer:connect', this.#onConnect)
    this.#libp2p.addEventListener('peer:disconnect', this.#onDisconnect)
    this.#subscribed = true
  }

  /**
   * The connected peers this node will fetch a block from.
   *
   * Two branches, and both need saying. With **no anchors** this returns the connected
   * set unchanged: a node that pins nobody states that it verifies nobody, which is what
   * every node in this repository did before this phase and what every existing test
   * relies on. With anchors it is fail-closed by construction — a peer whose verification
   * has not finished is not yet verified, which is the right default for a gate, and the
   * cost is one RPC round trip because the consumer reads this thunk per fetch.
   *
   * **Reading this getter can start a request, and can change a verdict**, which is unusual
   * enough to say plainly. See `#refresh` below for why the trigger lives here and what
   * bounds it. The filter reads only settled verdicts, so no answer to a request this call
   * issued can affect what it returns — a re-ask in flight leaves the *old* verdict
   * standing, and a peer under re-verification therefore stays excluded until it verifies.
   * Fail-closed is preserved across the retry, not merely at the first ask.
   *
   * **The one verdict this call does change is an acceptance that has expired**, and it
   * changes it *before* filtering rather than when an answer arrives. That is the same
   * fail-closed rule and not an exception to it: leaving a refusal standing across a retry
   * keeps the gate shut, and leaving an *acceptance* standing across a retry would prop it
   * open on a certificate that has lapsed — for a whole RPC budget, or for ever against a
   * peer that has stopped answering. See {@link PeerVerifier.#demoteIfExpired}.
   *
   * ## The relay does not share this reading, and the difference is a type
   *
   * The first line below is **fail-open**: pinned nobody ⇒ trust everybody. That is
   * deliberate here and is what makes *"a node with no trust anchors has no verdicts"* true
   * by construction — see the module comment's "why a node that pins nobody does no work at
   * all". It is also **confined to this gate, which decides who to *use*.**
   *
   * `RelayAdmission` (`@o2/libp2p`) decides who gets *in*, and it never reads an empty set
   * as permission: an empty set there admits nobody, and the open posture has its own name,
   * `'admits-any-peer'`. So the two mechanisms do not read one value two ways — they read
   * **different types**, which is the entire reason that one is a union rather than a set.
   *
   * **Do not "fix" this early return to match it.** Flipping it globally breaks every
   * unpinned node in this repository and re-opens a fabric-wide behaviour that was already
   * ruled on. The matching half of this paragraph is written at `RelayAdmission`'s own
   * docblock, because an asymmetry recorded at only one of two lines gets reverted from the
   * other.
   */
  get verifiedPeers(): readonly string[] {
    if (this.#trustedIssuers.size === 0) return this.#peers()
    const peers = this.#peers()
    for (const peer of peers) this.#refresh(peer)
    return peers.filter((peer) => this.#verdicts.get(peer)?.ok === true)
  }

  /**
   * APP-01 (o2 #60) - whether an inbound message from `peerId` may be delivered to an app.
   *
   * {@link verifiedPeers} is a SELECTION gate: it decides which peers this node asks for
   * things, and nothing inbound consults it. An app endpoint needs an INBOUND gate, and this
   * is it.
   *
   * **Why `verify` alone is the wrong predicate.** `verify` never checks for an empty issuer
   * set: it asks the peer for its records and runs `verifyCertificate` against the pinned
   * issuers, and `verifyCertificate` refuses against an empty anchor set (the module comment
   * says so). Gated on `verify(peerId).ok`, a node that pins nobody, which is the default
   * node, would refuse every caller, and would send a records request to each new one.
   *
   * So this copies `verifiedPeers`' posture without editing it: a node that pins nobody
   * admits every peer, and a node that pins issuers admits a peer whose verdict is an
   * acceptance. A verdict still pending is awaited, not read as a refusal, because `verify`
   * shares one request among concurrent callers and never rejects.
   *
   * **The standing verdict decides, not the memoised answer.** `verify` alone would hand back
   * a settled acceptance for as long as its memo lives, including after the certificate it
   * accepted has lapsed. So this takes `verifiedPeers`' per-peer step first, {@link #refresh},
   * which demotes a lapsed acceptance and re-asks when re-asking could change the answer, and
   * after the wait it admits only if the verdict standing for the peer is an acceptance. A
   * demotion whose re-ask the retry floor holds back therefore refuses, and so does a peer
   * that disconnected while its records request was in flight.
   */
  async admitsInbound(peerId: string): Promise<boolean> {
    if (this.#trustedIssuers.size === 0) return true
    this.#refresh(peerId)
    await this.verify(peerId)
    return this.#verdicts.get(peerId)?.ok === true
  }

  /**
   * Ask again about one peer, if asking again could change the answer.
   *
   * This exists because **a verdict is a fact with an expiry date and the first version of
   * this class treated it as permanent**. A peer is verified at `peer:connect`, and a node
   * that enrols *after* a peer connected to it was then excluded by that peer for the life
   * of the connection, with nothing reporting it. Measured rather than reasoned about: a
   * gate dialled a tab before the tab's `serveAgent` was up, the `records` request went
   * unanswered for the full 30 s RPC budget, and the `unreachable` that eventually settled
   * would have stood forever even though the tab held a valid certificate from the pinned
   * issuer the whole time.
   *
   * Two guards, each closing a different way this could become unbounded:
   *
   * 1. **A {@link FINAL} refusal is never re-asked**, which is what keeps a peer that
   *    presented a forged or borrowed certificate from costing an RPC per interval forever.
   * 2. **Nothing is re-asked inside the retry floor.** Because {@link verify} stamps
   *    `#askedAt` when it *issues* rather than when it settles, this also covers the
   *    in-flight case: a slow answer holds off the next ask by itself.
   *
   * **There used to be a third, and it was the defect.** It read *"a settled acceptance is
   * never re-asked — verification is monotone here, nothing below revokes"*, and the second
   * clause did not follow from the first. Nothing revoking does not make an acceptance
   * permanent; a certificate carries its own `expiresAt`, and honouring one past that instant
   * made the effective window in which a lapsed peer stopped being usable the **connection**
   * lifetime rather than the **certificate** lifetime. On the backbone a connection lives for
   * days. {@link PeerVerifier.#demoteIfExpired} is that guard's replacement, and the
   * asymmetry it repairs is the one this class always half-had: `expired` sits outside
   * {@link FINAL} so a *refusal* could be promoted when a peer renewed, while nothing
   * anywhere demoted an *acceptance*. Both directions now read the same clock.
   *
   * The `undefined` branch is the one worth reading twice. No settled verdict means either
   * an ask is in flight or no ask was ever made — and those are not the same. The second
   * happens when a peer is in `peers()` without this verifier having seen its
   * `peer:connect`, which is exactly the window `start`'s seeding loop exists for and
   * cannot cover on its own: `peers()` is read once at construction, so a peer that arrives
   * between that read and the listener taking effect belongs to neither path.
   * `#inFlight.has` distinguishes them, and the floor makes the recovery cost one ask.
   */
  #refresh(peerId: string): void {
    if (this.#stopped) return
    const settled = this.#verdicts.get(peerId)

    if (settled === undefined) {
      // Never asked at all — ask now. An ask already in flight is left alone.
      if (!this.#inFlight.has(peerId)) void this.verify(peerId)
      return
    }

    // An acceptance whose certificate has lapsed is demoted **here**, before the guards
    // below, so a lapsed peer is out of the verified set on this very call and the re-ask is
    // what might put it back — never the other way round. See the method's own comment.
    const standing = this.#demoteIfExpired(peerId, settled)

    if (standing.ok) return
    if (FINAL.has(standing.failure.kind)) return
    if (this.#now() - (this.#lastAsk.get(peerId)?.at ?? 0) < this.#retryFloorMs) return

    // Drop the memo so `verify` issues a fresh request. The verdict itself stays until the
    // new one settles, which is what keeps the gate closed across the retry.
    this.#inFlight.delete(peerId)
    void this.verify(peerId)
  }

  /**
   * Demote an acceptance whose certificate has expired, and return what now stands.
   *
   * ## Why the demotion is written before the request rather than after the answer
   *
   * The obvious shape is to re-ask an expiring acceptance and let the answer decide, leaving
   * the old verdict standing meanwhile — which is exactly what {@link verifiedPeers}'s
   * docblock says a re-ask does, and is *correct there*, because leaving a **refusal**
   * standing across a retry is fail-closed. Doing the same to an acceptance inverts it: the
   * peer would keep serving blocks under a lapsed certificate for one whole round trip, and
   * a round trip that never completes is not one round trip, it is for ever. That case is
   * not hypothetical — a `records` request has been measured going unanswered for the full
   * 30 s RPC budget on this fabric, and a peer that has simply stopped answering never
   * completes it at all.
   *
   * So the demotion is unconditional and synchronous, and only the **re-ask** is rate
   * limited by the floor below. A peer that cannot be re-asked stays excluded; it does not
   * stay accepted.
   *
   * ## Why it does not stay excluded for ever either
   *
   * The verdict written here is `expired`, which is deliberately **not** in {@link FINAL},
   * so the very next line re-asks and a renewal the peer obtained without reconnecting
   * promotes it back. Nor does a failed re-ask trap it: a timeout settles as `unreachable`,
   * also outside `FINAL`, so it is asked again at the floor rather than being written off on
   * a transient. That is this repository's own measured pattern — a gate request landing
   * between `libp2p.handle` and `serveAgent` is destroyed in an empty handler set rather than
   * delayed, and the correct verdict is reached **by re-asking** (ask 1 timed out after
   * 701 ms, ask 2 answered in 4 ms).
   *
   * ## This is expiry, and it is not revocation
   *
   * There is no CRL, no OCSP and no revocation state anywhere in this repository, and this
   * is not one. A certificate withdrawn before its `expiresAt` is still honoured until that
   * instant. What is closed here is only the half where the document says, in its own
   * signed fields, that it has stopped being valid.
   *
   * ## Why `verifyCertificate` is called rather than the predicate inlined
   *
   * The cheap `expiresAt` comparison is a **guard**, not the verdict: it decides whether to
   * ask the kernel at all, so a live acceptance costs one integer compare per gate read and
   * no signature work. Past it, the refusal is produced by `verifyCertificate` so that the
   * name, the fields and the reason string are byte-identical to the ones a fresh ask would
   * have produced — this class states that kernel refusals *"arrive at the caller exactly as
   * `enrollment.ts` produced them"*, and a hand-built `expired` would be the second copy of a
   * predicate that then gets to drift. It is paid once per acceptance, because what it writes
   * is a refusal and this method's first line never fires on one again.
   */
  #demoteIfExpired(peerId: string, settled: PeerVerdict): PeerVerdict {
    if (!settled.ok) return settled
    const now = this.#now()
    if (settled.certificate.expiresAt > now) return settled

    const recheck = verifyCertificate(settled.certificate, this.#trustedIssuers, now)
    // Unreachable while the kernel's predicate is `expiresAt <= now`, which the line above
    // has already satisfied. Kept because the authority on whether a certificate is good is
    // `verifyCertificate` and not the comparison above it: if the kernel still accepts, so
    // does this, and the guard reads as an optimisation rather than as a second opinion.
    if (recheck.ok) return settled

    const demoted = refuse(recheck.failure, recheck.reason)
    this.#verdicts.set(peerId, demoted)
    return demoted
  }

  /**
   * The settled verdict for a peer, or `undefined` if none has been computed.
   *
   * A **pure read**, deliberately, and the boundary is worth stating because the expiry
   * demotion is not applied here. This reports what the last {@link verifiedPeers} read
   * settled on; that getter is where a lapsed acceptance is demoted, because that is the
   * read which decides whether this node *uses* a peer, and it is the read every production
   * consumer takes — `RpcBlockSource`'s peer thunk, `discoverCandidates`, the bench driver.
   * A caller that only ever reads this one can see an acceptance whose `certificate
   * .expiresAt` has passed; it has, by construction, not asked to use that peer.
   *
   * Making this impure would put a second side-effecting getter on a class that already
   * documents one as unusual, and would give an inspection call the power to issue an RPC.
   */
  verdictFor(peerId: string): PeerVerdict | undefined {
    return this.#verdicts.get(peerId)
  }

  /**
   * 47-GAPS B24 — ask again now, even while an earlier ask is still in flight.
   *
   * Measured on the fabric DHT gate's first run: a node dials its relay before it serves
   * `records`, so the relay's first ask is **destroyed** rather than answered and the memoised
   * promise waits out the whole RPC budget (30 s) before a refusal lands that could be retried.
   * {@link verify}'s memo keeps every caller on that one doomed ask. This drops the memo and
   * asks again, which `#lastAsk`'s generation already makes safe: the older ask, landing
   * second, writes nothing.
   *
   * Every bound {@link verifiedPeers} reads is kept: a node that pins nobody asks nobody, a
   * settled verdict takes the same `#refresh` step (so a `FINAL` refusal is never re-asked and
   * a lapsed acceptance is demoted), and nothing is asked inside the retry floor of the last
   * ask, settled or not.
   */
  reask(peerId: string): void {
    if (this.#stopped || this.#trustedIssuers.size === 0) return
    if (this.#verdicts.has(peerId)) {
      this.#refresh(peerId)
      return
    }
    const last = this.#lastAsk.get(peerId)
    if (last !== undefined && this.#now() - last.at < this.#retryFloorMs) return
    this.#inFlight.delete(peerId)
    void this.verify(peerId)
  }

  /**
   * 47-GAPS B24 — where a peer stands right now, read with no side effect.
   *
   * The fabric DHT's gate (`fabric-dht-gate.ts`) reads this on every reply it builds, so it
   * must neither issue a request nor write a verdict. It differs from {@link verdictFor} in one
   * way only: it reads the clock, so an acceptance whose certificate has lapsed stands as
   * `'refused'` here before anything has demoted it. Same clock, same `expiresAt` comparison
   * as {@link PeerVerifier.#demoteIfExpired}'s guard. A node that pins nobody admits everybody,
   * the {@link verifiedPeers} posture. `'unknown'` is a peer with no settled verdict: never
   * asked, still pending, or dropped on disconnect.
   */
  standing(peerId: string): 'admitted' | 'refused' | 'unknown' {
    if (this.#trustedIssuers.size === 0) return 'admitted'
    const settled = this.#verdicts.get(peerId)
    if (settled === undefined) return 'unknown'
    if (!settled.ok) return 'refused'
    return settled.certificate.expiresAt > this.#now() ? 'admitted' : 'refused'
  }

  /**
   * 47-GAPS B24, owner ruling 2026-11-23 — what the fabric DHT gate needs to know about a
   * settled verdict to decide WHEN to ask again. A pure read, as {@link standing} is, with the
   * same clock.
   *
   * - An acceptance carries its certificate's `expiresAt`, which the gate arms one timer from.
   * - A refusal is **definite** when the peer answered and the answer will not change on this
   *   connection: no certificate (`no-records`), an invalid one, an untrusted issuer, a
   *   mismatched key, an unparseable answer. It is **not** definite when nobody answered
   *   (`unreachable`, a timeout or a destroyed ask) or when the answer is about a clock
   *   (`expired`, `not-yet-valid`), and a lapsed acceptance reads as the latter.
   *
   * This is the gate's classification, deliberately not {@link FINAL}: `FINAL` decides what
   * {@link verifiedPeers} re-asks for block selection, and the owner ruled the DHT's re-ask
   * policy, not that one. `no-records` is definite here and retryable there.
   */
  dhtVerdict(peerId: string): DhtVerdict {
    if (this.#trustedIssuers.size === 0) return { kind: 'admitted', until: Number.POSITIVE_INFINITY }
    const settled = this.#verdicts.get(peerId)
    if (settled === undefined) return { kind: 'unknown' }
    if (settled.ok) {
      return settled.certificate.expiresAt > this.#now()
        ? { kind: 'admitted', until: settled.certificate.expiresAt }
        : { kind: 'refused', definite: false }
    }
    return { kind: 'refused', definite: !NOT_DEFINITE.has(settled.failure.kind) }
  }

  /**
   * 47-GAPS B24, owner ruling 2026-11-23 — ask again now, past {@link FINAL} and past the retry
   * floor. The fabric DHT gate calls it on the two events after which a definite refusal may
   * have changed: a new connection to the peer, and an identify change from it (for example
   * after it enrols). Nothing else calls it, so it cannot become a loop: each call is one event.
   *
   * The verdict standing now is kept until the new one settles, which is what keeps every gate
   * shut across the ask; the generation in {@link PeerVerifier.#lastAsk} keeps an older ask
   * that lands second from writing.
   */
  reconsider(peerId: string): void {
    if (this.#stopped || this.#trustedIssuers.size === 0) return
    this.#inFlight.delete(peerId)
    void this.verify(peerId)
  }

  /**
   * Verify one peer. Concurrent callers share one request; a settled answer is memoised.
   *
   * **This used to say "at most once per connection", and that was the defect** — see
   * `#refresh`. The memo is still what makes concurrent callers cheap, but it is no longer
   * permanent: `#refresh` drops it when re-asking could change the answer. Nothing here
   * re-asks on its own, so calling `verify` twice still costs one request.
   *
   * Never rejects. Every outcome — including a peer that could not be reached and an
   * unexpected throw from anything below — arrives as a named verdict, because "every
   * exclusion is named" is worth nothing if one of them arrives as a stack trace.
   */
  verify(peerId: string): Promise<PeerVerdict> {
    const existing = this.#inFlight.get(peerId)
    if (existing !== undefined) return existing

    this.#generations += 1
    const generation = this.#generations
    this.#lastAsk.set(peerId, { generation, at: this.#now() })

    const settled = this.#decide(peerId)
      .catch((cause: unknown) =>
        refuse(
          { kind: 'unreachable', peerId, detail: describe(cause) },
          `peer ${peerId} could not be asked for its records: ${describe(cause)}`,
        ),
      )
      .then((verdict) => {
        // Only cached if this is still the current ask for a peer we still care about.
        // Two things make an answer stale, and the generation check covers both: a
        // `peer:disconnect` that landed while the request was in flight has dropped the
        // entry entirely, and re-adding a verdict here would resurrect it; and a retry
        // issued a newer ask, whose answer must not be overwritten by this older one
        // finishing second.
        if (this.#lastAsk.get(peerId)?.generation === generation) this.#verdicts.set(peerId, verdict)
        return verdict
      })

    this.#inFlight.set(peerId, settled)
    return settled
  }

  async #decide(peerId: string): Promise<PeerVerdict> {
    // 1. Which key this peer is allowed to present. The peer id is derived from the public
    //    key libp2p authenticated over Noise, so this is not a guess — it is the standing
    //    proof of possession, re-read on every dial.
    const expected = nodeKeyForPeerId(peerId)
    if (expected === null) {
      return refuse(
        { kind: 'unidentifiable-peer', peerId },
        `peer id ${peerId} names no Ed25519 key, so no node key can be expected of it`,
      )
    }

    // 1a. A certificate this node was already shown, if there is anywhere to have kept
    //     one. **Checked exactly as a fresh one would be** — `#accept` is the same code
    //     path steps 3 and 4 take below — so this cannot widen what is accepted, only skip
    //     a round trip that would reach the same answer.
    //
    //     A cached certificate that does not verify is NOT returned as a refusal: the
    //     likeliest reason is that it expired and the peer has renewed, which at a
    //     one-hour lifetime is ordinary. So it falls through and the peer is asked.
    if (this.#certificates !== undefined) {
      let remembered: NodeCertificate | undefined
      try {
        remembered = await this.#certificates.load(expected)
      } catch {
        // A cache that cannot be read is a cache miss. It must never be able to stop a
        // node verifying its peers.
        remembered = undefined
      }
      if (remembered !== undefined) {
        const cached = this.#accept(peerId, expected, remembered)
        if (cached.ok) return cached
      }
    }

    // 2. Ask exactly that peer, directly — not through `RpcRecordIndex`. See the module
    //    comment for why the single-element-thunk reuse loses a whole failure kind.
    let body: CanonicalValue
    try {
      body = await this.#rpc.request(peerId, encodeRequest({ kind: 'records', nodeKey: expected }))
    } catch (cause) {
      const detail = cause instanceof RpcFailure ? `${cause.detail.kind}: ${cause.message}` : describe(cause)
      return refuse(
        { kind: 'unreachable', peerId, detail },
        `peer ${peerId} could not be asked for its records: ${detail}`,
      )
    }

    const response = parseResponse(body)
    if (response === null || response.kind !== 'records') {
      const detail = response === null ? 'an unparseable frame' : `a ${response.kind} frame`
      return refuse(
        { kind: 'unanswerable-peer', peerId, detail },
        `peer ${peerId} answered a records request with ${detail}`,
      )
    }
    if (response.records === null) {
      return refuse(
        { kind: 'no-records', nodeKey: expected },
        `peer ${peerId} holds no records for ${expected}`,
      )
    }

    // 3 and 4, and they are a method rather than inline **because the cache above takes
    //    the identical path**. One copy, so a cached certificate cannot be judged by a
    //    laxer rule than a fresh one — which is the entire safety argument for caching at
    //    all, and would be worth nothing if it were two copies that agree today.
    const accepted = this.#accept(peerId, expected, response.records.certificate)
    if (accepted.ok && this.#certificates !== undefined) {
      // After acceptance, never before: a certificate this node refused is not one worth
      // remembering, and writing it would let a bad answer survive a restart.
      try {
        await this.#certificates.save(accepted.certificate)
      } catch {
        // A cache that cannot be written is still a cache. The verdict stands.
      }
    }
    return accepted
  }

  /**
   * Steps 3 and 4 — the whole of what "verified" means here, applied to one certificate
   * whatever produced it.
   */
  #accept(peerId: string, expected: PublicKeyHex, certificate: NodeCertificate): PeerVerdict {
    // 3. The certificate must name the key this peer authenticated with.
    //
    //    Not redundant with the signature check below, and the difference is the whole of
    //    what verification means here. The peer has already proved possession of exactly
    //    one key over Noise; a certificate naming a different one is a certificate for
    //    somebody else — presented, perhaps, by a node that copied it off the wire.
    //    Without this the verifier would accept any valid certificate from any peer, which
    //    is not verification, it is a signature test.
    if (certificate.nodeKey !== expected) {
      return refuse(
        { kind: 'nodeKey-mismatch', expected, presented: certificate.nodeKey },
        `peer ${peerId} presented a certificate for ${certificate.nodeKey}, but its peer id implies ${expected}`,
      )
    }

    // 4. Offline. `verifyCertificate` takes its anchors as an argument and has nothing to
    //    reach out to, and its result is returned **unchanged** so the four kernel refusal
    //    names arrive at the caller exactly as `enrollment.ts` produced them.
    const verdict = verifyCertificate(certificate, this.#trustedIssuers, this.#now())
    if (!verdict.ok) return refuse(verdict.failure, verdict.reason)
    return { ok: true, certificate: verdict.certificate }
  }

  /**
   * Stop reacting to connections. A no-op when nothing was ever attached.
   *
   * **What is true now (amended 2026-11-21, Phase 47.1, gap G2).** `removeEventListener`
   * works against a real libp2p again: the js-libp2p family bump moved `main-event` from
   * 1.0.4 to 1.0.5, whose `TypedEventEmitter` keeps a map from each caller's listener to
   * the wrapper it registered (`#listeners`) and removes that wrapper. `peer-gate.node.test.ts`
   * pins the fixed reading, so a regression back to the old shape reds it. The flag is
   * therefore no longer load-bearing on the installed tree. It is **kept by ruling, as
   * defence in depth**: it costs one branch per event, and it keeps this method's guarantee
   * independent of a third party's listener-removal code if that code regresses. It is
   * pinned by `peer-verifier.node.test.ts` (`ignores events after stop even when the
   * emitter never removes a listener`), which hands the verifier an emitter that keeps
   * every listener, because no real emitter can show the flag any more.
   *
   * **The history, as it was written before that bump.** The text below describes
   * `main-event@1.0.4` and is kept as the record of why the flag exists.
   *
   * **The flag is load-bearing and `removeEventListener` alone would not work**, which was
   * measured rather than assumed after the real-libp2p reading in
   * `peer-gate.node.test.ts` failed while the stub-`EventTarget` reading in
   * `peer-verifier.node.test.ts` passed.
   *
   * `Libp2p` extends `TypedEventEmitter` from `main-event` (`libp2p/dist/src/libp2p.js:25`,
   * `main-event@1.0.4`). Its `addEventListener` registers an **anonymous wrapper** with
   * `super.addEventListener` (`main-event/dist/src/index.js:89-104`), and its
   * `removeEventListener` passes the *caller's* listener to `super.removeEventListener`
   * (`:116-124`) — a function that was never registered on the underlying `EventTarget`.
   * So removal prunes only the internal bookkeeping array, and the listener keeps firing.
   * Measured directly against the installed package: after `removeEventListener`,
   * `listenerCount` reads `0` **and the listener is still called**, while a plain
   * `EventTarget` control stops at the first call. A counter that reports success beside a
   * listener that still fires is the worst possible shape, and it is pinned by a test in
   * `peer-gate.node.test.ts` so an upgrade that fixes it is noticed. (This sentence named
   * `peer-verifier.node.test.ts` until 2026-11-21; the pin has always lived in
   * `peer-gate.node.test.ts`, and the 1.0.5 upgrade was noticed there.)
   *
   * `removeEventListener` is still called, because it is correct against a conforming
   * `EventTarget` and because it does keep libp2p's own `listenerCount` honest. But the
   * guarantee this method makes must not depend on a third party's listener-removal
   * implementation, so the two handlers check {@link PeerVerifier.stop}'s flag first.
   */
  stop(): void {
    this.#stopped = true
    if (!this.#subscribed) return
    this.#libp2p.removeEventListener('peer:connect', this.#onConnect)
    this.#libp2p.removeEventListener('peer:disconnect', this.#onDisconnect)
    this.#subscribed = false
  }
}

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}
