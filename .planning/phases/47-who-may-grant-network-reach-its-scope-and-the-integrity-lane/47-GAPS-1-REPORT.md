---
phase: 47-who-may-grant-network-reach-its-scope-and-the-integrity-lane
batch: gaps-1
rows: [A1, A2, A3, A9, A19]
status: complete
plan_head_before: ae2c75b845b8cabf60500031cf9ebb642778c91c
code_commits: [83bc6de3, c36030f2, 832b2f19, e6e7b66e, 19e3cb0e]
final_code_commit: 19e3cb0e
final_node_lane: "EXIT=1 on all three runs at 19e3cb0e. The last two runs failed only on fs-blockstore's 5 s timeout (register row A14); see Lane readings"
---

# Phase 47 gap closure, batch 1: A1, A2, A3, A9, and A19

**Rows closed.**

- The four assigned rows are closed: A1, A2, A3 and A9.
- A19 is closed too. This batch found it and recorded it, and its code lies in this batch's files.
- Each fix has a case that fails without it.

**Plants.**

- Every guard line was planted out on its own and watched go red, except five lines of the A2
  decoder.
- Those five are named below, with the line or the joint plant that carries each one.

**Not closed here.**

- A19's `NotEncodableError` half is a documented design choice, so it moved to B4 for an owner
  ruling.
- IDNA code-point validity is B3.

**The final full node lane is red.**

- It is red only on the fs-blockstore timeout, which is register row A14.
- A comparison of that case alone, at HEAD and at the base sources, shows no difference that
  this batch caused.

## Commits

| Commit | Rows | What |
|--------|------|------|
| `83bc6de3` | A1, A2, A3 | `reach-hosts.ts`: the Punycode A-label check, plus `hostMatchesPattern` and `intersectPair` fail closed. `naming.ts`: `accept` refuses a malformed host list in two stages. `naming.test.ts`: the cases |
| `c36030f2` | A9 | `capability.ts`: `verifyChain` refuses a malformed link in two stages. `capability.test.ts`: the cases |
| `832b2f19` | A2 | the `xn---a` row |
| `e6e7b66e` | A19, A2 | a chain, link, record or delegation that is not an object is refused by name. The A2 table notes now say what the reference measured. Two stale comments in `capability.ts` are fixed |
| `19e3cb0e` | A2 | the `xn--9999999999a` row |
| `eba0945c`, `68b857b6` | docs | the register and the first version of this report |

**How every commit was made.**

- It went through `.githooks/pre-commit`, and all 9 cheap guards passed (422/422 tests).
- It was made by explicit paths, and `git show --stat` listed only my files.

## The fixes

### A2: an `xn--` label is validated as Punycode (`reach-hosts.ts`)

**The rule.** A label that starts with `xn--` must pass three checks:

- its RFC 3492 Punycode decodes;
- the decoded name holds no C1 control (U+0080 to U+009F);
- encoding the decoded name gives back exactly the label.

If any check fails, the label is refused as the new `HostListRefusal` arm `bad-a-label`.

**Where it applies.** The check runs inside `labelRefusal`, so all of these inherit it:

- `canonicalHostPatterns` and `isCanonicalHostList`;
- both decoders;
- `signName`, `delegate` and `parseDelegation`;
- the A1, A3 and A9 checks below.

**Portability.**

- **Pure, with the same result on every engine.** The code is integer arithmetic over code points
  only. It uses no `URL`, `normalize`, `Intl` or `\p{…}`.
- **Why a URL round trip was not used.** On Node 24, `new URL('https://xn--a.example/').hostname`
  returned the input unchanged for valid and invalid A-labels alike. So it does not discriminate,
  and browsers are not bound to agree with it. `node:url` is Node-only, and `@o2/core` runs in
  the browser.

**Cross-checked on 2026-11-21, row by row, against Node 24.**

- Every "decodes to" note in the test table is what `node:punycode`'s `decode` returns.
- Every row the table refuses either throws in `node:punycode` or is left unchanged by
  `url.domainToUnicode`.
- The reverse does not hold. `domainToUnicode` also leaves three rows unchanged that this table
  accepts:
  - `xn--6a`, which decodes to U+00A0;
  - `xn--dn32g`, which decodes to U+10FFFF;
  - `xn--a-ecp`, which decodes to `a` U+2488.
- These three are the **named limit**. This batch does NOT check IDNA code-point validity, because
  that needs a Unicode table and engines ship different table versions. It is recorded as **B3**
  for an owner ruling.
- An earlier version of this report and of the test comment said the reference disagreed on "two"
  rows. That was a claim made before the rows had been run. `e6e7b66e` corrected it after the
  run above.

**Rows with no Punycode rule of their own.** `xn--` and `xn--ab-` end in `-`, so `bad-label`
already refuses them. Two rows pin this.

### A1: `hostMatchesPattern` fails closed (`reach-hosts.ts`)

- The signature is unchanged.
- The function returns `false` in three cases. Each is its own line:
  - `host` is a wildcard;
  - `entryRefusal(host) !== null`;
  - `entryRefusal(pattern) !== null`.
- **Extended to `intersectPair`.** Its wildcard/wildcard arm never calls `hostMatchesPattern`, so
  it refuses a non-canonical pattern itself. Before the fix, `intersectHostPatterns(['*..example.com'],
  ['*.example.com'])` returned `['*..example.com']`.
- **Callers.** Only `intersectPair` calls it, plus the tests. Every non-wildcard pattern that
  `intersectPair` passes as the host is canonical, so no output for a canonical input changed.

### A3: `SignedNameResolver.accept` holds a record to the decoders' rule (`naming.ts`)

The check runs in two stages.

1. **Before `payloadOf`.** A `wantedHosts` that is not a list of strings is refused as
   `bad-host-list` / `not-a-list`. Before the fix, `new Set(7)` threw a `TypeError`.
2. **After the signature verifies.** The list is refused as `bad-host-list` in two cases:
   - the record lacks `wantsNetworkReach: true` (`without-network-reach`);
   - the list is not canonical (`not-canonical`).

**Why the second stage comes after the signature.**

- A host that was altered after signing must still read as `bad-signature`.
- It also keeps `payloadOf`'s sort observable. The same-set control now asserts `bad-host-list`,
  and if the sort is planted out it reads `bad-signature` (P17).

### A9: `verifyChain` refuses a malformed link and never throws (`capability.ts`)

1. **Before `payloadOf`.** A field whose type `payloadOf` cannot hash is refused as
   `malformed-link`, with `field` set to the field. These are the cases:
   - `abilities` is not a list of strings;
   - `hosts` is not a list of strings;
   - `subject` is not a non-null, non-array object with string values.
2. **After the signature verifies.** A link is refused as `bad-reach-scope` in three cases:
   - `hosts` is not canonical;
   - `subject` is not exactly one of `moduleCid` or `publisher` with a non-empty string;
   - either field is on a link without `'reach'`.

**Presence is not checked.** A reach link with no hosts and no subject still verifies, as 47-13
needs.

### A19: a value that is not an object (`capability.ts`, `naming.ts`)

These cases were found by a probe in this batch and measured to throw.

| Input | Threw before the fix | Refused now as |
|-------|----------------------|----------------|
| `verifyChain([null])` | `TypeError` reading `issuer` | `malformed-link`, field `link` |
| `verifyChain(null)` | `TypeError` reading `length` | `empty-chain` |
| `verifyChain({})`, when the owner key is the audience | `TypeError: chain.reduce is not a function` | `empty-chain` |
| `accept(null)` | `TypeError` | the new arm `malformed-record`, field `record` |
| a record with `delegation: null` | `TypeError` reading `root` (anchor signer) or `delegate` (delegate signer) | `malformed-record`, field `delegation` |
| a record whose `delegation` is a string or a list | `NotEncodableError` | `malformed-record`, field `delegation` |

**Not closed:** a non-finite `expiresAt` or `version` still throws `NotEncodableError`. Both
functions document that throw as intentional, so the question has moved to **B4**.

**Comments fixed in the same commit.** The `payloadOf` comment and `verifyChain`'s "Checks, in
order" docblock in `capability.ts` now name the new checks.

## The cases

All the new cases are table cases. Each one collects every row whose result differs, and then
asserts that the collected list is `[]`. So a plant reports every row it flips, not just the first.

| Case | File | Rows |
|------|------|------|
| `[47-GAPS A2] validates an xn-- label as Punycode…` | naming.test.ts | **25** literal rows, counted in the file. Valid A-labels: an astral `xn--ls8h`, two A-labels in one name, one under a wildcard. Each decoder refusal. The C1 boundary pair: U+009F refused, U+00A0 accepted. The three named-limit rows. Two `bad-label` rows. Two overflow rows |
| refusal-arm case | naming.test.ts | adds a `bad-a-label` row; the every-arm list now has 11 arms |
| `[47-GAPS A1] matches nothing…` | naming.test.ts | 8 refusing rows, 3 matching controls, 3 intersection lines |
| `[47-GAPS A3] refuses, by name and without throwing…` | naming.test.ts | a hand-signed control, then 8 rows. Hand-signed with `encodeCanonical` + `ed25519.sign`, so the signature really verifies |
| `[47-GAPS A19] refuses a record or a delegation that is not an object…` | naming.test.ts | a control, then 7 rows, including a null delegation under a signer that is not an anchor |
| same-set control, rewritten | naming.test.ts | asserts `{ kind: 'bad-host-list', name: 'hosts2', problem: 'not-canonical' }` |
| `[47-GAPS A9] refuses a malformed hosts, subject or abilities by name, and never throws` | capability.test.ts | a hand-signed control, 2 A19 `link` rows, 9 `malformed-link` rows, 9 `bad-reach-scope` rows, and 8 "not a list" chain readings (4 values under 2 option sets) |
| same-set control, rewritten | capability.test.ts | asserts `bad-reach-scope` |

## Mutation readings

### Method

- **I was the only writer.** A script checked that `git status --porcelain` was clean on the three
  source files before each plant.
- **One plant at a time.** Each plant was one exact replacement, and its find text occurs once.
- **The run.** Each run was `npx vitest run --project node` over `naming.test.ts`,
  `capability.test.ts` and `protocol.test.ts`.
- **The restore.** Each plant was restored by the exact inverse replacement. The file was then
  compared byte for byte with a snapshot taken immediately before the plant, using Python's
  `filecmp.cmp(shallow=False)`, which is not the `cmp` binary. **Equal on every plant.**
- **Which tree the readings come from.**
  - P1 to P32 and the joint plants J1 to J6 were run at `e6e7b66e` (114 tests).
  - J2 and J8 were run again with the `xn--9999999999a` row in the working tree, before
    `19e3cb0e` committed that same content. The J2 reading below comes from that run.
  - The first pass, at `c36030f2` before A19 existed, gave the same verdict for every plant it had.
- **Not in the ledger.** None of these plants went into `mutation-ledger.ts`. The three edited
  source files hold no ledger `find` line, and `mutation-guard.node.test.ts` was green in every
  hook run.

### Red, with the observed text

| # | Plant | EXIT | Observed |
|---|-------|------|----------|
| P1 | A2: C1 range check disabled | 1, 4 failed | `["xn--a.example"]: expected true to be false` (arm case); 4 rows of the A2 case; A3 `an invalid A-label: got ok, expected not-canonical`; A9 `hosts an invalid A-label: got ok, expected bad-reach-scope hosts not-canonical` |
| P2 | A2: surrogate check | 1, 1 failed | `xn--ib9b.example (decodes to U+D800, a surrogate): got ok, expected bad-a-label`; the same for `xn--zy0c` |
| P3 | A2: U+10FFFF bound | 1, 1 failed | `xn--en32g.example (decodes to U+110000, past the last code point): got ok, expected bad-a-label` |
| P9 | A2: the label hook | 1, 4 failed | the same four cases as P1 |
| P10 | A1: wildcard host | 1, 1 failed | `*.a.example.com under *.example.com: expected false`; `*.example.com under *.example.com: expected false` |
| P11 | A1: non-canonical host | 1, 1 failed | `..example.com under *.example.com: expected false`; the same for `x..example.com`, `evil.com/.example.com` and `user@x.example.com` |
| P12 | A1: non-canonical pattern | 1, 1 failed | `a.com under *.com: expected false` |
| P13 | A1: `intersectPair` guard | 1, 1 failed | `expected [ '*..example.com' ] to deeply equal []` |
| P14 | A3: stage 1 | 1, 1 failed | `a number: got threw TypeError: number 7 is not iterable (cannot read property Symbol(Symbol.iterator)), expected not-a-list`; `a list holding a number: got bad-signature`; `a string: got bad-signature` |
| P15 | A3: `without-network-reach` | 1, 1 failed | `hosts without the reach declaration: got ok, expected without-network-reach`; `hosts beside wantsNetworkReach: false: got ok` |
| P16 | A3: `not-canonical` | 1, 2 failed | the same-set control, `expected true to be false`; `a wildcard over one label: got ok, expected not-canonical`; `an empty list: got ok`; `an invalid A-label: got ok` |
| P17 | 47-02 P9 re-plant: `payloadOf` hashes `wantedHosts` as given | 1, 1 failed | `expected { kind: 'bad-signature', … } to deeply equal { kind: 'bad-host-list', … }` |
| P18 | A9: the whole `malformed-link` field guard | 1, 1 failed | 9 rows, including `subject null: got threw TypeError: Cannot use 'in' operator to search for 'moduleCid' in null` and `abilities a number: got threw TypeError: delegation.abilities is not iterable` |
| P19 | A9: `abilities` type | 1, 1 failed | `abilities a number: got threw TypeError: delegation.abilities is not iterable`; `abilities a string: got bad-signature` |
| P20 | A9: `hosts` type | 1, 1 failed | `hosts a number: got threw TypeError: number 7 is not iterable …`; `hosts holding a number: got bad-signature`; `hosts a string: got bad-signature` |
| P21 | A9: `subject` is a record | 1, 1 failed | `subject null: got threw TypeError: Cannot convert undefined or null to object`; `subject a string: got threw TypeError: Cannot use 'in' operator …`; `subject a list: got bad-signature` |
| P22 | A9: `subject` values are strings | 1, 1 failed | `subject value a number: got bad-signature, expected malformed-link subject` |
| P23 | A9: the whole `bad-reach-scope` guard | 1, 2 failed | the same-set control, `expected 'ok' to be 'bad-reach-scope'`; 9 rows |
| P24 | A9: hosts without reach | 1, 1 failed | `hosts on an execute link: got missing-ability, expected bad-reach-scope hosts without-reach` |
| P25 | A9: hosts not canonical | 1, 2 failed | the same-set control; `hosts a wildcard over one label: got ok`, `hosts empty: got ok`, `hosts an invalid A-label: got ok` |
| P26 | A9: subject without reach | 1, 1 failed | `subject on an execute link: got missing-ability, expected bad-reach-scope subject without-reach` |
| P27 | A9: subject not canonical | 1, 1 failed | `subject with neither key: got ok`; `… an empty value: got ok`; `… both keys: got ok`; `… an unknown key: got ok` |
| P28 | 47-07 P4 re-plant: `payloadOf` hashes `hosts` as given | 1, 1 failed | `expected 'bad-signature' to be 'bad-reach-scope'` |
| P29 | A19: the chain is a list | 1, 1 failed | `null (owner is the audience): got threw TypeError: Cannot read properties of null (reading 'length')`; `{} (owner is the audience): got threw TypeError: chain.reduce is not a function`; `{} (owner is not the audience): got wrong-audience`; 8 readings |
| P30 | A19: the link is a record | 1, 1 failed | `link null: got threw TypeError: Cannot read properties of null (reading 'issuer'), expected malformed-link link`; `link a string: got wrong-root` |
| P31 | A19: the record is an object | 1, 1 failed | `null: got threw TypeError: Cannot read properties of null (reading 'delegation'), expected malformed-record record`; `a string: got untrusted-signer`; `a list: got untrusted-signer` |
| P32 | A19: the delegation is an object | 1, 1 failed | `delegation null: got threw TypeError: Cannot read properties of null (reading 'root')`; `delegation a string: got threw NotEncodableError: name record not encodable: …`; `delegation null under a delegate: got threw TypeError: … (reading 'delegate')` |

### The five decoder lines that are green alone

**Which line refuses each row first.** This was measured with a scratchpad copy of the decoder
in which each `return null` records its name:

| First line to refuse | Rows |
|----------------------|------|
| run end | `xn--bcher-kva9`, `xn--zzzzzzzzzzzz` |
| invalid digit | `xn---x`, `xn---a` |
| overflow on `i` | `xn--99999999`, `xn--9999999999a` |
| surrogate | `xn--ib9b`, `xn--zy0c` |
| U+10FFFF bound | `xn--en32g` |
| C1 control | `xn--a`, `xn--5a`, `xn--abc` |

**No table row reaches the `w` overflow check first.** With the `i` overflow check and the bound
also removed, the probe saw `w` fire first on `xn--999999999`, which is not a table row.

| # | Plant | EXIT | What carries it |
|---|-------|------|-----------------|
| P4 | the round-trip compare | 0 | The invalid-digit check. In 3 000 000 random lower-case LDH labels, 1 195 142 decoded and none failed the round trip. **J1** (the round trip and the invalid digit check, planted out together): **EXIT=1**, `xn---a.example (a leading "-" where a digit belongs; without that check, it decodes and fails the round trip): got ok, expected bad-a-label` |
| P7 | the invalid-digit check | 0 | The run-end check carries `xn---x`, and the round trip carries `xn---a`. J1 is the joint reading |
| P8 | the run-end check | 0 | The invalid-digit check: `charCodeAt` past the end is `NaN`, and `digitValue(NaN)` is 36. **J3** (the run-end and invalid-digit checks, planted out together): EXIT=0. I did not measure which line then refuses `xn--bcher-kva9` and `xn--zzzzzzzzzzzz`. My guess was the `w` overflow check |
| P5 | the overflow check on `i` | 0 | The U+10FFFF bound: an `i` above 2^31 makes `n` exceed 2^31/64. **J5** (P5 again): EXIT=0. **J6** (the bound and the `i` check, together): EXIT=1, but only on `xn--en32g`, which P3 alone already flips. So J6 is not evidence about the `i` check |
| P6 | the overflow check on `w` | 0 | **J8** (both overflow checks, together): EXIT=0, so the bound refuses both overflow rows. **J2** (the bound and both overflow checks, together, run after `19e3cb0e`): **EXIT=124**. The run was killed at the 120 s limit because decoding `xn--9999999999a` never returned. So the three bounds together keep the decoder from running forever, and no one of them is needed alone |

**Not isolated.** Each joint plant held two or three plants at once on purpose. It shows that the
group is not empty, and it does not show that each member is needed.

## The two literals

- **Untouched.** `git diff ae2c75b8 HEAD -- packages | grep -c "35c6178e\|797f443c\|f8b1d88f"`
  returns `0`.
- **Green in every run.** These are the 120550c1 name literal and the 707ec0e literal in
  `naming.test.ts`, and the 120550c1 delegation literal in `capability.test.ts`.

## Lane readings

### Build and browser

| Command | Result |
|---------|--------|
| `npx tsc --noEmit -p .` | EXIT 0 at `c36030f2`, `e6e7b66e` and `19e3cb0e` (after the last code commit) |
| `npx vitest run --project browser naming.test.ts capability.test.ts` at `19e3cb0e` | **EXIT=0**, 231 passed. chromium, firefox and webkit each ran 48 naming and 29 capability tests. It was also EXIT=0 before `83bc6de3` (228) and at `832b2f19` (228) |

### Full node lane

| Commit | Run | EXIT | Failed | Counts | `real` / `user` / `sys` |
|--------|-----|------|--------|--------|-------------------------|
| `832b2f19` | 1 | 1 | fs-blockstore | 4118 passed, 46 skipped | 147.75 / 1869.05 / 581.67 |
| `832b2f19` | 2 | 1 | fs-blockstore | 4118 passed, 46 skipped | 139.65 / 1868.01 / 545.50 |
| `832b2f19` | 3 | **0** | none | 4120 passed, 45 skipped | 136.69 / 1862.93 / 545.34 |
| `19e3cb0e` | 4 | 1 | 3 specs, listed below | 4117 passed | 154.53 / 1872.06 / 556.49 |
| `19e3cb0e` | 5 | 1 | fs-blockstore | 4118 passed, 47 skipped | 138.62 / 1899.69 / 546.78 |
| `19e3cb0e` | 6 | **1** | fs-blockstore | 4120 passed, 45 skipped | 147.99 / 1901.44 / 597.23 |

**Run 4's three failures:**

- `admission-agents`: *"the reader OPENED a connection to the unadmitted arm"*;
- `certificate-verification`: *"enrollment … rpc … timed out after 30000ms"*;
- `sovereign-arm`: *"bench exited with 1"*.

Run alone together, the three gave EXIT=0, 12/12. None of the three failed in runs 5 and 6.

**Final lane reading: EXIT=1 (run 6, at the final code commit `19e3cb0e`).** The one failure is
`fs-blockstore.node.test.ts` › *"does not count the identity, provider or certificate files as
blocks"*, `Test timed out in 5000ms`.

**Attribution, by measurement:**

- **The case is A14's.** Register row A14 lists the same case and the same timeout four times
  before this batch, and 47-07 also recorded it.
- **It runs near its budget even when green.** In the lane runs where it passed, the case took
  4222 ms (run 3) and 3557 ms (run 4), against a 5000 ms budget. Alone it takes 1.4 to 2.3 s.
- **Alone, HEAD against base.** I ran the case alone 5 times per arm. For the base arm I swapped
  `reach-hosts.ts`, `naming.ts` and `capability.ts` for their `ae2c75b8` versions, and then put
  them back, with `cmp` showing 0 for all three and `git status` clean.

  | Arm | Five readings |
  |-----|---------------|
  | HEAD | 1492, 1576, 1634, 1610, 1389 ms |
  | base | 1386, 1947, 2039, 2080, 2093 ms |
  | HEAD again | 2032, 2137, 2264, 2239, 2317 ms |

  The two HEAD arms bracket the base arm. The numbers drift with host load, and they show no
  slowdown that this change caused.
- **What the case does.** It runs two `loadOrCreateSealedSeed` calls. It reaches `@o2/core` only
  through the barrel import, and it calls none of the functions this batch changed.

**Why the lane was not re-run again.** The brief forbids re-running in the hope that the result
changes. The red is attributed and left in place.

**Skip counts moved between 45, 46 and 47.** The diff of runs 2 and 3 names
`late-combine.node.test.ts` (`2 skipped` against `1 skipped`). That is a runtime skip gate in a
file this batch does not touch. I did not read why it fired.

## Deviations

1. **[Rule 2] `abilities` added to A9's type guard.** It threw the same `TypeError` (P19).
2. **[Rule 2] A1 extended to `intersectPair`'s wildcard/wildcard arm** (P13).
3. **[Rule 2] A19 closed in this batch.** It was found here, and it lies in this batch's files
   (P29 to P32).
4. **Two same-set controls inverted** from "verifies" to "refused by the new arm". They still pin
   the sort (P17, P28).
5. **A9 also enforces the canonical rule** after the signature, which matches A3. Presence policy
   was left alone.

## Not met, or not this batch's

- **IDNA code-point validity is not checked.** This is B3, an owner ruling. The rows are
  `xn--6a`, `xn--dn32g` and `xn--a-ecp`.
- **The `NotEncodableError` throw stays.** A non-finite `expiresAt` in `verifyChain`, or a
  non-finite `version` in `accept`, still throws it, as both functions document. This is B4, an
  owner ruling.
- **No table row isolates the `i` or `w` overflow check.** They are green alone, and only the
  three bounds together are proved (J2).
- **The fs-blockstore timeout is A14's**, and it keeps the final lane red.
- **No requirement is marked complete.**
