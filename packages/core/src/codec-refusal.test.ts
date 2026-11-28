import { ed25519 } from '@noble/curves/ed25519.js'
import { CID } from 'multiformats/cid'
import { describe, expect, it } from 'vitest'
import { NotEncodableError } from './canonical/encode.ts'
import { delegate, toHex, verifyChain } from './capability.ts'
import type { PublicKeyHex } from './capability.ts'
import { checkCapabilityRecord, discoverExecutors, publishCapabilities, verifyCapabilityRecord } from './discovery.ts'
import type { CapabilityRecord } from './discovery.ts'
import { EnrollmentAuthority, requestEnrollment, verifyCertificate } from './enrollment.ts'
import type { NodeCertificate } from './enrollment.ts'
import { SignedNameResolver, signName, signNameDelegation } from './naming.ts'

/**
 * A record this package cannot encode is not a peer who forged a signature.
 *
 * Six verify paths wrapped an `ed25519.verify` **and the payload builder that feeds
 * it** in one `try`, and turned everything the `try` saw into a verdict. Turning a
 * *verify* throw into "invalid" is sound: the signature, the key and the hex are all
 * the peer's, so a failure there is a statement about them. Turning an *encode* throw
 * into "invalid" is a wrong accusation, because the payload was built here, from a
 * record shape this package defines, by a codec this package chose. The peer is not
 * mentioned in that event at all.
 *
 * What the six reported instead of "this record will not canonically encode":
 * `bad-proof-of-possession`, `bad-owner-proof`, `bad-signature` three times, and a
 * bare `false`. By this repository's rule — *a refusal that names the wrong thing is
 * a defect even when the operation correctly fails* — six defects, and the direction
 * matters: a bug in our own encoder read on the wire as a peer lying.
 *
 * Every case below therefore asserts **both** halves, because either alone can pass
 * while the defect stands:
 *
 *   1. the codec failure arrives as `NotEncodableError`, and its text names the
 *      record, the kind of codec failure, and the field — and
 *   2. a genuine forgery still comes back as the forgery verdict it always was.
 *
 * The second is not ceremony. The obvious over-correction — hoisting the *verify*
 * out of the `try` along with the payload — would satisfy (1) and silently convert
 * every bad signature in the fabric into a thrown exception.
 *
 * **Amended 2026-11-21 (47-GAPS B4, owner ruling: refuse by name, never throw).** Half 1 no
 * longer reads a throw for the two verifiers that take input from somebody else:
 * `SignedNameResolver.accept` and `verifyChain` now return a `not-encodable` refusal carrying the
 * encoder's own kind and path, and the helper is `expectNamedRefusal`. Half 2 is unchanged: the
 * refusal must not be `bad-signature`. The certificate, capability-record and challenge cases
 * below still read the throw, because B4 named only those two functions.
 *
 * **Amended again 2026-11-21 (47-GAPS B5, orchestrator ruling: the same as B4).**
 * `verifyCertificate` returns a `not-encodable` refusal, and `checkCapabilityRecord` names one
 * where `verifyCapabilityRecord` answers `false` without throwing; `discoverExecutors` excludes
 * such a node as `unreadable-capability-record`, never as `invalid-capability-record`. Only the
 * challenge cases still read a throw: `enrol` is outside both rulings (47-GAPS B6).
 *
 * The non-finite float is the natural probe rather than a contrived one: DAG-CBOR's
 * specification says NaN and the infinities "must not be accepted", and `expiresAt:
 * Infinity` is what a record meaning "never expires" looks like when someone writes
 * it the obvious way.
 */

function keypair(seed: number): { readonly priv: Uint8Array; readonly pub: PublicKeyHex } {
  const priv = new Uint8Array(32).fill(seed)
  return { priv, pub: toHex(ed25519.getPublicKey(priv)) }
}

const provider = keypair(70)
const owner = keypair(71)
const node = keypair(72)
const audience = keypair(73)
const NOW = 1_800_000_000_000
const FIXED_CID = CID.parse('bafyreidykglsfhoixmivffc5uwhcgshx4j465xwqntbmu43nb2dzqwfvae')

/** Run `body` and hand back whatever it produced — a value or a throw. */
function outcomeOf<T>(body: () => T): { readonly kind: 'returned'; readonly value: T } | { readonly kind: 'threw'; readonly error: unknown } {
  try {
    return { kind: 'returned', value: body() }
  } catch (error) {
    return { kind: 'threw', error }
  }
}

/**
 * Assert a throw is the codec naming itself, and say what it named.
 *
 * Kind alone is not enough — an assertion that only reads `instanceof` passes while
 * the message says something false, and the message is what a human reads at 3am.
 */
function expectNotEncodable(
  outcome: ReturnType<typeof outcomeOf>,
  what: string,
  field: string,
): void {
  expect(outcome.kind).toBe('threw')
  if (outcome.kind !== 'threw') return
  expect(outcome.error).toBeInstanceOf(NotEncodableError)
  if (!(outcome.error instanceof NotEncodableError)) return

  expect(outcome.error.what).toBe(what)
  expect(outcome.error.message).toContain(`${what} not encodable`)
  expect(outcome.error.message).toContain('non-finite-float')
  expect(outcome.error.message).toContain(field)
  expect(outcome.error.error.kind).toBe('non-finite-float')
  if (outcome.error.error.kind !== 'non-finite-float') return
  expect(outcome.error.error.path).toBe(field)
}

/**
 * 47-GAPS B4. A verifier's refusal of a value the codec will not encode: returned, never thrown,
 * of kind `not-encodable`, naming the codec failure and the field, and never `bad-signature`.
 */
function expectNamedRefusal(outcome: ReturnType<typeof outcomeOf>, path: string): void {
  expect(outcome.kind, `threw ${outcome.kind === 'threw' ? String(outcome.error) : ''}`).toBe('returned')
  if (outcome.kind !== 'returned') return
  const verdict = outcome.value as {
    readonly ok: boolean
    readonly failure?: { readonly kind: string; readonly error?: { readonly kind: string; readonly path?: string } }
    readonly reason?: string
  }
  expect(verdict.ok).toBe(false)
  expect(verdict.failure?.kind).toBe('not-encodable')
  expect(verdict.failure?.error?.kind).toBe('non-finite-float')
  expect(verdict.failure?.error?.path).toBe(path)
  expect(verdict.reason).toContain('canonical encoder')
  expect(verdict.reason).toContain(`non-finite-float at ${path}`)
  expect(verdict.reason).not.toContain('invalid signature')
}

describe('a certificate that will not encode is not a certificate with a bad signature', () => {
  async function certificate(overrides: Partial<NodeCertificate> = {}): Promise<NodeCertificate> {
    const auth = new EnrollmentAuthority({
      providerPrivateKey: provider.priv,
      maxIssuedPerWindow: 'issues-without-an-aggregate-budget',
      issuance: 'remembers-only-within-this-process',
    })
    const issued = auth.enrol(
      await requestEnrollment(node.priv, owner.priv, {
        discoverability: 'seed',
        relayIds: [],
      }),
      NOW,
    )
    if (!issued.ok) throw new Error('fixture did not enrol')
    return { ...issued.certificate, ...overrides }
  }

  it('names the codec and the field, instead of accusing the issuer of forging it', async () => {
    const anchors = new Set([provider.pub])
    // "Never expires", written the obvious way. Every other field is untouched and
    // the signature is the real one the authority produced.
    const forever = await certificate({ expiresAt: Number.POSITIVE_INFINITY })

    // 47-GAPS B5: refused by name, never thrown. Before B5 this case read the throw
    // (`expectNotEncodable`, `certificate not encodable`).
    expectNamedRefusal(outcomeOf(() => verifyCertificate(forever, anchors, NOW)), 'expiresAt')
  })

  it('still calls a real forgery bad-signature', async () => {
    const anchors = new Set([provider.pub])
    const forged = await certificate({ operatorId: 'someone-else' })

    const verdict = verifyCertificate(forged, anchors, NOW)
    expect(verdict.ok).toBe(false)
    if (verdict.ok) return
    expect(verdict.failure.kind).toBe('bad-signature')
    expect(verdict.reason).toContain('has an invalid signature')
  })
})

describe('a name record that will not encode is not a name record with a bad signature', () => {
  const resolver = () => new SignedNameResolver([provider.pub])

  it('names the codec and the field, instead of accusing the signer', () => {
    // Signed with a finite expiry and then given the infinite one, because
    // `signName` builds the same payload and would refuse it first. That is the shape
    // the defect actually takes anyway: a record arrives already carrying the value.
    const signed = signName(provider.priv, {
      name: 'demo/kernel',
      cid: FIXED_CID,
      version: 1,
      expiresAt: NOW + 1_000,
    })
    const record = { ...signed, expiresAt: Number.POSITIVE_INFINITY }

    // 47-GAPS B4, owner ruling 2026-11-21: refused by name, never thrown. Both halves this file
    // asks for still hold: the refusal names the codec and the field, and it does not accuse the
    // signer. Before B4 this case read the throw instead (`expectNotEncodable`).
    expectNamedRefusal(outcomeOf(() => resolver().accept(record, NOW)), 'expiresAt')
  })

  it('still calls a real forgery bad-signature', () => {
    const signed = signName(provider.priv, {
      name: 'demo/kernel',
      cid: FIXED_CID,
      version: 1,
      expiresAt: NOW + 1_000,
    })
    const tampered = { ...signed, version: 99 }

    const verdict = resolver().accept(tampered, NOW)
    expect(verdict.ok).toBe(false)
    if (verdict.ok) return
    expect(verdict.failure.kind).toBe('bad-signature')
    expect(verdict.reason).toContain('has an invalid signature')
  })
})

describe('a delegation that will not encode is not a link with a bad signature', () => {
  const options = {
    ownerKey: owner.pub,
    ownerId: 'owner-1',
    audience: audience.pub,
    ability: 'execute' as const,
    now: NOW,
  }

  it('names the codec and the field, instead of accusing the link issuer', () => {
    const signed = delegate(owner.priv, {
      audience: audience.pub,
      ownerId: 'owner-1',
      abilities: ['execute'],
      expiresAt: NOW + 1_000,
    })
    const link = { ...signed, expiresAt: Number.POSITIVE_INFINITY }

    // 47-GAPS B4: as the name-record case above, a named refusal rather than a throw.
    expectNamedRefusal(outcomeOf(() => verifyChain([link], options)), 'expiresAt')
  })

  it('still calls a real forgery bad-signature, naming the link index', () => {
    const link = delegate(owner.priv, {
      audience: audience.pub,
      ownerId: 'owner-1',
      abilities: ['execute'],
      expiresAt: NOW + 1_000,
    })
    const tampered = { ...link, abilities: ['execute', 'delegate'] as const }

    const verdict = verifyChain([tampered], options)
    expect(verdict.ok).toBe(false)
    if (verdict.ok) return
    expect(verdict.failure.kind).toBe('bad-signature')
    if (verdict.failure.kind !== 'bad-signature') return
    expect(verdict.failure.index).toBe(0)
  })
})

describe('a capability record that will not encode is not a record that failed to verify', () => {
  it('names the codec and the field, instead of answering a bare false', () => {
    // `expiresAt: Infinity` clears the date guard above the signature check — it is
    // not expired, by construction — so the payload build is genuinely reached.
    const signed = publishCapabilities(node.priv, {
      features: ['simd128'],
      sovereignFor: [],
      issuedAt: NOW - 1_000,
      expiresAt: NOW + 1_000,
      extensions: [],
    })
    const record = { ...signed, expiresAt: Number.POSITIVE_INFINITY }

    // 47-GAPS B5: the boolean answers `false` and never throws, and the verdict names the
    // codec and the field. Before B5 this case read the throw (`expectNotEncodable`).
    expect(outcomeOf(() => verifyCapabilityRecord(record, NOW))).toStrictEqual({ kind: 'returned', value: false })
    const verdict = outcomeOf(() => checkCapabilityRecord(record, NOW))
    expect(verdict.kind).toBe('returned')
    if (verdict.kind !== 'returned' || verdict.value.ok) return
    expect(verdict.value.failure).toStrictEqual({
      kind: 'not-encodable',
      error: { kind: 'non-finite-float', path: 'expiresAt', value: 'Infinity' },
    })
  })

  it('still answers false for a real forgery, and true for an untouched record', () => {
    const record = publishCapabilities(node.priv, {
      features: ['simd128'],
      sovereignFor: [],
      issuedAt: NOW - 1_000,
      expiresAt: NOW + 1_000,
      extensions: [],
    })

    expect(verifyCapabilityRecord(record, NOW)).toBe(true)
    expect(verifyCapabilityRecord({ ...record, features: ['simd128', 'threads'] }, NOW)).toBe(false)
  })
})

/**
 * The two `enrol` sites, which cannot be reached the way the four above are.
 *
 * `possessionChallenge` encodes `{ purpose, nodeKey, userKey }` — three strings — and
 * `encodeCanonical` has nothing to reject in a record of strings. So the defect was
 * unreachable through a well-typed request, and these two cases pass a value the
 * declared type forbids to reach it, exactly as an in-process caller of this exported
 * function can. That is the boundary being tested: `enrol` is public API and a type
 * annotation is not a runtime guarantee at a package edge.
 *
 * What the old code did with it is the point. Both sites caught the encode throw and
 * set the verdict false, so a caller who handed `enrol` a bad key was told *the node
 * did not prove possession of its key* — a claim about the node's cryptography, made
 * on the strength of an encoder error.
 */
describe('a challenge that will not encode is not a node failing to prove possession', () => {
  const auth = () =>
    new EnrollmentAuthority({
      providerPrivateKey: provider.priv,
      maxIssuedPerWindow: 'issues-without-an-aggregate-budget',
      issuance: 'remembers-only-within-this-process',
    })
  const valid = async () =>
    await requestEnrollment(node.priv, owner.priv, {
      discoverability: 'seed',
      relayIds: [],
    })

  it('names the codec and the field, instead of bad-proof-of-possession', async () => {
    const request = { ...(await valid()), nodeKey: Number.NaN as unknown as PublicKeyHex }

    expectNotEncodable(outcomeOf(() => auth().enrol(request, NOW)), 'challenge', 'nodeKey')
  })

  it('names the codec and the field, instead of bad-owner-proof', async () => {
    const request = { ...(await valid()), userKey: Number.NEGATIVE_INFINITY as unknown as PublicKeyHex }

    expectNotEncodable(outcomeOf(() => auth().enrol(request, NOW)), 'challenge', 'userKey')
  })

  it('still refuses a request that genuinely did not prove possession', async () => {
    const stranger = keypair(74)
    const request = { ...(await valid()), proofOfPossession: toHex(ed25519.sign(new Uint8Array(8), stranger.priv)) }

    const result = auth().enrol(request, NOW)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.refusal.kind).toBe('bad-proof-of-possession')
    expect(result.reason).toContain('did not prove possession of its key')
  })

  it('still refuses a request the named user did not consent to', async () => {
    const stranger = keypair(75)
    const request = { ...(await valid()), ownerProof: toHex(ed25519.sign(new Uint8Array(8), stranger.priv)) }

    const result = auth().enrol(request, NOW)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.refusal.kind).toBe('bad-owner-proof')
    expect(result.reason).toContain('did not consent to')
  })
})

/**
 * 47-GAPS B4: every field the encoder refuses, on both verifiers, measured 2026-11-21 before the
 * fix. Each row threw `NotEncodableError` out of `accept` or `verifyChain`, except the delegate-
 * signed record's delegation row, which read `bad-delegation-signature`: the delegation was
 * encoded inside the `try`, so a codec refusal accused the root of a signature nobody could check.
 */
describe('47-GAPS B4 - a verifier refuses what the codec will not encode, by name, and never throws', () => {
  const root = keypair(74)
  const delegated = keypair(75)
  const delegation = signNameDelegation(root.priv, { delegate: delegated.pub, expiresAt: NOW + 5_000 })
  const anchorSigned = signName(root.priv, { name: 'b4', cid: FIXED_CID, version: 1, expiresAt: NOW + 1_000 })
  const delegateSigned = signName(delegated.priv, {
    name: 'b4',
    cid: FIXED_CID,
    version: 1,
    expiresAt: NOW + 1_000,
    delegation,
  })
  const accept = (record: unknown) => new SignedNameResolver([root.pub]).accept(record as never, NOW)

  it('accept: refuses each one as not-encodable, naming the part and the encoder reason', () => {
    const rows: readonly { readonly label: string; readonly record: unknown; readonly part: string; readonly codec: string }[] = [
      { label: 'version NaN', record: { ...anchorSigned, version: Number.NaN }, part: 'record', codec: 'non-finite-float' },
      { label: 'version undefined', record: { ...anchorSigned, version: undefined }, part: 'record', codec: 'codec-rejected' },
      { label: 'name undefined', record: { ...anchorSigned, name: undefined }, part: 'record', codec: 'codec-rejected' },
      {
        label: 'anchor-signed, delegation.expiresAt Infinity',
        record: { ...anchorSigned, delegation: { ...delegation, expiresAt: Number.POSITIVE_INFINITY } },
        part: 'record',
        codec: 'non-finite-float',
      },
      {
        label: 'delegate-signed, delegation.expiresAt Infinity',
        record: { ...delegateSigned, delegation: { ...delegation, expiresAt: Number.POSITIVE_INFINITY } },
        part: 'delegation',
        codec: 'non-finite-float',
      },
    ]
    for (const row of rows) {
      const outcome = outcomeOf(() => accept(row.record))
      const got =
        outcome.kind === 'threw'
          ? `threw ${String(outcome.error)}`
          : outcome.value.ok
            ? 'ok'
            : `${outcome.value.failure.kind}/${outcome.value.failure.kind === 'not-encodable' ? `${outcome.value.failure.part}/${outcome.value.failure.error.kind}` : ''}`
      expect(got, row.label).toBe(`not-encodable/${row.part}/${row.codec}`)
    }
    // The controls: both records, untouched, are accepted.
    expect(accept(anchorSigned).ok).toBe(true)
    expect(accept(delegateSigned).ok).toBe(true)
  })

  it('verifyChain: refuses each one as not-encodable at its link index', () => {
    const options = { ownerKey: owner.pub, ownerId: 'owner-1', audience: audience.pub, ability: 'execute' as const, now: NOW }
    const link = delegate(owner.priv, { audience: audience.pub, ownerId: 'owner-1', abilities: ['execute'], expiresAt: NOW + 1_000 })
    const rows: readonly { readonly label: string; readonly link: unknown; readonly codec: string }[] = [
      { label: 'expiresAt NaN', link: { ...link, expiresAt: Number.NaN }, codec: 'non-finite-float' },
      { label: 'expiresAt undefined', link: { ...link, expiresAt: undefined }, codec: 'codec-rejected' },
      { label: 'audience undefined', link: { ...link, audience: undefined }, codec: 'codec-rejected' },
    ]
    for (const row of rows) {
      const outcome = outcomeOf(() => verifyChain([row.link as never], options))
      const got =
        outcome.kind === 'threw'
          ? `threw ${String(outcome.error)}`
          : outcome.value.ok
            ? 'ok'
            : `${outcome.value.failure.kind}/${outcome.value.failure.kind === 'not-encodable' ? `${String(outcome.value.failure.index)}/${outcome.value.failure.error.kind}` : ''}`
      expect(got, row.label).toBe(`not-encodable/0/${row.codec}`)
    }
    expect(verifyChain([link], options).ok).toBe(true)
  })
})

/**
 * 47-GAPS B5: B4's ruling applied to the two remaining verifiers of peer-sent records. Measured
 * 2026-11-21 before the fix: each unencodable row threw `NotEncodableError` out of
 * `verifyCertificate` or `verifyCapabilityRecord`, and each non-list row threw `TypeError`
 * (`certificate.relayIds is not iterable`, `record.features is not iterable`, `Cannot read
 * properties of null`). After it, every row is returned and named, and no row reads as a forgery.
 */
describe('47-GAPS B5 - verifyCertificate and the capability record refuse by name, and never throw', () => {
  const anchors = new Set([provider.pub])
  async function issued(x509: boolean): Promise<NodeCertificate> {
    const auth = new EnrollmentAuthority({
      providerPrivateKey: provider.priv,
      maxIssuedPerWindow: 'issues-without-an-aggregate-budget',
      issuance: 'remembers-only-within-this-process',
      ...(x509 ? { x509: 'issues-the-x509-form' as const } : {}),
    })
    const result = auth.enrol(await requestEnrollment(node.priv, owner.priv, { discoverability: 'seed', relayIds: [] }), NOW)
    if (!result.ok) throw new Error('fixture did not enrol')
    return result.certificate
  }
  const certificateVerdict = (certificate: unknown): string => {
    const outcome = outcomeOf(() => verifyCertificate(certificate as never, anchors, NOW))
    if (outcome.kind === 'threw') return `threw ${String(outcome.error)}`
    if (outcome.value.ok) return 'ok'
    const { failure } = outcome.value
    if (failure.kind === 'not-encodable') return `not-encodable/${failure.error.kind}`
    if (failure.kind === 'malformed-certificate') return `malformed-certificate/${failure.field}`
    return failure.kind
  }

  it('verifyCertificate: an unencodable field is not-encodable, a non-list relayIds is malformed', async () => {
    const plain = await issued(false)
    const rows: readonly { readonly label: string; readonly certificate: unknown; readonly want: string }[] = [
      { label: 'issuedAt NaN', certificate: { ...plain, issuedAt: Number.NaN }, want: 'not-encodable/non-finite-float' },
      { label: 'expiresAt undefined', certificate: { ...plain, expiresAt: undefined }, want: 'not-encodable/codec-rejected' },
      { label: 'operatorId undefined', certificate: { ...plain, operatorId: undefined }, want: 'not-encodable/codec-rejected' },
      { label: 'relayIds [NaN]', certificate: { ...plain, relayIds: [Number.NaN] }, want: 'not-encodable/non-finite-float' },
      {
        label: 'nextKeyCommitment NaN',
        certificate: { ...plain, nextKeyCommitment: Number.NaN },
        want: 'not-encodable/non-finite-float',
      },
      { label: 'relayIds null', certificate: { ...plain, relayIds: null }, want: 'malformed-certificate/relayIds' },
      { label: 'relayIds a string', certificate: { ...plain, relayIds: 'ab' }, want: 'malformed-certificate/relayIds' },
      { label: 'null', certificate: null, want: 'malformed-certificate/certificate' },
    ]
    for (const row of rows) expect(certificateVerdict(row.certificate), row.label).toBe(row.want)
    expect(certificateVerdict(plain)).toBe('ok')
    // The X.509 arm reads `relayIds` before the envelope signature, so the type check must
    // come before it; with the form present the other rows fall to `x509-mismatch` or
    // `not-encodable`, and none throws.
    const withForm = await issued(true)
    expect(certificateVerdict(withForm)).toBe('ok')
    expect(certificateVerdict({ ...withForm, relayIds: null }), 'x509, relayIds null').toBe('malformed-certificate/relayIds')
    expect(certificateVerdict({ ...withForm, nextKeyCommitment: Number.NaN }), 'x509, commitment NaN').toBe(
      'not-encodable/non-finite-float',
    )
    for (const field of ['expiresAt', 'issuedAt', 'operatorId'] as const) {
      expect(certificateVerdict({ ...withForm, [field]: undefined }), `x509, ${field} undefined`).not.toMatch(/^threw/)
    }
  })

  const capabilityVerdict = (record: unknown): string => {
    const outcome = outcomeOf(() => checkCapabilityRecord(record as never, NOW))
    if (outcome.kind === 'threw') return `threw ${String(outcome.error)}`
    if (outcome.value.ok) return 'ok'
    const { failure } = outcome.value
    if (failure.kind === 'not-encodable') return `not-encodable/${failure.error.kind}`
    if (failure.kind === 'malformed-record') return `malformed-record/${failure.field}`
    return failure.kind
  }
  const record = publishCapabilities(node.priv, {
    features: ['simd128'],
    sovereignFor: [],
    issuedAt: NOW - 1_000,
    expiresAt: NOW + 1_000,
    extensions: [],
  })

  it('checkCapabilityRecord: names each refusal, and verifyCapabilityRecord answers false without throwing', () => {
    const rows: readonly { readonly label: string; readonly record: unknown; readonly want: string }[] = [
      { label: 'issuedAt NaN', record: { ...record, issuedAt: Number.NaN }, want: 'not-encodable/non-finite-float' },
      { label: 'nodeKey undefined', record: { ...record, nodeKey: undefined }, want: 'not-encodable/codec-rejected' },
      { label: 'features [NaN]', record: { ...record, features: [Number.NaN] }, want: 'not-encodable/non-finite-float' },
      {
        label: 'extension value NaN',
        record: { ...record, extensions: [{ id: 'x', critical: false, value: Number.NaN }] },
        want: 'not-encodable/non-finite-float',
      },
      {
        label: 'extension value undefined',
        record: { ...record, extensions: [{ id: 'x', critical: false, value: undefined }] },
        want: 'not-encodable/codec-rejected',
      },
      { label: 'features null', record: { ...record, features: null }, want: 'malformed-record/features' },
      { label: 'sovereignFor null', record: { ...record, sovereignFor: null }, want: 'malformed-record/sovereignFor' },
      { label: 'extensions null', record: { ...record, extensions: null }, want: 'malformed-record/extensions' },
      { label: 'extensions [null]', record: { ...record, extensions: [null] }, want: 'malformed-record/extensions' },
      { label: 'null', record: null, want: 'malformed-record/record' },
      // The arms that were `false` before B5 keep their meaning, now with a name.
      { label: 'not yet valid', record: { ...record, issuedAt: NOW + 1 }, want: 'not-yet-valid' },
      { label: 'expired', record: { ...record, expiresAt: NOW }, want: 'expired' },
      { label: 'forged', record: { ...record, features: ['simd128', 'threads'] }, want: 'bad-signature' },
      {
        label: 'repeated extension id',
        record: {
          ...record,
          extensions: [
            { id: 'x', critical: false, value: 1 },
            { id: 'x', critical: false, value: 2 },
          ],
        },
        want: 'duplicate-extension',
      },
    ]
    for (const row of rows) {
      expect(capabilityVerdict(row.record), row.label).toBe(row.want)
      expect(outcomeOf(() => verifyCapabilityRecord(row.record as never, NOW)), row.label).toStrictEqual({
        kind: 'returned',
        value: false,
      })
    }
    expect(capabilityVerdict(record)).toBe('ok')
    expect(verifyCapabilityRecord(record, NOW)).toBe(true)
  })

  it('discoverExecutors excludes an unencodable record as unreadable, naming the codec, and never as invalid', async () => {
    const certificate = await issued(false)
    const index = (capabilities: CapabilityRecord) => ({
      providers: async () => [node.pub],
      recordsFor: async () => ({ certificate, capabilities }),
    })
    const query = { inputCid: FIXED_CID }
    const options = { trustedIssuers: anchors, now: NOW }

    const unreadable = await discoverExecutors(query, index({ ...record, expiresAt: Number.POSITIVE_INFINITY }), options)
    expect(unreadable.executors).toEqual([])
    expect(unreadable.excluded.map((one) => one.reason)).toStrictEqual([
      {
        kind: 'unreadable-capability-record',
        nodeKey: node.pub,
        failure: { kind: 'not-encodable', error: { kind: 'non-finite-float', path: 'expiresAt', value: 'Infinity' } },
      },
    ])
    expect(unreadable.excluded[0]?.detail).toContain('canonical encoder (non-finite-float at expiresAt: Infinity)')
    expect(unreadable.excluded[0]?.detail).toContain('not its signer')

    // The control: a forged record is still `invalid-capability-record`, and a good one qualifies.
    const forged = await discoverExecutors(query, index({ ...record, features: ['simd128', 'threads'] }), options)
    expect(forged.excluded.map((one) => one.reason.kind)).toStrictEqual(['invalid-capability-record'])
    const good = await discoverExecutors(query, index(record), options)
    expect(good.executors.map((one) => one.nodeKey)).toStrictEqual([node.pub])
  })
})
