---
phase: 47-who-may-grant-network-reach-its-scope-and-the-integrity-lane
plan: 09
subsystem: net reduce, node bins, browser demo, demo library, core task worker
status: complete
tags: [cap-05, network-attested, consumer-review, reduce-job]
requires:
  - "47-04: the 'network-attested' arm of VerificationResult and submitJob's declaring-module branch"
provides:
  - "reduceJob refuses a network-attested partial by its class, its partition and the next phase's integrity lane"
  - "a recorded disposition for every non-test `status === 'agreed'` / `!== 'agreed'` site outside submit.ts (19 sites)"
affects:
  - "a follow-up plan: reduceSovereign's refusal for a network-reaching sovereign job does not name the class (truth 1 not met at that site, see Not met)"
actuals:
  size_chars_over_4: 1774  # added lines under packages/ over 6d2be079..8a6587cd (7094 chars / 4); SUMMARY not counted
  tasks: 3
  commits: 6  # git rev-list --count 6d2be079..8a6587cd: 5 code/test commits and the first SUMMARY commit dd36675c; this SUMMARY's correction commit is not counted
plan_head_before: 6d2be079275cdcc9bfe4eaabf60a8a3f2511c8b9
plan_head_after: 8a6587cdc4712d1191b93583bb127fe5f9ba5c44
tech-stack:
  added: []
  patterns:
    - "a disposition comment states why the class cannot arrive, naming the record submitJob reads it off"
key-files:
  created: []
  modified:
    - packages/net/src/reduce-job.ts
    - packages/net/src/reduce-job.test.ts
    - packages/net/src/reduce-sovereign.ts
    - packages/node/src/bin/agent.ts
    - packages/node/src/bin/bench.ts
    - packages/browser/demo/main.ts
    - packages/demo/src/job.ts
    - packages/core/src/executor/task-worker.ts
decisions:
  - "reduceJob refuses the whole reduce on the first network-attested shard. It does not skip it: a skip reports an answered shard as one that did not answer"
  - "No renderer needed a rendering change. Each leg is fed either by a fixed record that declares no network reach, or (main.ts runJob) by a record rebuilt from TabNameRecord, which has no wantsNetworkReach field. Each got a comment naming the reason"
  - "The sovereign sites are not unreachable by construction. CAP-01 refuses on the serving node, not on the requestor, so the comments say what happens when a node answers anyway"
requirements-completed: []
duration: 25min
completed: 2026-11-21
---

# Phase 47 Plan 09: The consumer review of every `status === 'agreed'` site Summary

**`reduceJob` now refuses a `network-attested` partial by its class and its partition, and names the next phase's integrity lane as what could let one in. The other 18 sites outside `submit.ts` each have a recorded disposition. Seventeen of them cannot receive a `network-attested` shard from the code that feeds them today, and each comment names the reason. The eighteenth, `reduceSovereign`, can receive one. It keeps such a shard out of the aggregate, but its refusal does not name the class: truth 1 is not met there (see Not met).**

CAP-05 is not marked complete here. 47-21 (re-observation) is still open against it.

## Performance

- Started 2026-11-21T06:29:45Z. Finished at about 06:55Z.
- Tasks: 3 of 3. Commits: 5 code and test commits, plus the first SUMMARY commit `dd36675c` and this correction.
- **Full node lane, final reading at `8a6587cd` (the final code commit): `EXIT=0`.** 274 passed, 5 skipped of 279 files; 4105 passed, 46 skipped of 4151 tests; `real 120.54`, `user 1822.42`, `sys 520.27`. The tree was not touched while it ran: the porcelain read `?? .serena/` only.
- **Two earlier lane runs at `43eb0600`, both `EXIT=1`, are recorded here and not counted:**
  - **Run 1 is void, and the cause is this agent.** 2 failed, 272 passed, 5 skipped of 279 files; 2 failed, 4104 passed, 45 skipped of 4151 tests; `real 118.98`, `user 1829.70`, `sys 528.81`. The reds were `bench-attestation` and `discover-arm`. Both read `?? .planning/phases/47-.../47-09-SUMMARY.md` beside `?? .serena/`, because the SUMMARY draft was written into the tree while the lane ran. Both specs snapshot `git status --porcelain` around themselves.
  - **Run 2** ran with the draft moved out of the tree. 1 failed, 273 passed, 5 skipped of 279 files; 1 failed, 4104 passed, 46 skipped of 4151 tests; `real 144.74`, `user 1810.07`, `sys 515.13`. The red was `fs-blockstore.node.test.ts` (`does not count the identity, provider or certificate files as blocks`, `Test timed out in 5000ms`), which the brief names as load-sensitive. **Alone it read `EXIT=0`, 6 of 6**, at `real 3.82`, `user 3.91`, `sys 0.68`. No plan file touches it.

## Task commits

| Task | Commit | What |
|------|--------|------|
| 1 (RED) | `ec1cc0b6` | `networkAttested()` fixture and three CAP-05 cases. Observed red on two cases: `expected 'no agreed shard produced a partial' to contain 'network-attested'`. The insufficient case was green (a pin) |
| 1 | `ff6e6a23` | the named refusal in `reduceJob`, and the `skipped` docblock |
| 2 | `13062690` | disposition comments in `agent.ts`, `bench.ts`, `browser/demo/main.ts` |
| 3 | `43eb0600` | disposition comments in `reduce-sovereign.ts`, `demo/src/job.ts`, `task-worker.ts` |
| 3 fix | `8a6587cd` | `reduce-sovereign.ts` comment corrected: it names the refusal that actually fires |
| docs | `dd36675c` | the first version of this SUMMARY, which carried the wrong row 17 and Deviation 2 |

## What was built

- **`reduce-job.ts`.** A new branch before the unagreed skip. If a shard is `network-attested`, `reduceJob` returns `{ok: false}` with this reason:
  `shard N is network-attested: its module declared network reach, so one node answered it and nothing compared that answer. A verified reduce over it would claim more than its input carries; the integrity lane that could let such a partial into one is the next phase, not this one`.
  - The reason is ASCII only.
  - The unagreed branch, its text and the M53 certificate check are byte-identical.
  - `ReduceJobResult.skipped` now says it never holds a network-attested partition.
- **`reduce-job.test.ts`.** `describe('CAP-05 - a network-attested partial is not reduced in this phase')` is nested in the existing "names what it could not do" block, so it reuses that block's `opts`. It has three cases:
  - the refusal names the class, `shard 0`, `integrity lane` and `next phase`, and matches `/^[\x20-\x7e]+$/`;
  - when shard 0 is `insufficient` and shard 1 is network-attested, shard 1 is refused, not skipped;
  - an `insufficient` shard 0 alone still reads `no agreed shard produced a partial`.
- **The other six files get comments only.** No printed line changes for any class.

## The disposition table (19 sites)

The plan counted 18: 15 in Task 2's files and 3 in Task 3's. `reduce-job.ts` is Task 1's own site, which makes 19. A census of every non-test `.ts`, `.tsx`, `.mts`, `.mjs`, `.js` and `.cts` file in the repository, with `node_modules`, `dist`, `.planning`, `.serena` and `.git` excluded, finds the comparison in no file other than these seven, `submit.ts` and `mutation-ledger.ts`. Line numbers are at `8a6587cd`.

Disposition key:
- (a) renderer: names the class;
- (b) sovereign path;
- (c) fed only by a module or record that never declares reach;
- (R) refusal by name.

| # | File | Line | What the expression decides | Disposition |
|---|------|------|-----------------------------|-------------|
| 1 | `net/src/reduce-job.ts` | 662 | whether a shard is skipped from the reduce | **(R)** The new branch at 652 runs first and refuses the whole reduce by class |
| 2 | `node/src/bin/agent.ts` | 2254 | `--coordinate` JSON line: `resultCid` or `null` | (c) KERNEL_RECORD (submitted at 2157). `status` on 2250 already prints the class by name |
| 3 | `node/src/bin/agent.ts` | 2603 | `--sovereign-owner`: count of agreed shards | (b)+(c) PRIMES_RECORD (2559); sovereign shards. One comment covers rows 3-6 |
| 4 | `node/src/bin/agent.ts` | 2627 | `sovereignAttestation.ranOn` node list | (b)+(c) as row 3. `status` on 2625 prints the class by name |
| 5 | `node/src/bin/agent.ts` | 2643 | `sovereignAttestation.count` or `null` | (b)+(c) as row 3 |
| 6 | `node/src/bin/agent.ts` | 2789 | stderr failure text when the leg exits | (b)+(c) as row 3. Line 2794 prints the status by name |
| 7 | `node/src/bin/bench.ts` | 1755 | `--sovereign` leg: count of agreed shards | (b)+(c) `recordFor(fixture)`, which is FIXTURE_ or SATURATING_RECORD; sovereign shards. One comment covers rows 7-8 |
| 8 | `node/src/bin/bench.ts` | 1894 | refusal text when nothing agreed | (b)+(c) as row 7. Line 1891 prints the status by name |
| 9 | `node/src/bin/bench.ts` | 2637 | saturating rung's status vector | (c) SATURATING_RECORD via `fabric.moduleRecord`. Line 2639 would print `did-not-agree:network-attested` |
| 10 | `browser/demo/main.ts` | 2837 | `runPrimes` per-shard count or `null` | (c) PRIMES_RECORD (2773) |
| 11 | `browser/demo/main.ts` | 3122 | `runColouring` status vector, else `'unagreed'` | (c) KERNEL_RECORD (3005). One comment covers rows 11-12 |
| 12 | `browser/demo/main.ts` | 3145 | `runColouring` agreeing node ids | (c) as row 11 |
| 13 | `browser/demo/main.ts` | 3604 | `runJob` partitions, else `-1` | (c) `TabNameRecord` has no `wantsNetworkReach` field, so the record rebuilt at 3489 never declares reach. One comment covers rows 13-16 |
| 14 | `browser/demo/main.ts` | 3608 | `runJob` agreeing node ids | (c) as row 13 |
| 15 | `browser/demo/main.ts` | 3611 | `runJob` replica counts, else `0` | (c) as row 13 |
| 16 | `browser/demo/main.ts` | 3626 | `runJob` failures of shards that did not agree | (c) as row 13. If the field is ever carried, this line would report an answered shard's earlier-attempt failures as reasons it did not agree |
| 17 | `net/src/reduce-sovereign.ts` | 345 | whether a shard contributes to the sovereign aggregate | (b) **Reachable, and truth 1 is not met here.** See below the table |
| 18 | `demo/src/job.ts` | 236 | `answerOf`: which shards may supply a colouring | (c) Skipped as an unverified answer. The one in-tree caller (`main.ts:3124`) runs under KERNEL_RECORD |
| 19 | `core/src/executor/task-worker.ts` | 72 | worker job partitions, else `-1` | (c) The spec has no `moduleRecord`, so `spec.moduleRecord?.wantsNetworkReach === true` is false |

**Rows 13 to 16 corrected 2026-11-21 (47-GAPS A10, A20, A21).** Their disposition (c), "the
record never declares reach", is **false** since `e2a4878f`. `TabNameRecord` now carries
`wantsNetworkReach` and `wantedHosts`, and `runJob` reads its record through
`nameRecordFromTab`. So a declaring record reaches `submitJob` from `runJob`, and since `657ecf3d`
the bring-your-own form can build one. Each shard of such a job is `network-attested`. The
corrected dispositions:
- Rows 13 to 15 (partitions, agreeing ids, replica counts): **(a) via a new field.** They still
  read a `network-attested` shard as not agreed (`-1`, `[]`, `0`), which is true. Since `8a9f07ae`,
  `TabJobReport.statuses` names the class per shard, and the bring-your-own surface renders such
  a shard as `network-attested` on all three rows.
- Row 16 (failures): **the branch the row predicted is in and is plant-proven.** `failures` skips
  a `network-attested` shard (`e2a4878f`). `two-tabs.e2e` drives a declaring module through
  `runJob` with a refusing third tab. With that skip planted out, the case goes red, naming the
  third tab's `not a pinned trust anchor` refusals (47-GAPS-3a-REPORT.md, A20-P1).
The rows above are kept as written, because 47-23 re-checks this table against the tree.

**Row 17 in detail.**
- A sovereign network-attested shard reaches this site whenever a node answers a sovereign task of a declaring module. CAP-01 does not stop this on the requestor's side.
- `submitJob` makes the whole job network-reaching (`submit.ts:2736`, `3365`), and 47-04 empties the carried map. So no shard of such a job is `agreed`.
- Every owner-pinned shard is therefore skipped here. `reduceSovereign` refuses at `contributions.length === 0` (line 361) with `no owner-pinned shard agreed: this job defined N of them and none produced an output to summarise`.
- That refusal keeps the shard out of the aggregate. But it does not name the class, and it says an answered shard produced no output.
- `reduceJob` is never called, so its named refusal is not reached. Only a hand-built `JobResult` that mixes `agreed` and `network-attested` shards would reach it, through the call at 369.
- The comment at 338-344 (`8a6587cd`) now says this.

**Pass-through readers.** These sites print `shard.verification.status` directly, so they already name the class: `agent.ts:2250`, `2625`, `2794`; `bench.ts:1891`, `2639`.

**Records checked.** None of these records contains `wantsNetworkReach`:
- `KERNEL_RECORD`, `PI_RECORD` and `PRIMES_RECORD` (`packages/demo/src/kernel-record.ts`);
- `FIXTURE_RECORD` and `SATURATING_RECORD` (`bench.ts:480`, `498`).

`grep -rln wantsNetworkReach packages/demo packages/browser/demo packages/node/src/bin` finds no file (exit 1).

## Barrel exports

None. The plan adds no export.

## Deviations from Plan

1. **[Truth 3 not met as worded] The sovereign path is not unreachable by construction.**
   - The plan says sovereign-path sites should state that a network-attested shard cannot reach them, because CAP-01 refuses a declaring module against sovereign data whole.
   - That refusal belongs to the serving node (`network-reach-guard.ts:91`). `submitJob`'s `networkReaching` uses never read the label, so the requestor does not refuse.
   - A node that answers anyway produces a sovereign `network-attested` shard, as 47-04's "Not met" already records.
   - So the `reduce-sovereign.ts` comment says what happens then. The `bin/` sovereign-leg comments give the fixed record as the reason instead: the record is what makes the class impossible there, because the requestor reads the class off its own record.
2. **No behaviour change for any job `submitJob` returns, except at `reduceJob` itself.** The first version of this SUMMARY (`dd36675c`) said that `reduceSovereign` now refuses by class where it used to aggregate with a hole. **That was wrong** for every job `submitJob` produces (row 17). The source comment from `43eb0600` made the same claim. `8a6587cd` corrected it.
3. **Site count.** 19, not 18. See the table heading.
4. **Precondition.** The isolation test read `WT=1`, which means the main tree. The brief makes this a sequential run with this agent as the only writer, so the 47-01 fallback applies. The `@o2/core` realpath check printed `true`.

## Findings not fixed (outside this plan's files)

- **A tab cannot carry a module's reach declaration through `runJob`.**
  - `TabNameRecord` (`packages/browser/src/tab-api.ts:28`) and the field-by-field rebuild at `main.ts:3489` carry neither `wantsNetworkReach` nor `wantedHosts`.
  - `payloadOf` hashes both (`naming.ts:259`), so a declaring record sent by a harness arrives with its declaration stripped and no longer matches its signature.
  - "This fails closed" was read from the code and not run. On a `runs-unsigned-artifacts` node nothing checks the record's signature, so on that node shape the stripped record would simply run as non-declaring. **Unmeasured.**
  - This is the defect class that the rebuild's own comment records for `delegation` ("named six of eight"). Fixing it needs `tab-api.ts`, which is not in this plan's files.

## Not met, and what is not isolated

- **Truth 1 is not met at `reduce-sovereign.ts` (row 17).** A network-reaching sovereign job is refused with `no owner-pinned shard agreed ... none produced an output to summarise`. That text treats answered shards as shards that produced nothing. **Decision needed from the orchestrator:** should a follow-up plan add a named refusal to `reduceSovereign` before the `contributions.length === 0` check, proved in `reduce-sovereign.test.ts`? That test file is outside this plan's files, so the branch was not added here. The behaviour this row describes is read from the code and is not measured by any case.
- **Mutation readings.**
  - One plant, observed red and then restored: `=== 'network-attested'` became `=== 'network-attested' && false` at `reduce-job.ts:652`.
  - Both refusal cases went red with `expected 'no agreed shard produced a partial' to contain 'network-attested'`, and the pin stayed green.
  - Restored by the inverse `sed`. `cmp` against the snapshot taken just before planting read `CMP=0`.
  - Nothing was entered in the ledger, because the plan plants nothing.
  - The insufficient case is a pin and not a proof: it is green with or without the branch.
- **The comments are not proofs.** Rows 2-16, 18 and 19 rest on reading which record each leg submits. No case asserts that a leg never sees `network-attested`. A future leg that submits a declaring record would make its comment false, and nothing would go red.
- **`tsc` was not re-run after `8a6587cd`.** That commit changes comments only. The final node lane ran at that commit.

## Known Stubs

None.

## Threat Flags

None. No new endpoint, auth path, file access or schema.
- T-47-20 is mitigated at `reduceJob` by Task 1's refusal.
- At `reduceSovereign` a network-attested shard is also kept out of the aggregate, but by a refusal that does not name it (Not met).
- The renderers print the class by name wherever they print a status.

## Self-Check

PASSED for the existence and command readings below. The plan's truth 1 is not met at row 17 (Not met), and truth 3 is not met as worded (Deviation 1). Readings taken at `8a6587cd`:
- `[ -f ]` reads FOUND for all eight modified files.
- `git merge-base --is-ancestor` reads FOUND for `ec1cc0b6`, `ff6e6a23`, `13062690`, `43eb0600`, `dd36675c` and `8a6587cd`.
- `grep -c "'network-attested'" packages/net/src/reduce-job.ts` reads 2 (0 before this plan).
- `npx tsc --noEmit -p .` read `TSC=0` with 0 `error TS` lines, after Task 2 and again after Task 3.
- Task 1 verify, `--reporter=verbose`: `EXIT=0`, 213 tests. It printed the CAP-05 describe title on three cases and the M53 `reduce-job.ts` entry. The tracer re-run after commit `ff6e6a23` read `TRACER_EXIT=0`.
- Task 2 verify, with `agent-handshake`, `bench-results`, `mutation-guard` and `vocabulary`: `EXIT=0`, 231 tests.
- Task 3 verify, with `reduce-sovereign`, `task-worker`, `vocabulary` and `mutation-guard`: `EXIT=0`, 241 tests. After `8a6587cd`, `reduce-sovereign`, `mutation-guard` and `vocabulary` read `EXIT=0` again.
- Every ledger `find` in `bench.ts`, `main.ts` and `reduce-sovereign.ts` occurs exactly once. A script over `MUTATIONS` read this, and `mutation-guard` agrees.
- `git diff --name-only 6d2be079..HEAD` over STATE.md, ROADMAP.md, REQUIREMENTS.md and config.json lists 0 files.
