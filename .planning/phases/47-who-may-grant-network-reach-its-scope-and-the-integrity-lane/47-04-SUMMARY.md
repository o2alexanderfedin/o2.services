---
phase: 47-who-may-grant-network-reach-its-scope-and-the-integrity-lane
plan: 04
subsystem: core job submission, verification
status: complete
tags: [cap-05, network-attested, at-least-once, verification-result, submit-job]
requires:
  - "47-01: the installed tree (precondition read true on the main tree; no other wave-2 plan ran)"
provides:
  - "VerificationResult arm 'network-attested' (resultCid, output, answeredBy: AgreeingReplica, attempts, failures, gross/useful fuel, exec-ms, host-call and peak-memory figures)"
  - "executeNetworkAttested(task, executor) in packages/core/src/job/verify.ts (not on the barrel)"
  - "ShardEnding 'network-attested'"
  - "submitJob's declaring-module branch, keyed on spec.moduleRecord?.wantsNetworkReach === true"
affects:
  - "47-09 (review of every status === 'agreed' site outside submit.ts)"
  - "47-21 (re-observation of the O3 `complete:` entry whose find this plan updated; the NA1 plant on the loop break)"
actuals:
  size_chars_over_4: 12065  # added lines over aa9c2342..62d44c1c, this SUMMARY's first version included
  tasks: 2
  commits: 7  # git rev-list --count aa9c2342..62d44c1c; this file's follow-up docs commit is not counted
plan_head_before: aa9c234247b61c5213611b210dfcfa829083dd2a
plan_head_after: 62d44c1c97e6f3c7009f843242c1b34eea18a0d4
tech-stack:
  added: []
  patterns:
    - "the result class is read off the requestor's own signed record, never off an executor's report"
    - "new behaviour on new lines beside every mutation-ledger find, so all 28 submit.ts finds still occur once"
key-files:
  created: []
  modified:
    - packages/core/src/job/verify.ts
    - packages/core/src/job/verify.test.ts
    - packages/core/src/job/submit.ts
    - packages/core/src/job/submit.test.ts
    - packages/node/src/mutation-ledger.ts
    - packages/node/src/speculation-agents.node.test.ts
decisions:
  - "A network-reaching job composes no quorum: the gate returns not-attempted before the label is read, so a quorum shortfall neither refuses nor degrades a shard that is never compared"
  - "A network-reaching job carries no checkpointed shard forward. The resume handle is still read and refused by name, but its carried map is emptied, because any handle for this module and these inputs came from a run that did not declare reach"
  - "A network-attested shard counts toward the job's gross and useful fuel, exec-ms, host-call and memory figures: its one run bought the answer"
  - "mergeVerifications: the first network-attested answer stands; earlier failures are unioned in attempt order and earlier gross figures summed"
  - "A network-attested output block is put in the requestor's store, so its resultCid resolves, but it is never checkpointed"
requirements-completed: []
duration: 11min
completed: 2026-11-21
---

# Phase 47 Plan 04: The network-attested result class Summary

**A module that declares network reach now runs each shard on one executor at a time. The shard comes back `network-attested`, with its one answering node, its attempt count and its failures in attempt order. It is never compared, never put through commit-reveal, never copied speculatively, never checkpointed and never labelled `owner-attested`. A job whose shards all answered is `complete: true`.**

CAP-05 is not marked complete here. This plan delivers the requestor half of success criterion 5. 47-09 (consumer review) and 47-21 (re-observation) are still open against the same requirement.

## Performance

- Started 2026-11-21T04:43:32Z. Finished 2026-11-21T04:54Z (about 11 min).
- Tasks: 2 of 2. Commits: 6 task commits and 1 docs commit, measured as `aa9c2342..62d44c1c`.
- Full node lane after both tasks: **274 passed, 5 skipped of 279 files; 4049 passed, 45 skipped of 4094 tests**; `real 109.32`, `user 1810.00`, `sys 533.21`. That is 10 tests more than the 4039 at HEAD, which are the 10 new cases. This lane ran before `30096fcc` and `62d44c1c`. After them, the three verify-list files were re-run: 344 passed, `EXIT=0`. The full lane was not run again.

## Task commits

| Task | Commit | What |
|------|--------|------|
| 1 (RED) | `21ad3fff` | verify.test.ts and submit.test.ts CAP-05 cases. Observed red: `executeNetworkAttested is not a function`; `expected 6 to be 2` on the call count |
| 1 | `6249bf87` | verify.ts arm and function; submit.ts branch; O3 ledger find; compile-forced edit |
| 2 (RED) | `d4742111` | seven Task 2 cases. Against `6249bf87` only the resume case was red: `expected 'carried-from-checkpoint' not to be 'carried-from-checkpoint'`. The other six were already green, because Task 1 had built their behaviour |
| 2 | `fededf37` | a network-reaching job carries nothing forward from a resume handle |
| docs | `dbb5ec7e` | the first version of this SUMMARY |
| 2 follow-up (RED) | `30096fcc` | the Task 1 case asserts `store.has(resultCid)`. Observed red: `expected false to be true` |
| 2 follow-up | `62d44c1c` | the output block is stored, and the `resumeFrom` docblock now names the exception |

The message of `fededf37` says the reap-branch comment lands in it. That comment actually landed in `6249bf87`. Only the text of the message is wrong.

## What was built

- **`verify.ts`.** The fourth arm `'network-attested'`. Its docblock says what the arm claims: the fetching node's own statement, signed if that node is enrolled, which the next phase's integrity lane may raise. It also says what the arm never claims: agreement. The arm has no `agreeing` or `replicas` field. `executeNetworkAttested` goes through `runOne`, so a throw or an output that cannot be encoded becomes this node's failure in its own words.
- **`submit.ts`:**
  - `networkReaching` is computed once per job from `spec.moduleRecord?.wantsNetworkReach === true`, with a comment that it reads the requestor's own signed declaration. `placedRedundancy` (1 for such a job) is used by both placement arms.
  - The gate returns `not-attempted` for such a job.
  - `runOn` calls `executeNetworkAttested(task, chosen[0])` before the commit-reveal condition.
  - `speculation` is `null`. `outstanding` is never pushed.
  - A new loop branch sits before W2: it writes `attempts: generations`, completes the lease, sets `ending = 'network-attested'` and breaks.
  - `wanted` is 1.
  - `mergeVerifications` folds earlier attempts into the answer. `compareOutstanding` has an explicit `uncompared` arm.
  - The fuel and time tallies include the new arm.
  - `complete:` counts `agreed` or `network-attested`.
  - The receipt falls through to the existing `noAgreementToAttest(settled.status)`, which reads *"this shard is network-attested rather than agreed"*. The checkpoint block stays guarded by `status === 'agreed'`, so no handle is recorded.
- **`mutation-ledger.ts`.** O3's `find` now matches the edited `complete:` expression. There is a dated comment ("find updated by 47-04; replace and signature unchanged; NOT re-observed; re-observation in 47-21").

## Barrel exports

None. `packages/core/src/index.ts` lists `verify.ts` exports by name (`executeVerified` and three types), so `executeNetworkAttested` is not on the barrel. The WIRE-04 barrel case (`JOB_SHAPED_EXPORTS`) stays green. Through the barrel, `VerificationResult` gains the new arm as part of an existing type export.

## Compile-forced edits outside the plan's primary files

| File | Line | Edit |
|------|------|------|
| `packages/node/src/speculation-agents.node.test.ts` | 823-826 | `describeShards` read `v.reason` on the "else" branch. It now has a `network-attested` branch before the `insufficient` fallback |

Neither `tsc` nor the plan's grep found any other site. `bin/agent.ts`, `bin/bench.ts`, `browser/demo/main.ts`, `net/reduce-*.ts`, `demo/src/job.ts` and `task-worker.ts` were not touched, because none of them failed to compile.

## Every `status === 'agreed'` site in submit.ts, with its disposition

| Line | Site | Disposition |
|------|------|-------------|
| 983 | `landedForItsOwner` (O5) | **Unchanged, because the ledger protects it.** A sovereign network-attested shard is not counted as landed for its owner. See "Not met" |
| 1800 | `mergeVerifications` loop | Unreachable for the new arm: the two early returns above it handle every `network-attested` input |
| 3483 | loop agreed exit (W2) | Unchanged. The new branch at 3474 runs first |
| 3509 | `wanted` | Bypassed: `networkReaching ? 1 : …` |
| 3540 | checkpoint block | Unchanged on purpose: no handle for a network-attested shard. A new block before it puts the network-attested output, so the CID resolves (`62d44c1c`) |
| 3560 | receipt | Unchanged on purpose: `noAgreementToAttest('network-attested')` |
| 3596 | `degraded` (M45) | Unchanged. The new arm takes `placementDegraded`, which is false for a placement asking for 1 |
| 3605 | `winnerCid` | Unchanged on purpose: `null`, so nothing is ever compared against it |
| 3699, 3709 | fuel and time tallies | Extended to the new arm |
| 3730 | `complete:` (O3) | Extended. Its find was updated |

## Deviations from Plan

1. **[Rule 2] No quorum for a network-reaching job.** Found during Task 1. Before this fix, a declaring public shard at redundancy 3 over certificated nodes still went through `composeQuorum`. A shortfall then refused it (`refuses-the-shard`) or degraded it, so `complete` was false. A new gate branch returns `not-attempted`. The receipt case plants this branch off and goes red.
2. **[Rule 2] A resume never carries a shard into a network-reaching job.** Found during Task 2. Before this fix, a declaring job resumed from a handle written by a non-declaring run of the same module and inputs reported both shards `carried-from-checkpoint` at `agreed`. The `jobId` depends only on the module and the inputs. Fixed in `fededf37`: the handle is still read, so an unreadable handle or one for another job is still refused by name, but its carried map is replaced by an empty one. K1 (`const carried = resumed.carried`) is untouched.
3. **[Rule 1] The fuel and time tallies include the new arm.** Before this fix, an all-network-attested job reported zero gross and useful fuel and a `verificationMultiplier` of 0.
4. **[Rule 2] Explicit `uncompared` arm in `compareOutstanding`.** Without it the new arm has a `resultCid` and would be compared by CID. Today the arm cannot reach that code (no copy, `winnerCid` is null), so the branch keeps it that way.
5. **Plan wording.** The plan says seven ledger entries target `submit.ts`. There are **28** (M18, M39b, M43-45, W1-W5, D1, D1b, D2, D3, O1-O6, K1-K7, M79). The finds were checked after every edit, and all 28 occur exactly once.
6. **[Rule 1] A network-attested output was not stored.** Found after the first SUMMARY, on review. The block put sat inside the `status === 'agreed'` guard that also writes the checkpoint. A declaring job therefore returned `complete: true` with `resultCid`s that resolved to nothing in the requestor's store. Fixed on new lines outside that guard (`62d44c1c`). The checkpoint case still reads zero handles.
7. **Fixture finding, not a code defect.** `capClock`-style clocks (`t += ms` before the wait, like the CHURN-02 `fixtureClock`) move time to the deadline even when the dispatch wins the race. A completion is then read as `stale-completion`. The late-answer case uses an `afterWaitClock` instead (time moves when the wait ends), so its lease history reads `granted, expired, granted, completed`. The production loop ignores `leases.complete`'s return value on the agreed exit, and the new exit does the same.

## Not met, and what is not isolated

- **Sovereign coverage.** O5 `landedForItsOwner` still requires `agreed`. A sovereign shard of a declaring module can therefore make the job `complete: true` while its owner reads as `missing` in `coverage`. The fix would change a ledger-protected line, which this plan was told not to edit. No case here covers a sovereign declaring shard. Hand-off: 47-21 or a follow-up plan.
- **[probe CAP-05/concurrency] holds only on the answer and failure paths.** On the failure path the measured in-flight peak is 1. After a silent lapse, the first attempt can still be running on its node when the second one starts: the late-answer case reads `a` and `b` each called once, with `a` released only afterwards. That is at-least-once, as the owner decided. It does not mean "at most one in flight".
- **The ceremony case does not isolate `runOn`'s early return.** Placement asks for 1, which is below `MIN_CEREMONY_REPLICAS` (2), so the ceremony is skipped even without the branch. Two mechanisms carry that case.
- **Mutation readings.** Two plants were observed red and then restored, with `cmp` against a snapshot taken just before planting: the gate branch (`networkReaching && false` → the receipt case went red) and the speculation guard (`&& !networkReaching` removed → the speculation case went red, `expected 1 to be +0`). Neither was entered in the ledger. The plan plants nothing, and these were checks for vacuity only. **The O3 signature was not re-observed against its new `find`.** That is scheduled in 47-21. Nothing else was planted: not the `runOn` branch, not the loop break (47-21's NA1), not the resume closure (observed red before the fix only).

## Known Stubs

None.

## Threat Flags

None. No new network endpoint, auth path or file access. T-47-10: the class comes only from `spec.moduleRecord`. T-47-11: no copy and no comparison, and the late answer is shown to change nothing.

## Self-Check: PASSED

These readings were taken at `62d44c1c`:
- `[ -f ]` reads FOUND for all six modified files. `git merge-base --is-ancestor` reads FOUND for `21ad3fff`, `6249bf87`, `d4742111`, `fededf37`, `dbb5ec7e`, `30096fcc` and `62d44c1c`.
- `grep -c "'network-attested'" packages/core/src/job/verify.ts` reads 3. `grep -c executeNetworkAttested packages/core/src/job/submit.ts` reads 2.
- `npx tsc --noEmit -p .` printed `TSC=0`. The Task 2 verify command printed `EXIT=0` (314 tests). The Task 1 verify command printed `EXIT=0` (344 tests). Earlier, at `6249bf87`, the Task 1 verify command printed `EXIT=0` again after its commit (tracer gate).
- All 28 submit.ts ledger finds occur exactly once (`finds.mts`).
- `git diff --name-only aa9c2342..HEAD` over STATE.md, ROADMAP.md, REQUIREMENTS.md and config.json lists 0 files.
