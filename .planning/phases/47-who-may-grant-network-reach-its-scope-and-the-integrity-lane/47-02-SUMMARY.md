---
phase: 47-who-may-grant-network-reach-its-scope-and-the-integrity-lane
plan: 02
subsystem: signed-names
status: complete
tags: [cap-03, name-record, host-list, canonical-form, codec, signature-literal]
requires:
  - phase: 47-01
    provides: "an installed tree on the main checkout; ISOLATION=none sequential execution"
provides:
  - "packages/core/src/reach-hosts.ts: canonicalHostPatterns, isCanonicalHostList, hostMatchesPattern, intersectHostPatterns, HostListRefusal, describeHostListRefusal"
  - "NameRecord.wantedHosts inside the signature, carried by payloadOf, signName, encodeNameRecord/decodeNameRecord and nameRecordToValue/parseNameRecord"
  - "HostListError and HostListSigningRefusal in naming.ts"
  - "a second pre-field signature literal, captured from naming.ts at 120550c1"
affects:
  - "47-13 (effective reach = declared hosts matched together with granted hosts; calls hostMatchesPattern/intersectHostPatterns)"
  - "the reach delegation plans (same canonical form for granted hosts)"
  - "47-05 (also edits packages/core/src/index.ts in wave 2)"
tech-stack:
  added: []
  patterns:
    - "spread-omit on `=== undefined` for a list field, so present-and-empty is encoded and refused rather than read as absent"
    - "payloadOf sorts and de-duplicates but never validates, because accept calls it above its try on unverified records"
    - "decoders call isCanonicalHostList and never repair a received list"
key-files:
  created:
    - packages/core/src/reach-hosts.ts
  modified:
    - packages/core/src/naming.ts
    - packages/core/src/naming.test.ts
    - packages/net/src/protocol.ts
    - packages/net/src/protocol.test.ts
    - packages/core/src/index.ts
decisions:
  - "Field name `wantedHosts?: readonly string[]` (plan's choice): it names a wish, never a permission"
  - "HostListError carries HostListSigningRefusal = HostListRefusal | { kind: 'without-network-reach' }. The extra arm stays out of HostListRefusal, because canonicalHostPatterns must be able to produce every arm of that union"
  - "IP literal is read as WHATWG URL's 'ends in a number': a last label that is all digits, or 0x plus hex. 127.1, 2130706433, 0x7f.0.0.1 and 0177.0.0.1 all parse to 127.0.0.1 under new URL() on Node 24 (measured), so a dotted-quad check alone would sign a loopback address. Also refused: a bracket, or two or more colons"
  - "Check order is fixed: non-ASCII/upper-case, IPv6 literal, scheme/port/path/userinfo marker, bad wildcard, whole-entry length, labels, ends in a number, loopback, wildcard over fewer than two labels"
  - "The 253-character bound counts the whole entry, `*.` included: the shortest host `*.base` matches is two characters longer than `base`"
  - "intersectHostPatterns output is de-duplicated and sorted but not minimised. A subsumed pattern stays listed, which changes no host's verdict"
  - "Only isCanonicalHostList is on the barrel. Its caller is parseNameRecord in @o2/net"
metrics:
  duration: "about 15 min (first commit 19:33, last task commit 19:40 local, 2026-11-20; plus the full node lane and this summary)"
  completed: 2026-11-20
actuals:
  size_chars_over_4: 11450  # 45801 chars of `git diff d39197a9 00953d8a -- packages` / 4; key renamed because the vocabulary guard refuses the template's word
  tasks: 3
  commits: 7  # git rev-list --count d39197a9..00953d8a: 6 code commits plus the first docs commit a2619daa; this SUMMARY's own second docs commit is not counted
plan_head_before: d39197a996d47d3e6241f7c37c444199ed065a05
plan_head_after: 00953d8a8f5c010d7e10b384de74d3561d93dc34
requirements-completed: []  # CAP-03 is advanced, not completed: 47-16, 47-20 and 47-23 also list it
---

# Phase 47 Plan 02: The Signed Host List Summary

A `NameRecord` can now name the HTTPS hosts its module wants (`wantedHosts`). The list sits
inside the signature in a strict canonical form: lower-case ASCII names, one leading `*.`
wildcard over at least two labels, and no IP literals, loopback names, schemes, ports, paths or
userinfo. All three codecs carry the list, and every decoder refuses the whole record when the
list is malformed.

## What was built

- **`reach-hosts.ts`** (new, pure, `@o2/core`). `canonicalHostPatterns` validates a list and
  returns it de-duplicated and sorted, or returns the first refusal. `isCanonicalHostList` is
  true only for a list that is already canonical. `hostMatchesPattern` matches by exact
  equality, or for `*.base` matches any depth below `base` but never the apex.
  `intersectHostPatterns` covers exact/exact, exact/wildcard and wildcard/wildcard, keeping the
  more specific pattern. `HostListRefusal` has 10 arms, and `describeHostListRefusal` is an
  exhaustive switch with no default arm.
- **`naming.ts`**. `NameRecord.wantedHosts` follows `wantsNetworkReach`. `payloadOf`
  spread-omits it and sorts and de-duplicates it. `signName` stores the canonical list, and
  throws `HostListError` for a list that is not canonical or that has no `wantsNetworkReach: true`.
  `encodeNameRecord` emits the list and `decodeNameRecord` refuses the whole record for it.
- **`protocol.ts`**. `nameRecordToValue` emits the list. `parseNameRecord` refuses the whole
  record when the list is present and not canonical, or when it appears without
  `wantsNetworkReach === true`.
- **`index.ts`**. One line: `export { isCanonicalHostList } from './reach-hosts.ts'`.

## Barrel exports

| Symbol | Barrel | Caller outside `@o2/core` |
|--------|--------|---------------------------|
| `isCanonicalHostList` | `packages/core/src/index.ts` | `parseNameRecord`, `packages/net/src/protocol.ts` |

Nothing else from `reach-hosts.ts` or `naming.ts` (`HostListError`, `HostListSigningRefusal`)
went on the barrel. The reachability guard was green in every commit, 35/35 (412/412 cheap guards).

## Tasks and commits

| Task | Commit | Kind | What |
|------|--------|------|------|
| 1 | `f65991d7` | test (RED) | wire round trip, re-verify, swapped host is `bad-signature`. Observed RED: `carried.wantedHosts` undefined, `1 failed / 29 passed (30)` |
| 1 | `c9643e19` | feat (GREEN) | reach-hosts.ts, the field, payloadOf/signName, both wire halves, the barrel line |
| 2 | `b33aa14a` | test (RED) | CAP-03 describe block, 11 cases incl. the 120550c1 literal. Observed RED: `3 failed / 41 passed (44)` |
| 2 | `d02253bc` | feat (GREEN) | every refusal arm reachable, the JSON-line codec, a tsc index-access fix in the test |
| 3 | `3e7fa39e` | test | wire refusals (9 malformed edits of a genuinely signed frame plus an unedited control); declares-nothing record unchanged |
| 2 (follow-up) | `00953d8a` | test | pins `payloadOf`'s sort and de-duplication (P9 below was green without it), and retitles the `[probe CAP-03/empty]` case, which claimed a decoder call it does not make |

Tracer gate (Task 1): `<verify>` is automated only, so it was re-run and passed
(`EXIT=0`, the DECLARED HOST LIST title is present), then expansion continued.

## The two literals

- **707ec0e** (`f8b1d88f…210b09`): this plan did not edit it. `grep -c` gives 1, and the case is green.
- **120550c1** (new): `35c6178e874027895d172132d5fc9f9037ed98f666cd1a9ed95ee242d2a4eb8837b7d5c260c1b1b654040bdddf74b50c803584a4e36cca28d394190d49236f00`.
  The fixture is key `0x2a`×32, name `declares-reach-no-hosts`, version 1, expiresAt 2e12 and
  `wantsNetworkReach: true`. It was captured with `git show 120550c1:packages/core/src/naming.ts`
  into a temporary file in `packages/core/src/`, then run with `node --experimental-strip-types`.
  Both temporary files were then deleted, and `git status --porcelain packages/core/src/` was empty.
  Before 47-02 touched `naming.ts`, `git diff --stat 120550c1 HEAD -- packages/core/src/canonical packages/core/src/capability.ts packages/core/src/naming.ts`
  was empty. The 120550c1 file contains `wantedHosts` 0 times. Today's `signName` gives the same
  signature for this fixture.

## Mutation readings

Each plant was the only plant in the tree. I was the only writer. Each was restored by the
surgical inverse of its edit and checked with `cmp` against a snapshot taken just before the
plant (`CMP=0` every time).

| # | Plant | Run | Reading |
|---|-------|-----|---------|
| P1 | `payloadOf`: `wantedHosts === undefined \|\| true` | naming + protocol tests | EXIT=1, 2 failed: alter/add/strip case, DECLARED HOST LIST case |
| P2 | `decodeNameRecord` return drops the list | same | EXIT=1, 1 failed: JSON round-trip case |
| P3 | `endsInANumber` always false | same | EXIT=1, 1 failed: refusal-arm case |
| P4 | `nameRecordToValue` drops the list | same | EXIT=1, 1 failed: DECLARED HOST LIST case |
| P5 | `decodeNameRecord` checks only `Array.isArray` | same | EXIT=1, 1 failed: JSON round-trip case |
| P6 | `parseNameRecord` checks only `Array.isArray` | protocol tests | EXIT=1, 1 failed, `contains a number: expected {...} to be null` |
| P7 | `parseNameRecord` without its `wantsNetworkReach` check | protocol tests | EXIT=1, 1 failed, `without wantsNetworkReach: expected {...} to be null` |
| P8 | `payloadOf` encodes an absent list as `wantedHosts: []` | naming + protocol tests | EXIT=1, 2 failed: **both literal cases** (707ec0e and 120550c1) |
| P9 | `payloadOf` hashes the list as given (no sort, no de-duplication) | same | **EXIT=0, 76 passed, before `00953d8a`**. After it: EXIT=1, 1 failed, the same-set control in the alter/add/strip case |

**Not isolated:** each table-driven case stops at its first failing row. So P3, P6 and P7 show
that the case catches the plant. They do not show that every other row would catch it alone.
P1 and P2 ran while Task 2's edits were still uncommitted in the same files, but no other plant
was present. P9's first restore hit a second match of the replacement string in
`encodeNameRecord`, one indent deeper, and the scripted inverse refused. I restored the one
`payloadOf` occurrence by hand, and `cmp` gave 0 against the snapshot. `git status` was clean. None of these plants was added to `mutation-ledger.ts`, because this plan does not
list that file.

## Verification

| Command | Result |
|---------|--------|
| `npx tsc --noEmit -p .` | EXIT 0 |
| `npx vitest run --project node packages/core/src/naming.test.ts packages/net/src/protocol.test.ts` | EXIT 0, 74 passed at the Task 2 commit, 76 after `3e7fa39e` |
| `npx vitest run --project node --reporter=verbose packages/core/src/naming.test.ts` | EXIT 0, 44 passed; the title `CAP-03 - a module declares the hosts it wants` is in the output (11 lines) |
| `npx vitest run --project node packages/net/src/protocol.test.ts packages/node/src/mutation-guard.node.test.ts packages/node/src/vocabulary.node.test.ts` | EXIT 0, 3 files, 249 passed |
| `grep -c "record.wantsNetworkReach === undefined" packages/net/src/protocol.ts` | 1 (NR1 unchanged) |
| `grep -c wantedHosts` in naming.ts / protocol.ts | 15 / 7 (needed >=5 / >=3) |
| `grep -c "export function hostMatchesPattern" packages/core/src/reach-hosts.ts` | 1 |
| full node lane, `/usr/bin/time -p npx vitest run --project node` | **EXIT 1**: 1 failed, 272 passed, 5 skipped (278 files); 1 failed, 4031 passed, 46 skipped (4078 tests); real 127.95, user 1801.87, sys 524.53, (user+sys)/real 18.2 |
| `npx vitest run --project node packages/node/src/closed-fabric-agents.node.test.ts` (the red file, alone) | EXIT 0, 6/6, real 29.33, (user+sys)/real 1.21 |
| full node lane again, at `00953d8a`, nothing staged, no plant | **EXIT 0**: 273 passed, 5 skipped (278 files); 4032 passed, 46 skipped (4078 tests); real 110.64, user 1799.91, sys 532.16, (user+sys)/real 21.1 |

The full-lane failure was `closed-fabric-agents.node.test.ts` › *an uncertificated node holds a
reservation on no closed door…*. It timed out at 60 346 ms waiting for a relay reservation to
appear (`relayHolds: []`), while the child's stderr said the reservation was granted. It is a
spawn-heavy spec and it ran at a CPU ratio of 18.2. Alone, it passed 6/6. This plan did not
change the relay or the reservation path. It did change `naming.ts`, which this spec imports,
and the evidence that the change did not break it is one green run alone plus one green
full-lane run at `00953d8a`, at a similar load ratio (21.1). So the lane went red once and
green once at that load, and the red reading was a timeout on the reservation path.

## Deviations from Plan

1. **[Rule 2 - SSRF hardening] IP-literal rule is wider than "IPv4 dotted quads".** The plan
   names dotted quads plus `:` and `[`. I measured that `new URL()` reads `127.1`, `2130706433`,
   `0x7f.0.0.1` and `0177.0.0.1` as `127.0.0.1`, so a last label that is a number is refused as
   `ip-literal` (T-47-05). This is stricter, which is the direction the objective says a later
   phase can relax. The cases are pinned in the refusal-arm test. Commit `d02253bc`.
2. **[Design gap] `HostListError` has its own reason union.** "Hosts without
   `wantsNetworkReach`" fits no `HostListRefusal` arm, and adding one would leave an arm that
   `canonicalHostPatterns` can never produce, which Task 2 forbids. Commit `c9643e19`.
3. **Task 1 precondition, worktree half:** false (main tree). The plan's sequential fallback
   applied: 47-02 was the only plan running. The `node_modules` half printed `true`.
4. **The plan said `git diff --stat 120550c1 HEAD -- packages/` is empty. That was out of date**,
   because 47-01 had committed under `packages/` since then. I re-measured on the three paths the
   literal depends on, which were empty before this plan's first edit, and wrote that reading in
   the test comment.
5. **Task 3 test first written against the wrong frame shape** (`frame.task.moduleRecord`).
   An `exec` frame is flat. The first run failed loudly (`a string: expected {...} to be null`)
   and did not pass vacuously, and it was fixed before the commit.

## What was NOT met, or is not proved

- **`SignedNameResolver.accept` does not itself check canonical form.** `payloadOf` sorts and
  de-duplicates, so an in-memory record whose list is a reordering or duplicate of the signed
  list still verifies, because it names the same set. This is measured: the same-set control
  in `00953d8a`, and plant P9. Both decoders refuse such a list, and they are the
  only ways a record enters from outside. A record built in-process with hosts and no
  `wantsNetworkReach` can verify only when its holder signed it outside `signName`.
- **An A-label (`xn--…`) is accepted as plain ASCII and is not checked as valid punycode.**
- **No public-suffix list is consulted**, so `*.co.uk` is accepted, as the plan records.
- **Single-label and private-use names are accepted** (`intranet`, `printer.local`,
  `x.internal`, `x.home.arpa`). See Threat Flags.
- **The full node lane went red once** (one `closed-fabric-agents` timeout) and then **green
  once** (see above). The red run is recorded, not explained.
- **Hand-off to 47-13: `hostMatchesPattern` does not validate `host`.** It compares strings, so
  `..example.com` matches `*.example.com`. The caller must pass a canonical host, that is, one
  `canonicalHostPatterns([host])` accepts and that is not a wildcard.
- **CAP-03 is not marked complete.** This plan delivers the declared half. 47-16, 47-20 and
  47-23 also list CAP-03, and matching against an operator's grant is 47-13's work.

## Threat Flags

| Flag | File | Description |
|------|------|-------------|
| threat_flag: ssrf-name-space | packages/core/src/reach-hosts.ts | The owner's form refuses IP literals and the `localhost` name space only. A single-label name (`intranet`), or a name under `.local`, `.internal` or `.home.arpa`, is accepted, and a resolver's search path or mDNS can map it to a private address. Refusing these would be stricter and a later phase could relax it. This is an owner decision, so I did not do it. The fetch side (later plans) must still check the resolved address. |

## TDD Gate Compliance

RED then GREEN for each behavior-adding task: `f65991d7` test, then `c9643e19` feat (Task 1).
`b33aa14a` test, then `d02253bc` feat (Task 2). The follow-up test commit `00953d8a` comes after them. Task 3 adds tests only (`3e7fa39e`), over
behavior that Task 1 had already built. Its proof that the tests can fail is plants P6 and P7.

## Known Stubs

None.

## Self-Check: PASSED

- FOUND: packages/core/src/reach-hosts.ts
- FOUND commits: f65991d7, c9643e19, b33aa14a, d02253bc, 3e7fa39e, a2619daa, 00953d8a (all ancestors of HEAD)
- STATE.md, ROADMAP.md, REQUIREMENTS.md, config.json: untouched by this plan
