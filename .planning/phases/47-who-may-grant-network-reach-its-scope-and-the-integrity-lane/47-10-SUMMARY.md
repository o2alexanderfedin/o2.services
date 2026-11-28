---
phase: 47-who-may-grant-network-reach-its-scope-and-the-integrity-lane
plan: 10
subsystem: core executor, compute thread
status: complete
tags: [cap-04, guest-fetch, trap-and-replay, worker-executor, compute-thread]
requires:
  - "47-05: guest-fetch.ts (buildFetchImports, fetchRunVerdict, parseGuestFetchRequest, FetchSessions) and the inline replay loop in wasm.ts"
  - "47-01: the installed tree. The precondition printed true. This is the main tree, not a linked worktree (git-dir equals git-common-dir). The plan ran under 47-01's main-tree fallback, with no other plan of its wave running"
provides:
  - "WasmExecutor.prepare (compile + memory cap) and WasmExecutor.runOnce (one run, decided from host state); execute keeps the inline loop around them"
  - "answerFetch exported from wasm.ts (off the barrel), shared by the inline loop and WorkerExecutor"
  - "WorkerTaskRequest.fetchLog and .replay; the WorkerTaskResponse arm ok: 'needs-fetch' { request, execMs }"
  - "task-run.ts: a thread-local compiled-Module cache keyed by replay, MAX_CACHED_REPLAYS = 4 with oldest-first eviction, cachedReplayCount() for specs"
  - "WorkerExecutorOptions.fetchSessions and the calling-thread replay loop (#fetchFor, #end, #release); the deadline is armed once per task"
affects:
  - "47-11 (registers what the guard names after this plan: answerFetch, prepare and runOnce now have in-core callers)"
  - "47-13 (the grant adapter that opens sessions now reaches the worker tier too, if it passes fetchSessions to WorkerExecutor)"
  - "47-25 (barrel audit: nothing added to the barrel here; list below)"
actuals:
  size_chars_over_4: 9932  # added lines under packages/ over f05fa8d7..c803a42f (39727 chars)
  tasks: 3
  commits: 3  # git rev-list --count f05fa8d7..c803a42f; this file's docs commit is not counted
plan_head_before: f05fa8d7c549931aa446a05f52843c92030babae
plan_head_after: c803a42f49638ee474c0521cdb55054d19e08296
tech-stack:
  added: []
  patterns:
    - "one run of a guest is one method (WasmExecutor.runOnce); the inline executor loops over it in-process, and the compute thread runs it once per post while the calling thread loops"
    - "a task's replays stay pinned to the thread that compiled its Module: the #running entry is kept across needs-fetch, and the thread is not idled or drained"
    - "the deadline is armed only in execute; a re-post goes straight to thread.post from #fetchFor and never passes back through execute"
key-files:
  created: []
  modified:
    - packages/core/src/executor/wasm.ts
    - packages/core/src/executor/task-run.ts
    - packages/core/src/executor/task-run.test.ts
    - packages/core/src/executor/worker-executor.ts
    - packages/core/src/executor/worker-executor.test.ts
    - packages/browser/src/worker-executor.browser.test.ts
decisions:
  - "wasm.ts was edited even though files_modified does not list it (Rule 3). Without the edit, nothing gives one run per post, a byte compare against a posted log and a single compile. Copying the o2 import object into task-run.ts would duplicate the sandbox boundary, and M16 would not guard the copy"
  - "Replay ids come from a counter at module scope in worker-executor.ts. Task ids come from a counter in each executor. So the key of a thread's Module cache is unique in the realm, even where several executors' threads share one realm (the in-process specs)"
  - "The calling thread parses the needs-fetch request bytes again with parseGuestFetchRequest, because they crossed from the thread. A request that does not parse ends the task as request-malformed"
  - "Every calling-side end of a task (the session refuses or rejects, the response does not encode, the log cap, a malformed request, a failed re-post) settles the task, returns the thread to idle and drains the queue"
  - "Before the re-post, #fetchFor checks again that the pending entry is the same one and that the running thread is the same one. The deadline, Stop or a thread error can each land while the session is awaited"
requirements-completed: []
---

# Phase 47 Plan 10: The guest fetch on the compute thread Summary

**A native guest on a `WorkerExecutor` thread now fetches by the same trap-and-replay as
the inline executor, from one code path. The thread runs one `WasmExecutor.runOnce` per post
and answers `needs-fetch` with the request. The calling thread asks the task's session,
appends the answer to the log, and posts again to the same thread. That thread compiled the
Module once and keeps it in a small cache. The deadline is armed once per task.**

## Performance

- Started 2026-11-21T07:01:10Z, finished 2026-11-21T07:15:52Z (UTC; 2026-11-20 local)
- 3 tasks, 3 commits, 6 files

## Accomplishments

- **Task 1 (tracer), `4f85e181`.** `WasmExecutor.execute` is split into `prepare` and
  `runOnce`, and the inline loop is kept with no change in behaviour (wasm.test.ts green,
  278/278 with the other executor specs, before any other change).
  `runTask` with a `fetchLog` runs one replay. `WorkerExecutor` has `fetchSessions` and the
  calling-thread loop. `MODULE_FETCHES_ONCE` on an in-process thread (it runs `runTask` and
  uses `structuredClone` each way) gives an ok outcome with the session's response. There
  are two posts, answered `['needs-fetch', true]`, and the session was asked once. Without a
  session, or with a session opened on an equal task that is a different object, the module
  fails at instantiation and the reason names `fetch`. No log is posted in that case.
  **RED, watched by plant:** with the first post's `fetchLog: []` removed, the tracer case
  failed with `Import #4 "o2" "fetch": function import requires a callable` (1 failed /
  17 passed). Restored by its inverse, `cmp` 0.
  **Tracer gate:** the verify passed just before the commit (EXIT 0, 280/280 with
  wasm.test.ts added), on a tree that differed from the commit only in index state. The
  first run after the commit already had Task 2's uncommitted specs in the tree. It gave
  EXIT 1, with the two tracer cases green and three new Task 2 cases red (two spy reads
  taken after `mockRestore`, and one baseline in the cache-count case). Those were
  defects in the new specs, fixed before Task 2's commit. So no run was taken on exactly
  the committed Task 1 tree after the commit.
- **Task 2, `65761630`.** Five behaviour cases, one extra deadline case, and the
  task-run divergence case:
  - `MODULE_FETCHES_TWICE`: `WebAssembly.compile` once and `instantiate` three times, three
    posts with one `replay` id on one thread. The final response retires the cache entry.
  - Deadline 200 ms against a 300 ms fetch: the task ends with
    `execution exceeded 200ms on tab`. One 200 ms timer was armed, the thread was killed,
    and the late answer posts nothing.
  - **Added:** two 120 ms fetches against the same 200 ms bound. Each wait fits under the
    bound, but the two together do not. This is the case that catches a deadline re-armed
    on each post. The plan's 300 ms case cannot catch that, because the bound has already
    fired during the first wait (see P2b).
  - `execMs` is 3 + 7 = 10, the sum of the thread's two per-run readings from an injected
    clock. A 20 ms session wait is left out.
  - `[probe CAP-04/concurrency]`: two tasks on two threads, with both sessions holding a
    fetch at the same time and B answered first. Each output carries only its own session's
    response. At most one fetch per task was in flight.
  - **Added (advisor):** a session refusal ends the task as `refused-by-node: not granted`,
    and the thread goes back to the pool. Six such tasks use one thread with no kills, and
    the thread's cache stays at `MAX_CACHED_REPLAYS`.
  - `runTask` with a logged request 0 that differs by one byte returns `not-replay-stable`,
    and the cache entry is retired.
- **Task 3, `c803a42f`.** A real dedicated Worker (`task-executor.worker.ts` behind
  `domThread`) runs `MODULE_FETCHES_ONCE` through an in-test session on chromium, firefox
  and webkit. It takes two posts, the output is the session's response, and
  `crossOriginIsolated` is `false`.

## Watched plants

Task 2 and Task 3 had no RED of their own, because the code landed in Task 1. Each plant
was restored by its surgical inverse and checked with `cmp` against a snapshot taken just
before the plant. Every `cmp` gave 0. **I was not strictly the only writer in the tree:** an
untracked `47-GAPS.md` appeared in the phase dir at 23:00:29 local, just before my first
edit. It is not mine and I did not touch it. No plant target was outside my own files, every
`cmp` gave 0, and every `git show --stat` showed only my files. The command was `npx vitest run --project node`
over worker-executor.test.ts and task-run.test.ts (33 tests). P8 used the browser command.

| id | plant | result |
|---|---|---|
| P1 | task-run.ts: delete `compiledForReplay.set(replay, module)` | EXIT 1, 2 failed: compile-once, cache bound |
| P2b | worker-executor.ts: re-arm the deadline before each re-post | EXIT 1, 1 failed: the two-fetch deadline case only |
| P3b | `execMs: discardedMs + response.execMs` to `response.execMs` | EXIT 1, 1 failed: the summed-time case |
| P4 | one log shared by every task (on `globalThis`) | EXIT 1, 3 failed, the concurrency probe among them |
| P5 | eviction loop disabled (`while (false && ...)`) | EXIT 1, 1 failed: the cache-bound case |
| P6 | the re-post guard after the await disabled | EXIT 1, 1 failed: the 300 ms deadline case, `expected 2 to be 1` on `thread.posted.length` (the late answer re-posted) |
| P7 | guest-fetch.ts `!bytesEqual` to `false && ...` | EXIT 1, 1 failed: the task-run divergence case |
| P8 | task-run.ts: the replay path disabled in `runTask` | browser EXIT 1, 3 failed, one per engine, each with its own text that `o2.fetch` is not callable. This also shows that the Worker runs the edited source |

**P6 is caught by one microtask hop.** `settled('...', () => true)` returns without
yielding, so the `posted.length` check runs one hop after `await answered`. That is enough
for the unguarded re-post to land, and P6 shows it does. A guard that re-posted later than
that hop would not be caught. I recorded this and did not change the spec.

**Two readings were not isolated.** P1 was a deletion, and its scripted inverse could not
find an empty string. P1 therefore stayed planted while the first P2 and P3 readings were
taken, and both of those readings also showed P1's two failures. I put P1's line back by
its inverse and `cmp` against P1's snapshot gave 0. Then I re-ran P2 and P3 alone. The
table shows those isolated readings, P2b and P3b. The P1 reading was taken first, with no
other plant in the tree.

## Barrel exports for 47-25

**None added.** `packages/core/src/index.ts` is not touched. These items are new and off the
barrel:

| item | where | kind |
|---|---|---|
| `answerFetch` | wasm.ts | function. Callers in core: `WasmExecutor.execute`, `WorkerExecutor.#fetchFor` |
| `PreparedGuest`, `GuestRun` | wasm.ts | types, not callable |
| `MAX_CACHED_REPLAYS` | task-run.ts | const, not callable |
| `cachedReplayCount` | task-run.ts | function, read by specs only |

`WasmExecutor.prepare` and `WasmExecutor.runOnce` are public methods on a class that is
already on the barrel. Their callers are `execute` and `runTask`'s replay path.
`WorkerTaskRequest.fetchLog` / `.replay`, the `needs-fetch` arm and
`WorkerExecutorOptions.fetchSessions` reach the barrel through types that are already
exported. The reachability guard passed in each of the three commit hooks. No register
file was edited.

## Deviations from Plan

**1. [Rule 3 - Blocking] `packages/core/src/executor/wasm.ts` is edited, and
files_modified does not list it.** `runTask` must run one replay against a posted log from a
cached Module. `WasmExecutor.execute` compiles on every call and loops over its own log, so
it cannot do that. The only other way was a second copy of the `o2` import object in
task-run.ts. The file header rules that out, and M16 would not guard the copy. So the run
became one class method, and M16's `find` line keeps its 10-space indent byte for byte
(mutation-guard green). The edit does not touch `ports.ts`, `Executor` or `ExecutionOutcome`.

**This changes the call edges that the plan's action and key_link describe.** `task-run.ts`
does not import `buildFetchImports`. `runTask` calls `WasmExecutor.runOnce`, and `runOnce`
calls `buildFetchImports` inside wasm.ts, an edge 47-05 already had. `worker-executor.ts`
imports `parseGuestFetchRequest` and `describeGuestFetchRefusal` directly. It does not
import `encodeGuestFetchResponse`: it encodes through `answerFetch`, and `answerFetch`
calls the codec inside wasm.ts. 47-11's objective (lines 78-80) describes 47-10's callers
as "`runTask` builds the fetch imports; `WorkerExecutor` parses and encodes". That is right
about which functions get reached, but not about which files import them. 47-11 reads its
register rows off the guard run, not off that sentence, so I found no acceptance grep or
row in 47-11 that this makes false. I did not edit 47-11.

**2. [Rule 3] task-run.test.ts was edited in Task 1.** It is a Task 2 file. The new
response arm makes `if (!response.ok) return; response.hostCalls` a type error, so the
narrowing became `response.ok !== true`. Without that change, Task 1's `tsc` would not pass.

**3. Two cases were added beyond the plan's behaviour list:** the two-fetch deadline case
(P2b shows why the plan's case is not enough) and the refusal and cache-bound case.

**4. The verify commands need `--reporter=verbose` to print the case titles**, as 47-05
found. I read the titles that way: 8 CAP-04 lines on the node lane and 3 engines on the
browser lane.

**5. TDD order:** I wrote the implementation for Task 1 before its spec. The RED was then
watched by plant, not observed first.

## What was NOT met, and what is not isolated

- **CAP-04 is not marked complete.** No production code opens a session yet. The fetch
  service (47-12) and the grant adapter (47-13) remain. `browserWorkerExecutor` and the node
  factories do not forward `fetchSessions` yet, so the browser spec builds `WorkerExecutor`
  directly over `domThread`.
- **On a real thread, only the browser lane runs the replay.** No node spec drives
  `workerThread()` (`node:worker_threads`) with a session. The Node side of the claim rests
  on the in-process thread, which runs the same `runTask` across `structuredClone`, and on
  the fact that `worker-thread.ts` and `task-executor.worker-thread.ts` pass responses
  through unchanged. I read them, and they were not changed.
- **Not measured: each re-post clones the whole `moduleBytes` again.** It goes to a thread
  that already holds the compiled Module and does not read the bytes on a cache hit. For a
  large guest (47-15's Javy figure) this is a cost of k extra module-sized clones per task.
- **While a fetch is pending, its thread is idle but held.** It counts against
  `maxThreads` for the whole network wait. This is required, because the compiled Module
  lives there. It also means slow fetches can fill the pool.
- **The deadline cases use absolute spans:** 200 ms against 300 ms, and 200 ms against
  2 x 120 ms. A slow host can only push a run further past the bound, so the refusal still
  fires. Under P2b the plant would go undetected only if the host stalled for more than
  about 80 ms between the second answer and the final run.

## Test lanes

- `npx tsc --noEmit -p .`: EXIT 0, read directly with no pipe, after each commit's change.
- Node verify (worker-executor, task-run, wasm, mutation-guard): EXIT 0, 287/287.
- Browser verify (`worker-executor.browser.test.ts`): EXIT 0, 30/30. The CAP-04 case passed
  on chromium, firefox and webkit. The core executor specs in the browser lane (wasm,
  worker-executor, task-run): EXIT 0, 291/291.
- **Full node lane after the final code commit (`c803a42f`), run twice.** Each run had
  exactly one red file, and each run's red file was different. Each red file passed alone.
  - Run 1: `/usr/bin/time -p npx vitest run --project node` gave **EXIT 1**: 1 failed /
    273 passed / 5 skipped (279 files), 4115 tests passed. real 117.88, user 1818.06,
    sys 523.50, `(user+sys)/real` 19.9. The red file was `quorum-agents.node.test.ts`: a
    spawned agent's enrollment failed with `The connection muxer is "closed" and not
    "open"`. Alone: EXIT 0, 4/4, real 22.42, ratio 1.61.
  - Run 2: **EXIT 1**: 1 failed / 273 passed / 5 skipped, 4115 tests passed. real 117.39,
    user 1822.36, sys 526.29, ratio 20.0. The red file was `speculation-agents.node.test.ts`
    (`no duplicate was dispatched ... ran 415ms against a threshold of 276ms`). It is on the
    brief's list of load-sensitive specs. Alone: EXIT 0, 6/6, real 9.09, ratio 4.12.
  - `quorum-agents` is **not** on the brief's list of load-sensitive specs.
    `speculation-agents` is on the list. 47-05's SUMMARY records the same pattern before
    this plan: spawned-agent specs red in the lane and green alone. **No lane was taken at
    `f05fa8d7` (HEAD before this plan).** A lane there is the reading that would settle
    whether these reds are older than this plan.
  - Neither red file is attributed to this plan by measurement. Both are spawned-agent
    specs that are sensitive to timing under lane load, and both passed alone. Without a
    session, the code path differs from HEAD only in refactors that keep behaviour, and
    the executor specs show that.
- STATE.md, ROADMAP.md, REQUIREMENTS.md and config.json were not touched.

## Self-Check: PASSED

- FOUND (`git merge-base --is-ancestor`) `4f85e181`, `65761630` and `c803a42f`.
- Each modified file exists. `git rev-list --count f05fa8d7..HEAD` gives 3 before this
  file's commit.
- `grep -c "needs-fetch" task-run.ts` gives 4 (needed at least 1).
  `grep -c "fetchSessions" worker-executor.ts` gives 5 (needed at least 2).
- M12's timer line `      const timer = setTimeout(() => this.#expire(id), this.#deadlineMs)`
  occurs exactly once. M16's line occurs once. mutation-guard is green.
