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
  - "47-21 (re-observation): reduceSovereign over a sovereign network-attested shard is unmeasured, see Not met"
actuals:
  size_chars_over_4: 1723  # added lines over 6d2be079..43eb0600 (6892 chars / 4); this SUMMARY not counted
  tasks: 3
  commits: 4  # git rev-list --count 6d2be079..43eb0600; this SUMMARY's docs commit is not counted
plan_head_before: 6d2be079275cdcc9bfe4eaabf60a8a3f2511c8b9
plan_head_after: 43eb060041424954eb7a0d665d3ffd9135e6fad2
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
  - "Every renderer site is fed by a fixed record that declares no network reach, so none needed a rendering change; each got a comment naming that record"
  - "The sovereign sites are not unreachable by construction. CAP-01 refuses on the serving node, not on the requestor, so the comments say what happens when a node answers anyway"
requirements-completed: []
duration: 15min
completed: 2026-11-21
---

# Phase 47 Plan 09: The consumer review of every `status === 'agreed'` site Summary

**`reduceJob` now refuses a `network-attested` partial by its class and partition, and names the next phase's integrity lane as what could let one in. The other 18 sites outside `submit.ts` each have a recorded disposition. None can receive a `network-attested` shard from the code that feeds it today, and each comment names the record that makes this so.**

CAP-05 is not marked complete here. 47-21 (re-observation) is still open against it.

## Performance

- Started 2026-11-21T06:29:45Z. Finished 06:44Z (about 15 min).
- Tasks: 3 of 3. Commits: 4 task commits (`6d2be079..43eb0600`), plus this SUMMARY.
- **Full node lane at `43eb0600`, two runs. Neither read `EXIT=0`:**
  - **Run 1 is void, and the cause is this agent.** It read `EXIT=1`: 2 failed, 272 passed, 5 skipped of 279 files; 2 failed, 4104 passed, 45 skipped of 4151 tests; `real 118.98`, `user 1829.70`, `sys 528.81`. The two reds were `bench-attestation` and `discover-arm`. Each read `?? .planning/phases/47-.../47-09-SUMMARY.md` beside `?? .serena/`, because this SUMMARY was written into the tree while the lane ran. Both specs snapshot `git status --porcelain` around themselves (CLAUDE.md names them).
  - **Run 2**, with the draft moved out of the tree and the porcelain reading only `?? .serena/`, read `EXIT=1`: 1 failed, 273 passed, 5 skipped of 279 files; 1 failed, 4104 passed, 46 skipped of 4151 tests; `real 144.74`, `user 1810.07`, `sys 515.13`. The one red was `fs-blockstore.node.test.ts`, `does not count the identity, provider or certificate files as blocks`, with `Test timed out in 5000ms`. That spec is one the brief names as load-sensitive. **Alone it read `EXIT=0`, 6 of 6**, at `real 3.82`, `user 3.91`, `sys 0.68`. No plan file touches it.
  - The full lane was not run a third time.

## Task commits

| Task | Commit | What |
|------|--------|------|
| 1 (RED) | `ec1cc0b6` | `networkAttested()` fixture and three CAP-05 cases. Observed red, twice: `expected 'no agreed shard produced a partial' to contain 'network-attested'`. The insufficient case was green (a pin) |
| 1 | `ff6e6a23` | the named refusal in `reduceJob`, and the `skipped` docblock |
| 2 | `13062690` | disposition comments in `agent.ts`, `bench.ts`, `browser/demo/main.ts` |
| 3 | `43eb0600` | disposition comments in `reduce-sovereign.ts`, `demo/src/job.ts`, `task-worker.ts` |

## What was built

- **`reduce-job.ts`.** A new branch before the unagreed skip. If a shard is `network-attested`, `reduceJob` returns `{ok: false}` with this reason:
  `shard N is network-attested: its module declared network reach, so one node answered it and nothing compared that answer. A verified reduce over it would claim more than its input carries; the integrity lane that could let such a partial into one is the next phase, not this one`.
  The reason is ASCII only. The unagreed branch, its text and the M53 certificate check are byte-identical. `ReduceJobResult.skipped` now says it never holds a network-attested partition.
- **`reduce-job.test.ts`.** `describe('CAP-05 - a network-attested partial is not reduced in this phase')`, nested in the existing "names what it could not do" block so it reuses that block's `opts`. It has three cases:
  - the refusal names the class, `shard 0`, `integrity lane` and `next phase`, and matches `/^[\x20-\x7e]+$/`;
  - behind an `insufficient` shard 0, a network-attested shard 1 is refused and not skipped;
  - an `insufficient` shard 0 alone still reads `no agreed shard produced a partial`.
- **Comments only** in the other six files. No printed line changes for any class.

## The disposition table (19 sites)

The plan counted 18: 15 in Task 2's files and 3 in Task 3's. `reduce-job.ts` is Task 1's own site, which makes 19. Line numbers are at `43eb0600`.

Disposition key: (a) renderer, names the class; (b) sovereign path; (c) fed only by a module or record that never declares reach; (R) refusal by name.

| # | File | Line | What the expression decides | Disposition |
|---|------|------|-----------------------------|-------------|
| 1 | `net/src/reduce-job.ts` | 662 | whether a shard is skipped from the reduce | **(R)** The new branch at 652 runs first and refuses the whole reduce by class |
| 2 | `node/src/bin/agent.ts` | 2254 | `--coordinate` JSON line: `resultCid` or `null` | (c) KERNEL_RECORD (submitted at 2157). `status` on 2250 already prints the class by name |
| 3 | `node/src/bin/agent.ts` | 2603 | `--sovereign-owner`: count of agreed shards | (b)+(c) PRIMES_RECORD (2559), sovereign shards. One comment covers rows 3-6 |
| 4 | `node/src/bin/agent.ts` | 2627 | `sovereignAttestation.ranOn` node list | (b)+(c) as row 3. `status` on 2625 prints the class by name |
| 5 | `node/src/bin/agent.ts` | 2643 | `sovereignAttestation.count` or `null` | (b)+(c) as row 3 |
| 6 | `node/src/bin/agent.ts` | 2789 | stderr failure text when the leg exits | (b)+(c) as row 3. Line 2794 prints the status by name |
| 7 | `node/src/bin/bench.ts` | 1755 | `--sovereign` leg: count of agreed shards | (b)+(c) `recordFor(fixture)`, FIXTURE_ or SATURATING_RECORD; sovereign shards. One comment covers rows 7-8 |
| 8 | `node/src/bin/bench.ts` | 1894 | refusal text when nothing agreed | (b)+(c) as row 7. Line 1891 prints the status by name |
| 9 | `node/src/bin/bench.ts` | 2637 | saturating rung's status vector | (c) SATURATING_RECORD via `fabric.moduleRecord`. Line 2639 would print `did-not-agree:network-attested` |
| 10 | `browser/demo/main.ts` | 2837 | `runPrimes` per-shard count or `null` | (c) PRIMES_RECORD (2773) |
| 11 | `browser/demo/main.ts` | 3122 | `runColouring` status vector, else `'unagreed'` | (c) KERNEL_RECORD (3005). One comment covers rows 11-12 |
| 12 | `browser/demo/main.ts` | 3145 | `runColouring` agreeing node ids | (c) as row 11 |
| 13 | `browser/demo/main.ts` | 3604 | `runJob` partitions, else `-1` | (c) `TabNameRecord` has no `wantsNetworkReach` field, so the record rebuilt at 3489 never declares reach. One comment covers rows 13-16 |
| 14 | `browser/demo/main.ts` | 3608 | `runJob` agreeing node ids | (c) as row 13 |
| 15 | `browser/demo/main.ts` | 3611 | `runJob` replica counts, else `0` | (c) as row 13 |
| 16 | `browser/demo/main.ts` | 3626 | `runJob` failures of shards that did not agree | (c) as row 13. If the field is ever carried, this line would report an answered shard's earlier-attempt failures as reasons it did not agree |
| 17 | `net/src/reduce-sovereign.ts` | 343 | whether a shard contributes to the sovereign aggregate | (b) **Not unreachable**, see Deviations. A sovereign network-attested shard is skipped here, then `reduceJob` (called at 367 with the whole `job`) refuses by class, and `reduceSovereign` returns that refusal (412) |
| 18 | `demo/src/job.ts` | 236 | `answerOf`: which shards may supply a colouring | (c) Skipped as an unverified answer. The one in-tree caller (`main.ts:3124`) runs under KERNEL_RECORD |
| 19 | `core/src/executor/task-worker.ts` | 72 | worker job partitions, else `-1` | (c) The spec has no `moduleRecord`, so `spec.moduleRecord?.wantsNetworkReach === true` is false |

**Pass-through readers.** These sites print `shard.verification.status` directly, so they name the class already: `agent.ts:2250`, `2625`, `2794`; `bench.ts:1891`, `2639`.

**Records checked.** `KERNEL_RECORD`, `PI_RECORD` and `PRIMES_RECORD` (`packages/demo/src/kernel-record.ts`), and `FIXTURE_RECORD` and `SATURATING_RECORD` (`bench.ts:480`, `498`). None of them contains `wantsNetworkReach`. `grep -rln wantsNetworkReach packages/demo packages/browser/demo packages/node/src/bin` finds no file (exit 1).

## Barrel exports

None. The plan adds no export.

## Deviations from Plan

1. **[Truth 3 not met as worded] The sovereign path is not unreachable by construction.** The plan says sites on the sovereign path should state that a network-attested shard cannot reach them, because CAP-01 refuses a declaring module against sovereign data whole. That refusal is the serving node's (`network-reach-guard.ts:91`). `submitJob` does not refuse a sovereign shard of a declaring module: its `networkReaching` uses (`submit.ts:2736`-`3512`) never read the label. A node that answers anyway produces a sovereign `network-attested` shard, as 47-04's "Not met" already records. So:
   - the `reduce-sovereign.ts` comment says what happens then;
   - the comments on the `bin/` sovereign legs give the fixed record as the reason. The record is what makes the class impossible there, and the requestor reads the class off its own record.
2. **[Rule 2] `reduceSovereign` now refuses where it used to aggregate with a hole.** It passes `job` whole to `reduceJob`. A sovereign network-attested shard was a coverage hole before this plan. Now it makes the whole sovereign aggregation refuse by class. That is the fail-closed direction, and it honours the prohibition "no consumer folds a network-attested output into a verified aggregate". The behaviour is not tested: see Not met.
3. **Site count.** 19, not 18. See the table heading.
4. **Precondition.** The isolation test read `WT=1`, which means the main tree. The brief makes this a sequential run with this agent as the only writer, so the 47-01 fallback applies. The `@o2/core` realpath check printed `true`.

## Findings not fixed (outside this plan's files)

- **A tab cannot dispatch a declaring module through `runJob`.** `TabNameRecord` (`packages/browser/src/tab-api.ts:28`) and the field-by-field rebuild at `main.ts:3489` carry neither `wantsNetworkReach` nor `wantedHosts`. `payloadOf` hashes both (`naming.ts:259`). A declaring record sent by a harness would therefore arrive with its declaration stripped, and its signature would no longer cover it. The run fails closed, not open. This is the defect class the rebuild's own comment records for `delegation` ("named six of eight"). Fixing it needs `tab-api.ts`, which is not in this plan's files.

## Not met, and what is not isolated

- **`reduceSovereign` over a sovereign network-attested shard is unmeasured.** The comment at `reduce-sovereign.ts:338-342` and Deviation 2 follow from reading the code: the call at 367 passes `job`, and 412 returns `reduced.reason`. No case runs it, because `reduce-sovereign.test.ts` is not in this plan's files. If every owner-pinned shard is network-attested, the earlier `no owner-pinned shard agreed` refusal fires first. That is a refusal too, but it does not name the class.
- **Mutation readings.** One plant, observed red and then restored. `=== 'network-attested'` became `=== 'network-attested' && false` at `reduce-job.ts:652`. Both refusal cases went red with `expected 'no agreed shard produced a partial' to contain 'network-attested'`, and the pin stayed green. Restored by the inverse `sed`; `cmp` against the snapshot taken just before planting read `CMP=0`. Nothing was entered in the ledger, because the plan plants nothing. The insufficient case is a pin and not a proof: it is green with or without the branch.
- **The comments are not proofs.** Rows 2-19 rest on reading which record each leg submits. No case asserts "this leg never sees network-attested". A future leg that submits a declaring record would make its comment false without reddening anything.

## Known Stubs

None.

## Threat Flags

None. No new endpoint, auth path, file access or schema. T-47-20 is mitigated by Task 1's refusal. The renderers print the class by name where they print a status at all.

## Self-Check

PASSED. Readings taken at `43eb0600`:
- `[ -f ]` reads FOUND for all eight modified files.
- `git merge-base --is-ancestor` reads FOUND for `ec1cc0b6`, `ff6e6a23`, `13062690` and `43eb0600`.
- `grep -c "'network-attested'" packages/net/src/reduce-job.ts` reads 2 (HEAD before: 0).
- `npx tsc --noEmit -p .` read `TSC=0` with 0 `error TS` lines, after Task 2 and again after Task 3.
- Task 1 verify, `--reporter=verbose`: `EXIT=0`, 213 tests. It printed the CAP-05 describe title on three cases and `M53 - packages/net/src/reduce-job.ts`. The tracer re-run after commit `ff6e6a23` read `TRACER_EXIT=0`.
- Task 2 verify, with `agent-handshake`, `bench-results`, `mutation-guard` and `vocabulary`: `EXIT=0`, 231 tests.
- Task 3 verify, with `reduce-sovereign`, `task-worker`, `vocabulary` and `mutation-guard`: `EXIT=0`, 241 tests.
- Every ledger `find` in `bench.ts`, `main.ts` and `reduce-sovereign.ts` occurs exactly once. This was read by a script over `MUTATIONS`, and `mutation-guard` agrees.
- `git diff --name-only 6d2be079..HEAD` over STATE.md, ROADMAP.md, REQUIREMENTS.md and config.json lists 0 files.
