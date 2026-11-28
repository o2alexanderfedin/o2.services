import { ed25519 } from '@noble/curves/ed25519.js'
import { describe, expect, it } from 'vitest'
import {
  DelegationScopeError,
  DelegationSignerMismatchError,
  MAX_CHAIN_DEPTH,
  delegate,
  delegateWith,
  toHex,
  verifyChain,
} from './capability.ts'
import type { DelegationSigner } from './capability.ts'
import type { Delegation } from './capability.ts'
import { encodeCanonical } from './canonical/encode.ts'
import type { CanonicalValue } from './canonical/encode.ts'
import { CID } from 'multiformats/cid'
import { base58btc } from 'multiformats/bases/base58'
import { verifyReachGrant } from './executor/reach-grant.ts'
import { signName, signNameDelegation } from './naming.ts'

/**
 * AUTH-03 — a task without a valid chain is refused, and the refusal names the link.
 *
 * Deterministic keys: seeded rather than random, so a failure is reproducible and a
 * reader can tell which principal is which from the test alone.
 */
function keypair(seed: number): { priv: Uint8Array; pub: string } {
  const priv = new Uint8Array(32).fill(seed)
  return { priv, pub: toHex(ed25519.getPublicKey(priv)) }
}

const alice = keypair(1) // the data owner
const coord = keypair(2) // a coordinator she delegates to
const worker = keypair(3) // the node that will run the task
const mallory = keypair(9) // uninvited

const NOW = 1_800_000_000_000
const LATER = NOW + 60_000

const base = { ownerId: 'alice', expiresAt: LATER }

/** owner → worker, directly. */
function directChain(): Delegation[] {
  return [delegate(alice.priv, { ...base, audience: worker.pub, abilities: ['execute'] })]
}

/** owner → coordinator → worker. */
function delegatedChain(): Delegation[] {
  const first = delegate(alice.priv, {
    ...base,
    audience: coord.pub,
    abilities: ['execute', 'delegate'],
  })
  const second = delegate(coord.priv, { ...base, audience: worker.pub, abilities: ['execute'] })
  return [first, second]
}

const opts = {
  ownerKey: alice.pub,
  ownerId: 'alice',
  audience: worker.pub,
  ability: 'execute' as const,
  now: NOW,
}

describe('AUTH-03 — a valid chain is accepted', () => {
  it('accepts a direct delegation from the owner', () => {
    const result = verifyChain(directChain(), opts)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.audience).toBe(worker.pub)
    expect(result.expiresAt).toBe(LATER)
  })

  it('accepts a re-delegation through a coordinator', () => {
    expect(verifyChain(delegatedChain(), opts).ok).toBe(true)
  })

  it('expires at the earliest link, not the last', () => {
    // A long-lived tail must not extend a short-lived root.
    const first = delegate(alice.priv, {
      ownerId: 'alice',
      audience: coord.pub,
      abilities: ['execute', 'delegate'],
      expiresAt: NOW + 10_000,
    })
    const second = delegate(coord.priv, {
      ownerId: 'alice',
      audience: worker.pub,
      abilities: ['execute'],
      expiresAt: NOW + 999_999,
    })
    const result = verifyChain([first, second], opts)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.expiresAt).toBe(NOW + 10_000)
  })
})

describe('AUTH-03 — refusals name the link that broke', () => {
  it('refuses an empty chain', () => {
    const result = verifyChain([], opts)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.failure.kind).toBe('empty-chain')
  })

  it('refuses a chain not rooted at the owner', () => {
    const forged = [delegate(mallory.priv, { ...base, audience: worker.pub, abilities: ['execute'] })]
    const result = verifyChain(forged, opts)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.failure.kind).toBe('wrong-root')
    expect(result.reason).toContain(alice.pub)
  })

  it('refuses a chain whose links do not join up, naming the index', () => {
    // Alice delegates to the coordinator; Mallory then issues the next link.
    const first = delegate(alice.priv, {
      ...base,
      audience: coord.pub,
      abilities: ['execute', 'delegate'],
    })
    const spliced = delegate(mallory.priv, { ...base, audience: worker.pub, abilities: ['execute'] })
    const result = verifyChain([first, spliced], opts)

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.failure.kind).toBe('broken-link')
    if (result.failure.kind !== 'broken-link') return
    expect(result.failure.index).toBe(1)
    expect(result.reason).toContain('link 1')
  })

  it('refuses a tampered signature', () => {
    const chain = directChain()
    // Same claims, different audience — the signature no longer covers them.
    const tampered: Delegation[] = [{ ...chain[0]!, audience: mallory.pub }]
    const result = verifyChain(tampered, { ...opts, audience: mallory.pub })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.failure.kind).toBe('bad-signature')
  })

  it('refuses an expired link and reports both times', () => {
    const stale = [
      delegate(alice.priv, {
        ownerId: 'alice',
        audience: worker.pub,
        abilities: ['execute'],
        expiresAt: NOW - 1,
      }),
    ]
    const result = verifyChain(stale, opts)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.failure.kind).toBe('expired')
    expect(result.reason).toContain(String(NOW))
  })

  it('refuses a chain scoped to a different owner', () => {
    const other = [
      delegate(alice.priv, { ownerId: 'carol', audience: worker.pub, abilities: ['execute'], expiresAt: LATER }),
    ]
    const result = verifyChain(other, opts)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.failure.kind).toBe('owner-mismatch')
  })

  it('refuses when the requested ability was never granted', () => {
    const readOnly = [delegate(alice.priv, { ...base, audience: worker.pub, abilities: ['read'] })]
    const result = verifyChain(readOnly, opts)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.failure.kind).toBe('missing-ability')
    expect(result.reason).toContain('execute')
  })

  it('refuses re-delegation by a holder never granted "delegate"', () => {
    // The coordinator may execute but was not permitted to pass that on. Without
    // this check, any recipient could widen a capability to anyone.
    const first = delegate(alice.priv, { ...base, audience: coord.pub, abilities: ['execute'] })
    const second = delegate(coord.priv, { ...base, audience: worker.pub, abilities: ['execute'] })
    const result = verifyChain([first, second], opts)

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.failure.kind).toBe('not-delegable')
    if (result.failure.kind !== 'not-delegable') return
    expect(result.failure.index).toBe(1)
  })

  it('makes a child\'s extra ability inert rather than refusing the chain that carries it', () => {
    // RFC-0003 §5 requires that a child never widen its parent — `effective authority =
    // intersection(authority of every certificate in the chain)`. `verifyChain` writes no
    // set-subset test, and `RFC-0003-REVIEW-codebase-2026-08-06.md`'s **G5** concluded from
    // that absence that the attenuation is unenforced. It is not, and this case is the
    // difference: the check is missing and the PROPERTY HOLDS, because the ability under
    // test is required of EVERY link rather than of the leaf.
    //
    // Alice grants the coordinator `execute` + `delegate` only. The coordinator then issues
    // itself a strictly wider grant, adding `read` — a link Alice never authorised and which
    // no test in this file refuses.
    //
    // WATCHED RED 2026-08-13, and the plant names the mechanism rather than merely breaking
    // something: narrowing the ability test to the leaf — `i === chain.length - 1 &&
    // !link.abilities.includes(options.ability)` — gave PLANTED_EXIT=1 with *"AssertionError:
    // expected true to be false"* on this case ALONE, 1 failed / 16 passed. Under the leaf-only
    // rule the smuggled `read` is granted, which is the escalation. Restored by the surgical
    // inverse and `cmp`-verified byte-identical against a pre-plant snapshot, sha256 fc322f5b.
    // That the other sixteen stayed green is the other half of the reading: no existing case
    // covers this, which is why G5 could be written and believed.
    const parent = delegate(alice.priv, { ...base, audience: coord.pub, abilities: ['execute', 'delegate'] })
    const widened = delegate(coord.priv, {
      ...base,
      audience: worker.pub,
      abilities: ['execute', 'delegate', 'read'],
    })

    // The widened chain VERIFIES for the ability the parent actually held...
    expect(verifyChain([parent, widened], opts).ok).toBe(true)

    // ...and the smuggled one is unreachable, refused at the PARENT's index rather than the
    // child's, which is what makes this attenuation and not a coincidence.
    const reading = verifyChain([parent, widened], { ...opts, ability: 'read' })
    expect(reading.ok).toBe(false)
    if (reading.ok) return
    expect(reading.failure.kind).toBe('missing-ability')
    if (reading.failure.kind !== 'missing-ability') return
    expect(reading.failure.index).toBe(0)
  })

  it('refuses a chain that ends at a different node', () => {
    // A capability captured in transit must not work anywhere else.
    const result = verifyChain(directChain(), { ...opts, audience: mallory.pub })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.failure.kind).toBe('wrong-audience')
  })

  it('gives a distinct reason for every failure kind', () => {
    // A refusal that reads the same for every cause is no better than "denied".
    const cases = [
      verifyChain([], opts),
      verifyChain([delegate(mallory.priv, { ...base, audience: worker.pub, abilities: ['execute'] })], opts),
      verifyChain([delegate(alice.priv, { ...base, audience: worker.pub, abilities: ['read'] })], opts),
      verifyChain(directChain(), { ...opts, audience: mallory.pub }),
      verifyChain(directChain(), { ...opts, now: LATER + 1 }),
      verifyChain(chainOfDepth(MAX_CHAIN_DEPTH + 1), opts),
    ]
    const reasons = cases.map((c) => (c.ok ? 'ok' : c.reason))
    expect(new Set(reasons).size).toBe(reasons.length)
  })
})

/**
 * The chain's length comes off the wire, so it is an input and needs a bound.
 *
 * Raised by the RFC-0003 review (Praxis point 7, which names "maximum chain depth" among
 * the minimum a cryptographic profile must state) and by an independent read of
 * `verifyChain`, which had **no** depth bound at all.
 *
 * ## The bound is sited, not picked
 *
 * The deepest chain anywhere in this repository is **two** links — `delegatedChain()`,
 * owner → coordinator → worker. Production builds **one**: `bin/bench.ts` delegates owner →
 * node. `MAX_CHAIN_DEPTH` is 8, so the bound is 4× the deepest chain the tree has ever
 * constructed and 8× the one it ships. If a legitimate topology ever needs more, the
 * constant moves and this comment gets a new number — that is the intended maintenance,
 * and it is cheaper than discovering the bound by having an attacker find it.
 */
function chainOfDepth(depth: number): Delegation[] {
  // Each link delegates to the next principal, so the chain is genuinely well-formed:
  // the refusal under test must be the depth, not a broken link the checker meets first.
  const principals = Array.from({ length: depth }, (_, i) => keypair(20 + i))
  const links: Delegation[] = []
  let issuer = alice.priv
  for (let i = 0; i < depth; i++) {
    const last = i === depth - 1
    links.push(
      delegate(issuer, {
        ...base,
        audience: last ? worker.pub : (principals[i] as { pub: string }).pub,
        abilities: last ? ['execute'] : ['execute', 'delegate'],
      }),
    )
    issuer = (principals[i] as { priv: Uint8Array }).priv
  }
  return links
}

describe('chain depth is bounded (X509-05 — max chain depth, delivered here, not re-implemented)', () => {
  it('accepts a chain exactly at the bound', () => {
    // The other half of the bound, and the half that makes it a bound rather than a ban.
    // Without this, narrowing MAX_CHAIN_DEPTH to 1 would leave the suite green.
    const result = verifyChain(chainOfDepth(MAX_CHAIN_DEPTH), opts)
    expect(result.ok, result.ok ? '' : result.reason).toBe(true)
  })

  it('refuses a chain one link past the bound, naming the depth and the limit', () => {
    const result = verifyChain(chainOfDepth(MAX_CHAIN_DEPTH + 1), opts)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.failure.kind).toBe('too-deep')
    expect(result.reason).toContain(String(MAX_CHAIN_DEPTH))
  })

  it('refuses a long chain instead of throwing on it', () => {
    // The defect this closes was not the unbounded loop — it was `Math.min(...chain.map())`
    // on the SUCCESS path. Spreading a wire-length array into a call blows the argument
    // stack: measured on this host, 100 000 elements is fine and 200 000 raises
    // `RangeError: Maximum call stack size exceeded`. A throw out of a security check is a
    // worse outcome than a refusal, because the caller's catch decides the verdict.
    //
    // Reaching it required a *fully valid* chain, so it was privilege abuse rather than a
    // remote crash — the loop fails fast at the first link whose issuer does not match.
    // That makes it narrow, not absent, and 250 000 forged links are cheap to send.
    // Signed ONCE and repeated. Building 250 000 real signatures took 99 s when this case
    // was first written, which is a spec that would pay that on every suite run — and this
    // file has a slow-specs guard watching for exactly that.
    const one = directChain()[0] as Delegation
    const forged: Delegation[] = new Array(250_000).fill(one)
    const result = verifyChain(forged, opts)
    expect(result.ok).toBe(false)
    if (result.ok) return
    // `too-deep` and NOT `broken-link`: the depth check must come before the loop. Measured
    // before the fix, this chain refused `broken-link` at link 1 — a correct refusal that
    // reached the right answer for a reason that does not generalise, since a chain forged
    // to be internally consistent walks the whole way.
    expect(result.failure.kind).toBe('too-deep')
  })
})

describe('delegateWith — signing through a port, for a key the caller cannot read', () => {
  /**
   * A signer that never yields bytes, which is the whole situation this arm exists for.
   *
   * Backed by a seed here because a test needs a key it can also verify against; what it
   * models is a non-extractable `CryptoKey`, where `sign` is the only operation available
   * and it is asynchronous. `seedUserSigner` is not imported: this file is `capability.ts`'s
   * test and importing `enrollment.ts` here would assert the very coupling `DelegationSigner`
   * exists to avoid.
   */
  function signerOver(seed: Uint8Array): DelegationSigner {
    return {
      userKey: toHex(ed25519.getPublicKey(seed)),
      // `async` and not merely Promise-returning, so the await in `delegateWith` is a real
      // suspension rather than a resolved value the microtask queue flattens away.
      async sign(message: Uint8Array): Promise<Uint8Array> {
        await Promise.resolve()
        return ed25519.sign(message, seed)
      },
    }
  }

  const OWNER = new Uint8Array(32).fill(7)
  const AUDIENCE = toHex(ed25519.getPublicKey(new Uint8Array(32).fill(9)))

  const fields = {
    ownerId: toHex(ed25519.getPublicKey(OWNER)),
    audience: AUDIENCE,
    abilities: ['execute'] as const,
    expiresAt: 4_000_000_000_000,
  }

  it('produces a delegation byte-identical to the seed arm, so the two cannot drift', async () => {
    const throughPort = await delegateWith(signerOver(OWNER), fields)
    const throughSeed = delegate(OWNER, fields)
    // Not merely "both verify" — IDENTICAL. Ed25519 is deterministic, both sign the same
    // canonical payload, so any difference is a difference in what was signed, and a chain
    // minted by one arm has to be indistinguishable from one minted by the other.
    expect(throughPort).toEqual(throughSeed)
  })

  it('is accepted by verifyChain as a real chain and not merely as a well-formed record', async () => {
    const one = await delegateWith(signerOver(OWNER), fields)
    const result = verifyChain([one], {
      ownerKey: fields.ownerId,
      ownerId: fields.ownerId,
      audience: AUDIENCE,
      ability: 'execute',
      now: 1_000,
    })
    expect(result.ok).toBe(true)
  })

  it('refuses a signer whose public half does not match what it can sign for', async () => {
    // The CryptoKeyPair mix-up, in the only form a port leaves available: a signer naming
    // one key and signing with another. Derivation could never be asked to do this, which
    // is exactly why the check has to exist once the caller supplies the public half.
    const mispaired: DelegationSigner = {
      userKey: toHex(ed25519.getPublicKey(new Uint8Array(32).fill(3))),
      async sign(message: Uint8Array): Promise<Uint8Array> {
        return ed25519.sign(message, OWNER)
      },
    }
    await expect(delegateWith(mispaired, fields)).rejects.toThrow(DelegationSignerMismatchError)
  })

  it('reports a signer returning nonsense as the same finding rather than as a crypto throw', async () => {
    // `ed25519.verify` on a malformed signature throws rather than returning false. A caller
    // of `delegateWith` must not have to distinguish that from a mispairing: both mean this
    // signer does not hold what it says it holds.
    const broken: DelegationSigner = {
      userKey: toHex(ed25519.getPublicKey(OWNER)),
      async sign(): Promise<Uint8Array> {
        return new Uint8Array(7)
      },
    }
    await expect(delegateWith(broken, fields)).rejects.toThrow(DelegationSignerMismatchError)
  })
})

/**
 * CAP-02 — the operator's reach grant is an ordinary delegation: the ability `'reach'` and two
 * optional signed fields, `hosts` and `subject`. These cases pin the format only. The chain
 * policy over it (every link carries hosts, the intersection over links, link 0 names a subject)
 * belongs to a separate verifier, so a link without either field is still a link here.
 */
describe('CAP-02 - an operator grants reach through an ordinary delegation', () => {
  const operator = keypair(41)
  const fleet = keypair(42)
  const node = keypair(43)
  const MODULE = 'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy'
  const reachOptions = {
    ownerKey: operator.pub,
    ownerId: operator.pub,
    audience: node.pub,
    ability: 'reach' as const,
    now: NOW,
  }
  const reachBase = { ownerId: operator.pub, expiresAt: LATER }

  function reachLink(extra: Partial<Pick<Delegation, 'hosts' | 'subject'>> = {}): Delegation {
    return delegate(operator.priv, {
      ...reachBase,
      audience: node.pub,
      abilities: ['reach'],
      hosts: ['api.example.com', '*.cdn.example.com'],
      subject: { moduleCid: MODULE },
      ...extra,
    })
  }

  function failureOf(chain: readonly Delegation[]): string {
    const result = verifyChain(chain, reachOptions)
    return result.ok ? 'ok' : result.failure.kind
  }

  it('signs a delegation with no hosts and no subject to the exact bytes signed before the fields existed', () => {
    // Comparing two calls to today's `delegate` would prove only that it agrees with itself, so
    // the signature below is a LITERAL, captured on 2026-11-20 by running `delegate` from
    // `capability.ts` as it stood at commit 120550c1 — before `hosts`, `subject` and `'reach'`
    // existed in it (`grep -c "hosts\|subject\|'reach'"` on that file is 0) — against the
    // fixture built here. Route taken, naming.test.ts's 707ec0e route: `git show
    // 120550c1:packages/core/src/capability.ts` written to a temporary file inside
    // `packages/core/src/`, `delegate` imported from it by a temporary script run once under
    // Node's `--experimental-strip-types`, the signature printed and pasted below, then both
    // files deleted and `git status --porcelain packages/core/src/` confirmed empty.
    // `git diff --stat 120550c1 HEAD -- packages/core/src/capability.ts packages/core/src/canonical`
    // was empty that day, before 47-07 touched `capability.ts`, so the old `delegate` ran
    // against today's `encodeCanonical` and ed25519.
    const issuer = new Uint8Array(32).fill(0x2b)
    const audience = toHex(ed25519.getPublicKey(new Uint8Array(32).fill(0x2c)))
    const link = delegate(issuer, {
      audience,
      ownerId: 'pre-reach-fixture',
      abilities: ['execute', 'delegate'],
      expiresAt: 2_000_000_000_000,
    })

    expect(link.issuer).toBe('4508a07aa941707f3eb2db94c8897a80b2c1197476b6de213ac273df7d86c4ff')
    expect(link.signature).toBe(
      '797f443c5c7c00b19b298d65416228ea227d2f8154961dd66c4a895eaa4194b6f4043df131110ab1fa5bad1cbaf0d48db96021a985850ad54461054678054301',
    )
    expect(Object.hasOwn(link, 'hosts')).toBe(false)
    expect(Object.hasOwn(link, 'subject')).toBe(false)
  })

  it('verifies a reach link with hosts and a subject through the ordinary chain verifier', () => {
    const link = reachLink()
    expect(failureOf([link])).toBe('ok')
    // The canonical list is what is stored on the link, not the caller's order.
    expect(link.hosts).toEqual(['*.cdn.example.com', 'api.example.com'])
    expect(link.subject).toEqual({ moduleCid: MODULE })
  })

  it('stores the canonical host list, de-duplicated and sorted, and the same set in another order verifies its signature and is then refused as not canonical', () => {
    const link = reachLink({ hosts: ['b.example.com', 'a.example.com', 'b.example.com'] })
    expect(link.hosts).toEqual(['a.example.com', 'b.example.com'])
    // The control a "hash the list as given" payload would fail: the same set, reordered and
    // duplicated in memory, is the same signed bytes, so the signature verifies and the link is
    // refused AFTER it, as `bad-reach-scope` (47-GAPS A9). If `payloadOf` hashed the list as
    // given, this would read `bad-signature`, so the refusal's NAME is what this line checks.
    expect(failureOf([{ ...link, hosts: ['b.example.com', 'a.example.com', 'a.example.com'] }])).toBe('bad-reach-scope')
  })

  it('[47-GAPS A9] refuses a malformed hosts, subject or abilities by name, and never throws', () => {
    // Signed by hand, outside `delegate`, which refuses every scope below: the point is a link
    // whose signature really verifies, so only verifyChain's own scope rule can refuse it. The
    // value is `payloadOf`'s, field for field, and `subject` is written key by key as
    // `subjectValue` writes it, so an unknown key is unsigned there as it is here.
    const handSigned = (abilities: readonly string[], scope: { readonly hosts?: readonly string[]; readonly subject?: { readonly [k: string]: string } }): Delegation => {
      const unsigned = { issuer: operator.pub, audience: node.pub, ownerId: operator.pub, abilities, expiresAt: LATER, ...scope }
      const value: CanonicalValue = {
        issuer: operator.pub,
        audience: node.pub,
        ownerId: operator.pub,
        abilities: [...abilities].sort(),
        expiresAt: LATER,
        ...(scope.hosts === undefined ? {} : { hosts: [...new Set(scope.hosts)].sort() }),
        ...(scope.subject === undefined
          ? {}
          : {
              subject: {
                ...('moduleCid' in scope.subject ? { moduleCid: scope.subject['moduleCid'] as string } : {}),
                ...('publisher' in scope.subject ? { publisher: scope.subject['publisher'] as string } : {}),
              },
            }),
      }
      const encoded = encodeCanonical(value)
      if (!encoded.ok) throw new Error('fixture not encodable')
      return { ...unsigned, signature: toHex(ed25519.sign(encoded.bytes, operator.priv)) } as Delegation
    }
    const verdictOf = (link: unknown): string => {
      const result = verifyChain([link as Delegation], reachOptions)
      if (result.ok) return 'ok'
      const failure = result.failure
      if (failure.kind === 'malformed-link') return `malformed-link ${failure.field}`
      if (failure.kind === 'bad-reach-scope') return `bad-reach-scope ${failure.field} ${failure.problem}`
      return failure.kind
    }
    const good = reachLink()
    // The control: hand signing reproduces `payloadOf`, so a canonical scope signed this way verifies.
    expect(verdictOf(handSigned(['reach'], { hosts: ['api.example.com'], subject: { moduleCid: MODULE } }))).toBe('ok')

    const rows: readonly (readonly [string, unknown, string])[] = [
      // 47-GAPS A19: the link itself is not a record. Each threw a TypeError reading `issuer`.
      ['link null', null, 'malformed-link link'],
      ['link a string', 'link', 'malformed-link link'],
      // Cast from JSON. The first four threw a TypeError out of verifyChain before the fix.
      ['subject null', { ...good, subject: null }, 'malformed-link subject'],
      ['subject a string', { ...good, subject: MODULE }, 'malformed-link subject'],
      ['hosts a number', { ...good, hosts: 7 }, 'malformed-link hosts'],
      ['abilities a number', { ...good, abilities: 7 }, 'malformed-link abilities'],
      ['subject a list', { ...good, subject: [MODULE] }, 'malformed-link subject'],
      ['subject value a number', { ...good, subject: { moduleCid: 7 } }, 'malformed-link subject'],
      ['hosts holding a number', { ...good, hosts: [7] }, 'malformed-link hosts'],
      ['hosts a string', { ...good, hosts: 'api.example.com' }, 'malformed-link hosts'],
      ['abilities a string', { ...good, abilities: 'reach' }, 'malformed-link abilities'],
      // Signed, and no constructor would have signed them.
      ['hosts a wildcard over one label', handSigned(['reach'], { hosts: ['*.com'] }), 'bad-reach-scope hosts not-canonical'],
      ['hosts empty', handSigned(['reach'], { hosts: [] }), 'bad-reach-scope hosts not-canonical'],
      ['hosts an invalid A-label', handSigned(['reach'], { hosts: ['xn--a.example'] }), 'bad-reach-scope hosts not-canonical'],
      // Checked before the ability, so a scope on a link without reach is named as that, not as missing-ability.
      ['hosts on an execute link', handSigned(['execute'], { hosts: ['api.example.com'] }), 'bad-reach-scope hosts without-reach'],
      ['subject on an execute link', handSigned(['execute'], { subject: { moduleCid: MODULE } }), 'bad-reach-scope subject without-reach'],
      ['subject with neither key', handSigned(['reach'], { subject: {} }), 'bad-reach-scope subject not-canonical'],
      ['subject with an empty value', handSigned(['reach'], { subject: { publisher: '' } }), 'bad-reach-scope subject not-canonical'],
      ['subject with both keys', handSigned(['reach'], { subject: { moduleCid: MODULE, publisher: operator.pub } }), 'bad-reach-scope subject not-canonical'],
      ['subject with an unknown key', handSigned(['reach'], { subject: { module: MODULE } }), 'bad-reach-scope subject not-canonical'],
    ]
    const wrong = rows.flatMap(([name, link, expected]) => {
      let got: string
      try {
        got = verdictOf(link)
      } catch (error) {
        got = `threw ${String(error)}`
      }
      return got === expected ? [] : [`${name}: got ${got}, expected ${expected}`]
    })
    expect(wrong).toEqual([])

    // 47-GAPS A19: a chain that is not a list. `null` threw reading `length`. `{}` read its
    // length as `undefined`, skipped the loop with no link checked, and then either failed the
    // audience check or, when the owner key IS the audience, threw from `chain.reduce`.
    const selfAudience = { ...reachOptions, ownerKey: node.pub }
    const notAList = [null, {}, 'chain', 7].flatMap((chain) => [reachOptions, selfAudience].flatMap((options) => {
      let got: string
      try {
        const result = verifyChain(chain as never, options)
        got = result.ok ? 'ok' : result.failure.kind
      } catch (error) {
        got = `threw ${String(error)}`
      }
      return got === 'empty-chain' ? [] : [`${JSON.stringify(chain)} (owner ${options.ownerKey === node.pub ? 'is' : 'is not'} the audience): got ${got}`]
    }))
    expect(notAList).toEqual([])
  })

  it('refuses a link whose hosts or subject were altered, added or stripped after signing, as bad-signature', () => {
    const link = reachLink()
    const { hosts: _hosts, ...withoutHosts } = link
    const { subject: _subject, ...withoutSubject } = link
    const bare = delegate(operator.priv, { ...reachBase, audience: node.pub, abilities: ['reach'] })
    expect(failureOf([bare])).toBe('ok')

    const tampered: readonly [string, Delegation][] = [
      ['host altered', { ...link, hosts: ['*.cdn.example.com', 'evil.example.com'] }],
      ['host added', { ...link, hosts: ['*.cdn.example.com', 'api.example.com', 'evil.example.com'] }],
      ['host removed', { ...link, hosts: ['api.example.com'] }],
      ['hosts stripped', withoutHosts],
      ['hosts added to a link signed without them', { ...bare, hosts: ['api.example.com'] }],
      ['subject altered', { ...link, subject: { moduleCid: `${MODULE}x` } }],
      ['subject switched to a publisher', { ...link, subject: { publisher: operator.pub } }],
      ['publisher added beside the moduleCid', { ...link, subject: { moduleCid: MODULE, publisher: operator.pub } as never }],
      ['subject stripped', withoutSubject],
      ['subject added to a link signed without one', { ...bare, subject: { moduleCid: MODULE } }],
    ]
    for (const [name, chainLink] of tampered) {
      expect(`${name}: ${failureOf([chainLink])}`).toBe(`${name}: bad-signature`)
    }
  })

  it('refuses to sign a malformed scope, or a scope on a link without reach, naming DelegationScopeError', () => {
    const cases: readonly [string, () => unknown, string][] = [
      ['upper-case host', () => reachLink({ hosts: ['API.example.com'] }), 'hosts'],
      ['empty host list', () => reachLink({ hosts: [] }), 'hosts'],
      ['wildcard over one label', () => reachLink({ hosts: ['*.com'] }), 'hosts'],
      ['host with a port', () => reachLink({ hosts: ['api.example.com:443'] }), 'hosts'],
      ['subject with both keys', () => reachLink({ subject: { moduleCid: MODULE, publisher: operator.pub } as never }), 'bad-subject'],
      ['subject with neither key', () => reachLink({ subject: {} as never }), 'bad-subject'],
      ['subject with an empty value', () => reachLink({ subject: { publisher: '' } }), 'bad-subject'],
      [
        'hosts without reach',
        () => delegate(operator.priv, { ...reachBase, audience: node.pub, abilities: ['execute'], hosts: ['api.example.com'] }),
        'without-reach',
      ],
      [
        'subject without reach',
        () => delegate(operator.priv, { ...reachBase, audience: node.pub, abilities: ['read', 'delegate'], subject: { moduleCid: MODULE } }),
        'without-reach',
      ],
    ]
    for (const [name, sign, kind] of cases) {
      let thrown: unknown
      try {
        sign()
      } catch (error) {
        thrown = error
      }
      expect(thrown, name).toBeInstanceOf(DelegationScopeError)
      expect(`${name}: ${(thrown as DelegationScopeError).reason.kind}`).toBe(`${name}: ${kind}`)
    }
  })

  it('refuses the same malformed scope through the signer arm', async () => {
    const signer: DelegationSigner = {
      userKey: operator.pub,
      sign: async (message) => ed25519.sign(message, operator.priv),
    }
    await expect(
      delegateWith(signer, { ...reachBase, audience: node.pub, abilities: ['execute'], hosts: ['api.example.com'] }),
    ).rejects.toBeInstanceOf(DelegationScopeError)
    const minted = await delegateWith(signer, {
      ...reachBase,
      audience: node.pub,
      abilities: ['reach'],
      hosts: ['b.example.com', 'a.example.com'],
      subject: { publisher: fleet.pub },
    })
    expect(minted.hosts).toEqual(['a.example.com', 'b.example.com'])
    expect(failureOf([minted])).toBe('ok')
  })

  it('verifies a two-link reach chain re-delegated through a fleet, and refuses it as not-delegable without delegate on link 0', () => {
    const first = delegate(operator.priv, {
      ...reachBase,
      audience: fleet.pub,
      abilities: ['reach', 'delegate'],
      hosts: ['*.example.com'],
      subject: { publisher: fleet.pub },
    })
    const second = delegate(fleet.priv, {
      ...reachBase,
      audience: node.pub,
      abilities: ['reach'],
      hosts: ['api.example.com'],
    })
    expect(failureOf([first, second])).toBe('ok')

    const undelegable = delegate(operator.priv, {
      ...reachBase,
      audience: fleet.pub,
      abilities: ['reach'],
      hosts: ['*.example.com'],
      subject: { publisher: fleet.pub },
    })
    const refused = verifyChain([undelegable, second], reachOptions)
    expect(refused.ok).toBe(false)
    if (refused.ok) return
    expect(refused.failure).toEqual({ kind: 'not-delegable', index: 1 })
  })
})

/**
 * CAP-02 (47-13) - the grant decision over a verified record: `verifyReachGrant` refuses each
 * shape with its own operator reason, intersects hosts over the links, and applies the
 * publisher rule `record.delegation?.root ?? record.signer`.
 */
describe('CAP-02 - verifyReachGrant decides a grant from the operator chain and the verified record', () => {
  const operator = keypair(61)
  const fleet = keypair(62)
  const node = keypair(63)
  const publisher = keypair(64)
  const signer = keypair(65) // a delegate signing under the publisher
  const other = keypair(66)
  const CID_TEXT = 'bafyreidykglsfhoixmivffc5uwhcgshx4j465xwqntbmu43nb2dzqwfvae'
  const MODULE = CID.parse(CID_TEXT)
  const DECLARED = ['a.example.com', 'b.example.com']

  const record = signName(publisher.priv, {
    name: 'reaches',
    cid: MODULE,
    version: 1,
    expiresAt: LATER,
    wantsNetworkReach: true,
    wantedHosts: DECLARED,
  })

  /** A reach link; `hosts: undefined` or `subject: undefined` leaves that key out of the link. */
  function link(
    issuer: { priv: Uint8Array },
    audience: string,
    extra: {
      readonly hosts?: readonly string[] | undefined
      readonly subject?: Delegation['subject'] | undefined
      readonly abilities?: Delegation['abilities']
      readonly ownerId?: string
      readonly expiresAt?: number
    } = {},
  ): Delegation {
    const hosts = 'hosts' in extra ? extra.hosts : DECLARED
    const subject = 'subject' in extra ? extra.subject : { moduleCid: CID_TEXT }
    return delegate(issuer.priv, {
      ownerId: extra.ownerId ?? operator.pub,
      expiresAt: extra.expiresAt ?? LATER,
      audience,
      abilities: extra.abilities ?? ['reach'],
      ...(hosts === undefined ? {} : { hosts }),
      ...(subject === undefined ? {} : { subject }),
    })
  }

  function decide(
    chains: readonly (readonly Delegation[])[],
    overrides: Partial<Parameters<typeof verifyReachGrant>[0]> = {},
  ): ReturnType<typeof verifyReachGrant> {
    return verifyReachGrant({
      record,
      moduleCid: CID_TEXT,
      chains,
      operatorKey: operator.pub,
      nodeKey: node.pub,
      nodeId: 'n0',
      now: () => NOW,
      ...overrides,
    })
  }

  function reasonOf(chains: readonly (readonly Delegation[])[], overrides: Partial<Parameters<typeof verifyReachGrant>[0]> = {}): string {
    const verdict = decide(chains, overrides)
    if (verdict.ok) throw new Error('expected a refusal, and the grant was made')
    expect(verdict.reasons.length).toBe(Math.max(chains.length, 1))
    return verdict.reasons.join(' | ')
  }

  it('grants a direct operator -> node link that names the module, over the declared hosts', () => {
    const verdict = decide([[link(operator, node.pub)]])
    expect(verdict.ok).toBe(true)
    if (!verdict.ok) return
    expect(verdict.effective).toEqual(DECLARED)
    expect(verdict.scope.isDeclared('a.example.com')).toBe(true)
    expect(verdict.scope.isGranted('a.example.com')).toBe(true)
    expect(verdict.scope.isGranted('c.example.com')).toBe(false)
    expect(verdict.scope.nodeId).toBe('n0')
    expect(verdict.scope.expiresAt).toBe(LATER)
  })

  it('refuses each shape with its own operator reason', () => {
    const deep: Delegation[] = Array.from({ length: MAX_CHAIN_DEPTH + 1 }, () => link(operator, node.pub))
    const cases: readonly (readonly [string, readonly (readonly Delegation[])[], string, Partial<Parameters<typeof verifyReachGrant>[0]>?])[] = [
      ['no chains', [], 'no reach chain is configured on this node'],
      ['an empty chain', [[]], 'chain 0: no capability chain supplied'],
      ['a wrong root', [[link(other, node.pub)]], `is issued by ${other.pub}, but the data owner's key is ${operator.pub}`],
      ['an ownerId that is not the operator key', [[link(operator, node.pub, { ownerId: 'alice' })]], 'is scoped to owner alice'],
      ['a wrong audience', [[link(operator, other.pub)]], `chain ends at ${other.pub}, but this node is ${node.pub}`],
      ['an expired link', [[link(operator, node.pub)]], `expired at ${LATER}`, { now: () => LATER }],
      [
        'a link without reach',
        [[delegate(operator.priv, { ownerId: operator.pub, expiresAt: LATER, audience: node.pub, abilities: ['execute'] })]],
        'does not carry the "reach" ability',
      ],
      [
        'a re-delegated link whose parent lacks delegate',
        [[link(operator, fleet.pub), link(fleet, node.pub)]],
        'was re-delegated, but its issuer was never granted "delegate"',
      ],
      ['a chain past MAX_CHAIN_DEPTH', [deep], `more than the ${MAX_CHAIN_DEPTH} allowed`],
      ['a link without hosts', [[link(operator, node.pub, { hosts: undefined })]], 'chain 0: link 0 carries no hosts'],
      ['link 0 without a subject', [[link(operator, node.pub, { subject: undefined })]], 'chain 0: link 0 names no subject'],
      [
        'a subject naming another module',
        [[link(operator, node.pub, { subject: { moduleCid: 'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy' } })]],
        `names module bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy, not ${CID_TEXT}`,
      ],
      [
        'a publisher subject naming another key',
        [[link(operator, node.pub, { subject: { publisher: other.pub } })]],
        `names publisher ${other.pub}, not ${publisher.pub}`,
      ],
      [
        'an empty effective set',
        [[link(operator, node.pub, { hosts: ['c.example.com'] })]],
        'grants [c.example.com] and the module declares [a.example.com, b.example.com], so the effective set is empty',
      ],
    ]
    const seen = new Set<string>()
    for (const [label, chains, expected, overrides] of cases) {
      const reason = reasonOf(chains, overrides ?? {})
      expect(reason, label).toContain(expected)
      expect(reason, label).toMatch(/^[\x20-\x7e]*$/)
      seen.add(reason)
    }
    // Each its own reason: no two shapes collapse into one text.
    expect(seen.size).toBe(cases.length)
  })

  it('[Pitfall 2] an onward link cannot widen: operator -> fleet grants a, fleet -> node lists a and b, and only a is granted', () => {
    const first = link(operator, fleet.pub, { abilities: ['reach', 'delegate'], hosts: ['a.example.com'] })
    const second = link(fleet, node.pub, { hosts: ['a.example.com', 'b.example.com'] })
    const verdict = decide([[first, second]])
    expect(verdict.ok).toBe(true)
    if (!verdict.ok) return
    expect(verdict.effective).toEqual(['a.example.com'])
    expect(verdict.scope.isGranted('a.example.com')).toBe(true)
    expect(verdict.scope.isGranted('b.example.com')).toBe(false)
    expect(verdict.scope.isDeclared('b.example.com')).toBe(true)
  })

  // 47-GAPS B17 (2026-11-22, 47-21): the narrowing direction. Without this case a fold that
  // keeps link 0's hosts and ignores every onward link survived every behaviour spec.
  it('[47-GAPS B17] an onward link narrows: operator -> fleet grants a and b, fleet -> node lists a, and b is refused', () => {
    const first = link(operator, fleet.pub, { abilities: ['reach', 'delegate'], hosts: ['a.example.com', 'b.example.com'] })
    const second = link(fleet, node.pub, { hosts: ['a.example.com'] })
    const verdict = decide([[first, second]])
    expect(verdict.ok).toBe(true)
    if (!verdict.ok) return
    expect(verdict.effective).toEqual(['a.example.com'])
    expect(verdict.scope.isGranted('a.example.com')).toBe(true)
    expect(verdict.scope.isGranted('b.example.com')).toBe(false)
    expect(verdict.scope.isDeclared('b.example.com')).toBe(true)
  })

  it('an onward link may narrow by subject, and one naming another module refuses', () => {
    const first = link(operator, fleet.pub, { abilities: ['reach', 'delegate'], subject: { publisher: publisher.pub } })
    expect(decide([[first, link(fleet, node.pub, { subject: { moduleCid: CID_TEXT } })]]).ok).toBe(true)
    expect(decide([[first, link(fleet, node.pub, { subject: undefined })]]).ok).toBe(true)
    expect(
      reasonOf([[first, link(fleet, node.pub, { subject: { moduleCid: 'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy' } })]]),
    ).toContain('chain 0: link 1 names module')
  })

  it('a publisher subject matches a record signed directly by that key, and one signed by a delegate under it', () => {
    const subject = { publisher: publisher.pub }
    expect(decide([[link(operator, node.pub, { subject })]]).ok).toBe(true)

    const delegation = signNameDelegation(publisher.priv, { delegate: signer.pub, expiresAt: LATER })
    const delegated = signName(signer.priv, {
      name: 'reaches',
      cid: MODULE,
      version: 1,
      expiresAt: LATER,
      wantsNetworkReach: true,
      wantedHosts: DECLARED,
      delegation,
    })
    expect(delegated.signer).toBe(signer.pub)
    expect(decide([[link(operator, node.pub, { subject })]], { record: delegated }).ok).toBe(true)
    // The delegate's own key is not the publisher: the rule reads the root.
    expect(reasonOf([[link(operator, node.pub, { subject: { publisher: signer.pub } })]], { record: delegated })).toContain(
      `names publisher ${signer.pub}, not ${publisher.pub}`,
    )
  })

  it('takes the first chain that covers the module, and its own reference, never a union across chains', () => {
    const narrow = link(operator, node.pub, { hosts: ['a.example.com'] })
    const wide = link(operator, node.pub, { hosts: ['b.example.com'] })
    const verdict = decide([[link(other, node.pub)], [narrow], [wide]])
    expect(verdict.ok).toBe(true)
    if (!verdict.ok) return
    expect(verdict.scope.grantRef).toBe(`chain 1 sig ${narrow.signature.slice(0, 16)}`)
    expect(verdict.scope.isGranted('a.example.com')).toBe(true)
    expect(verdict.scope.isGranted('b.example.com')).toBe(false)
  })

  it('[probe CAP-02/concurrency] re-reads the clock at every isGranted, so a grant that expires mid-task refuses the next request', () => {
    let clock = NOW
    const verdict = decide([[link(operator, node.pub, { expiresAt: NOW + 10 })]], { now: () => clock })
    expect(verdict.ok).toBe(true)
    if (!verdict.ok) return
    clock = NOW + 9
    expect(verdict.scope.isGranted('a.example.com')).toBe(true)
    clock = NOW + 10
    expect(verdict.scope.isGranted('a.example.com')).toBe(false)
  })

  it('[probe CAP-02/encoding] compares the CID as its exact string and a host exactly, never folded', () => {
    // The same CID in another base is another string, and is refused.
    const otherBase = MODULE.toString(base58btc)
    expect(otherBase).not.toBe(CID_TEXT)
    expect(reasonOf([[link(operator, node.pub, { subject: { moduleCid: otherBase } })]])).toContain(`names module ${otherBase}`)
    // A key in upper-case hex is another string, and is refused at the root.
    expect(decide([[link(operator, node.pub)]], { operatorKey: operator.pub.toUpperCase() }).ok).toBe(false)
    const verdict = decide([[link(operator, node.pub)]])
    if (!verdict.ok) throw new Error('expected a grant')
    expect(verdict.scope.isGranted('A.example.com')).toBe(false)
    expect(verdict.scope.isGranted('a.example.com.')).toBe(false)
  })

  it('[probe CAP-02/empty] a record that declares reach with no host list has an empty effective set', () => {
    const bare = signName(publisher.priv, { name: 'bare', cid: MODULE, version: 1, expiresAt: LATER, wantsNetworkReach: true })
    expect(reasonOf([[link(operator, node.pub)]], { record: bare })).toContain('the module declares [], so the effective set is empty')
  })
})
