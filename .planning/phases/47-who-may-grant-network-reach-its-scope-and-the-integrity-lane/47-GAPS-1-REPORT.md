---
phase: 47-who-may-grant-network-reach-its-scope-and-the-integrity-lane
batch: gaps-1
rows: [A1, A2, A3, A9]
status: complete
plan_head_before: ae2c75b845b8cabf60500031cf9ebb642778c91c
code_commits: [83bc6de3, c36030f2, 832b2f19]
final_node_lane: "EXIT=0 on the third run at 832b2f19 (runs 1 and 2 EXIT=1, one fs-blockstore timeout each; see Lane readings)"
---

# Phase 47 gap closure, batch 1: A1, A2, A3, A9

All four rows are closed. Each fix has a case that fails without it. Each guard line was planted
out on its own and watched go red, except for five A2 decoder lines. Those five are named below
together with the case or the other line that carries each one.

## Commits

| Commit | Rows | What |
|--------|------|------|
| `83bc6de3` | A1, A2, A3 | `reach-hosts.ts`: Punycode A-label check, `hostMatchesPattern` and `intersectPair` fail closed. `naming.ts`: `accept` refuses a malformed host list in two stages. `naming.test.ts`: the cases |
| `c36030f2` | A9 | `capability.ts`: `verifyChain` refuses a malformed link in two stages. `capability.test.ts`: the cases |
| `832b2f19` | A2 | `naming.test.ts`: the `xn---a` row (see P7 below) |

Every commit went through `.githooks/pre-commit`, and all 9 cheap guards passed
(422/422 tests). Every commit was made by explicit paths, and `git show --stat` listed only my files.

## The fixes

### A2: an `xn--` label is validated as Punycode (`reach-hosts.ts`)

- A label that starts with `xn--` must pass three checks:
  - its RFC 3492 Punycode decodes;
  - the decoded name holds no C1 control (U+0080 to U+009F);
  - encoding the decoded name gives back exactly the label.
- If any check fails, the label is refused as the new `HostListRefusal` arm `bad-a-label`.
- The check runs inside `labelRefusal`, so all of these inherit it: `canonicalHostPatterns`,
  `isCanonicalHostList`, both decoders, `signName`, `delegate`, `parseDelegation`, and the
  A1/A3/A9 checks below.
- **Pure, with the same result on every engine.** The code is integer arithmetic over code points
  only. It uses no `URL`, `normalize`, `Intl` or `\p{…}`.
- **Why a URL round trip was not used.** On Node 24, `new URL('https://xn--a.example/').hostname`
  returned the input unchanged for valid and invalid A-labels alike. So it does not discriminate,
  and browsers are not bound to agree with it. `node:url` is Node-only, and `@o2/core` runs in
  the browser.
- **Cross-checked.** At authoring time the decoder was compared with Node 24's `node:punycode`
  and `url.domainToUnicode` over the 23-row probe corpus. They agree on every row except two,
  which are listed below as the named limit.
- **Named limit, IDNA code-point validity, which this batch does NOT check.**
  - A decoded name that holds a code point IDNA disallows is accepted.
  - Measured examples:
    - `xn--a-ecp`, which decodes to `a` U+2488. Node's `domainToUnicode` refuses it.
    - `xn--dn32g`, which decodes to U+10FFFF.
  - Checking this needs a Unicode table, and engines ship different table versions. Recorded as
    **B3** in the register (owner ruling).
- `xn--` and `xn--ab-` need no Punycode rule of their own. Both end in `-`, so `bad-label`
  already refuses them, and two rows pin this.

### A1: `hostMatchesPattern` fails closed (`reach-hosts.ts`)

- The signature is unchanged.
- The function returns `false` in three cases. Each is its own line:
  - `host` is a wildcard;
  - `entryRefusal(host) !== null`;
  - `entryRefusal(pattern) !== null`.
- **Extended to `intersectPair`.** Its wildcard/wildcard arm never calls `hostMatchesPattern`. So
  it refuses a non-canonical pattern itself: `intersectHostPatterns(['*..example.com'],
  ['*.example.com'])` used to return `['*..example.com']`. This sits inside A1's own rule ("fail
  closed in the function itself"), and 47-13 consumes this function too.
- **Callers.** Only `intersectPair` calls it, plus the tests. Every non-wildcard pattern that
  `intersectPair` passes as the host is canonical, so no output for a canonical input changed.
  The existing intersection case is green.

### A3: `SignedNameResolver.accept` holds a record to the decoders' rule (`naming.ts`)

The check runs in two stages, and where each stage sits matters.

1. **Before `payloadOf`.** A `wantedHosts` that is not a list of strings is refused as
   `bad-host-list` / `not-a-list`. Before the fix, `payloadOf` threw a `TypeError` (`new Set(7)`).
2. **After the signature verifies.** A list is refused as `bad-host-list` in two cases:
   - the record lacks `wantsNetworkReach: true` (`without-network-reach`);
   - the list is not canonical (`not-canonical`).

**Why stage 2 is after the signature.**

- A host that was altered after signing must still read as `bad-signature`.
- It also keeps `payloadOf`'s sort observable. A reordered list verifies and is then refused by
  name, so the same-set control (47-02 P9) now asserts `bad-host-list`, not `ok`. If the sort is
  planted out, the control reads `bad-signature`. Re-planted below as P17.

`ResolveFailure` gains `bad-host-list`. `describeResolveFailure` is still the only exhaustive
switch over it (checked with `grep --include='*.ts'`).

### A9: `verifyChain` refuses a malformed link and never throws (`capability.ts`)

1. **Before `payloadOf`.** If a field has a type that `payloadOf` cannot hash, the link is refused
   as `malformed-link` with `field`:
   - `abilities` is not a list of strings;
   - `hosts` is not a list of strings;
   - `subject` is not a non-null, non-array object with string values.

   Before the fix, all of these threw a `TypeError`: a `null` or string `subject` (`'moduleCid'
   in null`), a numeric `hosts`, and a numeric `abilities`.
2. **After the signature verifies.** The link is refused as `bad-reach-scope` with `field` and
   `problem` in three cases:
   - `hosts` is not canonical;
   - `subject` is not exactly one of `moduleCid` or `publisher` with a non-empty string;
   - either field is on a link without `'reach'`.

   This is the rule that the parser and both signing arms apply.

- **Presence is not checked.** A reach link with no hosts and no subject still verifies. The
  existing `bare` control proves this, and 47-13 depends on it.
- **`abilities` is beyond the row's wording.** It throws the same way, and the fix is one line
  in the same guard. This is recorded as a deviation.
- **Unchanged.** The 47-07 same-set control now asserts `bad-reach-scope`. The tampering rows
  (host altered/added/removed/stripped, subject altered/switched/added beside, and so on) still
  read `bad-signature`.

## The cases

All the new cases are table cases. Each one collects every row whose result differs, and then
asserts that the collected list is `[]`. So a plant reports every row it flips, not just the first.

| Case | File | Rows |
|------|------|------|
| `[47-GAPS A2] validates an xn-- label as Punycode…` | naming.test.ts | 24 literal rows: valid A-labels (incl. astral `xn--ls8h`, two A-labels in one name, under a wildcard), each decoder refusal, the C1 boundary pair (U+009F refused, U+00A0 accepted), the two named-limit rows, two `bad-label` rows |
| refusal-arm case, `bad-a-label` row added | naming.test.ts | `xn--a.example`; the every-arm list now has 11 arms |
| `[47-GAPS A1] matches nothing for a host that is a wildcard or not canonical…` | naming.test.ts | 8 refusing rows, 3 matching controls, 3 intersection lines |
| `[47-GAPS A3] refuses, by name and without throwing…` | naming.test.ts | a hand-signed control (`ok`), then 8 rows: 2 `without-network-reach`, 3 `not-canonical`, 3 `not-a-list` (cast from JSON). Hand-signed with `encodeCanonical` + `ed25519.sign`, so the signature really verifies |
| same-set control, rewritten | naming.test.ts | asserts `{ kind: 'bad-host-list', name: 'hosts2', problem: 'not-canonical' }` |
| `[47-GAPS A9] refuses a malformed hosts, subject or abilities by name, and never throws` | capability.test.ts | a hand-signed control (`ok`), 9 `malformed-link` rows, 9 `bad-reach-scope` rows (incl. both `without-reach` arms, which are checked before `missing-ability`) |
| same-set control, rewritten | capability.test.ts | asserts `bad-reach-scope` |

## Mutation readings

**Method.**

- I was the only writer.
- Each plant was the only plant in the tree. A script checked that `git status --porcelain` was
  clean on the three source files before each plant.
- Each plant was one exact replacement whose find text occurs once.
- Each run was `npx vitest run --project node` over `naming.test.ts`, `capability.test.ts` and
  `protocol.test.ts` (113 tests).
- Each plant was restored by the exact inverse replacement, and then compared with `cmp` against a
  snapshot taken immediately before the plant. **CMP=0 on every plant.**
- **The tree each reading ran against.** P1 to P28 ran at `c36030f2`. The second pass, which
  captured the row text, also ran before the `xn---a` row existed. P4 to P8, P16 and J4 were
  re-run with that row in the working tree, and it was committed as `832b2f19`. So the P9 count
  of "10 rows" is from before that row.
- None of these plants went into `mutation-ledger.ts`. No ledger `find` line exists in the three
  edited source files, and `mutation-guard.node.test.ts` was green in every hook run.

### Red, with the observed text

| # | Plant | EXIT | Observed |
|---|-------|------|----------|
| P1 | A2: C1 range check disabled | 1, 4 failed | `["xn--a.example"]: expected true to be false` (arm case); A2 case 4 rows; A3 `an invalid A-label: got ok, expected not-canonical`; A9 `hosts an invalid A-label: got ok, expected bad-reach-scope hosts not-canonical` |
| P2 | A2: surrogate check disabled | 1, 1 failed | `xn--ib9b.example (decodes to U+D800, a surrogate): got ok, expected bad-a-label`, `xn--zy0c.example (… U+DFFF …): got ok` |
| P3 | A2: U+10FFFF bound disabled | 1, 1 failed | `xn--en32g.example (decodes to U+110000, past the last code point): got ok, expected bad-a-label` |
| P9 | A2: the label hook (`isValidALabel` never called) | 1, 4 failed | the same four cases as P1; A2 case 10 rows |
| P10 | A1: wildcard-host line | 1, 1 failed | `*.a.example.com under *.example.com: expected false`, `*.example.com under *.example.com: expected false` |
| P11 | A1: non-canonical-host line | 1, 1 failed | `..example.com under *.example.com: expected false`, `x..example.com …`, `evil.com/.example.com …`, `user@x.example.com …` |
| P12 | A1: non-canonical-pattern line | 1, 1 failed | `a.com under *.com: expected false` |
| P13 | A1: `intersectPair` guard | 1, 1 failed | `expected [ '*..example.com' ] to deeply equal []` |
| P14 | A3: stage 1 (`not-a-list`) | 1, 1 failed | `a number: got threw TypeError: number 7 is not iterable (cannot read property Symbol(Symbol.iterator)), expected not-a-list`; `a list holding a number: got bad-signature`; `a string: got bad-signature` |
| P15 | A3: `without-network-reach` | 1, 1 failed | `hosts without the reach declaration: got ok, expected without-network-reach`; `hosts beside wantsNetworkReach: false: got ok` |
| P16 | A3: `not-canonical` | 1, 2 failed | same-set control `expected true to be false`; `a wildcard over one label: got ok, expected not-canonical`, `an empty list: got ok`, `an invalid A-label: got ok` |
| P17 | 47-02 P9 re-plant: `payloadOf` hashes `wantedHosts` as given | 1, 1 failed | `expected { kind: 'bad-signature', … } to deeply equal { kind: 'bad-host-list', … }` |
| P18 | A9: whole `malformed-link` guard | 1, 1 failed | 9 rows, incl. `subject null: got threw TypeError: Cannot use 'in' operator to search for 'moduleCid' in null`, `hosts a number: got threw TypeError: number 7 is not iterable …`, `abilities a number: got threw TypeError: delegation.abilities is not iterable` |
| P19 | A9: `abilities` type | 1, 1 failed | `abilities a number: got threw TypeError: delegation.abilities is not iterable`; `abilities a string: got bad-signature` |
| P20 | A9: `hosts` type | 1, 1 failed | `hosts a number: got threw TypeError …`; `hosts holding a number: got bad-signature`; `hosts a string: got bad-signature` |
| P21 | A9: `subject` is a record | 1, 1 failed | `subject null: got threw TypeError: Cannot convert undefined or null to object`; `subject a string: got threw TypeError: Cannot use 'in' operator …`; `subject a list: got bad-signature` |
| P22 | A9: `subject` values are strings | 1, 1 failed | `subject value a number: got bad-signature, expected malformed-link subject` |
| P23 | A9: whole `bad-reach-scope` guard | 1, 2 failed | same-set control `expected 'ok' to be 'bad-reach-scope'`; 9 rows, incl. `hosts on an execute link: got missing-ability` |
| P24 | A9: hosts without reach | 1, 1 failed | `hosts on an execute link: got missing-ability, expected bad-reach-scope hosts without-reach` |
| P25 | A9: hosts not canonical | 1, 2 failed | same-set control; `hosts a wildcard over one label: got ok`, `hosts empty: got ok`, `hosts an invalid A-label: got ok` |
| P26 | A9: subject without reach | 1, 1 failed | `subject on an execute link: got missing-ability, expected bad-reach-scope subject without-reach` |
| P27 | A9: subject not canonical | 1, 1 failed | `subject with neither key: got ok`, `… an empty value: got ok`, `… both keys: got ok`, `… an unknown key: got ok` |
| P28 | 47-07 P4 re-plant: `payloadOf` hashes `hosts` as given | 1, 1 failed | `expected 'bad-signature' to be 'bad-reach-scope'` |

### Green alone, with the case or line that carries each

These five are correct RFC 3492 steps, and each one is redundant with another line for every
label that reaches it. A green plant here is a fact about redundancy, not proof that a line works.

| # | Plant | EXIT | Carried by |
|---|-------|------|-----------|
| P4 | the round-trip compare (`=== encoded \|\| true`) | 0, 113 passed | the invalid-digit check. 3 000 000 random lower-case LDH labels gave 1 195 142 that decoded and 0 that failed the round trip. **Joint plant J1** (round trip + invalid digit) **is red**: `xn---a.example (a leading "-" read as a digit, in a run that ends): got ok, expected bad-a-label`, CMP=0 |
| P5 | overflow check on `i` | 0 | the U+10FFFF bound: `i` > 2^31 makes `n` > 2^31/64, which is past U+10FFFF. **Joint plant J2** (bound + both overflow checks) **is red**: `xn--en32g.example … got ok`, CMP=0 |
| P6 | overflow check on `w` | 0 | as P5, J2 |
| P7 | invalid-digit check | 0 | the run-end check (`xn---x`) and the round trip (`xn---a`). **J4**, the same plant re-run after `832b2f19` added `xn---a`: EXIT=0, which was expected. J1 is the joint reading |
| P8 | run-end check | 0 | the invalid-digit check: `charCodeAt` past the end is `NaN`, and `digitValue(NaN)` is 36. **Joint plant J3** (run end + invalid digit): **EXIT=0**, because `xn--bcher-kva9` is then refused by the `w` overflow check |

**Not isolated.** Each joint plant carried two or three plants at once on purpose, so each one
shows that a group is not empty. It does not show that each line in the group is needed. J1 was
first run before `832b2f19`: EXIT=0, because the `xn---x` row was then carried by the run-end
check, not by the invalid-digit check its note named. That reading is why `832b2f19` exists.

## The two literals

- Both are untouched: `git diff ae2c75b8 HEAD -- packages | grep -c "35c6178e\|797f443c\|f8b1d88f"`
  returns `0`.
- Both cases are green in every run above:
  - the **120550c1** name literal and the **707ec0e** literal, in `naming.test.ts`;
  - the **120550c1** delegation literal, in `capability.test.ts`.
- `payloadOf` did not change in either file, apart from a comment line in `naming.ts`.

## Lane readings

| Command | Result |
|---------|--------|
| `npx tsc --noEmit -p .` | EXIT 0 after both code commits |
| `npx vitest run --project browser naming.test.ts capability.test.ts` (before `83bc6de3`) | **EXIT=0**, 6 files, 228 passed. chromium, firefox and webkit each ran 47 naming + 29 capability tests. `real 6.33 user 12.67 sys 3.81` |
| The same browser command, re-run at `832b2f19` | **EXIT=0**, 228 passed, all three engines |
| Full node lane, run 1 at `832b2f19` | **EXIT=1**: 1 failed, 4118 passed, 46 skipped (4165). `fs-blockstore.node.test.ts` › "does not count the identity, provider or certificate files as blocks", `Test timed out in 5000ms`. `real 147.75 user 1869.05 sys 581.67` ((user+sys)/real 16.6) |
| fs-blockstore alone | EXIT=0, 6/6. The case took 1538 ms on its own |
| Full node lane, run 2 at `832b2f19` | **EXIT=1**, the same single case, the same timeout. Host load average was 76.9 at the start. `real 139.65 user 1868.01 sys 545.50` (17.3) |
| Full node lane, run 3 at `832b2f19` | **EXIT=0**: 274 passed, 5 skipped files; 4120 passed, 45 skipped (4165) tests. `real 136.69 user 1862.93 sys 545.34` (17.6) |

**Final lane reading: EXIT=0 (run 3).**

- **The fs-blockstore red is register row A14**, which records the same case, the same 5 s
  timeout, four earlier times. 47-07's run 1 also recorded it.
- **It is not attributed by measurement.** The case runs two `loadOrCreateSealedSeed` calls, and
  it took 1538 ms alone on a quiet host. It does not call any function this batch changed. I did
  not run the lane at `ae2c75b8` in the same conditions, so "not caused by this batch" is a
  reading, not a proof.
- **The skip count moved, from 46 to 45.** A diff of the per-file lines of runs 2 and 3 names the
  file: `late-combine.node.test.ts` reads `2 skipped` in run 2 and `1 skipped` in run 3. That is
  a runtime skip gate, and this batch does not touch that file. I did not read why it fired.

## Deviations

1. **[Rule 2] `abilities` was added to A9's type guard.** A numeric `abilities` threw the same
   `TypeError` from the same `payloadOf`. The row names only `subject` and `hosts`. P19 is the proof.
2. **[Rule 2] A1 was extended to `intersectPair`'s wildcard/wildcard arm**, for the reason given
   above. P13 is the proof.
3. **The two same-set controls were inverted** from "verifies" to "refused by the new arm". They
   still pin the sort (P17, P28 red). This follows from A3 and A9 refusing a non-canonical list.
4. **Not a deviation, but a choice.** A9 also enforces the canonical rule (stage 2), not only the
   type check that the row's "malformed" strictly requires. This matches the rule A3 sets for the
   sibling verifier. Presence policy was left alone.

## Not met, or not this batch's

- **IDNA code-point validity is not checked** (A2's named limit). Recorded as **B3**, which needs
  an owner ruling.
- **Other malformed fields still throw.** These are outside A3/A9's hosts/subject/abilities
  scope, and were measured with a probe on 2026-11-20:
  - `verifyChain([null])` throws `TypeError: Cannot read properties of null (reading 'issuer')`;
  - a non-finite `expiresAt` throws `NotEncodableError`, by the design `verifyChain` documents;
  - `accept(null)` and a record with `delegation: null` throw `TypeError`;
  - a record with `version: NaN` throws `NotEncodableError`.

  Recorded as **A19**.
- **The fs-blockstore timeout** is A14's, and is not closed here.
- **No requirement is marked complete.** CAP-02 and CAP-03 still belong to 47-13 and later plans.
