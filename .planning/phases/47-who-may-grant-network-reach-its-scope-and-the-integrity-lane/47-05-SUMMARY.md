---
phase: 47-who-may-grant-network-reach-its-scope-and-the-integrity-lane
plan: 05
subsystem: core executor, guest ABI
status: complete
tags: [cap-04, guest-fetch, trap-and-replay, wasm-executor, native-abi]
requires:
  - "47-01: the installed tree. The precondition read true on the main tree (realpath check printed true). This is not a linked worktree (git-dir equals git-common-dir), so this plan ran under 47-01's main-tree fallback, with no other wave-2 plan running"
provides:
  - "packages/core/src/executor/guest-fetch.ts: O2_FETCH, O2_FETCH_READ, GuestFetchRequest, GuestFetchResponse, FetchStep, FetchSession, FetchSessions (WeakMap on the Task object), parseGuestFetchRequest, encodeGuestFetchResponse, the four caps, GuestFetchRefusal + describeGuestFetchRefusal, FetchLogEntry, fetchLogBytes, appendFetchLog, FetchRunState, fetchRunVerdict, buildFetchImports"
  - "WasmExecutorOptions.fetchSessions and the inline replay loop in WasmExecutor.execute"
  - "fixtures: fetchRequestBytes, moduleFetching(requests, pages), MODULE_FETCHES_ONCE, MODULE_FETCHES_TWICE, MODULE_FETCH_SWALLOWS, MODULE_IMPORTS_FETCH_NO_CALL"
  - "guest-fetch.perf.test.ts: the native replay-cost measurement"
affects:
  - "47-10 (worker path: the same buildFetchImports / fetchRunVerdict, deadline armed once per task)"
  - "47-11 / 47-13 (first production caller: FetchSessions and the functions reach the barrel then)"
  - "47-12 (fetch service enforces MAX_FETCH_RESPONSE_BYTES while reading)"
  - "47-15 (the Javy replay figure)"
  - "47-25 (barrel audit: list below)"
actuals:
  size_chars_over_4: 15609  # added lines under packages/ over a1f1a9ec..77fb28df
  tasks: 3
  commits: 6  # git rev-list --count a1f1a9ec..77fb28df: 4 code commits and 2 docs commits; this file's last docs commit is not counted
plan_head_before: a1f1a9ec4f7dcf7f1f879d92bfcb54b771a37e0c
plan_head_after: 77fb28df5f7d01f772cc14f112da79978020c4d0
tech-stack:
  added: []
  patterns:
    - "a replay run's verdict comes from host state first (refused, diverged, pending), and only a run that stands is reported by how the guest ended"
    - "one compiled WebAssembly.Module per task; every replay re-instantiates it with fresh per-run fetch imports and a fresh countingHostCalls wrap"
key-files:
  created:
    - packages/core/src/executor/guest-fetch.ts
    - packages/core/src/executor/guest-fetch.perf.test.ts
  modified:
    - packages/core/src/executor/wasm.ts
    - packages/core/src/executor/wasm.test.ts
    - packages/core/src/executor/fixtures.ts
    - packages/core/src/index.ts
decisions:
  - "The request is parsed strictly: exactly the four keys url, method, headers, body; method non-empty text; headers a map of text to text; body bytes. The ABI is one-way, so it can be loosened later and never tightened"
  - "Log bytes are every logged request plus every encoded response (fetchLogBytes). The log cap is checked when an answer is appended, before the next run"
  - "fetch_read copies from a per-run cursor over the last staged response, like input_read; out of bounds or nothing staged returns 0"
  - "A session that rejects, or a response that does not encode, ends the task as a host defect ('fetch session failed: ...'); execute still never throws"
  - "In a run with a session, a start function's fetch is decided like a run's: the instantiate failure is read only if the host state is clean"
requirements-completed: []
---

# Phase 47 Plan 05: A native guest's fetch by trap-and-replay Summary

**A native guest calls `o2.fetch` / `o2.fetch_read` over DAG-CBOR through a session keyed on
the task object. An unanswered fetch unwinds the guest, the host awaits the session, and the
guest is re-instantiated from the same compiled Module and replayed over the response log.
Every run is decided from host state, so a guest that swallows the sentinel still gets the
logged response. One replay costs about 0.08 to 0.10 ms on this host.**

## Performance

- Started 2026-11-21T05:05:05Z, finished 2026-11-21T05:19:18Z (UTC; 2026-11-20 local)
- 3 tasks, 3 task commits and 1 fix commit (`77fb28df`), 6 files

## Accomplishments

- **Task 1 (tracer), `7a7d4648`.** This commit adds `guest-fetch.ts`, the replay loop in
  `wasm.ts`, and the fixtures. `MODULE_FETCHES_ONCE` runs through a session: the outcome is
  `ok`, the output is the session's response, the session got the decoded request once,
  `WebAssembly.compile` ran once and `instantiate` twice, and `hostCalls` is 3. `execMs` is
  10 + 3 from an injected clock, and the 90 ms fetch wait is left out. With no session, or
  with a session opened on an equal task that is a different object, the module fails at
  instantiation, and the reason names `fetch`.
  **Tracer gate:** the verify command was re-run after the commit. Node exited 0. The
  browser lane exited 0 on chromium, firefox and webkit (40 tests each). At that point the
  legacy-EH fixture was only validated on Firefox. It first ran through the executor on all
  three engines in Task 2's browser pass (63 tests each). The research had not measured
  Firefox.
- **Task 2, `b400f815`.** The swallowing guest returns the logged response and not 7. The
  twice-fetching guest is answered in call order: one compile, three instantiations,
  `hostCalls` 4. A session refusal ends the task after one run with the session's reason,
  for the plain guest and for the swallowing guest. `timeout`, `network` and an HTTP 404
  reach the guest as data. Eight malformed request shapes are refused `request-malformed`.
  The boundary, adjacency and ordering probes all pass. Every refusal text is ASCII.
  A guest that imports the pair and never calls it runs once. A session that rejects ends
  the task and does not throw. Barrel lines are added.
- **Fix, `77fb28df`.** A `request-malformed` detail can quote guest-chosen text: a header
  name, or a decoder message about a key. `describeGuestFetchRefusal` now reduces that
  detail to printable ASCII, and a new case sends a non-ASCII header name.
- **Task 3, `c275a4a7`.** This commit adds the perf spec and records the measured figures
  in `guest-fetch.ts`'s docblock.

## Replay cost, measured (native guest)

Measured 2026-11-20 on an Intel Xeon W-3245 (32 logical cores, macOS), Node `v24.22.0`, two
runs back to back. The command was
`O2_PERF=1 /usr/bin/time -p npx vitest run --project perf packages/core/src/executor/guest-fetch.perf.test.ts`.
Each workload ran N=200 tasks after 20 warm-up tasks. The three workloads were interleaved
task by task. Each task was timed through `WasmExecutor.execute` with `performance.now()`,
and the session answered at once.

| workload | run 1 median / p95 | run 2 median / p95 |
|---|---|---|
| calibration `MODULE_WRITES_PARTITION` | 0.1215 / 0.1997 ms | 0.1201 / 0.1723 ms |
| k=1 `MODULE_FETCHES_ONCE` | 0.2256 / 0.3330 ms | 0.2154 / 0.3204 ms |
| k=2 `MODULE_FETCHES_TWICE` | 0.3013 / 0.4366 ms | 0.2977 / 0.4350 ms |

- Per-replay increment, (fetching median - calibration median) / k: 0.1041 and 0.0899 ms
  (run 1), 0.0953 and 0.0888 ms (run 2). The k=2 task costs 2.48x the calibration task in
  both runs.
- The calibration is a different module, so that increment also includes the fetch
  fixtures' extra first-run work. The cleaner figure for one replay is k=2 median minus k=1
  median: **0.0757 ms** (run 1) and **0.0823 ms** (run 2).
- `/usr/bin/time -p` over the whole vitest process: real 1.36 / 1.35, user 1.37 / 1.38,
  sys 0.43 / 0.46, so `(user+sys)/real` is 1.32 / 1.36.
- The host-conditions reporter read load/core 0.37 before and after each run ("quiet").
  `uptime` read load averages near 12, but that figure counts the whole machine.
- This is a native guest of a few hundred bytes. The figure bounds the overhead of the
  mechanism itself. It says nothing about a large guest, whose replay re-runs everything
  up to the fetch. **The Javy figure is 47-15's.**

## Barrel exports for 47-25

All of these are on `packages/core/src/index.ts`. None of them is callable.

| export | kind |
|---|---|
| `GuestFetchRequest` | type, not callable |
| `GuestFetchResponse` | type, not callable |
| `FetchStep` | type, not callable |
| `FetchSession` | type (interface), not callable |
| `MAX_FETCHES_PER_TASK` | const, not callable |
| `MAX_FETCH_REQUEST_BYTES` | const, not callable |
| `MAX_FETCH_RESPONSE_BYTES` | const, not callable |
| `MAX_FETCH_LOG_BYTES` | const, not callable |

`FetchSessions` and every function stay off the barrel until their first production caller
(47-11 / 47-13). The reachability guard ran with these lines in place and passed (35/35 in
Task 2's verify, and again in each commit hook). No register file was edited.

## Watched plants (Task 2's proof, since it had no RED of its own)

Each plant was the only plant in the tree. I was the only writer. Each plant was restored
by its surgical inverse and checked with `cmp` against a snapshot taken just before it.
The command was `npx vitest run --project node packages/core/src/executor/wasm.test.ts`.

| id | plant | result |
|---|---|---|
| P1 | `wasm.ts`: consult host state only when the guest threw (`fetching !== undefined && ended !== null`) | EXIT 1, 2 failed: the swallow case, and the refusal case for the swallowing guest |
| P2 | `guest-fetch.ts`: delete the "run already void, throw again" line | EXIT 1, 1 failed: `[probe CAP-04/ordering]` |
| P3 | `i >= MAX_FETCHES_PER_TASK` to `>` | EXIT 1, 1 failed: the 16th/17th fetch-limit probe |
| P4 | `!bytesEqual(...)` to `false && ...` | EXIT 1, 1 failed: `[probe CAP-04/adjacency]` |
| P5 | `len > MAX_FETCH_REQUEST_BYTES` to `> ... + 1` | EXIT 1, 1 failed: the request-size probe |
| P6 | `bytes > MAX_FETCH_LOG_BYTES` to `>=` | EXIT 1, 1 failed: the log-size probe |
| P7 | `execMs +=` to `=` | EXIT 1, 1 failed: the summed guest-time case |
| P8 | `printableAscii(refusal.detail)` to `refusal.detail` (after the fix) | EXIT 1, 1 failed / 63 passed: the non-ASCII header-name case |

**One reading was not isolated at first.** P2 removed a line, and its scripted inverse
could not find an empty string, so P2 stayed planted while P3 to P6 ran. Those first
readings each showed the ordering case red as well. I put P2's line back by hand, and
`cmp` against P2's snapshot gave 0. Then I re-ran P3 to P6 alone, and the table above
shows those isolated readings. The P2 reading itself was taken alone, before any other
plant.

## Deviations from Plan

**1. [Rule 3 - Blocking] Task 1's RED was observed but could not be committed alone.**
The RED tree (guest-fetch.ts, the fixtures and the tests, but no `wasm.ts` importer)
failed the hook's orphan-module check ("39 production modules have no production importer,
against a ceiling of 38", naming `guest-fetch.ts`). RED was observed as an assertion
failure: 2 failed / 38 passed, `Import #4 "o2" "fetch": function import requires a
callable`. RED and GREEN went into one commit (`7a7d4648`), and its message records the
RED reading.

**2. Task 2 had no RED of its own.** I wrote `guest-fetch.ts` whole in Task 1, caps and
refusals included, so all 63 cases passed on their first run. Plants P1 to P7 above stand
in for RED.

**3. [Rule 3] Task 3's verify command needs `O2_PERF=1`.** The `perf` project exists only
when `process.env['O2_PERF'] === '1'` (`vitest.config.ts:2501`). The plan's command, run
without it, exits 1 because there is no such project. I measured with
`O2_PERF=1 /usr/bin/time -p npx vitest run --project perf ...`, which exited 0 both times
and printed the three medians.

**3a. Task 1's verify needs `--reporter=verbose` to print the CAP-04 describe title.**
The default reporter prints only file totals for a passing file. I read the title with
`--reporter=verbose`.

**3b. [Rule 2 - Security] A guest could shape non-ASCII text into a refusal (`77fb28df`).**
The ASCII test fed only fixed strings, so it could not catch this. The detail is now
reduced to printable ASCII. P8 shows that the new case fails without the reduction.

**4. Additions beyond the named artifacts:** the `moduleFetching(requests, pages)` builder
and `fetchRequestBytes` in fixtures. The four named fixtures could not reach the 17th fetch
or the 65 536-byte request. Also new in `guest-fetch.ts` (off the barrel): `FetchLogEntry`,
`fetchLogBytes`, `appendFetchLog`, `FetchRunState`, `FetchRunVerdict` and
`fetchRunVerdict`. `fetchRunVerdict` is pure so that the `not-replay-stable` path can be
tested.

**5. `wasm.ts`'s top docblock** said "exactly four host functions". It now names the
per-task fetch pair as the one exception.

## What was NOT met, and what is not isolated

- **CAP-04 is not marked complete.** This plan delivers only the native guest half, inline.
  The worker path (47-10), the fetch service (47-12) and the grant adapter that opens
  sessions (47-13) remain. No production code opens a session, so in production the imports
  are offered to nobody.
- **`not-replay-stable` is not reached through the executor.** A guest on this ABI sees only
  its input and partition, both identical on every replay, so no fixture can diverge. The
  divergence is tested at `buildFetchImports` + `fetchRunVerdict`, with a crafted log. The
  executor's one `refused` branch, which divergence feeds, is exercised through the executor
  by fetch-limit, request-too-large, request-malformed and log-too-large.
- **The log-cap boundary through the executor uses a 66-page guest** with
  `maxOutputBytes` raised to 4 MiB, so that the guest can read and echo a response the size
  of the whole log. `MAX_FETCH_RESPONSE_BYTES` is not enforced here. That is 47-12's job.
- **Full node lane: 3 red files, none attributed to this plan's code by measurement.
  This contradicts the brief's reading that the lane is green at HEAD (273 passed of 278).
  The lane now has 279 files. This plan added no file to it: `vitest list` shows the perf
  file in neither the node list nor the browser list.** I took this reading before `77fb28df` and did not
  repeat it.
  `/usr/bin/time -p npx vitest run --project node` gave EXIT 1: 3 failed / 271 passed /
  5 skipped (279 files), 4076 tests passed. real 132.41, user 1800.43, sys 515.77,
  `(user+sys)/real` 17.5.
  - `checkpoint-agents.node.test.ts` and `speculation-agents.node.test.ts` (spawned-agent
    timeouts) passed alone: EXIT 0, 1/1, real 5.48, ratio 4.19; EXIT 0, 6/6, real 8.80,
    ratio 4.12.
  - `stored-value-guard.node.test.ts` is red alone as well (EXIT 1). Its only difference
    is `packages/core/src/job/submit.ts persists=2` expected and `persists=3` received.
    `submit.ts` last changed in 47-04's `62d44c1c` ("store a network-attested answer") and
    this plan does not touch it. The register fix lies outside this plan's files, so I
    report it here and did not fix it.

## Self-Check: PASSED

- FOUND `packages/core/src/executor/guest-fetch.ts`
- FOUND `packages/core/src/executor/guest-fetch.perf.test.ts`
- FOUND (`git merge-base --is-ancestor`) `7a7d4648`, `b400f815`, `c275a4a7`, `4fb68ead`,
  `39f5a51d` and `77fb28df`. The `[ -f ]` check found both created files.
- `grep -c "fetchSessions" wasm.ts` gives 5 (needed at least 2). `grep -c "export class FetchSessions"
  guest-fetch.ts` gives 1. `grep -c "MAX_FETCHES_PER_TASK" index.ts` gives 1.
  `grep -c "Measured 2026-" guest-fetch.ts` gives 1.
- At `77fb28df`: `npx tsc --noEmit -p .` gave `EXIT=0`, read directly with no pipe. The
  node verify (wasm, mutation-guard, reachability-guard) gave EXIT 0, 289/289. The browser
  verify gave EXIT 0 on chromium, firefox and webkit, 192/192. The perf verify (with `O2_PERF=1`) gave EXIT 0 and printed the three medians.
- The ledger's M16 (`wasm.ts`), SB4 (`fixtures.ts`) and J2 (`index.ts`) finds each still
  match once (mutation-guard green).
- STATE.md, ROADMAP.md, REQUIREMENTS.md and config.json were not touched.
