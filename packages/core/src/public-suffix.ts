/**
 * 47-GAPS B2 - an operator's optional public-suffix check on the hosts its reach grants name.
 *
 * ## The owner's ruling (2026-11-23), implemented exactly
 *
 * *"Only if optional."* A public-suffix check exists only as an operator option, **off by
 * default**; with it off, behaviour is unchanged. **No list is bundled: the operator supplies
 * one**, in the Public Suffix List's text format (`public_suffix_list.dat`). With no list, no
 * function here is called, and a grant of `*.co.uk` is accepted exactly as 47-02 accepts it.
 *
 * ## What it refuses
 *
 * A chain's grant is the intersection of its links' `hosts` (`reach-grant.ts`, `checkChain`), so
 * that folded set is what is checked, the same fold `chainsCouldGrantHost` uses. An onward link
 * that narrows `*.co.uk` to `example.co.uk` grants `example.co.uk`, and that is accepted. In the
 * folded set, a pattern is refused when:
 *
 * - it is an exact host that the list makes a public suffix (`co.uk`, `github.io`); or
 * - it is `*.base` and `base` is a public suffix (`*.co.uk`): it names every registrable domain
 *   under that suffix; or
 * - it is `*.base` and the list makes some name strictly under `base` a public suffix
 *   (`*.hosting.example` beside a rule `user.hosting.example`): it names hosts in more than one
 *   registrable domain. Exception rules are not read for this test, so it can only refuse more.
 *
 * ## Which rules are parsed (the PSL format, as publicsuffix.org states it)
 *
 * - One rule per line, read up to the first whitespace. Blank lines and lines starting `//` are
 *   skipped, which skips the `===BEGIN ICANN DOMAINS===` and `===BEGIN PRIVATE DOMAINS===`
 *   markers too: **both sections count** (`github.io` is in the private one).
 * - A **normal** rule `co.uk`, a **wildcard** rule `*.ck` (one whole leftmost `*` label, and no
 *   other `*`), and an **exception** rule `!www.ck`. The prevailing rule is an exception if one
 *   matches, else the matching rule with the most labels, else the **implicit `*` rule**, so a
 *   top-level label nobody listed is a public suffix. That last rule is the format's, kept: with
 *   the check on, a single-label grant (`intranet`) is refused as a public suffix, where 47-02
 *   accepts it. An operator granting such a name leaves the check off.
 * - A U-label rule (`公司.cn`) is converted label by label to its A-label (`xn--55qx5d.cn`) by
 *   `aLabelOf`, after `A`-`Z` are lower-cased. No other IDNA mapping is done, for
 *   `reach-hosts.ts`'s reason: it needs Unicode tables, and tables differ by engine. The list's
 *   rules are already in the mapped form, so a real list needs none.
 * - Every rule's name must then pass the canonical host form (`canonicalHostPatterns`).
 *
 * ## A list that cannot be read is never "off"
 *
 * A rule that does not parse is refused with its line number, and a list with no rule at all
 * (an empty file, a saved error page whose every line is a comment) is refused too: either would
 * otherwise check nothing while the operator believes it checks. The caller fails start by name.
 *
 * Pure module: no platform imports, so it lives in `@o2/core` and both tiers use it.
 */

import type { Delegation } from './capability.ts'
import { aLabelOf, canonicalHostPatterns, describeHostListRefusal, intersectHostPatterns } from './reach-hosts.ts'

/** An operator's list, parsed. Each set holds canonical names. */
export interface PublicSuffixRules {
  /** `co.uk` for the rule `co.uk`. */
  readonly normal: ReadonlySet<string>
  /** `ck` for the rule `*.ck`: every name one label under it is a public suffix. */
  readonly wildcard: ReadonlySet<string>
  /** `www.ck` for the rule `!www.ck`: not a public suffix, though a wildcard rule names it. */
  readonly exception: ReadonlySet<string>
}

export type PublicSuffixListResult =
  | { readonly ok: true; readonly rules: PublicSuffixRules }
  /** `line` is 1-based, and 0 when the list as a whole is refused. */
  | { readonly ok: false; readonly line: number; readonly reason: string }

const WILDCARD_RULE = '*.'
const EXCEPTION_RULE = '!'

/** `A`-`Z` lower-cased, then each label holding a non-ASCII code point as its A-label. */
function asciiName(name: string): string {
  return name
    .replace(/[A-Z]/g, (letter) => letter.toLowerCase())
    .split('.')
    .map(aLabelOf)
    .join('.')
}

/** Parse a list in the Public Suffix List's text format. See the module docblock for the rules. */
export function parsePublicSuffixList(text: string): PublicSuffixListResult {
  const normal = new Set<string>()
  const wildcard = new Set<string>()
  const exception = new Set<string>()
  const lines = text.replace(/^﻿/, '').split(/\r?\n/)
  for (const [index, raw] of lines.entries()) {
    const rule = raw.trim().split(/\s/)[0] ?? ''
    if (rule.length === 0 || rule.startsWith('//')) continue
    const line = index + 1
    const isException = rule.startsWith(EXCEPTION_RULE)
    const isWildcard = rule.startsWith(WILDCARD_RULE)
    const name = isException ? rule.slice(EXCEPTION_RULE.length) : isWildcard ? rule.slice(WILDCARD_RULE.length) : rule
    if (name.includes('*')) {
      return { ok: false, line, reason: `${JSON.stringify(rule)}: a wildcard is allowed only as one whole leftmost label` }
    }
    if (name.includes('!')) {
      return { ok: false, line, reason: `${JSON.stringify(rule)}: "!" is allowed only as the first character of an exception rule` }
    }
    const ascii = asciiName(name)
    const canonical = canonicalHostPatterns([ascii])
    if (!canonical.ok) {
      return { ok: false, line, reason: `${JSON.stringify(rule)} is not a rule: ${describeHostListRefusal(canonical.refusal)}` }
    }
    if (isException && !ascii.includes('.')) {
      return { ok: false, line, reason: `${JSON.stringify(rule)}: an exception rule names at least two labels` }
    }
    ;(isException ? exception : isWildcard ? wildcard : normal).add(ascii)
  }
  if (normal.size + wildcard.size + exception.size === 0) {
    return { ok: false, line: 0, reason: 'holds no rule, so it would check nothing' }
  }
  return { ok: true, rules: { normal, wildcard, exception } }
}

/** One line naming why a list was refused, after the name of the option or flag that gave it. */
export function describePublicSuffixListFailure(failure: { readonly line: number; readonly reason: string }): string {
  return failure.line === 0 ? failure.reason : `line ${String(failure.line)}: ${failure.reason}`
}

/** The public suffix of a canonical, non-wildcard `host` under `rules`, by the PSL algorithm. */
export function publicSuffixOf(rules: PublicSuffixRules, host: string): string {
  const labels = host.split('.')
  for (let i = 0; i < labels.length; i++) {
    if (rules.exception.has(labels.slice(i).join('.'))) return labels.slice(i + 1).join('.')
  }
  for (let i = 0; i < labels.length; i++) {
    const candidate = labels.slice(i).join('.')
    if (rules.normal.has(candidate)) return candidate
    if (i + 1 < labels.length && rules.wildcard.has(labels.slice(i + 1).join('.'))) return candidate
  }
  return labels[labels.length - 1] as string
}

/**
 * Why one granted `pattern` is wider than a registrable domain under `rules`, or `null`. The
 * reason reads after `grants "<pattern>", which `.
 */
export function publicSuffixPatternRefusal(rules: PublicSuffixRules, pattern: string): string | null {
  if (!pattern.startsWith(WILDCARD_RULE)) {
    return publicSuffixOf(rules, pattern) === pattern ? "is a public suffix in the operator's list" : null
  }
  const base = pattern.slice(WILDCARD_RULE.length)
  if (publicSuffixOf(rules, base) === base) {
    return `spans every registrable domain under the public suffix ${JSON.stringify(base)}`
  }
  const under = `.${base}`
  for (const name of rules.normal) {
    if (name.endsWith(under)) {
      return `spans more than one registrable domain: the operator's list makes ${JSON.stringify(name)} a public suffix under it`
    }
  }
  for (const name of rules.wildcard) {
    if (name === base || name.endsWith(under)) {
      return `spans more than one registrable domain: the operator's list makes every name under ${JSON.stringify(name)} a public suffix`
    }
  }
  return null
}

/** The first granted pattern the list refuses, with its chain, or `null` when every grant holds. */
export interface PublicSuffixGrantRefusal {
  readonly chain: number
  readonly pattern: string
  readonly reason: string
}

/**
 * Check every chain's granted set (the intersection over its links' `hosts`) against `rules`.
 * A chain with a link that carries no `hosts` grants nothing, as `chainsCouldGrantHost` reads it.
 */
export function publicSuffixGrantRefusal(
  rules: PublicSuffixRules,
  chains: readonly (readonly Delegation[])[],
): PublicSuffixGrantRefusal | null {
  for (const [chain, links] of chains.entries()) {
    if (links.some((link) => link.hosts === undefined)) continue
    const [first, ...onward] = links
    const granted = onward.reduce((set, link) => intersectHostPatterns(set, link.hosts ?? []), first?.hosts ?? [])
    for (const pattern of granted) {
      const reason = publicSuffixPatternRefusal(rules, pattern)
      if (reason !== null) return { chain, pattern, reason }
    }
  }
  return null
}

/** `chains[<n>] grants "<pattern>", which <reason>`: the one text both tiers and the agent print. */
export function describePublicSuffixGrantRefusal(refused: PublicSuffixGrantRefusal): string {
  return `chains[${String(refused.chain)}] grants ${JSON.stringify(refused.pattern)}, which ${refused.reason}`
}

/** Thrown by a node's start when its `reachGrants.publicSuffixList` is malformed or refuses a grant. */
export class ReachSuffixConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ReachSuffixConfigError'
  }
}

/**
 * Both tiers' start check, called only when `reachGrants.publicSuffixList` is set: parse the
 * list and check every chain, throwing {@link ReachSuffixConfigError} by name on the first
 * failure. Returns nothing: a node that passes starts exactly as it would without the list.
 */
export function refusePublicSuffixGrants(listText: string, chains: readonly (readonly Delegation[])[]): void {
  const parsed = parsePublicSuffixList(listText)
  if (!parsed.ok) throw new ReachSuffixConfigError(`reachGrants.publicSuffixList ${describePublicSuffixListFailure(parsed)}`)
  const refused = publicSuffixGrantRefusal(parsed.rules, chains)
  if (refused !== null) {
    throw new ReachSuffixConfigError(`reachGrants.${describePublicSuffixGrantRefusal(refused)}`)
  }
}
