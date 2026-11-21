/**
 * Capability chains — AUTH-03, DET-03.
 *
 * A task arriving at a node has to prove it is allowed to touch that owner's data.
 * The proof is a chain of signed delegations rooted at the owner's own key: the
 * owner delegates to a coordinator, the coordinator may delegate onward, and the node
 * verifies the whole chain before it instantiates anything.
 *
 * Rolled by hand rather than pulling in UCAN or an SPKI library, after weighing it:
 * the whole surface needed here is *sign a small canonical record, verify a linked
 * sequence of them*. `@noble/curves` already provides the hard part, and the
 * canonical encoder already guarantees a stable byte representation to sign over —
 * which is the single thing a home-grown scheme normally gets wrong. Adopting UCAN
 * would mean adopting DID resolution, a JWT envelope, and a specification still in
 * flux, to gain semantics this project does not yet use. Revisit if interop with
 * other UCAN systems is ever wanted.
 *
 * ## What verification refuses, and how loudly
 *
 * A refusal names the link that failed. "Not authorised" sends someone reading a log
 * hunting through an entire chain; "link 2 delegates to a key that link 3 was not
 * issued by" points at the break. Every rejection below carries an index.
 *
 * Pure module.
 */

import { ed25519 } from '@noble/curves/ed25519.js'
import { NotEncodableError, encodeCanonical } from './canonical/encode.ts'
import type { CanonicalValue, EncodeError, EncodeResult } from './canonical/encode.ts'
import { canonicalHostPatterns, describeHostListRefusal, isCanonicalHostList } from './reach-hosts.ts'
import type { HostListRefusal } from './reach-hosts.ts'

const HEX = '0123456789abcdef'

export function toHex(bytes: Uint8Array): string {
  let out = ''
  for (const byte of bytes) out += HEX[byte >> 4]! + HEX[byte & 0x0f]!
  return out
}

export function fromHex(hex: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(hex.length >> 1)
  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return bytes
}

/**
 * base64url, the RFC 4648 §5 alphabet with padding stripped — the encoding JWK fields
 * and sealed blobs both use.
 *
 * Declared here rather than in either consumer because Phase 28 needed it in two
 * modules at once: `ed25519-backend.ts`'s JWK builders (the subtle arm's only way to
 * import a seeded private key) and `cert-lifecycle.ts`'s sealed-blob encoding. It was
 * `cert-lifecycle.ts`-private until then, and importing it back from there would have
 * closed a cycle — `cert-lifecycle.ts` now imports `ed25519-backend.ts`. This module
 * already holds `toHex`/`fromHex`, so it is where the package keeps byte codecs; it is
 * deliberately **not** added to `index.ts`, so no barrel export is created by the move.
 *
 * `btoa`/`atob` are Web-standard globals present in Node and in every browser target,
 * the same portability class as the `globalThis.crypto` this package already depends on.
 */
export function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/')
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4)
  const binary = atob(padded)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out as Uint8Array<ArrayBuffer>
}

/** An ed25519 public key, hex-encoded. Serves as a principal's identity. */
export type PublicKeyHex = string

/**
 * What a delegation permits. Coarse on purpose — finer scopes can be added later.
 *
 * `'reach'` (CAP-02, owner decision 2026-11-20) is the first ability whose scope is not the
 * whole owner: a node operator grants a module network reach from the operator's own machine,
 * and the link names which hosts (`hosts`) and which module or publisher (`subject`). Those two
 * fields are meaningful only beside `'reach'` and are refused on any other link. The chain
 * semantics over them — every link carries hosts, the granted set is the intersection over the
 * links, link 0 names a subject — are verification policy in a separate verifier, not format,
 * so {@link verifyChain} checks a reach chain with exactly the rules it applies to every chain.
 */
export type Ability = 'execute' | 'read' | 'delegate' | 'reach'

/**
 * Which module a reach grant covers: one module by its CID, or every module a publisher signs,
 * by the publisher's key. Exactly one of the two keys, never both and never neither.
 */
export type ReachSubject = { readonly moduleCid: string } | { readonly publisher: PublicKeyHex }

/** One link: `issuer` grants `audience` these abilities over this owner's data. */
export interface Delegation {
  readonly issuer: PublicKeyHex
  readonly audience: PublicKeyHex
  readonly ownerId: string
  readonly abilities: readonly Ability[]
  /** Unix milliseconds. Absolute rather than a duration so it cannot drift. */
  readonly expiresAt: number
  /**
   * CAP-02: the HTTPS hosts a reach grant covers, in CAP-03's canonical form (`reach-hosts.ts`):
   * lower-case ASCII names, one leading `*.` wildcard over at least two labels, de-duplicated and
   * sorted, non-empty. Inside the signature.
   *
   * **Optional, and the optionality is load-bearing.** Absent means no `hosts` key in the signed
   * payload at all, so every delegation signed before this field existed still verifies byte for
   * byte (pinned by a literal captured from this file at commit 120550c1). Meaningful only
   * beside `'reach'`; present on any other link it is refused at signing and at parse. The
   * `ownerId` of a reach link is the operator's own public key hex (owner decision).
   */
  readonly hosts?: readonly string[]
  /**
   * CAP-02: the module or publisher a reach grant covers. Inside the signature, optional for the
   * same reason as {@link Delegation.hosts}, and meaningful only beside `'reach'`.
   */
  readonly subject?: ReachSubject
  readonly signature: string
}

/**
 * Thrown by {@link delegate} and {@link delegateWith} rather than signing a link whose reach
 * scope is malformed. Failing at mint time names the cause; signing it would hand the serving
 * node a link its parser refuses, and the refusal would surface far from the mistake.
 */
export type DelegationScopeRefusal =
  | { readonly kind: 'without-reach'; readonly field: 'hosts' | 'subject' }
  | { readonly kind: 'hosts'; readonly refusal: HostListRefusal }
  | { readonly kind: 'bad-subject' }

export class DelegationScopeError extends Error {
  readonly code = 'delegation-scope' as const
  readonly reason: DelegationScopeRefusal
  constructor(reason: DelegationScopeRefusal) {
    super(
      reason.kind === 'without-reach'
        ? `a delegation carries ${reason.field} without the "reach" ability`
        : reason.kind === 'hosts'
          ? `a reach delegation's hosts are not canonical: ${describeHostListRefusal(reason.refusal)}`
          : 'a reach delegation\'s subject is not exactly one of { moduleCid } or { publisher } with a non-empty string',
    )
    this.name = 'DelegationScopeError'
    this.reason = reason
  }
}

/**
 * The signed payload's `subject`, written key by key rather than passed through. Each key that
 * is present is encoded, so a `publisher` added in memory beside a `moduleCid` changes the bytes
 * and fails verification rather than riding along unsigned.
 */
function subjectValue(subject: ReachSubject): CanonicalValue {
  return {
    ...('moduleCid' in subject ? { moduleCid: subject.moduleCid } : {}),
    ...('publisher' in subject ? { publisher: subject.publisher } : {}),
  }
}

/** The bytes a delegation's signature covers — everything except the signature. */
function payloadOf(delegation: Omit<Delegation, 'signature'>): Uint8Array<ArrayBuffer> {
  const encoded = encodedPayload(delegation)
  if (!encoded.ok) throw new NotEncodableError('delegation', encoded.error)
  return encoded.bytes
}

/**
 * {@link payloadOf}'s bytes, or the encoder's refusal, never a throw. Signing throws on a link it
 * cannot encode, because the caller built it; {@link verifyChain} refuses one by name, because it
 * arrived from somebody else (47-GAPS B4). One value builder, so the two cannot drift.
 */
function encodedPayload(delegation: Omit<Delegation, 'signature'>): EncodeResult {
  const value: CanonicalValue = {
    issuer: delegation.issuer,
    audience: delegation.audience,
    ownerId: delegation.ownerId,
    // Sorted so two callers listing the same abilities in a different order produce
    // the same bytes, and therefore the same signature.
    abilities: [...delegation.abilities].sort(),
    expiresAt: delegation.expiresAt,
    // CAP-02. Spread-omitted, so a link without them hashes exactly as it did before they
    // existed. Sorted and de-duplicated but never validated here: verifyChain calls this above
    // its try on unverified links. Validation belongs to signing, to the parser, and to
    // verifyChain itself: the types before this is called, the canonical rule after the
    // signature verifies (47-GAPS A9).
    ...(delegation.hosts === undefined ? {} : { hosts: [...new Set(delegation.hosts)].sort() }),
    ...(delegation.subject === undefined ? {} : { subject: subjectValue(delegation.subject) }),
  }
  return encodeCanonical(value)
}

/**
 * The link both signing arms sign: every field written out, the reach scope validated and the
 * host list replaced by its canonical form. Throws {@link DelegationScopeError} rather than
 * signing a scope that is malformed or that rides on a link without `'reach'`. A caller's
 * `hosts: undefined` does not become an own key. Every other field is carried as the caller
 * gave it, in the caller's order, exactly as the `{ ...fields, issuer }` this replaced did.
 */
function unsignedLink(
  fields: Omit<Delegation, 'signature' | 'issuer'>,
  issuer: PublicKeyHex,
): Omit<Delegation, 'signature'> {
  const reach = fields.abilities.includes('reach')
  let hosts: readonly string[] | undefined
  if (fields.hosts !== undefined) {
    if (!reach) throw new DelegationScopeError({ kind: 'without-reach', field: 'hosts' })
    const canonical = canonicalHostPatterns(fields.hosts)
    if (!canonical.ok) throw new DelegationScopeError({ kind: 'hosts', refusal: canonical.refusal })
    hosts = canonical.patterns
  }
  let subject: ReachSubject | undefined
  if (fields.subject !== undefined) {
    if (!reach) throw new DelegationScopeError({ kind: 'without-reach', field: 'subject' })
    subject = checkedSubject(fields.subject)
  }
  const { hosts: _givenHosts, subject: _givenSubject, ...rest } = fields
  return {
    ...rest,
    ...(hosts === undefined ? {} : { hosts }),
    ...(subject === undefined ? {} : { subject }),
    issuer,
  }
}

/** Exactly one of the two keys, each a non-empty string, rebuilt rather than passed through. */
function checkedSubject(subject: ReachSubject): ReachSubject {
  const value: unknown = subject
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new DelegationScopeError({ kind: 'bad-subject' })
  }
  const keys = Object.keys(value)
  const record = value as { readonly [k: string]: unknown }
  if (keys.length === 1 && keys[0] === 'moduleCid') {
    const moduleCid = record['moduleCid']
    if (typeof moduleCid === 'string' && moduleCid.length > 0) return { moduleCid }
  }
  if (keys.length === 1 && keys[0] === 'publisher') {
    const publisher = record['publisher']
    if (typeof publisher === 'string' && publisher.length > 0) return { publisher }
  }
  throw new DelegationScopeError({ kind: 'bad-subject' })
}

/** Issue and sign one delegation. */
export function delegate(
  issuerPrivateKey: Uint8Array,
  fields: Omit<Delegation, 'signature' | 'issuer'>,
): Delegation {
  const issuer = toHex(ed25519.getPublicKey(issuerPrivateKey))
  const unsigned = unsignedLink(fields, issuer)
  const signature = toHex(ed25519.sign(payloadOf(unsigned), issuerPrivateKey))
  return { ...unsigned, signature }
}

/**
 * The signing capability {@link delegateWith} needs, as a port rather than as bytes.
 *
 * **Structurally identical to `enrollment.ts`'s `UserSigner`, and deliberately not an
 * import of it.** `enrollment.ts` imports *this* module (`fromHex`, `toHex`,
 * `PublicKeyHex`), so importing back would close a cycle. Declaring the shape here — in the
 * lower layer, where the signing actually happens — means a `UserSigner` satisfies it
 * structurally at every call site with no adapter and no cast, and it means this module
 * imports nothing of `enrollment.ts`'s layer. (CAP-02 added two import lines, both from
 * `reach-hosts.ts`, which imports nothing, so they can close no cycle.) If the two ever need to diverge, that is a signal the
 * port was wrong rather than a reason to add the import.
 */
export interface DelegationSigner {
  /** The public half, hex. Becomes the delegation's `issuer`, and is checked against it. */
  readonly userKey: PublicKeyHex
  /** Sign one payload. Async because `crypto.subtle.sign` is, and nothing awaits it synchronously. */
  sign(message: Uint8Array): Promise<Uint8Array>
}

/**
 * Thrown when a {@link DelegationSigner} names a `userKey` it cannot actually sign for.
 *
 * The same guard `UserKeyMismatchError` performs for enrolment, for the same reason and at
 * the same seam. When the issuer is *derived* from bytes, naming somebody else's key is not
 * something the function can be asked to do; once the caller supplies its own public half,
 * that impossibility becomes a **check** — and the check is what catches a `CryptoKeyPair`
 * mix-up, which derivation never could.
 *
 * **This is not a formality here.** A delegation whose `issuer` does not match the key that
 * signed it fails verification as `bad-signature` at the serving node — a refusal that names
 * the wrong cause and sends a reader hunting for a corrupted chain rather than a mispaired
 * signer. Failing at mint time names it correctly and costs one verify.
 */
export class DelegationSignerMismatchError extends Error {
  readonly code = 'delegation-signer-mismatch' as const
  readonly userKey: PublicKeyHex
  constructor(userKey: PublicKeyHex) {
    super(
      `the signer for ${userKey} produced a signature that key does not verify, so any chain ` +
        'rooted at it would be refused as bad-signature by the node it was sent to',
    )
    this.name = 'DelegationSignerMismatchError'
    this.userKey = userKey
  }
}

/**
 * Issue and sign one delegation **through a signer**, for an issuer whose key material the
 * caller does not hold.
 *
 * ## Why this exists at all, and why it is not a refactor of {@link delegate}
 *
 * A browser tab's owner key is minted `extractable: false`, so `exportKey` on the private
 * half is refused in chromium, firefox and webkit — measured, and that refusal *is* the
 * property being bought: the origin that served the page cannot read the key. There are
 * therefore no bytes to hand {@link delegate}, and there never will be. This is the identical
 * shape `requestEnrollment` took when it grew a `UserSigner`, and for the identical reason.
 *
 * {@link delegate} is untouched and is **not** a legacy path: a backbone node's owner key
 * comes from a file, must survive a restart, and must be movable between machines by the
 * person who owns it. Two arms because there are genuinely two situations.
 *
 * ## Asynchronous, which the consumer has to arrange around rather than await
 *
 * `CapabilitySupplier` is `(task) => readonly Delegation[]` — synchronous, because it is
 * called on the dispatch path. So a browser caller **cannot** sign on demand inside a
 * supplier and must mint ahead of dispatch and serve from what it minted. That is a
 * constraint on the caller, stated here because it is the first thing that bites and it is
 * not visible from this signature.
 *
 * ## The verify is on the success path on purpose
 *
 * `enrollment.ts` records why its *seed* arm skips verification — derivation and verification
 * are alternatives, not a stack, and paying for both halved a measured DoS ratio for no
 * security gain. That reasoning does not transfer: here the public half is **supplied**, so
 * the check can fail for a caller reason rather than only if `sign` and `verify` disagree
 * with each other. One verify per delegation, minted once per node per job, is not on a hot
 * path.
 */
export async function delegateWith(
  signer: DelegationSigner,
  fields: Omit<Delegation, 'signature' | 'issuer'>,
): Promise<Delegation> {
  const unsigned = unsignedLink(fields, signer.userKey)
  const payload = payloadOf(unsigned)
  const signature = await signer.sign(payload)
  // A mispaired signer is the one failure this cannot detect later in any useful form —
  // see `DelegationSignerMismatchError`. Anything `fromHex`/`verify` throws on is the same
  // finding and is reported as that finding rather than as an exception from a crypto call.
  let ok = false
  try {
    ok = ed25519.verify(signature, payload, fromHex(signer.userKey))
  } catch {
    ok = false
  }
  if (!ok) throw new DelegationSignerMismatchError(signer.userKey)
  return { ...unsigned, signature: toHex(signature) }
}

export type ChainFailure =
  | { readonly kind: 'empty-chain' }
  | { readonly kind: 'wrong-root'; readonly index: number; readonly expected: PublicKeyHex; readonly found: PublicKeyHex }
  | { readonly kind: 'broken-link'; readonly index: number; readonly expected: PublicKeyHex; readonly found: PublicKeyHex }
  | { readonly kind: 'bad-signature'; readonly index: number; readonly issuer: PublicKeyHex }
  | { readonly kind: 'expired'; readonly index: number; readonly expiresAt: number; readonly now: number }
  | { readonly kind: 'owner-mismatch'; readonly index: number; readonly expected: string; readonly found: string }
  | { readonly kind: 'missing-ability'; readonly index: number; readonly ability: Ability }
  | { readonly kind: 'not-delegable'; readonly index: number }
  | { readonly kind: 'wrong-audience'; readonly expected: PublicKeyHex; readonly found: PublicKeyHex }
  | { readonly kind: 'too-deep'; readonly depth: number; readonly limit: number }
  /**
   * 47-GAPS A9 and A19. A link that is not a record (`field: 'link'`), or whose field has a type
   * `payloadOf` cannot hash: `abilities` not a list of strings, `hosts` not a list of strings,
   * or `subject` not a record of strings. A chain cast from JSON can carry any of these, and
   * each one used to throw a `TypeError` out of {@link verifyChain}. Checked before the
   * signature, because the payload cannot be built.
   */
  | { readonly kind: 'malformed-link'; readonly index: number; readonly field: 'link' | 'abilities' | 'hosts' | 'subject' }
  /**
   * 47-GAPS B4. A link the canonical encoder refuses: a non-finite `expiresAt`, or a field that
   * is `undefined`. Its signature cannot be checked, because there are no bytes to check it over.
   * Refused before the signature and by name, carrying the encoder's own reason, so it is never
   * read as a forgery by the link's issuer.
   */
  | { readonly kind: 'not-encodable'; readonly index: number; readonly error: EncodeError }
  /**
   * 47-GAPS A9. A link that verifies but whose reach scope no constructor would have signed:
   * `hosts` not in canonical form, `subject` not exactly one of `moduleCid` or `publisher` with a
   * non-empty string, or either field on a link without `'reach'`. Checked after the signature,
   * so a scope altered after signing still reads as `bad-signature`.
   */
  | {
      readonly kind: 'bad-reach-scope'
      readonly index: number
      readonly field: 'hosts' | 'subject'
      readonly problem: 'not-canonical' | 'without-reach'
    }

/**
 * The most links a chain may carry. Its length comes off the wire, so it is an input.
 *
 * **Sited, not picked.** The deepest chain anywhere in this repository is **two** —
 * owner → coordinator → worker, in `capability.test.ts`. Production builds **one**:
 * `bin/bench.ts` delegates owner → node. Eight is 4× the deepest the tree has ever
 * constructed. If a real topology needs more, move the constant and update this comment;
 * discovering the bound because an attacker found it first is the alternative.
 *
 * **Two separate things needed this**, and the second is the one that bites:
 *
 * 1. The loop is unbounded. That alone is mild — it fails fast at the first link whose
 *    issuer does not match, so an attacker cannot spend a verifier's CPU beyond the valid
 *    prefix they actually hold.
 * 2. `expiresAt` was folded with `Math.min(...chain.map(…))`, and **spreading a
 *    wire-length array into a call blows the argument stack**. Measured on this host:
 *    100 000 elements fine, **200 000 raises `RangeError: Maximum call stack size
 *    exceeded`**. That is a *throw* on the **success** path of a security check, where
 *    whatever the caller's `catch` does becomes part of the trust decision. Reaching it
 *    needed a fully valid chain, so it was privilege abuse rather than a remote crash —
 *    narrow, not absent.
 *
 * The fold below is now a `reduce`, so **neither control depends on the other**. The depth
 * bound already makes the spread unreachable; leaving a landmine armed behind a guard is
 * how the next person who raises the constant gets hurt.
 */
export const MAX_CHAIN_DEPTH = 8

/** A human-readable account of a refusal, naming the link that broke. */
export function describeFailure(failure: ChainFailure): string {
  switch (failure.kind) {
    case 'empty-chain':
      return 'no capability chain supplied'
    case 'wrong-root':
      return `link 0 is issued by ${failure.found}, but the data owner's key is ${failure.expected}`
    case 'broken-link':
      return `link ${failure.index} is issued by ${failure.found}, but link ${failure.index - 1} delegated to ${failure.expected}`
    case 'bad-signature':
      return `link ${failure.index} has an invalid signature for issuer ${failure.issuer}`
    case 'expired':
      return `link ${failure.index} expired at ${failure.expiresAt}, now ${failure.now}`
    case 'owner-mismatch':
      return `link ${failure.index} is scoped to owner ${failure.found}, not ${failure.expected}`
    case 'missing-ability':
      return `link ${failure.index} does not carry the "${failure.ability}" ability`
    case 'not-delegable':
      return `link ${failure.index} was re-delegated, but its issuer was never granted "delegate"`
    case 'wrong-audience':
      return `chain ends at ${failure.found}, but this node is ${failure.expected}`
    case 'too-deep':
      return `chain carries ${failure.depth} links, more than the ${failure.limit} allowed`
    case 'malformed-link':
      return failure.field === 'link'
        ? `link ${failure.index} is not a record, so it cannot be verified`
        : `link ${failure.index} has a ${failure.field} field of the wrong type, so it cannot be verified`
    case 'not-encodable':
      return (
        `link ${failure.index} is refused by the canonical encoder (` +
        (failure.error.kind === 'non-finite-float'
          ? `non-finite-float at ${failure.error.path}: ${failure.error.value}`
          : `codec-rejected: ${failure.error.detail}`) +
        '), so its signature cannot be checked; this names the link, not its issuer'
      )
    case 'bad-reach-scope':
      return failure.problem === 'without-reach'
        ? `link ${failure.index} carries ${failure.field} without the "reach" ability`
        : failure.field === 'hosts'
          ? `link ${failure.index} carries hosts that are not in canonical form`
          : `link ${failure.index} carries a subject that is not exactly one of { moduleCid } or { publisher } with a non-empty string`
  }
}

export type ChainResult =
  | { readonly ok: true; readonly audience: PublicKeyHex; readonly expiresAt: number }
  | { readonly ok: false; readonly failure: ChainFailure; readonly reason: string }

export interface VerifyOptions {
  /** The owner's key. The chain must start here or it is refused. */
  readonly ownerKey: PublicKeyHex
  readonly ownerId: string
  /** The node checking the chain; the chain must end by delegating to it. */
  readonly audience: PublicKeyHex
  readonly ability: Ability
  /** Injected so verification is deterministic in tests and has no clock port. */
  readonly now: number
}

function isListOfStrings(value: unknown): boolean {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
}

/** The first field whose type `payloadOf` cannot hash, or `null`. Reads the link as `unknown`. */
function malformedField(link: Delegation): 'abilities' | 'hosts' | 'subject' | null {
  const fields: { readonly [k: string]: unknown } = link as unknown as { readonly [k: string]: unknown }
  if (!isListOfStrings(fields['abilities'])) return 'abilities'
  const hosts = fields['hosts']
  if (hosts !== undefined && !isListOfStrings(hosts)) return 'hosts'
  const subject = fields['subject']
  if (subject === undefined) return null
  if (subject === null || typeof subject !== 'object' || Array.isArray(subject)) return 'subject'
  if (!Object.values(subject).every((value) => typeof value === 'string')) return 'subject'
  return null
}

/** The reach-scope rule, on a link whose types {@link malformedField} has already passed. */
function reachScopeRefusal(
  link: Delegation,
): { readonly field: 'hosts' | 'subject'; readonly problem: 'not-canonical' | 'without-reach' } | null {
  const reach = link.abilities.includes('reach')
  if (link.hosts !== undefined) {
    if (!reach) return { field: 'hosts', problem: 'without-reach' }
    if (!isCanonicalHostList(link.hosts)) return { field: 'hosts', problem: 'not-canonical' }
  }
  if (link.subject !== undefined) {
    if (!reach) return { field: 'subject', problem: 'without-reach' }
    const keys = Object.keys(link.subject)
    const value = (link.subject as { readonly [k: string]: string })[keys[0] ?? '']
    const oneKnownKey = keys.length === 1 && (keys[0] === 'moduleCid' || keys[0] === 'publisher')
    if (!oneKnownKey || value === undefined || value.length === 0) {
      return { field: 'subject', problem: 'not-canonical' }
    }
  }
  return null
}

/**
 * Verify a delegation chain end to end.
 *
 * Checks, in order, that: the chain is a non-empty list; every link is a record; link 0 is
 * issued by the owner; each link is issued by the previous link's audience; every link is
 * scoped to this owner; every field the signature covers has a type it can be hashed from;
 * every signature is valid; every reach scope is canonical and rides on a link with
 * `'reach'`; nothing has expired; the requested ability survives to the end; and any link
 * past the first was re-delegated by someone actually granted `delegate`.
 *
 * Refuses rather than throws on a chain cast from JSON (47-GAPS A9, A19). A link the canonical
 * encoder refuses, such as one with a non-finite `expiresAt`, is refused as `not-encodable` and
 * no longer throws `NotEncodableError` (47-GAPS B4, owner ruling 2026-11-21).
 */
export function verifyChain(chain: readonly Delegation[], options: VerifyOptions): ChainResult {
  const fail = (failure: ChainFailure): ChainResult => ({
    ok: false,
    failure,
    reason: describeFailure(failure),
  })

  // 47-GAPS A19. A value that is not a list is no chain at all, and `chain.length` and
  // `chain.reduce` would throw on it (or, for `{}`, read `undefined` and skip the loop).
  if (!Array.isArray(chain) || chain.length === 0) return fail({ kind: 'empty-chain' })

  // Before any signature work: the length is attacker-supplied, and this is the cheapest
  // possible refusal. See MAX_CHAIN_DEPTH for why the bound exists and how it was sited.
  if (chain.length > MAX_CHAIN_DEPTH) {
    return fail({ kind: 'too-deep', depth: chain.length, limit: MAX_CHAIN_DEPTH })
  }

  let expectedIssuer = options.ownerKey

  for (let i = 0; i < chain.length; i++) {
    const link = chain[i] as Delegation

    // 47-GAPS A19. Before the first field read: `link.issuer` throws on a `null` link.
    if (typeof link !== 'object' || link === null) return fail({ kind: 'malformed-link', index: i, field: 'link' })

    if (link.issuer !== expectedIssuer) {
      return fail(
        i === 0
          ? { kind: 'wrong-root', index: 0, expected: options.ownerKey, found: link.issuer }
          : { kind: 'broken-link', index: i, expected: expectedIssuer, found: link.issuer },
      )
    }

    if (link.ownerId !== options.ownerId) {
      return fail({ kind: 'owner-mismatch', index: i, expected: options.ownerId, found: link.ownerId })
    }

    // 47-GAPS A9, first half: the types `payloadOf` needs, so a malformed link is refused by
    // name instead of throwing a `TypeError` out of a security check.
    const malformed = malformedField(link)
    if (malformed !== null) return fail({ kind: 'malformed-link', index: i, field: malformed })

    // Signature before anything derived from the contents is trusted.
    //
    // The payload is built above the `try`: a link this package cannot encode is not a link
    // whose signature was forged, and inside the `try` it read as `bad-signature` against
    // `link.issuer`. 47-GAPS B4: refused by name here rather than thrown. It is a type check,
    // so it sits with the others before the signature, as A19 orders them.
    const payload = encodedPayload(link)
    if (!payload.ok) return fail({ kind: 'not-encodable', index: i, error: payload.error })
    let valid = false
    try {
      valid = ed25519.verify(fromHex(link.signature), payload.bytes, fromHex(link.issuer))
    } catch {
      valid = false
    }
    if (!valid) return fail({ kind: 'bad-signature', index: i, issuer: link.issuer })

    // 47-GAPS A9, second half: the scope rule the parser and both signing arms apply. After the
    // signature, so tampering still reads as `bad-signature`, and so `payloadOf`'s sort stays
    // observable: a reordered host list verifies and is refused here, not there. Presence is NOT
    // checked: a reach link with no hosts or no subject still verifies, as 47-13 needs.
    const scope = reachScopeRefusal(link)
    if (scope !== null) return fail({ kind: 'bad-reach-scope', index: i, ...scope })

    if (link.expiresAt <= options.now) {
      return fail({ kind: 'expired', index: i, expiresAt: link.expiresAt, now: options.now })
    }

    if (!link.abilities.includes(options.ability)) {
      return fail({ kind: 'missing-ability', index: i, ability: options.ability })
    }

    // Any link after the first exists because the previous audience re-delegated.
    // That is only legitimate if the previous link granted `delegate`.
    if (i > 0) {
      const previous = chain[i - 1] as Delegation
      if (!previous.abilities.includes('delegate')) {
        return fail({ kind: 'not-delegable', index: i })
      }
    }

    expectedIssuer = link.audience
  }

  if (expectedIssuer !== options.audience) {
    return fail({ kind: 'wrong-audience', expected: options.audience, found: expectedIssuer })
  }

  // The chain is only valid until its earliest expiry.
  //
  // `reduce`, not `Math.min(...chain.map(…))`. The spread put a wire-length array into a
  // call's argument list, which raises `RangeError: Maximum call stack size exceeded` past
  // ~200 000 elements — a throw on this function's SUCCESS path. MAX_CHAIN_DEPTH now makes
  // that unreachable; this makes it impossible, so the two controls are independent.
  const expiresAt = chain.reduce((earliest, link) => Math.min(earliest, link.expiresAt), Infinity)
  return { ok: true, audience: expectedIssuer, expiresAt }
}
