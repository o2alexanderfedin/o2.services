import { ed25519 } from '@noble/curves/ed25519.js'
import { describe, expect, it } from 'vitest'
import { toHex } from './capability.ts'
import { canonicalCid, encodeCanonical } from './canonical/encode.ts'
import type { CanonicalValue } from './canonical/encode.ts'
import {
  decodeNameRecord,
  encodeNameRecord,
  SignedNameResolver,
  HostListError,
  signName,
  signNameDelegation,
} from './naming.ts'
import type { NameDelegation, NameRecord } from './naming.ts'
import {
  canonicalHostPatterns,
  describeHostListRefusal,
  hostMatchesPattern,
  intersectHostPatterns,
  isCanonicalHostList,
} from './reach-hosts.ts'
import type { HostListRefusal } from './reach-hosts.ts'
import type { CID } from 'multiformats/cid'

/**
 * DATA-07 / DATA-08 — provenance, which content addressing does not provide.
 *
 * A CID proves the bytes you got are the bytes that were hashed. It cannot tell you
 * they are the module you meant to run, because anyone can publish a CID. These tests
 * are about the gap between integrity and provenance.
 */

function keypair(seed: number): { priv: Uint8Array; pub: string } {
  const priv = new Uint8Array(32).fill(seed)
  return { priv, pub: toHex(ed25519.getPublicKey(priv)) }
}

const publisher = keypair(11)
const impostor = keypair(12)

const NOW = 1_800_000_000_000
const LATER = NOW + 60_000

const cidFor = async (value: string) => {
  const hashed = await canonicalCid({ artifact: value })
  if (!hashed.ok) throw new Error('fixture not encodable')
  return hashed.cid
}

describe('DATA-07 — artifacts resolve only through signed mappings', () => {
  it('accepts and resolves a record signed by a pinned anchor', async () => {
    const cid = await cidFor('good')
    const resolver = new SignedNameResolver([publisher.pub])
    const record = signName(publisher.priv, { name: 'wordcount', cid, version: 1, expiresAt: LATER })

    expect(resolver.accept(record, NOW).ok).toBe(true)
    const resolved = resolver.resolve('wordcount', NOW)
    expect(resolved.ok).toBe(true)
    if (!resolved.ok) return
    expect(resolved.cid.toString()).toBe(cid.toString())
  })

  it('refuses a name that was never signed — a bare CID is not executable', () => {
    const resolver = new SignedNameResolver([publisher.pub])
    const result = resolver.resolve('wordcount', NOW)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.failure.kind).toBe('unknown-name')
    expect(result.reason).toContain('bare CID')
  })

  it('refuses a validly-signed record from an untrusted key', async () => {
    // The signature is perfectly good. It is the *signer* that is not pinned —
    // exactly the substitution attack content addressing cannot see.
    const cid = await cidFor('evil')
    const resolver = new SignedNameResolver([publisher.pub])
    const forged = signName(impostor.priv, { name: 'wordcount', cid, version: 1, expiresAt: LATER })

    const result = resolver.accept(forged, NOW)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.failure.kind).toBe('untrusted-signer')
    expect(resolver.resolve('wordcount', NOW).ok).toBe(false)
  })

  it('refuses a record whose contents were altered after signing', async () => {
    const good = await cidFor('good')
    const evil = await cidFor('evil')
    const resolver = new SignedNameResolver([publisher.pub])
    const record = signName(publisher.priv, { name: 'wordcount', cid: good, version: 1, expiresAt: LATER })

    // Swap the CID, keep the signature.
    const result = resolver.accept({ ...record, cid: evil }, NOW)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.failure.kind).toBe('bad-signature')
  })

  it('refuses an expired record, and stops resolving one that expires later', async () => {
    const cid = await cidFor('good')
    const resolver = new SignedNameResolver([publisher.pub])
    resolver.accept(signName(publisher.priv, { name: 'n', cid, version: 1, expiresAt: LATER }), NOW)

    expect(resolver.resolve('n', NOW).ok).toBe(true)
    // Same record, later clock.
    const stale = resolver.resolve('n', LATER + 1)
    expect(stale.ok).toBe(false)
    if (stale.ok) return
    expect(stale.failure.kind).toBe('expired')
  })
})

describe('DATA-08 — a signer cannot roll a name backwards', () => {
  it('refuses an older version once a newer one is known', async () => {
    const v1 = await cidFor('v1')
    const v2 = await cidFor('v2')
    const resolver = new SignedNameResolver([publisher.pub])

    resolver.accept(signName(publisher.priv, { name: 'app', cid: v1, version: 1, expiresAt: LATER }), NOW)
    resolver.accept(signName(publisher.priv, { name: 'app', cid: v2, version: 2, expiresAt: LATER }), NOW)

    // Replaying the genuinely-signed v1 must not downgrade the name to an older,
    // possibly vulnerable, artifact.
    const replay = resolver.accept(
      signName(publisher.priv, { name: 'app', cid: v1, version: 1, expiresAt: LATER }),
      NOW,
    )
    expect(replay.ok).toBe(false)
    if (replay.ok) return
    expect(replay.failure.kind).toBe('rollback')

    const current = resolver.resolve('app', NOW)
    expect(current.ok).toBe(true)
    if (!current.ok) return
    expect(current.cid.toString()).toBe(v2.toString())
  })

  it('allows a re-issue at the same version, for key rotation or renewal', async () => {
    const cid = await cidFor('same')
    const resolver = new SignedNameResolver([publisher.pub])
    resolver.accept(signName(publisher.priv, { name: 'app', cid, version: 3, expiresAt: LATER }), NOW)
    const renewed = resolver.accept(
      signName(publisher.priv, { name: 'app', cid, version: 3, expiresAt: LATER + 10_000 }),
      NOW,
    )
    expect(renewed.ok).toBe(true)
  })
})

describe('trust anchors are fixed at construction', () => {
  it('exposes them, and cannot be taught a new one at runtime', () => {
    const resolver = new SignedNameResolver([publisher.pub])
    expect(resolver.trustAnchors).toEqual([publisher.pub])
    // A resolver that could learn an anchor would only be as trustworthy as
    // whatever taught it. There is deliberately no method to do so.
    expect('addTrustAnchor' in resolver).toBe(false)
    expect('trust' in resolver).toBe(false)
  })
})

describe('a signed record survives leaving the process', () => {
  /**
   * The publish path's wire form. `tools/aot/cli.ts` writes one of these beside every artifact
   * it lifts, because `guardModuleProvenance` refuses a bare CID — *"a bare CID names bytes, not
   * a publisher"* — so before this format existed nothing the lifter produced could be dispatched
   * to a node that pins a build authority.
   */
  const seed = new Uint8Array(32).fill(9)

  async function aRecord() {
    const hashed = await canonicalCid({ bytes: new Uint8Array([1, 2, 3]) })
    if (!hashed.ok) throw new Error('the fixture could not be hashed')
    return signName(seed, {
      name: 'a-published-artifact',
      cid: hashed.cid,
      version: 4,
      expiresAt: 1_800_000_000_000,
    })
  }

  it('round-trips every field, including the CID', async () => {
    const record = await aRecord()
    const back = decodeNameRecord(encodeNameRecord(record))
    expect(back).not.toBeNull()
    expect(back?.name).toBe(record.name)
    expect(back?.cid.toString()).toBe(record.cid.toString())
    expect(back?.version).toBe(record.version)
    expect(back?.expiresAt).toBe(record.expiresAt)
    expect(back?.signer).toBe(record.signer)
    expect(back?.signature).toBe(record.signature)
  })

  it('is still accepted by the resolver after the round trip', async () => {
    // The assertion that makes the format worth having: a record that survives encoding but
    // stops verifying is a file that looks like a publish and is not one.
    const record = await aRecord()
    const back = decodeNameRecord(encodeNameRecord(record))
    expect(back).not.toBeNull()
    if (back === null) return
    const resolver = new SignedNameResolver([record.signer])
    expect(resolver.accept(back, record.expiresAt - 1).ok).toBe(true)
  })

  it('refuses text that is not a record, rather than half-decoding it', () => {
    // Every rejection is `null`, on the ground `asNodeRecords` gives: a partially-formed record
    // hands the resolver something to verify that is not a record.
    expect(decodeNameRecord('not json at all')).toBeNull()
    expect(decodeNameRecord('[]')).toBeNull()
    expect(decodeNameRecord('null')).toBeNull()
    expect(decodeNameRecord('{}')).toBeNull()
  })

  it('refuses a signer or signature that is not hex, which fromHex would have admitted', async () => {
    // THE case that carries the validation. `fromHex` never rejects — it runs `Number.parseInt`
    // per byte pair and turns anything unparseable into 0 — so a check written as
    // `fromHex(x) === null` cannot fail, and reads exactly like validation while admitting
    // everything. That check was written here first and this is what replaced it.
    const record = await aRecord()
    const good: Record<string, unknown> = JSON.parse(encodeNameRecord(record))

    expect(decodeNameRecord(JSON.stringify({ ...good, signer: 'zz'.repeat(32) }))).toBeNull()
    expect(decodeNameRecord(JSON.stringify({ ...good, signer: 'ABCD'.repeat(16) }))).toBeNull()
    expect(decodeNameRecord(JSON.stringify({ ...good, signer: 'ab' }))).toBeNull()
    expect(decodeNameRecord(JSON.stringify({ ...good, signature: 'nothex' }))).toBeNull()
    // And the other direction, so the predicate is not simply refusing everything.
    expect(decodeNameRecord(JSON.stringify(good))).not.toBeNull()
  })

  it('refuses a malformed CID, a negative version and a non-finite expiry', async () => {
    const record = await aRecord()
    const good: Record<string, unknown> = JSON.parse(encodeNameRecord(record))
    expect(decodeNameRecord(JSON.stringify({ ...good, cid: 'not-a-cid' }))).toBeNull()
    expect(decodeNameRecord(JSON.stringify({ ...good, version: -1 }))).toBeNull()
    expect(decodeNameRecord(JSON.stringify({ ...good, version: 1.5 }))).toBeNull()
    expect(decodeNameRecord(JSON.stringify({ ...good, name: '' }))).toBeNull()
  })
})

/**
 * AOT-02 — the translation a signed artifact came out of, carried inside the signature.
 *
 * `NameRecord.cid` vouches for the bytes. `translationKeyCid` vouches for *why those bytes
 * should be what they are*: `@o2/aot`'s `translationCid` hashes the input digest, the
 * target, the toolchain versions and the required WASM feature set into one CID, and a
 * consumer holding a lift of its own compares the two. `tools/aot/lift.ts` is where the
 * comparison and its refusal live; what is checked here is the three properties that make
 * the claim worth anything — it is signed, it is optional in a way that does not disturb
 * records predating it, and it survives the wire form.
 */
describe('AOT-02 — a record can vouch for the translation as well as the bytes', () => {
  const seed = new Uint8Array(32).fill(9)

  async function twoCids(): Promise<{ artifact: CID; key: CID; otherKey: CID }> {
    const artifact = await canonicalCid({ bytes: new Uint8Array([1, 2, 3]) })
    const key = await canonicalCid({ target: 'aarch64-wasi32', clang: '16.0.6' })
    const otherKey = await canonicalCid({ target: 'aarch64-wasi32', clang: '17.0.1' })
    if (!artifact.ok || !key.ok || !otherKey.ok) throw new Error('fixture not encodable')
    return { artifact: artifact.cid, key: key.cid, otherKey: otherKey.cid }
  }

  it('signs it, so it cannot be attached, stripped or swapped after the fact', async () => {
    const { artifact, key, otherKey } = await twoCids()
    const fields = { name: 'lifted', cid: artifact, version: 1, expiresAt: LATER } as const
    const record = signName(seed, { ...fields, translationKeyCid: key })
    const resolver = new SignedNameResolver([record.signer])

    // The record as issued verifies.
    expect(resolver.accept(record, NOW).ok).toBe(true)

    // Swapped: the same signature over a different translation key is refused. This is the
    // whole reason the field is inside the payload rather than beside it — a publisher's
    // claim about the toolchain must not be editable by whoever relays the file.
    const swapped = resolver.accept({ ...record, translationKeyCid: otherKey }, NOW)
    expect(swapped.ok).toBe(false)
    if (swapped.ok) return
    expect(swapped.failure.kind).toBe('bad-signature')

    // Stripped: removing it is equally a different record. Written by rebuilding the object
    // without the key rather than by setting `undefined`, because an absent key and an
    // explicit `undefined` are different values to a canonical encoder and only the first is
    // what a stripped file would decode to.
    const stripped = resolver.accept(
      { name: record.name, cid: record.cid, version: record.version, expiresAt: record.expiresAt, signer: record.signer, signature: record.signature },
      NOW,
    )
    expect(stripped.ok).toBe(false)

    // Attached: a record signed WITHOUT one does not accept one being added.
    const bare = signName(seed, fields)
    expect(resolver.accept(bare, NOW).ok).toBe(true)
    expect(resolver.accept({ ...bare, translationKeyCid: key }, NOW).ok).toBe(false)
  })

  it('leaves a record that carries none hashing exactly as it did before the field existed', async () => {
    // The compatibility claim, as a byte comparison rather than as a sentence. Every record
    // signed before 2026-08-18 — the demo's committed kernel records among them — has no
    // translation behind it, and `payloadOf` omits the field entirely rather than encoding a
    // null, so those signatures verify against byte-identical payloads. The reading is that
    // the signature of a record built with no key equals the signature of one built by a
    // signer that has never heard of the field, which is the same expression.
    const { artifact } = await twoCids()
    const fields = { name: 'unlifted', cid: artifact, version: 1, expiresAt: LATER } as const
    const withoutField = signName(seed, fields)
    const withUndefinedSpread = signName(seed, { ...fields })
    expect(withoutField.signature).toBe(withUndefinedSpread.signature)
    expect(withoutField.translationKeyCid).toBeUndefined()
    // …and the encoded file has no such property at all, rather than a null one.
    const encoded: Record<string, unknown> = JSON.parse(encodeNameRecord(withoutField))
    expect('translationKeyCid' in encoded).toBe(false)
  })

  it('round-trips it, and refuses a present-but-unparseable one rather than dropping it', async () => {
    const { artifact, key } = await twoCids()
    const record = signName(seed, {
      name: 'lifted',
      cid: artifact,
      version: 1,
      expiresAt: LATER,
      translationKeyCid: key,
    })
    const back = decodeNameRecord(encodeNameRecord(record))
    expect(back?.translationKeyCid?.toString()).toBe(key.toString())
    // And it still verifies after the round trip — a field that survives encoding but
    // changes the payload is a file that looks like a publish and is not one.
    expect(new SignedNameResolver([record.signer]).accept(back as NameRecord, NOW).ok).toBe(true)

    // Present and unparseable is a malformed record, not a record without the field.
    // Dropping it would hand the resolver a payload that differs from the one signed, and
    // the signature check would then report `bad-signature` for a decoding bug.
    const good: Record<string, unknown> = JSON.parse(encodeNameRecord(record))
    expect(decodeNameRecord(JSON.stringify({ ...good, translationKeyCid: 'not-a-cid' }))).toBeNull()
    expect(decodeNameRecord(JSON.stringify({ ...good, translationKeyCid: 7 }))).toBeNull()
    expect(decodeNameRecord(JSON.stringify(good))).not.toBeNull()
  })
})

/**
 * CAP-01, half 1 — a module can declare it wants network reach.
 *
 * The property under test is the same shape `AOT-02` already proves for
 * `translationKeyCid`: the declaration is inside the signature, a record that carries none
 * hashes exactly as it did before the field existed, and the wire form refuses anything the
 * signature could not have covered rather than silently dropping it.
 */
describe('CAP-01 — a module can declare it wants network reach', () => {
  const seed = new Uint8Array(32).fill(31)

  it('signs it, so it cannot be attached to or stripped from a record after the fact', async () => {
    const cid = await cidFor('reaches-out')
    const fields = { name: 'reacher', cid, version: 1, expiresAt: LATER } as const
    const record = signName(seed, { ...fields, wantsNetworkReach: true })
    const resolver = new SignedNameResolver([record.signer])

    // The record as issued verifies.
    expect(resolver.accept(record, NOW).ok).toBe(true)

    // Stripped: rebuilding the object literal with the key omitted (not set to `undefined`,
    // which is a different value to a canonical encoder) is a different record.
    const stripped = resolver.accept(
      { name: record.name, cid: record.cid, version: record.version, expiresAt: record.expiresAt, signer: record.signer, signature: record.signature },
      NOW,
    )
    expect(stripped.ok).toBe(false)
    if (stripped.ok) return
    expect(stripped.failure.kind).toBe('bad-signature')

    // Attached: a record signed WITHOUT the declaration does not accept one being added.
    const bare = signName(seed, fields)
    expect(resolver.accept(bare, NOW).ok).toBe(true)
    const attached = resolver.accept({ ...bare, wantsNetworkReach: true }, NOW)
    expect(attached.ok).toBe(false)
    if (attached.ok) return
    expect(attached.failure.kind).toBe('bad-signature')
  })

  it('leaves a record that declares nothing hashing exactly as it did before the field existed', async () => {
    const cid = await cidFor('says-nothing')
    const fields = { name: 'silent', cid, version: 1, expiresAt: LATER } as const
    const withoutField = signName(seed, fields)
    const withUndefinedSpread = signName(seed, { ...fields })
    expect(withoutField.signature).toBe(withUndefinedSpread.signature)
    expect(withoutField.wantsNetworkReach).toBeUndefined()
    // …and the encoded file has no such property at all, rather than a `false` one.
    const encoded: Record<string, unknown> = JSON.parse(encodeNameRecord(withoutField))
    expect('wantsNetworkReach' in encoded).toBe(false)
  })

  it('signs a record with no wantsNetworkReach to the exact bytes signed before the field existed', async () => {
    // The case above this one proves nothing about the past: both `withoutField` and
    // `withUndefinedSpread` are signed under TODAY's `payloadOf`, so a regression that made
    // `payloadOf` always encode the field — `?? false` in place of the spread-omit at
    // `naming.ts`'s line documented in this file's own history — would move both sides of
    // that comparison together and the case would stay green. Comparing two outputs of the
    // same function proves the function is consistent with itself, never that it matches
    // what shipped before this field was added.
    //
    // So this case does not call `signName` from this module at all. The signature below is
    // a LITERAL, captured by running `signName` from `naming.ts` as it stood at commit
    // 707ec0e — the last commit before this phase touched the file, before
    // `wantsNetworkReach` existed anywhere in it — against the fixture built here. The
    // fixture: private key = 32 bytes of `0x2a` (42), name `"pre-existence-fixture"`,
    // `version: 1`, `expiresAt: 2_000_000_000_000`, cid = `canonicalCid({ artifact:
    // 'pre-existence-fixture' })`, no `wantsNetworkReach`. Route taken: `git show
    // 707ec0e:packages/core/src/naming.ts` written to a temporary file inside
    // `packages/core/src/` (never committed — confirmed with `git status --porcelain`
    // immediately after deleting it), `signName` imported from that file under Node's
    // `--experimental-strip-types`, run once, the signature printed and pasted below, then
    // the temporary file and script deleted. `canonical/encode.ts` and `capability.ts` —
    // everything `naming.ts` depends on for this path — are unchanged between 707ec0e and
    // HEAD (`git log 707ec0e..HEAD -- packages/core/src/canonical/encode.ts
    // packages/core/src/capability.ts` is empty), so the pre-phase `signName` ran against
    // today's `encodeCanonical` and today's ed25519 — the only thing that differs between
    // the two sides of this comparison is `payloadOf`'s field list, which is exactly the
    // property CAP-01 claims to hold.
    //
    // A future "simplification" back to comparing two calls to today's `signName` would
    // make this case exercisable again by every regression it exists to catch. Don't.
    const priv = new Uint8Array(32).fill(42)
    const cid = await cidFor('pre-existence-fixture')
    const record = signName(priv, {
      name: 'pre-existence-fixture',
      cid,
      version: 1,
      expiresAt: 2_000_000_000_000,
    })

    expect(record.signer).toBe('197f6b23e16c8532c6abc838facd5ea789be0c76b2920334039bfa8b3d368d61')
    expect(record.signature).toBe(
      'f8b1d88ff2295bd82d89fda0771600e2482029731f594348bd324b260fd287b790f703a58a7aba55a8ba30bfdcb2351cd95b267c1533bf15cf25734826210b09',
    )
  })

  it('round-trips it through the wire form, and refuses a record whose declaration was widened to anything but true rather than dropping it', async () => {
    const cid = await cidFor('reaches-out-2')
    const record = signName(seed, {
      name: 'reacher2',
      cid,
      version: 1,
      expiresAt: LATER,
      wantsNetworkReach: true,
    })
    const back = decodeNameRecord(encodeNameRecord(record))
    expect(back?.wantsNetworkReach).toBe(true)
    // And it still verifies after the round trip.
    expect(new SignedNameResolver([record.signer]).accept(back as NameRecord, NOW).ok).toBe(true)

    // Present and not the literal `true` is a malformed record, not a record without the
    // field — including `false`, which a genuine signer's canonical form never encodes.
    const good: Record<string, unknown> = JSON.parse(encodeNameRecord(record))
    expect(decodeNameRecord(JSON.stringify({ ...good, wantsNetworkReach: false }))).toBeNull()
    expect(decodeNameRecord(JSON.stringify({ ...good, wantsNetworkReach: 'yes' }))).toBeNull()
    expect(decodeNameRecord(JSON.stringify({ ...good, wantsNetworkReach: 1 }))).toBeNull()
    expect(decodeNameRecord(JSON.stringify(good))).not.toBeNull()
  })
})

/**
 * CAP-03 — a module's signed declaration names the HTTPS hosts it wants.
 *
 * Three claims, each held as bytes rather than as a sentence: the list is inside the signature
 * (altering, adding or stripping a host is `bad-signature`); a record without the list hashes
 * exactly as it did before the field existed (two literals captured from earlier commits, not
 * two calls to today's `signName`); and the canonical form refuses, at signing and at decode,
 * every spelling the owner's decision of 2026-11-20 rules out — never folding one into another.
 */
describe('CAP-03 - a module declares the hosts it wants', () => {
  const seed = new Uint8Array(32).fill(31)

  // A 253-character name and a 254-character one, built from labels that are each valid, so the
  // only rule either can break is the whole-name bound.
  const name253 = `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(61)}`
  const name254 = `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(62)}`
  // The same bound on a wildcard entry, counted over the whole entry including `*.`: the
  // shortest host `*.base` can match is one character and a dot longer than `base`, so an entry
  // over 253 could match no valid host at all.
  const wild253 = `*.${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(59)}`
  const wild254 = `*.${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(60)}`

  it('[probe CAP-03/boundary] accepts a 63-character label, a 253-character name and a two-label wildcard', () => {
    expect(name253.length).toBe(253)
    expect(wild253.length).toBe(253)
    for (const entry of [
      `${'a'.repeat(63)}.example.com`,
      name253,
      wild253,
      '*.co.uk',
      '*.example.com',
      'api.example.com',
      'xn--bcher-kva.example',
      'a-b.example.com',
      'intranet',
    ]) {
      const result = canonicalHostPatterns([entry])
      expect(result, entry).toEqual({ ok: true, patterns: [entry] })
    }
  })

  it('[probe CAP-03/encoding] produces every refusal arm, each from an input that breaks exactly that rule', () => {
    expect(name254.length).toBe(254)
    expect(wild254.length).toBe(254)
    const cases: readonly (readonly [readonly string[], HostListRefusal['kind']])[] = [
      [[], 'empty'],
      [['API.example.com'], 'not-lower-case-ascii'],
      [['bücher.example'], 'not-lower-case-ascii'],
      [['https://api.example.com'], 'has-scheme-port-path-or-userinfo'],
      [['api.example.com:443'], 'has-scheme-port-path-or-userinfo'],
      [['api.example.com/v1'], 'has-scheme-port-path-or-userinfo'],
      [['user@api.example.com'], 'has-scheme-port-path-or-userinfo'],
      [['api.example.com?q'], 'has-scheme-port-path-or-userinfo'],
      [['api.example.com#f'], 'has-scheme-port-path-or-userinfo'],
      [['127.0.0.1'], 'ip-literal'],
      // Forms WHATWG URL parsing reads as 127.0.0.1 (measured with `new URL('https://…/')` on
      // Node 24): a last label that is all digits, or `0x` and hex, is a number to a URL parser.
      [['127.1'], 'ip-literal'],
      [['2130706433'], 'ip-literal'],
      [['0x7f.0.0.1'], 'ip-literal'],
      [['0177.0.0.1'], 'ip-literal'],
      [['a.0x10'], 'ip-literal'],
      [['[::1]'], 'ip-literal'],
      [['::1'], 'ip-literal'],
      [['localhost'], 'loopback-name'],
      [['api.localhost'], 'loopback-name'],
      [['*.localhost'], 'loopback-name'],
      [['*.a.localhost'], 'loopback-name'],
      [['a.*.example.com'], 'bad-wildcard'],
      [['*example.com'], 'bad-wildcard'],
      [['*.*.example.com'], 'bad-wildcard'],
      [['*'], 'bad-wildcard'],
      [['*.com'], 'wildcard-too-broad'],
      [[`${'a'.repeat(64)}.example.com`], 'label-too-long'],
      [[name254], 'name-too-long'],
      [[wild254], 'name-too-long'],
      [['example.com.'], 'bad-label'],
      [[''], 'bad-label'],
      [['a..example.com'], 'bad-label'],
      [['-a.example.com'], 'bad-label'],
      [['a-.example.com'], 'bad-label'],
      [['a_b.example.com'], 'bad-label'],
      [['a b.example.com'], 'bad-label'],
      [['xn--a.example'], 'bad-a-label'],
    ]
    const seen = new Set<string>()
    for (const [list, kind] of cases) {
      const result = canonicalHostPatterns(list)
      expect(result.ok, JSON.stringify(list)).toBe(false)
      if (result.ok) continue
      expect(result.refusal.kind, JSON.stringify(list)).toBe(kind)
      expect(describeHostListRefusal(result.refusal).length).toBeGreaterThan(0)
      seen.add(result.refusal.kind)
    }
    // Every arm of the union, by name, so an arm no input can reach is a failure here.
    expect([...seen].sort()).toEqual(
      [
        'bad-label',
        'bad-wildcard',
        'empty',
        'has-scheme-port-path-or-userinfo',
        'ip-literal',
        'label-too-long',
        'loopback-name',
        'name-too-long',
        'not-lower-case-ascii',
        'wildcard-too-broad',
        'bad-a-label',
      ].sort(),
    )
  })

  it('[47-GAPS A2] validates an xn-- label as Punycode by decoding it and encoding it back, with no engine table', () => {
    // Every row is a literal, not a call to `node:url`, because this file also runs on the
    // browser lane. Cross-checked on 2026-11-21 against Node 24, label by label: every "decodes
    // to" note is what `node:punycode`'s `decode` returns, and every row refused here either
    // throws in `node:punycode` or is left unchanged by `url.domainToUnicode`. The reverse does
    // not hold: `domainToUnicode` also leaves `xn--6a`, `xn--dn32g` and `xn--a-ecp` unchanged,
    // and this table accepts them. Those three rows are the named limit (47-GAPS B3).
    const rows: readonly (readonly [string, 'ok' | HostListRefusal['kind'], string])[] = [
      ['xn--bcher-kva.example', 'ok', 'decodes to bücher'],
      ['xn--mnchen-3ya.de', 'ok', 'decodes to münchen'],
      ['xn--fiqs8s.cn', 'ok', 'decodes to 中国'],
      ['xn--ls8h.la', 'ok', 'decodes to U+1F4A9, an astral code point'],
      ['xn--de-jg4avhby1noc0d.com', 'ok', 'basic code points and inserted ones mixed'],
      ['xn--bcher-kva.xn--fiqs8s', 'ok', 'two A-labels in one name'],
      ['*.xn--fiqs8s.cn', 'ok', 'an A-label under a wildcard'],
      ['xn--6a.example', 'ok', 'decodes to U+00A0, the first code point past the C1 range (IDNA disallows it: the named limit)'],
      ['xn--a.example', 'bad-a-label', 'decodes to U+0080, a C1 control'],
      ['xn--5a.example', 'bad-a-label', 'decodes to U+009F, the last C1 control'],
      ['xn--abc.example', 'bad-a-label', 'decodes to U+0082 U+0081 U+0080'],
      ['*.xn--a.example', 'bad-a-label', 'a C1 control under a wildcard'],
      ['xn--bcher-kva9.example', 'bad-a-label', 'ends inside a digit run'],
      ['xn---x.example', 'bad-a-label', 'a leading "-" where a digit belongs; without that check, the run ends inside a digit'],
      ['xn---a.example', 'bad-a-label', 'a leading "-" where a digit belongs; without that check, it decodes and fails the round trip'],
      ['xn--zzzzzzzzzzzz.example', 'bad-a-label', 'ends inside a digit run, after three complete ones'],
      ['xn--99999999.example', 'bad-a-label', 'overflows first (node:punycode: "Overflow: input needs wider integers")'],
      ['xn--9999999999a.example', 'bad-a-label', 'overflows inside a run that ends, so only the three bounds stand between it and a decode that never returns'],
      ['xn--ib9b.example', 'bad-a-label', 'decodes to U+D800, a surrogate'],
      ['xn--zy0c.example', 'bad-a-label', 'decodes to U+DFFF, a surrogate'],
      ['xn--en32g.example', 'bad-a-label', 'decodes to U+110000, past the last code point'],
      ['xn--dn32g.example', 'ok', 'decodes to U+10FFFF, the last code point (IDNA disallows it: the named limit)'],
      ['xn--a-ecp.ru', 'ok', 'decodes to "a" U+2488, which IDNA disallows (the named limit)'],
      ['xn--.example', 'bad-label', 'ends in "-", refused before Punycode is read'],
      ['xn--ab-.example', 'bad-label', 'all basic code points, ends in "-"'],
    ]
    const wrong = rows.flatMap(([entry, expected, note]) => {
      const result = canonicalHostPatterns([entry])
      const got = result.ok ? 'ok' : result.refusal.kind
      return got === expected ? [] : [`${entry} (${note}): got ${got}, expected ${expected}`]
    })
    expect(wrong).toEqual([])
    const refused = canonicalHostPatterns(['xn--a.example'])
    expect(refused.ok).toBe(false)
    if (refused.ok) return
    expect(describeHostListRefusal(refused.refusal)).toContain('xn--a.example')
  })

  it('[probe CAP-03/empty] refuses a present but empty list, and signName will not sign one', async () => {
    expect(canonicalHostPatterns([])).toEqual({ ok: false, refusal: { kind: 'empty' } })
    expect(isCanonicalHostList([])).toBe(false)
    const cid = await cidFor('empty-hosts')
    expect(() =>
      signName(seed, { name: 'empty', cid, version: 1, expiresAt: LATER, wantsNetworkReach: true, wantedHosts: [] }),
    ).toThrow(HostListError)
  })

  it('de-duplicates and sorts by code unit when signing, and a decoder only accepts the list already in that form', () => {
    expect(canonicalHostPatterns(['b.example.com', 'a.example.com', 'b.example.com'])).toEqual({
      ok: true,
      patterns: ['a.example.com', 'b.example.com'],
    })
    expect(isCanonicalHostList(['a.example.com', 'b.example.com'])).toBe(true)
    expect(isCanonicalHostList(['b.example.com', 'a.example.com'])).toBe(false)
    expect(isCanonicalHostList(['a.example.com', 'a.example.com'])).toBe(false)
    expect(isCanonicalHostList(['A.example.com'])).toBe(false)
    expect(isCanonicalHostList('a.example.com')).toBe(false)
    expect(isCanonicalHostList([1])).toBe(false)
    expect(isCanonicalHostList(null)).toBe(false)
  })

  it('[probe CAP-03/boundary] matches a wildcard at any depth and never its apex; matches an exact host by string equality only', () => {
    expect(hostMatchesPattern('a.example.com', '*.example.com')).toBe(true)
    expect(hostMatchesPattern('a.b.example.com', '*.example.com')).toBe(true)
    expect(hostMatchesPattern('example.com', '*.example.com')).toBe(false)
    expect(hostMatchesPattern('aexample.com', '*.example.com')).toBe(false)
    expect(hostMatchesPattern('.example.com', '*.example.com')).toBe(false)
    expect(hostMatchesPattern('api.example.com', 'api.example.com')).toBe(true)
    expect(hostMatchesPattern('a.api.example.com', 'api.example.com')).toBe(false)
    expect(hostMatchesPattern('API.example.com', 'api.example.com')).toBe(false)
  })

  it('[47-GAPS A1] matches nothing for a host that is a wildcard or not canonical, or for a pattern that is not canonical', () => {
    // Each `false` row below was `true` before the fix: the comparison is string arithmetic, and
    // a host that is not canonical can end with `.example.com` without being under it.
    const rows: readonly (readonly [string, string, boolean])[] = [
      ['..example.com', '*.example.com', false],
      ['x..example.com', '*.example.com', false],
      ['evil.com/.example.com', '*.example.com', false],
      ['user@x.example.com', '*.example.com', false],
      ['*.a.example.com', '*.example.com', false],
      ['*.example.com', '*.example.com', false],
      ['a.com', '*.com', false],
      ['a.b.localhost', '*.b.localhost', false],
      // Controls: a canonical host under a canonical pattern still matches.
      ['a.example.com', '*.example.com', true],
      ['a.b.example.com', '*.example.com', true],
      ['xn--bcher-kva.example.com', '*.example.com', true],
    ]
    const wrong = rows.flatMap(([host, pattern, expected]) =>
      hostMatchesPattern(host, pattern) === expected ? [] : [`${host} under ${pattern}: expected ${expected}`],
    )
    expect(wrong).toEqual([])

    // The wildcard-with-wildcard arm of the intersection never calls hostMatchesPattern, so it
    // refuses a non-canonical pattern itself. Before the fix both of these returned `*..example.com`.
    expect(intersectHostPatterns(['*..example.com'], ['*.example.com'])).toEqual([])
    expect(intersectHostPatterns(['*.example.com'], ['*..example.com'])).toEqual([])
    expect(intersectHostPatterns(['*.example.com'], ['*.api.example.com'])).toEqual(['*.api.example.com'])
  })

  it('intersects exact with exact, exact with wildcard, and wildcard with wildcard, keeping the more specific', () => {
    expect(intersectHostPatterns(['a.example.com'], ['a.example.com'])).toEqual(['a.example.com'])
    expect(intersectHostPatterns(['a.example.com'], ['b.example.com'])).toEqual([])
    expect(intersectHostPatterns(['a.b.example.com'], ['*.example.com'])).toEqual(['a.b.example.com'])
    expect(intersectHostPatterns(['*.example.com'], ['a.b.example.com'])).toEqual(['a.b.example.com'])
    expect(intersectHostPatterns(['example.com'], ['*.example.com'])).toEqual([])
    expect(intersectHostPatterns(['*.example.com'], ['*.api.example.com'])).toEqual(['*.api.example.com'])
    expect(intersectHostPatterns(['*.api.example.com'], ['*.example.com'])).toEqual(['*.api.example.com'])
    expect(intersectHostPatterns(['*.example.com'], ['*.example.com'])).toEqual(['*.example.com'])
    expect(intersectHostPatterns(['*.example.com'], ['*.example.org'])).toEqual([])
    expect(intersectHostPatterns(['*.ample.com'], ['*.example.com'])).toEqual([])
    expect(intersectHostPatterns([], ['*.example.com'])).toEqual([])
    expect(
      intersectHostPatterns(['a.example.com', '*.example.org'], ['*.example.com', 'b.example.org', 'c.example.net']),
    ).toEqual(['a.example.com', 'b.example.org'])
  })

  it('[probe CAP-03/concurrency] never mutates its arguments and returns the same answer every time', () => {
    const left = Object.freeze(['b.example.com', '*.example.org', 'b.example.com'])
    const right = Object.freeze(['*.example.com', 'x.example.org'])
    const first = [canonicalHostPatterns(left), intersectHostPatterns(right, ['*.example.org'])]
    const second = [canonicalHostPatterns(left), intersectHostPatterns(right, ['*.example.org'])]
    expect(second).toEqual(first)
    expect(left).toEqual(['b.example.com', '*.example.org', 'b.example.com'])
    expect(right).toEqual(['*.example.com', 'x.example.org'])
  })

  it('signs the canonical list, and refuses to sign a non-canonical one or one without the reach declaration', async () => {
    const cid = await cidFor('declares-hosts')
    const fields = { name: 'hosts', cid, version: 1, expiresAt: LATER, wantsNetworkReach: true } as const
    const record = signName(seed, { ...fields, wantedHosts: ['b.example.com', 'a.example.com', 'b.example.com'] })
    expect(record.wantedHosts).toEqual(['a.example.com', 'b.example.com'])
    expect(new SignedNameResolver([record.signer]).accept(record, NOW).ok).toBe(true)

    const tooBroad = (() => {
      try {
        signName(seed, { ...fields, wantedHosts: ['*.com'] })
      } catch (error) {
        return error
      }
      return undefined
    })()
    expect(tooBroad).toBeInstanceOf(HostListError)
    expect((tooBroad as HostListError).reason).toEqual({ kind: 'wildcard-too-broad', entry: '*.com' })

    const withoutReach = (() => {
      try {
        signName(seed, { name: 'hosts', cid, version: 1, expiresAt: LATER, wantedHosts: ['a.example.com'] })
      } catch (error) {
        return error
      }
      return undefined
    })()
    expect(withoutReach).toBeInstanceOf(HostListError)
    expect((withoutReach as HostListError).reason).toEqual({ kind: 'without-network-reach' })
  })

  it('refuses the signed set reordered as not canonical, and a host altered, added or stripped after signing as bad-signature', async () => {
    const cid = await cidFor('declares-hosts-2')
    const record = signName(seed, {
      name: 'hosts2',
      cid,
      version: 1,
      expiresAt: LATER,
      wantsNetworkReach: true,
      wantedHosts: ['api.example.com', '*.cdn.example.com'],
    })
    const resolver = new SignedNameResolver([record.signer])
    expect(resolver.accept(record, NOW).ok).toBe(true)

    // The control that pins `payloadOf`'s sort and de-duplication: the same set, reordered and
    // with a duplicate, is the same payload, so its signature verifies, and `accept` then
    // refuses it as `bad-host-list` (47-GAPS A3), the rule both decoders apply. If `payloadOf`
    // hashed the list as given, this would read `bad-signature` instead, so the refusal's NAME
    // is what this line checks.
    const sameSet = { ...record, wantedHosts: ['api.example.com', '*.cdn.example.com', 'api.example.com'] }
    const sameSetResult = resolver.accept(sameSet, NOW)
    expect(sameSetResult.ok).toBe(false)
    if (!sameSetResult.ok) expect(sameSetResult.failure).toEqual({ kind: 'bad-host-list', name: 'hosts2', problem: 'not-canonical' })

    const altered = { ...record, wantedHosts: ['*.cdn.example.com', 'evil.example.com'] }
    const added = { ...record, wantedHosts: ['*.cdn.example.com', 'api.example.com', 'evil.example.com'] }
    // Stripped by omitting the key, not by setting it to `undefined`.
    const { wantedHosts: _dropped, ...stripped } = record
    for (const forged of [altered, added, stripped]) {
      const result = resolver.accept(forged, NOW)
      expect(result.ok).toBe(false)
      if (result.ok) continue
      expect(result.failure.kind).toBe('bad-signature')
    }
  })

  it('[47-GAPS A3] refuses, by name and without throwing, a record whose host list no decoder would produce, even with a valid signature', async () => {
    // Signed by hand, outside `signName`, which refuses all of these: the point is a record whose
    // signature really verifies, so only the host-list rule in `accept` can refuse it. The value
    // is `payloadOf`'s, field for field.
    const signer = toHex(ed25519.getPublicKey(seed))
    const cid = await cidFor('hand-signed-hosts')
    const handSigned = (fields: { readonly wantsNetworkReach?: boolean; readonly wantedHosts: readonly string[] }): NameRecord => {
      const unsigned = { name: 'hand', cid, version: 1, expiresAt: LATER, signer, ...fields }
      const value: CanonicalValue = {
        name: unsigned.name,
        cid,
        version: unsigned.version,
        expiresAt: unsigned.expiresAt,
        signer,
        ...(fields.wantsNetworkReach === undefined ? {} : { wantsNetworkReach: fields.wantsNetworkReach }),
        wantedHosts: [...new Set(fields.wantedHosts)].sort(),
      }
      const encoded = encodeCanonical(value)
      if (!encoded.ok) throw new Error('fixture not encodable')
      // Cast through `unknown`: `wantsNetworkReach: false` is a value the type refuses and a
      // record cast from JSON can carry.
      return { ...unsigned, signature: toHex(ed25519.sign(encoded.bytes, seed)) } as unknown as NameRecord
    }
    const problemOf = (record: unknown): string => {
      const result = new SignedNameResolver([signer]).accept(record as NameRecord, NOW)
      return result.ok ? 'ok' : result.failure.kind === 'bad-host-list' ? result.failure.problem : result.failure.kind
    }

    expect(problemOf(handSigned({ wantsNetworkReach: true, wantedHosts: ['api.example.com'] }))).toBe('ok')
    const rows: readonly (readonly [string, unknown, string])[] = [
      ['hosts without the reach declaration', handSigned({ wantedHosts: ['api.example.com'] }), 'without-network-reach'],
      ['hosts beside wantsNetworkReach: false', handSigned({ wantsNetworkReach: false, wantedHosts: ['api.example.com'] }), 'without-network-reach'],
      ['a wildcard over one label', handSigned({ wantsNetworkReach: true, wantedHosts: ['*.com'] }), 'not-canonical'],
      ['an empty list', handSigned({ wantsNetworkReach: true, wantedHosts: [] }), 'not-canonical'],
      ['an invalid A-label', handSigned({ wantsNetworkReach: true, wantedHosts: ['xn--a.example'] }), 'not-canonical'],
      // A record cast from JSON: these used to throw a TypeError out of `payloadOf`.
      ['a number', { ...handSigned({ wantsNetworkReach: true, wantedHosts: ['api.example.com'] }), wantedHosts: 7 }, 'not-a-list'],
      ['a list holding a number', { ...handSigned({ wantsNetworkReach: true, wantedHosts: ['api.example.com'] }), wantedHosts: [7] }, 'not-a-list'],
      ['a string', { ...handSigned({ wantsNetworkReach: true, wantedHosts: ['api.example.com'] }), wantedHosts: 'api.example.com' }, 'not-a-list'],
    ]
    const wrong = rows.flatMap(([name, record, expected]) => {
      let got: string
      try {
        got = problemOf(record)
      } catch (error) {
        got = `threw ${String(error)}`
      }
      return got === expected ? [] : [`${name}: got ${got}, expected ${expected}`]
    })
    expect(wrong).toEqual([])
  })

  it('[47-GAPS A19] refuses a record or a delegation that is not an object, by name and without throwing', async () => {
    const cid = await cidFor('not-an-object')
    const record = signName(seed, { name: 'object', cid, version: 1, expiresAt: LATER })
    const signer = record.signer
    const verdictOf = (offered: unknown): string => {
      try {
        const result = new SignedNameResolver([signer]).accept(offered as NameRecord, NOW)
        return result.ok ? 'ok' : result.failure.kind === 'malformed-record' ? `malformed-record ${result.failure.field}` : result.failure.kind
      } catch (error) {
        return `threw ${String(error)}`
      }
    }
    expect(verdictOf(record)).toBe('ok')
    const rows: readonly (readonly [string, unknown, string])[] = [
      ['null', null, 'malformed-record record'],
      ['a string', 'object', 'malformed-record record'],
      ['a list', [record], 'malformed-record record'],
      ['delegation null', { ...record, delegation: null }, 'malformed-record delegation'],
      ['delegation a string', { ...record, delegation: 'root' }, 'malformed-record delegation'],
      ['delegation a list', { ...record, delegation: [] }, 'malformed-record delegation'],
      // From a signer that is not an anchor, so `#authorise` reads the delegation first.
      ['delegation null under a delegate', { ...record, signer: toHex(ed25519.getPublicKey(new Uint8Array(32).fill(32))), delegation: null }, 'malformed-record delegation'],
    ]
    const wrong = rows.flatMap(([name, offered, expected]) => {
      const got = verdictOf(offered)
      return got === expected ? [] : [`${name}: got ${got}, expected ${expected}`]
    })
    expect(wrong).toEqual([])
  })

  it('signs a wantsNetworkReach record with no wantedHosts to the exact bytes signed before the field existed', async () => {
    // The 707ec0e case in CAP-01 above pins a record that declares nothing. This one pins the
    // other record shape that already existed before CAP-03: one that declares
    // `wantsNetworkReach: true` and names no host. Comparing two calls to today's `signName`
    // would prove only that the function agrees with itself, so the signature below is a
    // LITERAL, captured on 2026-11-20 by running `signName` from `naming.ts` as it stood at
    // commit 120550c1 — before `wantedHosts` existed anywhere in it (`grep -c wantedHosts` on
    // that file is 0) — against the fixture built here. The fixture: private key = 32 bytes of
    // `0x2a` (42), name `"declares-reach-no-hosts"`, `version: 1`, `expiresAt:
    // 2_000_000_000_000`, cid = `canonicalCid({ artifact: 'declares-reach-no-hosts' })`,
    // `wantsNetworkReach: true`. Route taken, the 707ec0e case's route: `git show
    // 120550c1:packages/core/src/naming.ts` written to a temporary file inside
    // `packages/core/src/`, `signName` imported from it by a temporary script run once under
    // Node's `--experimental-strip-types`, the signature printed and pasted below, then both
    // files deleted and `git status --porcelain packages/core/src/` confirmed empty.
    // `git diff --stat 120550c1 HEAD -- packages/core/src/canonical packages/core/src/capability.ts
    // packages/core/src/naming.ts` was empty when measured that day, before 47-02 touched
    // `naming.ts`, so the old `signName` ran against today's `encodeCanonical` and ed25519.
    const priv = new Uint8Array(32).fill(42)
    const cid = await cidFor('declares-reach-no-hosts')
    const record = signName(priv, {
      name: 'declares-reach-no-hosts',
      cid,
      version: 1,
      expiresAt: 2_000_000_000_000,
      wantsNetworkReach: true,
    })

    expect(record.signer).toBe('197f6b23e16c8532c6abc838facd5ea789be0c76b2920334039bfa8b3d368d61')
    expect(record.signature).toBe(
      '35c6178e874027895d172132d5fc9f9037ed98f666cd1a9ed95ee242d2a4eb8837b7d5c260c1b1b654040bdddf74b50c803584a4e36cca28d394190d49236f00',
    )
    expect(Object.hasOwn(record, 'wantedHosts')).toBe(false)
    const encoded: Record<string, unknown> = JSON.parse(encodeNameRecord(record))
    expect('wantedHosts' in encoded).toBe(false)
  })

  it('round-trips the list through the JSON line so it still verifies, and refuses every non-canonical rewrite whole', async () => {
    const cid = await cidFor('declares-hosts-3')
    const record = signName(seed, {
      name: 'hosts3',
      cid,
      version: 1,
      expiresAt: LATER,
      wantsNetworkReach: true,
      wantedHosts: ['api.example.com', '*.cdn.example.com'],
    })
    const back = decodeNameRecord(encodeNameRecord(record))
    expect(back?.wantedHosts).toEqual(['*.cdn.example.com', 'api.example.com'])
    expect(new SignedNameResolver([record.signer]).accept(back as NameRecord, NOW).ok).toBe(true)

    const good: Record<string, unknown> = JSON.parse(encodeNameRecord(record))
    expect(decodeNameRecord(JSON.stringify(good))).not.toBeNull()
    const { wantsNetworkReach: _reach, ...withoutReach } = good
    for (const rewritten of [
      { ...good, wantedHosts: [] },
      { ...good, wantedHosts: ['api.example.com', '*.cdn.example.com'] },
      { ...good, wantedHosts: ['*.cdn.example.com', 'api.example.com', 'api.example.com'] },
      { ...good, wantedHosts: ['*.cdn.example.com', 'API.example.com'] },
      { ...good, wantedHosts: '*.cdn.example.com' },
      { ...good, wantedHosts: ['*.cdn.example.com', 7] },
      { ...good, wantedHosts: null },
      withoutReach,
    ]) {
      expect(decodeNameRecord(JSON.stringify(rewritten)), JSON.stringify(rewritten['wantedHosts'])).toBeNull()
    }
  })
})

/**
 * Task #4, half 2 — a root that can stay offline.
 *
 * The property under test is not "a delegation verifies". It is that **every way a delegation
 * could be abused is refused, by name**, because the reason to introduce a second key at all
 * is to reduce what an attacker gets from stealing the first one. Each `it` below is one such
 * abuse, and each was watched failing before the check that catches it existed.
 */
describe('#4 — a delegated signing key, under a root that stays offline', () => {
  const root = keypair(21)
  const delegate = keypair(22)
  const stranger = keypair(23)

  /** A delegation that outlives the records signed under it, as `sign-kernel.ts` emits. */
  const warrant = (over: Partial<NameDelegation> = {}): NameDelegation => ({
    ...signNameDelegation(root.priv, { delegate: delegate.pub, expiresAt: LATER }),
    ...over,
  })

  const delegatedRecord = async (
    delegation: NameDelegation,
    signer: { priv: Uint8Array } = delegate,
    expiresAt: number = LATER,
  ): Promise<NameRecord> =>
    signName(signer.priv, {
      name: 'delegated',
      cid: await cidFor('delegated'),
      version: 1,
      expiresAt,
      delegation,
    })

  it('accepts a record signed by a delegate, from a resolver that pins only the root', async () => {
    const resolver = new SignedNameResolver([root.pub])
    const record = await delegatedRecord(warrant())

    // The whole point: the resolver has never seen the delegate's key, and the delegate's key
    // is the one that signed. Nothing was added to the anchor set — `SignedNameResolver` still
    // cannot learn one at runtime, which is the property this must not weaken.
    expect(resolver.accept(record, NOW).ok).toBe(true)
    expect(resolver.trustAnchors).toEqual([root.pub])
    expect(resolver.resolve('delegated', NOW).ok).toBe(true)
  })

  it('refuses a delegation from a root that is not pinned', async () => {
    // A stranger can mint a perfectly valid delegation to themselves. It is valid; it is just
    // not from anyone this resolver trusts, and that is the only thing standing between a
    // delegation seam and an open door.
    const forged = signNameDelegation(stranger.priv, { delegate: delegate.pub, expiresAt: LATER })
    const record = await delegatedRecord(forged)
    const result = new SignedNameResolver([root.pub]).accept(record, NOW)

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.failure.kind).toBe('untrusted-root')
    expect(result.reason).toContain('not a pinned trust anchor')
  })

  it('refuses a record whose signer is not the key the delegation names', async () => {
    // Bearer abuse: lift a genuine delegation off a genuine record and sign with a different
    // key. Every signature here is real; only the binding between them is missing.
    const record = await delegatedRecord(warrant(), stranger)
    const result = new SignedNameResolver([root.pub]).accept(record, NOW)

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.failure.kind).toBe('delegation-mismatch')
    expect(result.reason).toContain('authorises one key and not the bearer')
  })

  it('refuses a delegation the root did not sign', async () => {
    // The signature is structurally a signature and covers the right shape — it is simply not
    // over these fields. Produced by re-pointing a real delegation at a different delegate,
    // which is what an attacker holding one valid delegation would try first.
    const genuine = warrant()
    const record = await delegatedRecord({ ...genuine, delegate: stranger.pub })
    const result = new SignedNameResolver([root.pub]).accept(
      { ...record, signer: stranger.pub },
      NOW,
    )

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.failure.kind).toBe('bad-delegation-signature')
  })

  it('refuses a lapsed delegation, and says so rather than blaming the signer', async () => {
    const lapsed = signNameDelegation(root.priv, { delegate: delegate.pub, expiresAt: NOW - 1 })
    const record = await delegatedRecord(lapsed, delegate, NOW - 1)
    const result = new SignedNameResolver([root.pub]).accept(record, NOW)

    expect(result.ok).toBe(false)
    if (result.ok) return
    // Not `untrusted-signer`. An operator reading that would go looking for the wrong bug —
    // a key problem instead of a clock problem — which is why these are distinct kinds.
    expect(result.failure.kind).toBe('delegation-expired')
  })

  it('refuses a record that would outlive the delegation authorising it', async () => {
    // This is what makes expiry usable as revocation. A signing key stolen today must not be
    // able to mint a record that survives the delegation it was issued under; if it could,
    // `resolve` — which re-checks only the record's own clock — would honour it indefinitely.
    const short = signNameDelegation(root.priv, { delegate: delegate.pub, expiresAt: NOW + 1_000 })
    const record = await delegatedRecord(short, delegate, NOW + 10_000_000)
    const result = new SignedNameResolver([root.pub]).accept(record, NOW)

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.failure.kind).toBe('delegation-outlived')
    expect(result.reason).toContain('outliving the delegation')
  })

  it('will not let a delegate issue a delegation of its own', async () => {
    // No chain of length three. The delegate mints a warrant for a stranger, exactly as the
    // root minted one for it, and the stranger signs. Refused because `#authorise` tests only
    // `delegation.root` against the anchors and never recurses — a limit that cannot be
    // miscounted because there is no counter.
    const subDelegation = signNameDelegation(delegate.priv, {
      delegate: stranger.pub,
      expiresAt: LATER,
    })
    const record = await delegatedRecord(subDelegation, stranger)
    const result = new SignedNameResolver([root.pub]).accept(record, NOW)

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.failure.kind).toBe('untrusted-root')
  })

  it('carries the delegation through the wire form unchanged, and still verifies', async () => {
    // A delegation that cannot survive encode/decode is useless: the whole point is handing a
    // record to someone else. Round-tripped and then verified, not merely compared — equality
    // would pass if both sides were equally wrong about the field order the signature covers.
    const record = await delegatedRecord(warrant())
    const decoded = decodeNameRecord(encodeNameRecord(record))

    expect(decoded).not.toBeNull()
    if (decoded === null) return
    expect(decoded.delegation).toEqual(record.delegation)
    expect(new SignedNameResolver([root.pub]).accept(decoded, NOW).ok).toBe(true)
  })

  it('refuses a record whose delegation is present but malformed, rather than dropping it', async () => {
    // The rule `decodeNameRecord` already states for `translationKeyCid`: a dropped field
    // would produce a record whose payload differs from the one that was signed, and the
    // failure would surface as `bad-signature` — a decoding bug wearing a forgery's name.
    const record = await delegatedRecord(warrant())
    const parsed: Record<string, unknown> = JSON.parse(encodeNameRecord(record))
    const delegation: Record<string, unknown> = { ...(parsed['delegation'] as object) }

    // Guarded, because a mangle that does not mangle makes the refusal below vacuous — the
    // first version of this test used a regex that silently matched nothing and asserted that
    // an untouched record was refused, which it was not.
    expect(delegation['expiresAt']).toBeTypeOf('number')
    delegation['expiresAt'] = 'soon'
    const mangled = JSON.stringify({ ...parsed, delegation })
    expect(mangled).not.toBe(encodeNameRecord(record))

    expect(decodeNameRecord(mangled)).toBeNull()
  })

  it('leaves an undelegated record byte-identical to what it was before delegations existed', async () => {
    // The compatibility property, held as a byte comparison for the same reason the
    // translation field's is: every record signed before this field existed must still
    // verify, and it does so only if `payloadOf` omits the key entirely when absent.
    const cid = await cidFor('plain')
    const plain = signName(publisher.priv, { name: 'plain', cid, version: 1, expiresAt: LATER })

    expect('delegation' in plain).toBe(false)
    expect(encodeNameRecord(plain)).not.toContain('delegation')
    expect(new SignedNameResolver([publisher.pub]).accept(plain, NOW).ok).toBe(true)
  })
})

/**
 * RFC-0003 Response 01 §1.8 recommendation 5, second half — **refusal within the set,
 * never pick.**
 *
 * The first half ("replace across channels") was already true: `bin/agent.ts` and
 * `bin/seed.ts` let a supplied `--trust-anchor` list replace the compiled-in default
 * rather than join it. The second half was not, and the behaviour it left was measured
 * before it was changed: `accept` compared **only** `record.version` against the version
 * it already held, and nothing compared the authority. So with two anchors pinned, either
 * could take over any name the other published simply by signing a higher version — the
 * resolver *picked*, and it picked by a number the attacker chooses.
 *
 * The exposure was never the default: one anchor ships compiled in and the flag replaces
 * the list. It is a deployment that deliberately pins several, which is exactly the case
 * §1.6 is about.
 *
 * **Priced, not free.** §1.8 records the cost as a denial-of-service surface: an attacker
 * who can get one contradictory record into an accepted anchor's namespace stops that name
 * resolving, where a precedence rule would have produced an answer. That is deliberate —
 * "two anchors disagree" is not a condition a resolver can adjudicate, and quietly
 * preferring one of them is how a pin becomes decorative.
 *
 * The comparison is on the **root authority** and not on `signer`, because a delegation
 * is a legitimate way for one anchor to sign under several keys. Two records delegated by
 * the same root are the same authority; the same key promoted to a different root is not.
 */
describe('DATA-07 — two pinned anchors do not overwrite each other’s names', () => {
  const other = keypair(13)

  it('refuses a higher version for a name another anchor already holds', async () => {
    const mine = await cidFor('mine')
    const theirs = await cidFor('theirs')
    const resolver = new SignedNameResolver([publisher.pub, other.pub])

    expect(
      resolver.accept(
        signName(publisher.priv, { name: 'kernel', cid: mine, version: 1, expiresAt: LATER }),
        NOW,
      ).ok,
    ).toBe(true)

    const takeover = resolver.accept(
      signName(other.priv, { name: 'kernel', cid: theirs, version: 99, expiresAt: LATER }),
      NOW,
    )
    expect(takeover.ok, 'a second pinned anchor took over a name by out-numbering it').toBe(false)
    if (takeover.ok) return
    expect(takeover.failure.kind).toBe('authority-changed')
    expect(takeover.reason).toContain('kernel')

    // And the name still resolves to what its own authority published.
    const resolved = resolver.resolve('kernel', NOW)
    expect(resolved.ok).toBe(true)
    if (!resolved.ok) return
    expect(resolved.cid.toString()).toBe(mine.toString())
  })

  it('still accepts a higher version from the authority that already holds the name', async () => {
    const first = await cidFor('v1')
    const second = await cidFor('v2')
    const resolver = new SignedNameResolver([publisher.pub, other.pub])

    resolver.accept(
      signName(publisher.priv, { name: 'kernel', cid: first, version: 1, expiresAt: LATER }),
      NOW,
    )
    const update = resolver.accept(
      signName(publisher.priv, { name: 'kernel', cid: second, version: 2, expiresAt: LATER }),
      NOW,
    )
    expect(update.ok, 'the refusal caught an ordinary update by its own publisher').toBe(true)

    const resolved = resolver.resolve('kernel', NOW)
    expect(resolved.ok).toBe(true)
    if (!resolved.ok) return
    expect(resolved.cid.toString()).toBe(second.toString())
  })

  it('treats a delegate of the holding authority as that authority, not as a stranger', async () => {
    const first = await cidFor('by-root')
    const second = await cidFor('by-delegate')
    const delegate = keypair(14)
    const resolver = new SignedNameResolver([publisher.pub, other.pub])

    resolver.accept(
      signName(publisher.priv, { name: 'kernel', cid: first, version: 1, expiresAt: LATER }),
      NOW,
    )

    const delegation: NameDelegation = signNameDelegation(publisher.priv, {
      delegate: delegate.pub,
      expiresAt: LATER,
    })
    const viaDelegate = resolver.accept(
      signName(delegate.priv, {
        name: 'kernel',
        cid: second,
        version: 2,
        expiresAt: LATER,
        delegation,
      }),
      NOW,
    )
    expect(
      viaDelegate.ok,
      'the check compared signers rather than root authorities, so an anchor could not delegate',
    ).toBe(true)
  })
})
