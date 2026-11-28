/**
 * CAP-03 — the canonical form of a host list, as a module declares it and as an operator grants it.
 *
 * A module's signed `NameRecord` may name the HTTPS hosts it wants (`wantedHosts`, beside
 * `wantsNetworkReach`). The effective reach of a request is the declared set matched together
 * with the granted set, so both halves must be lists somebody signed, and a signature covers
 * bytes, not meanings. Two lists that mean the same set must therefore be the same bytes, and a
 * list that could mean two different sets to two different readers must not be signable at all.
 * This module is that rule.
 *
 * ## The owner's decision (2026-11-20, 47-CONTEXT.md "Host-list canonical form"), implemented exactly
 *
 * - Lower-case ASCII host names. No scheme, port, path or userinfo; port 443 is implied.
 * - IP literals and `localhost` are refused.
 * - De-duplicated and sorted (by UTF-16 code unit) inside the signed payload. Non-empty.
 * - Valid only beside `wantsNetworkReach: true` (enforced by the codecs in `naming.ts` and
 *   `protocol.ts`, not here — this module knows nothing about records).
 * - Wildcards are allowed as ONE leading `*.` label only. `*.example.com` matches a subdomain at
 *   any depth and never the apex. At least two labels must follow `*.`, so `*.com` is refused.
 *
 * ## Two interpretations, recorded rather than gated (47-02-PLAN.md objective)
 *
 * - "`localhost` refused" is read as RFC 6761's whole loopback name space: `localhost` and every
 *   name under `.localhost`.
 * - A U-label (non-ASCII) name is refused, never converted to its A-label.
 *
 * Both make the form stricter, which is the direction a later phase can relax without
 * invalidating any record signed now.
 *
 * **Nothing is folded or normalised.** An upper-case letter, a trailing dot or a U-label is a
 * refusal, not an input to repair: a decoder that lower-cased a received list would hand the
 * verifier a payload that differs from the one that was signed, and the failure would surface as
 * `bad-signature` — a decoding choice wearing a forgery's name.
 *
 * Pure module: every function is a function of its arguments alone, with no shared state. The
 * only arithmetic beyond integer label and length counts is RFC 3492 Punycode on an A-label,
 * and it is integer arithmetic over code points, with no Unicode table, `normalize` or `Intl`:
 * those tables vary by engine version, and this check must give one answer in every browser and
 * in Node (47-GAPS A2).
 */

/** Why a host list is not in canonical form. Every arm but `empty` names the offending entry. */
export type HostListRefusal =
  | { readonly kind: 'empty' }
  | { readonly kind: 'not-lower-case-ascii'; readonly entry: string }
  | { readonly kind: 'has-scheme-port-path-or-userinfo'; readonly entry: string }
  | { readonly kind: 'ip-literal'; readonly entry: string }
  | { readonly kind: 'loopback-name'; readonly entry: string }
  | { readonly kind: 'bad-wildcard'; readonly entry: string }
  | { readonly kind: 'wildcard-too-broad'; readonly entry: string }
  | { readonly kind: 'label-too-long'; readonly entry: string }
  | { readonly kind: 'name-too-long'; readonly entry: string }
  | { readonly kind: 'bad-label'; readonly entry: string }
  | { readonly kind: 'bad-a-label'; readonly entry: string }

export type CanonicalHostPatterns =
  | { readonly ok: true; readonly patterns: readonly string[] }
  | { readonly ok: false; readonly refusal: HostListRefusal }

/** One sentence per refusal. An exhaustive switch with no default arm, so a new arm is a compile error here. */
export function describeHostListRefusal(refusal: HostListRefusal): string {
  switch (refusal.kind) {
    case 'empty':
      return 'the host list is present but empty; a module that wants no host omits the list'
    case 'not-lower-case-ascii':
      return `host "${refusal.entry}" is not lower-case ASCII; it is refused, never folded`
    case 'has-scheme-port-path-or-userinfo':
      return `host "${refusal.entry}" carries a scheme, port, path or userinfo; a host list names bare hosts and port 443 is implied`
    case 'ip-literal':
      return `host "${refusal.entry}" is an IP literal; only names are declared or granted`
    case 'loopback-name':
      return `host "${refusal.entry}" is in the loopback name space (localhost, *.localhost)`
    case 'bad-wildcard':
      return `host "${refusal.entry}" uses "*" other than as one leading "*." label`
    case 'wildcard-too-broad':
      return `host "${refusal.entry}" is a wildcard over fewer than two labels`
    case 'label-too-long':
      return `host "${refusal.entry}" has a label longer than 63 characters`
    case 'name-too-long':
      return `host "${refusal.entry}" is longer than 253 characters`
    case 'bad-label':
      return `host "${refusal.entry}" has an empty label, a character outside a-z 0-9 "-", or a label that starts or ends with "-"`
    case 'bad-a-label':
      return `host "${refusal.entry}" has a label beginning "xn--" that is not valid Punycode: it must decode to a name with no control character and encode back to itself`
  }
}

const WILDCARD_PREFIX = '*.'
const MAX_LABEL = 63
const MAX_NAME = 253

function isLowerCaseLetterOrDigit(code: number): boolean {
  return (code >= 0x61 && code <= 0x7a) || (code >= 0x30 && code <= 0x39)
}

/** Every label of a dotted name, checked for length and character set. `null` when they all hold. */
function labelRefusal(entry: string, name: string): HostListRefusal | null {
  for (const label of name.split('.')) {
    if (label.length > MAX_LABEL) return { kind: 'label-too-long', entry }
    if (label.length === 0) return { kind: 'bad-label', entry }
    for (const character of label) {
      const code = character.charCodeAt(0)
      if (!isLowerCaseLetterOrDigit(code) && character !== '-') return { kind: 'bad-label', entry }
    }
    if (label.startsWith('-') || label.endsWith('-')) return { kind: 'bad-label', entry }
    if (label.startsWith(A_LABEL_PREFIX) && !isValidALabel(label)) return { kind: 'bad-a-label', entry }
  }
  return null
}

const A_LABEL_PREFIX = 'xn--'

// RFC 3492 section 5, the parameters IDNA uses.
const PUNYCODE_BASE = 36
const PUNYCODE_TMIN = 1
const PUNYCODE_TMAX = 26
const PUNYCODE_SKEW = 38
const PUNYCODE_DAMP = 700
const PUNYCODE_INITIAL_BIAS = 72
const PUNYCODE_INITIAL_N = 0x80
const MAX_CODE_POINT = 0x10ffff
/** Far above any integer a 63-character label can need, and far below 2^53. */
const PUNYCODE_LIMIT = 0x7fffffff

function adaptBias(delta: number, points: number, first: boolean): number {
  let scaled = first ? Math.floor(delta / PUNYCODE_DAMP) : Math.floor(delta / 2)
  scaled += Math.floor(scaled / points)
  let k = 0
  while (scaled > ((PUNYCODE_BASE - PUNYCODE_TMIN) * PUNYCODE_TMAX) >> 1) {
    scaled = Math.floor(scaled / (PUNYCODE_BASE - PUNYCODE_TMIN))
    k += PUNYCODE_BASE
  }
  return k + Math.floor(((PUNYCODE_BASE - PUNYCODE_TMIN + 1) * scaled) / (scaled + PUNYCODE_SKEW))
}

function threshold(k: number, bias: number): number {
  if (k <= bias) return PUNYCODE_TMIN
  if (k >= bias + PUNYCODE_TMAX) return PUNYCODE_TMAX
  return k - bias
}

/** `a`-`z` is 0-25 and `0`-`9` is 26-35. The label has already been checked to be lower-case LDH. */
function digitValue(code: number): number {
  if (code >= 0x61 && code <= 0x7a) return code - 0x61
  if (code >= 0x30 && code <= 0x39) return code - 0x30 + 26
  return PUNYCODE_BASE
}

function digitCharacter(digit: number): string {
  return String.fromCharCode(digit < 26 ? 0x61 + digit : 0x30 + digit - 26)
}

/**
 * RFC 3492 section 6.2, decoding. `null` on an invalid digit, an overflow, a code point above
 * U+10FFFF, or a surrogate code point, none of which a real name can contain.
 */
function punycodeDecode(input: string): number[] | null {
  const delimiter = input.lastIndexOf('-')
  const basic = delimiter < 0 ? 0 : delimiter
  const output: number[] = []
  for (let j = 0; j < basic; j++) output.push(input.charCodeAt(j))
  let n = PUNYCODE_INITIAL_N
  let bias = PUNYCODE_INITIAL_BIAS
  let i = 0
  for (let index = basic > 0 ? basic + 1 : 0; index < input.length; ) {
    const before = i
    let w = 1
    for (let k = PUNYCODE_BASE; ; k += PUNYCODE_BASE) {
      if (index >= input.length) return null
      const digit = digitValue(input.charCodeAt(index++))
      if (digit >= PUNYCODE_BASE) return null
      i += digit * w
      if (i > PUNYCODE_LIMIT) return null
      const t = threshold(k, bias)
      if (digit < t) break
      w *= PUNYCODE_BASE - t
      if (w > PUNYCODE_LIMIT) return null
    }
    const points = output.length + 1
    bias = adaptBias(i - before, points, before === 0)
    n += Math.floor(i / points)
    if (n > MAX_CODE_POINT || (n >= 0xd800 && n <= 0xdfff)) return null
    i %= points
    output.splice(i, 0, n)
    i++
  }
  return output
}

/** RFC 3492 section 6.3, encoding. Total over the code points `punycodeDecode` can return. */
function punycodeEncode(input: readonly number[]): string {
  let output = ''
  for (const code of input) if (code < 0x80) output += String.fromCharCode(code)
  const basic = output.length
  let handled = basic
  if (basic > 0) output += '-'
  let n = PUNYCODE_INITIAL_N
  let bias = PUNYCODE_INITIAL_BIAS
  let delta = 0
  while (handled < input.length) {
    let m = MAX_CODE_POINT + 1
    for (const code of input) if (code >= n && code < m) m = code
    delta += (m - n) * (handled + 1)
    n = m
    for (const code of input) {
      if (code < n) delta++
      if (code === n) {
        let q = delta
        for (let k = PUNYCODE_BASE; ; k += PUNYCODE_BASE) {
          const t = threshold(k, bias)
          if (q < t) break
          output += digitCharacter(t + ((q - t) % (PUNYCODE_BASE - t)))
          q = Math.floor((q - t) / (PUNYCODE_BASE - t))
        }
        output += digitCharacter(q)
        bias = adaptBias(delta, handled + 1, handled === basic)
        delta = 0
        handled++
      }
    }
    delta++
    n++
  }
  return output
}

/**
 * 47-GAPS B2 - the A-label of one label holding a non-ASCII code point: `xn--` and the RFC 3492
 * encoding of its code points, by {@link punycodeEncode}. An all-ASCII label is returned as it is.
 * **No IDNA mapping is done** (no case folding beyond the caller's, no normalisation, no
 * disallowed-code-point check), for this module's reason: those need Unicode tables, and tables
 * differ by engine. Read only by `public-suffix.ts`, for the U-label rules of an operator's list.
 */
export function aLabelOf(label: string): string {
  const points: number[] = []
  for (const character of label) points.push(character.codePointAt(0) as number)
  if (points.every((code) => code < 0x80)) return label
  return `${A_LABEL_PREFIX}${punycodeEncode(points)}`
}

/**
 * 47-GAPS A2. Whether an `xn--` label is a real A-label: its Punycode decodes, the decoded name
 * holds no C1 control character, and encoding the decoded name gives back exactly this label.
 *
 * The round trip is what makes the check canonical: two different strings that decode to one
 * name would be two different signed lists for one set of hosts. A URL parser is not a check
 * here. Measured with `new URL('https://xn--a.example/').hostname` on Node 24, it returns
 * `xn--a.example` for invalid and valid A-labels alike, and browsers are not bound to agree.
 *
 * **Not checked: IDNA code-point validity.** A decoded name holding a code point IDNA disallows
 * (a symbol, an unassigned code point, a joiner out of context, mixed bidirectional text) is
 * accepted, because those rules need Unicode tables, and a table in an engine is one version and
 * a table in another engine is another. Only C1 controls (U+0080-U+009F) are refused, because
 * they are one fixed range. `xn--ab-` and `xn--` need no rule of their own: both end in `-`, so
 * `labelRefusal` has already refused them as `bad-label` before this runs.
 */
function isValidALabel(label: string): boolean {
  const encoded = label.slice(A_LABEL_PREFIX.length)
  const decoded = punycodeDecode(encoded)
  if (decoded === null) return false
  if (decoded.some((code) => code >= 0x80 && code <= 0x9f)) return false
  return punycodeEncode(decoded) === encoded
}

/**
 * Whether a dotted name is one a URL parser reads as an IPv4 address. WHATWG URL's host parser
 * treats a host whose LAST label is a number — all decimal digits, or `0x` followed by hex — as
 * IPv4, which is why `127.1`, `2130706433` and `0x7f.0.0.1` all parse to `127.0.0.1` (measured
 * with `new URL('https://…/').hostname` on Node 24). A dotted-quad check alone would sign a
 * loopback address spelled one of those other ways.
 */
function endsInANumber(name: string): boolean {
  const last = name.slice(name.lastIndexOf('.') + 1)
  if (last.length === 0) return false
  if (/^[0-9]+$/.test(last)) return true
  return /^0x[0-9a-f]*$/.test(last)
}

/**
 * One entry against the canonical form. `null` when it holds.
 *
 * The checks run in a fixed order, because `:` belongs to three different refusals: a bracket or
 * two colons is an IPv6 literal, and any other `:` is a port or a scheme. Each later check may
 * assume every earlier one held.
 */
function entryRefusal(entry: string): HostListRefusal | null {
  for (const character of entry) {
    const code = character.charCodeAt(0)
    // Above 0x7e is non-ASCII (a U-label) or DEL; `A`-`Z` is an upper-case letter. Both are
    // refused here rather than folded, so the two are one arm.
    if (code > 0x7e || (code >= 0x41 && code <= 0x5a)) return { kind: 'not-lower-case-ascii', entry }
  }
  if (entry.includes('[') || entry.includes(']')) return { kind: 'ip-literal', entry }
  if (entry.split(':').length > 2) return { kind: 'ip-literal', entry }
  for (const marker of [':', '/', '@', '?', '#']) {
    if (entry.includes(marker)) return { kind: 'has-scheme-port-path-or-userinfo', entry }
  }

  const isWildcard = entry.startsWith(WILDCARD_PREFIX)
  const name = isWildcard ? entry.slice(WILDCARD_PREFIX.length) : entry
  // `name` is the whole entry when it is not a wildcard, so this one test refuses a `*` anywhere
  // but a single leading `*.` label.
  if (name.includes('*')) return { kind: 'bad-wildcard', entry }
  // Counted over the whole entry, `*.` included: the shortest host `*.base` can match is one
  // character and a dot longer than `base`, so a longer entry could match no valid host at all.
  if (entry.length > MAX_NAME) return { kind: 'name-too-long', entry }

  const labels = labelRefusal(entry, name)
  if (labels !== null) return labels
  if (endsInANumber(name)) return { kind: 'ip-literal', entry }
  if (name === 'localhost' || name.endsWith('.localhost')) return { kind: 'loopback-name', entry }
  if (isWildcard && name.split('.').length < 2) return { kind: 'wildcard-too-broad', entry }
  return null
}

/**
 * Validate a host list, then de-duplicate it and sort it by UTF-16 code unit — the form a
 * signature covers. Refuses the whole list at its first non-canonical entry.
 */
export function canonicalHostPatterns(list: readonly string[]): CanonicalHostPatterns {
  if (list.length === 0) return { ok: false, refusal: { kind: 'empty' } }
  for (const entry of list) {
    const refusal = entryRefusal(entry)
    if (refusal !== null) return { ok: false, refusal }
  }
  return { ok: true, patterns: [...new Set(list)].sort() }
}

/**
 * True only for a list that is ALREADY canonical: an array of strings, non-empty, every entry
 * valid, sorted by code unit with no duplicate. This is what a decoder asks, because a decoder
 * must never repair a received list — a list that is valid but unsorted refuses the record.
 */
export function isCanonicalHostList(value: unknown): value is readonly string[] {
  if (!Array.isArray(value)) return false
  const entries: string[] = []
  for (const entry of value) {
    if (typeof entry !== 'string') return false
    entries.push(entry)
  }
  const canonical = canonicalHostPatterns(entries)
  if (!canonical.ok || canonical.patterns.length !== entries.length) return false
  return canonical.patterns.every((pattern, index) => pattern === entries[index])
}

/**
 * Whether `host` is matched by one canonical `pattern`: exact equality of the two strings, or,
 * for `*.base`, a host that ends with `.base` and has at least one more label in front of it.
 * The apex `base` itself is never matched by `*.base`.
 *
 * **Fails closed on its own inputs (47-GAPS A1).** A `host` that is a wildcard, or that the
 * canonical form refuses, matches nothing, and so does a `pattern` the canonical form refuses.
 * The comparison below is string arithmetic, and on a non-canonical host it answers wrongly:
 * `..example.com` ends with `.example.com`. So the check sits here, where every caller gets it,
 * and not in each caller.
 */
export function hostMatchesPattern(host: string, pattern: string): boolean {
  if (host.startsWith(WILDCARD_PREFIX)) return false
  if (entryRefusal(host) !== null) return false
  if (entryRefusal(pattern) !== null) return false
  if (!pattern.startsWith(WILDCARD_PREFIX)) return host === pattern
  const suffix = pattern.slice(WILDCARD_PREFIX.length - 1)
  return host.length > suffix.length && host.endsWith(suffix)
}

/**
 * The pattern that denotes exactly the hosts both patterns match, or `null` when no host matches
 * both. A pattern the canonical form refuses matches no host, so it intersects to `null`: the
 * wildcard-with-wildcard arm below is string arithmetic too, and it never calls
 * {@link hostMatchesPattern}, so it needs the same refusal of its own.
 */
function intersectPair(a: string, b: string): string | null {
  if (entryRefusal(a) !== null || entryRefusal(b) !== null) return null
  const aWild = a.startsWith(WILDCARD_PREFIX)
  const bWild = b.startsWith(WILDCARD_PREFIX)
  if (!aWild) return hostMatchesPattern(a, b) ? a : null
  if (!bWild) return hostMatchesPattern(b, a) ? b : null
  // Both wildcards: one base is the other, or ends with `.` plus the other, and the more specific
  // one is the intersection. Otherwise the two subtrees are disjoint.
  const aBase = a.slice(WILDCARD_PREFIX.length)
  const bBase = b.slice(WILDCARD_PREFIX.length)
  if (aBase === bBase || aBase.endsWith(`.${bBase}`)) return a
  if (bBase.endsWith(`.${aBase}`)) return b
  return null
}

/**
 * The canonical pattern list denoting the hosts matched by some pattern in `a` and some pattern
 * in `b`. An entry of either input that the canonical form refuses contributes nothing. The result may be empty, which means no host is
 * matched by both, and it is not minimised: a pattern subsumed by another stays listed, which
 * changes no host's verdict.
 */
export function intersectHostPatterns(a: readonly string[], b: readonly string[]): readonly string[] {
  const kept = new Set<string>()
  for (const left of a) {
    for (const right of b) {
      const both = intersectPair(left, right)
      if (both !== null) kept.add(both)
    }
  }
  return [...kept].sort()
}
