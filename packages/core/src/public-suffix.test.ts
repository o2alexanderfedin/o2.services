import { describe, expect, it } from 'vitest'
import type { Delegation } from './capability.ts'
import {
  parsePublicSuffixList,
  publicSuffixGrantRefusal,
  publicSuffixOf,
  publicSuffixPatternRefusal,
  ReachSuffixConfigError,
  refusePublicSuffixGrants,
} from './public-suffix.ts'
import type { PublicSuffixRules } from './public-suffix.ts'

/**
 * 47-GAPS B2 - the operator's optional public-suffix check (owner ruling 2026-11-23, "only if
 * optional"). A small fixture list in the Public Suffix List's text format, written here and
 * never fetched: this repository bundles no list, and these cases need only the rule kinds.
 */
const FIXTURE_SUFFIX_LIST = [
  '// ===BEGIN ICANN DOMAINS===',
  'uk',
  'co.uk',
  'com',
  'cn',
  '公司.cn',
  '',
  '// a wildcard rule and its exception',
  '*.ck',
  '!www.ck',
  '// ===END ICANN DOMAINS===',
  '// ===BEGIN PRIVATE DOMAINS===',
  'github.io   trailing text after whitespace is not read',
  'user.hosting.example',
  '// ===END PRIVATE DOMAINS===',
].join('\n')

function rules(): PublicSuffixRules {
  const parsed = parsePublicSuffixList(FIXTURE_SUFFIX_LIST)
  if (!parsed.ok) throw new Error(`fixture did not parse: ${parsed.reason}`)
  return parsed.rules
}

/** A shape-only link: the check reads `hosts`, never a signature. */
function link(hosts: readonly string[]): Delegation {
  return {
    issuer: 'ab'.repeat(32),
    audience: 'cd'.repeat(32),
    ownerId: 'ab'.repeat(32),
    abilities: ['reach'],
    expiresAt: 1,
    hosts,
    signature: '00',
  } as unknown as Delegation
}

describe('[47-GAPS B2] the public-suffix list parser reads normal, wildcard and exception rules from both sections', () => {
  it('reads every rule kind, both sections, U-labels as A-labels, and only up to the first whitespace', () => {
    const parsed = rules()
    expect([...parsed.normal].sort()).toEqual(['cn', 'co.uk', 'com', 'github.io', 'uk', 'user.hosting.example', 'xn--55qx5d.cn'])
    expect([...parsed.wildcard]).toEqual(['ck'])
    expect([...parsed.exception]).toEqual(['www.ck'])
  })

  it('finds each public suffix by the prevailing rule: exception, longest match, then the implicit *', () => {
    const r = rules()
    expect(publicSuffixOf(r, 'example.co.uk')).toBe('co.uk')
    expect(publicSuffixOf(r, 'a.b.example.co.uk')).toBe('co.uk')
    expect(publicSuffixOf(r, 'shop.foo.ck')).toBe('foo.ck')
    expect(publicSuffixOf(r, 'www.ck')).toBe('ck')
    expect(publicSuffixOf(r, 'example.zz')).toBe('zz')
    expect(publicSuffixOf(r, 'intranet')).toBe('intranet')
  })

  it('refuses a malformed list by line, and a list with no rule, never reading either as off', () => {
    expect(parsePublicSuffixList('com\nfoo.*.example\n')).toEqual({
      ok: false,
      line: 2,
      reason: '"foo.*.example": a wildcard is allowed only as one whole leftmost label',
    })
    expect(parsePublicSuffixList('<!DOCTYPE html>\n')).toMatchObject({ ok: false, line: 1 })
    expect(parsePublicSuffixList('com\n!ck\n')).toMatchObject({ ok: false, line: 2 })
    expect(parsePublicSuffixList('')).toEqual({ ok: false, line: 0, reason: 'holds no rule, so it would check nothing' })
    expect(parsePublicSuffixList('// only comments\n\n// here\n')).toMatchObject({ ok: false, line: 0 })
  })
})

describe('[47-GAPS B2] with a list, a grant wider than one registrable domain is refused by name', () => {
  it('refuses a public suffix and a wildcard over one, and accepts a registrable domain and a wildcard under it', () => {
    const r = rules()
    expect(publicSuffixPatternRefusal(r, 'co.uk')).toBe("is a public suffix in the operator's list")
    expect(publicSuffixPatternRefusal(r, 'github.io')).toBe("is a public suffix in the operator's list")
    expect(publicSuffixPatternRefusal(r, '*.co.uk')).toBe('spans every registrable domain under the public suffix "co.uk"')
    expect(publicSuffixPatternRefusal(r, 'example.co.uk')).toBeNull()
    expect(publicSuffixPatternRefusal(r, '*.example.co.uk')).toBeNull()
    expect(publicSuffixPatternRefusal(r, 'api.github.com')).toBeNull()
  })

  it('reads wildcard and exception rules: *.ck makes foo.ck a suffix, !www.ck makes www.ck registrable', () => {
    const r = rules()
    expect(publicSuffixPatternRefusal(r, 'foo.ck')).toBe("is a public suffix in the operator's list")
    expect(publicSuffixPatternRefusal(r, '*.foo.ck')).toBe('spans every registrable domain under the public suffix "foo.ck"')
    expect(publicSuffixPatternRefusal(r, 'shop.foo.ck')).toBeNull()
    expect(publicSuffixPatternRefusal(r, 'www.ck')).toBeNull()
    expect(publicSuffixPatternRefusal(r, '*.www.ck')).toBeNull()
  })

  it('refuses a wildcard with a listed suffix under it, a U-label rule by its A-label, and a single label', () => {
    const r = rules()
    expect(publicSuffixPatternRefusal(r, '*.hosting.example')).toBe(
      'spans more than one registrable domain: the operator\'s list makes "user.hosting.example" a public suffix under it',
    )
    expect(publicSuffixPatternRefusal(r, 'hosting.example')).toBeNull()
    expect(publicSuffixPatternRefusal(r, 'xn--55qx5d.cn')).toBe("is a public suffix in the operator's list")
    expect(publicSuffixPatternRefusal(r, 'shop.xn--55qx5d.cn')).toBeNull()
    expect(publicSuffixPatternRefusal(r, 'intranet')).toBe("is a public suffix in the operator's list")
  })

  it("checks each chain's granted set, the intersection over its links, and names the chain", () => {
    const r = rules()
    // Link 0 is wide, link 1 narrows it to one registrable domain: the grant is that domain.
    expect(publicSuffixGrantRefusal(r, [[link(['*.co.uk']), link(['example.co.uk'])]])).toBeNull()
    expect(publicSuffixGrantRefusal(r, [[link(['example.co.uk'])], [link(['*.co.uk'])]])).toEqual({
      chain: 1,
      pattern: '*.co.uk',
      reason: 'spans every registrable domain under the public suffix "co.uk"',
    })
    expect(() => refusePublicSuffixGrants(FIXTURE_SUFFIX_LIST, [[link(['github.io'])]])).toThrow(
      new ReachSuffixConfigError('reachGrants.chains[0] grants "github.io", which is a public suffix in the operator\'s list'),
    )
    expect(() => refusePublicSuffixGrants('', [[link(['example.co.uk'])]])).toThrow(
      'reachGrants.publicSuffixList holds no rule, so it would check nothing',
    )
    expect(() => refusePublicSuffixGrants(FIXTURE_SUFFIX_LIST, [[link(['example.co.uk', '*.example.com'])]])).not.toThrow()
  })
})
