---
phase: 47-who-may-grant-network-reach-its-scope-and-the-integrity-lane
plan: 07
subsystem: capability-chains
status: complete
tags: [cap-02, delegation, reach, signed-format, codec, signature-literal]
requires:
  - phase: 47-02
    provides: "reach-hosts.ts (canonicalHostPatterns, isCanonicalHostList, describeHostListRefusal) and the 120550c1 literal route"
provides:
  - "Ability 'reach'; type ReachSubject; optional signed Delegation.hosts and Delegation.subject"
  - "DelegationScopeError and DelegationScopeRefusal in capability.ts (not on the barrel)"
  - "delegationToValue / parseDelegation carry 'reach', hosts and subject"
  - "a pre-change delegation signature literal, captured from capability.ts at 120550c1"
affects:
  - "47-13 (verifyReachGrant: every link carries hosts, intersection over links, link 0 names a subject, subject matched against the verified record)"
tech-stack:
  added: []
  patterns:
    - "spread-omit on `=== undefined` for both new fields in payloadOf, delegationToValue and parseDelegation"
    - "payloadOf sorts and de-duplicates hosts but never validates (verifyChain calls it above its try on unverified links)"
    - "subject is encoded key by key, one spread per present key, so an added key changes the signed bytes"
    - "one shared helper (unsignedLink) validates the scope for both signing arms before signing"
key-files:
  created: []
  modified:
    - packages/core/src/capability.ts
    - packages/core/src/capability.test.ts
    - packages/net/src/protocol.ts
    - packages/net/src/protocol.test.ts
decisions:
  - "Format only. 'Every link carries hosts', 'link 0 names a subject' and the intersection are NOT enforced by delegate or parseDelegation: they are 47-13's verification policy, and 47-13 must still be able to build a reach link without hosts and without a subject to test its refusals"
  - "verifyChain is unchanged, byte for byte"
  - "unsignedLink keeps every other field as the caller gave it, in the caller's order, the same as the `{ ...fields, issuer }` it replaced; only hosts and subject are rebuilt (canonical host list; subject rebuilt from its one key), and a `hosts: undefined` does not become an own key"
  - "Subject validation is the plan's: exactly one key, `moduleCid` or `publisher`, its value a non-empty string. A publisher is not checked to be 64 hex characters and a moduleCid is not parsed as a CID"
  - "DelegationScopeRefusal has three arms: without-reach (names the field), hosts (carries the HostListRefusal), bad-subject"
  - "The DelegationSigner docblock said capability.ts has 'exactly three imports'. It now has two more import lines, both from reach-hosts.ts, which imports nothing; the comment says so"
metrics:
  duration: "no start time was recorded; base commit 8ed62871 21:50:24 to last code commit 718f419b 21:58:30 is 8 min 06 s, first to last code commit (21:53:57 to 21:58:30) is 4 min 33 s, local, 2026-11-20; plus two full node lanes and this summary"
  completed: 2026-11-20
actuals:
  size_chars_over_4: 7707  # 30829 chars of `git diff 8ed62871 718f419b -- packages` / 4; key renamed because the vocabulary guard refuses the template's word
  tasks: 2
  commits: 3  # git rev-list --count 8ed62871..718f419b; this SUMMARY's own docs commit is not counted
plan_head_before: 8ed628719a40ca43956c4f6685c07b623abddaa7
plan_head_after: 718f419b2e0d40d1e2a80e2fc4e0964d8a047f1a
requirements-completed: []  # CAP-02 is advanced, not completed: the chain policy over this format is 47-13's
---

# Phase 47 Plan 07: The Reach Delegation Format Summary

An operator's reach grant is now an ordinary `Delegation` with the ability `'reach'` and two
optional signed fields: `hosts` (CAP-03 canonical form, wildcards included) and `subject`
(`{ moduleCid }` or `{ publisher }`). Both are spread-omitted, so a delegation signed before them
still verifies. A literal captured from `capability.ts` at `120550c1` pins this. The wire codec
carries both fields in both directions, and a parsed reach chain re-verifies through the
unchanged `verifyChain`.

## What was built

- **`capability.ts`**
  - `Ability` is now `'execute' | 'read' | 'delegate' | 'reach'`, and its docblock names reach.
  - New type `ReachSubject`. New optional fields `Delegation.hosts` and `Delegation.subject`,
    each with a docblock.
  - `payloadOf` gets two spreads after `expiresAt`. `subjectValue` writes each present key.
  - `unsignedLink` is used by both `delegate` and `delegateWith`. It throws `DelegationScopeError`
    when hosts are not canonical or are empty, when the subject is malformed, or when either
    field is present without `'reach'`. It stores the canonical host list.
- **`protocol.ts`**
  - `delegationToValue` emits both fields under spread-omit, through `reachSubjectToValue`.
  - `parseDelegation` accepts `'reach'`. It checks hosts with `isCanonicalHostList` and copies
    them without repair. It checks the subject with `parseReachSubject`: one key, a non-empty
    string. It returns `null` for the link, and so for the frame, when a field is malformed or
    is present without `'reach'`.
  - The ledger lines M26, L4, XW4 and NR1 are untouched. Every change is on new lines, and
    `mutation-guard.node.test.ts` is green.

## Barrel exports

None. `packages/core/src/index.ts` is not in this plan's `files_modified` and was not touched.

| Symbol | Barrel | Note |
|--------|--------|------|
| `DelegationScopeError`, `DelegationScopeRefusal`, `ReachSubject` | none | Tests import them from `./capability.ts`. `protocol.ts` names the subject type as `NonNullable<Delegation['subject']>` |

The `Ability` value and the two `Delegation` fields reach `@o2/net` through the existing
`Delegation` / `Ability` barrel exports. No new symbol went on the barrel.

## Tasks and commits

| Task | Commit | Kind | What |
|------|--------|------|------|
| 1 | `e4163387` | test (RED) | wire round trip of a reach link that has hosts and a subject; it re-verifies through verifyChain, and a swapped host is `bad-signature`. Observed RED: `parseRequest` returned `null`, `1 failed / 32 passed (33)` |
| 1 | `a58b4035` | feat (GREEN) | the ability, the fields, payloadOf, the shared validation, both wire halves. `244 passed (244)` across the three verify files |
| 2 | `718f419b` | test | the CAP-02 describe block (7 cases, including the 120550c1 literal) and 4 wire cases (control, 14 malformed edits, the without-reach split, an absent-field encode) |

**Tracer gate (Task 1).** `<verify>` is automated only. It was re-run at `a58b4035` and gave
`EXIT=0`, `244 passed`, so expansion continued.

**Task 2 was written after the code.** Task 1's GREEN already contained the validation that
Task 2's cases test, so those cases were never seen RED against missing code. The mutation
plants below stand in for that RED.

## The literal

- **120550c1** (new): `797f443c5c7c00b19b298d65416228ea227d2f8154961dd66c4a895eaa4194b6f4043df131110ab1fa5bad1cbaf0d48db96021a985850ad54461054678054301`,
  issuer `4508a07aa941707f3eb2db94c8897a80b2c1197476b6de213ac273df7d86c4ff`.
  - Fixture: issuer seed `0x2b`×32; audience = the hex public key of seed `0x2c`×32;
    `ownerId: 'pre-reach-fixture'`; `abilities: ['execute', 'delegate']`;
    `expiresAt: 2_000_000_000_000`.
  - Captured before any edit to `capability.ts`. `git show 120550c1:packages/core/src/capability.ts`
    was written into `packages/core/src/`, and `grep -c "hosts\|subject\|'reach'"` on it gave 0.
    A temporary script ran it under `node --experimental-strip-types`.
  - Both temporary files were deleted, and `git status --porcelain packages/core/src/` was empty.
  - `git diff --stat 120550c1 HEAD -- packages/core/src/capability.ts packages/core/src/canonical`
    was empty that day.
  - Today's `delegate` gives the same signature. The case also asserts that the link has no
    `hosts` or `subject` own key.

## Mutation readings

- Each plant was the only plant in the tree, and I was the only writer.
- Each run covered `capability.test.ts` and `protocol.test.ts`.
- Each plant was restored by the surgical inverse of its edit and checked with `cmp` against a
  snapshot taken just before the plant. `CMP=0` every time.

| # | Plant | Reading |
|---|-------|---------|
| P1 | `payloadOf`: `hosts === undefined \|\| true` | EXIT=1, 2 failed: alter/add/strip case, wire round trip |
| P2 | `payloadOf`: `subject === undefined \|\| true` | EXIT=1, 1 failed: alter/add/strip case |
| P3 | `subjectValue` drops `publisher` when `moduleCid` is present | EXIT=1, 1 failed: alter/add/strip case. Re-planted to read the row: `expected 'publisher added beside the moduleCid:…' to be 'publisher added beside the moduleCid:…'`, `CMP=0` again |
| P4 | `payloadOf` hashes hosts as given (no sort, no de-duplication) | EXIT=1, 1 failed: the same-set-reordered control |
| P5 | `parseDelegation`: no reach check on `hosts` | EXIT=1, 1 failed: hosts alone / subject alone without reach |
| P6 | `delegationToValue` drops `hosts` | EXIT=1, 3 failed: control, wire round trip, without-reach split |
| P7 | `unsignedLink`: no reach check on `hosts` | EXIT=1, 2 failed: the `delegate` refusal case and the signer-arm case |
| P8 | `parseDelegation` checks `Array.isArray` only on hosts | EXIT=1, 1 failed: malformed-field case |
| P9 | `parseReachSubject`: no `keys.length !== 1` check | EXIT=1, 1 failed: malformed-field case |
| P10 | `parseDelegation`: no reach check on `subject` | EXIT=1, 1 failed: hosts alone / subject alone without reach |
| P11 | `payloadOf` encodes an absent host list as `hosts: []` | EXIT=1, 1 failed: the 120550c1 literal case |

**Not isolated**
- **Table cases stop at their first failing row.** The alter/add/strip, `delegate` refusal and
  malformed-field cases are each one `it` with a loop. P2, P3, P8 and P9 show that the case
  catches the plant. They do not show that every other row would catch it alone.
- **P9's first run did not report.** My script's inverse refused, because the replacement text
  also occurred in the restored line. The plant was restored by hand (`diff` against the snapshot
  showed only the one removed line, then `CMP=0`), and P9 was planted again in a form that
  restores cleanly. The reading above is from that second plant.
- **Not recorded in the ledger.** No plant was added to `mutation-ledger.ts`, because this plan
  does not list that file.

## Verification

| Command | Result |
|---------|--------|
| `npx tsc --noEmit -p .` | EXIT 0 at `a58b4035` and at `718f419b`. Not run at the RED commit `e4163387`, which cannot typecheck: its test names `hosts` and `subject` before the type had them |
| `npx vitest run --project node packages/net/src/protocol.test.ts packages/core/src/capability.test.ts packages/node/src/mutation-guard.node.test.ts` | EXIT 0, 244 passed at `a58b4035`; 255 passed at `718f419b` (verbose run, the title `CAP-02 - an operator grants reach through an ordinary delegation` is in the output) |
| `grep -c "'reach'"` capability.ts / protocol.ts | 7 / 3 (needed >=1 each) |
| `grep -c 120550c1 packages/core/src/capability.test.ts` | 3 |
| Second `Delegation` codec? `grep -rn "as Delegation\|as readonly Delegation\|parseDelegation\|delegationToValue" packages/*/src`, non-test files | Only `protocol.ts` (the codec) and two `as Delegation` reads inside `verifyChain`. Every other non-test file that names `abilities` with a delegation calls `delegate(...)` (`capability-fixture.ts`, `bin/bench.ts`, `bin/agent.ts`, `dispatch-chain.ts`). No second codec rebuilds a `Delegation` field by field |
| `git status --porcelain packages/core/src/` after capture | empty |
| Full node lane, run 1 at `718f419b` | **EXIT=1**: `1 failed / 4101 passed / 46 skipped (4148)`. The failure is `fs-blockstore.node.test.ts` "does not count the identity, provider or certificate files as blocks", `Test timed out in 5000ms`. Re-run alone: EXIT 0, 6/6. `real 118.78 user 1824.35 sys 532.86` |
| Full node lane, run 2 at `718f419b` | **EXIT=0**: `274 passed / 5 skipped` files, `4101 passed / 47 skipped (4148)` tests. `real 119.17 user 1828.43 sys 550.47`, `(user+sys)/real` 19.9; host load/core 1.53 before, 2.07 after |

**Final lane reading: EXIT=0 (run 2).**
- **Run 1's red is not attributed by measurement.** It is a 5 s timeout in a filesystem spec
  that does not import a changed file directly. It does reach `protocol.ts` through its
  `@o2/net` import. The timed-out case awaits a dynamic `import('./identity-store.ts')`, and it
  passed alone. That makes it
  load-sensitive. It is not proof that this plan did not cause it.
- **The skip count moved.** Run 2 counts 47 skipped against run 1's 46, with 4101 passed in
  both. A diff of the two logs' per-file lines names it: `speculation-agents.node.test.ts` reads
  `(6 tests)` in run 1 and `(6 tests | 1 skipped)` in run 2. That file has a `ctx.skip()` behind
  its "reconstruction drifted" gate. I did not read why the gate tripped
  in run 2.

## What was NOT met, or is not this plan's

- **CAP-02 is not complete.** This plan does not enforce the chain rules "every link carries
  hosts", "link 0 names a subject", the intersection over links, or the match of the subject
  against the verified record. Those are 47-13's `verifyReachGrant`. A reach link without hosts
  or without a subject is accepted by `delegate`, by `parseDelegation` and by `verifyChain` on
  purpose.
- **No caller.** No node yet consumes a reach chain. Nothing in `fabric-node.ts` or
  `browser-node.ts` reads `hosts` or `subject`.
- **The browser and e2e lanes were not run.** This plan's files run in the node project.
- **Caveat for 47-13: build reach links only through `delegate` or `parseDelegation`.**
  `payloadOf` uses `in` on `subject`. A `subject` that is not an object, such as `null` or a
  string, therefore makes `verifyChain` throw a `TypeError` above its `try`, where a
  `bad-signature` refusal would be expected. Both constructors refuse such a subject. A chain
  cast straight from loaded JSON does not go through either of them.

## Deviations from Plan

- **[Rule 2] One added refusal arm.** A subject with neither key, or with an empty value, also
  throws `bad-subject` at signing. The plan lists only "both keys". This follows the plan's parse
  rule ("exactly one of the two keys, each a non-empty string").
- **[Rule 2] Extra wire cases beyond the plan's five.** These are: duplicated hosts, empty hosts,
  a non-string host, `*.com`, both subject keys, no subject key, an empty subject value, a
  subject that is not a record, and `'reach'` edited out of a link that carries both fields.
  Also an unedited control and an absent-field encode check.
- **Precondition, isolation clause.** This ran on the main working tree, not in a linked
  worktree, under the executor brief's sequential mode (ISOLATION=none). I was the only writer.

## Threat model

- **T-47-16** is mitigated. P1, P2, P3 and the alter/add/strip case show that both fields are
  inside the signature.
- **T-47-17** is mitigated. P5, P8, P9 and P10 show that the parser refuses malformed fields and
  never repairs them.
- **T-47-18** is mitigated. A scope without `'reach'` is refused at signing (P7) and at parse
  (P5, P10).
- **No new surface.** There is no endpoint, file access or barrel export beyond the plan's
  threat model.

## Self-Check: PASSED

- The modified files exist: `packages/core/src/capability.ts`, `capability.test.ts`,
  `packages/net/src/protocol.ts` and `protocol.test.ts`.
- Each of the commits `e4163387`, `a58b4035` and `718f419b` is an ancestor of HEAD.
