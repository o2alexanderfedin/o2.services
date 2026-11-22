---
phase: 47-who-may-grant-network-reach-its-scope-and-the-integrity-lane
plan: 11
subsystem: aot WASI executor, core barrel
status: complete
tags: [cap-04, guest-fetch, trap-and-replay, wasi-executor]
requires:
  - "47-05: guest-fetch.ts (buildFetchImports, fetchRunVerdict, describeGuestFetchRefusal, the codec, FetchSessions) and answerFetch in wasm.ts"
  - "47-10: landed before this plan (commits 4f85e181, 65761630, c803a42f, a231f729, 5b1f860b are on the tree). The guard was read after it"
  - "47-01: the installed tree. The precondition printed true. This is the main tree, not a linked worktree, so the plan ran under 47-01's main-tree fallback with no other plan running"
provides:
  - "WasiExecutorOptions.fetchSessions and the WASI replay loop in WasiExecutor.run"
  - "WasiExecutor.runOnce (public): one run from a fresh WASI world, decided from host state first; the WasiRun type"
  - "WasiFailure arm 'fetch-ended' { reason }, described as the reason word for word (the native arm's text)"
  - "fixture wasi-fetch.wat / .wasm / base64 entry, wasiFetch in wasi-fixtures.ts, registered in FIXTURES"
  - "@o2/core barrel: buildFetchImports, fetchRunVerdict, describeGuestFetchRefusal, answerFetch, parseGuestFetchRequest, encodeGuestFetchResponse, type FetchLogEntry"
affects:
  - "47-13 (the grant adapter: FetchSessions is still off the barrel; it must add the value export and pass the store to WasiExecutor in both factories, fabric-node.ts:3001 and browser-node.ts:2618)"
  - "47-25 (barrel audit: list below)"
actuals:
  size_chars_over_4: 7488  # added lines under packages/ over 1ceb050b..24768968 (29953 chars)
  tasks: 2
  commits: 3  # 2 task commits and 1 census fix; this file's docs commit is not counted
plan_head_before: 1ceb050b8012f99a9e947867d951265b48c7c300
plan_head_after: 24768968
tech-stack:
  added: []
  patterns:
    - "the WASI arm runs the native arm's replay: one compiled Module, a fresh WASI world per run, core's per-run o2 imports, core's verdict and answering step"
key-files:
  created:
    - packages/aot/src/fixtures/wasi-fetch.wat
    - packages/aot/src/fixtures/wasi-fetch.wasm
  modified:
    - packages/aot/src/wasi-executor.ts
    - packages/aot/src/wasi-executor.test.ts
    - packages/aot/src/fixtures/wasi-fixtures.ts
    - packages/aot/src/fixtures/wasi-fixture-bytes.ts
    - packages/aot/src/fixtures/wasi-fixtures.node.test.ts
    - packages/aot/scripts/compile-wasi-fixture.mjs
    - packages/core/src/index.ts
    - packages/node/src/reachability.node.test.ts
decisions:
  - "FetchSessions stays OFF the barrel. The guard's first run named core/FetchSessions: the census classifies by declaration flags (reachability.ts classify), so a class is callable even on an `export type` line. 47-13 adds the value export with its first production construction and does not own a register file, so a row written here would go stale in a commit that cannot fix it. The aot option is typed NonNullable<WasmExecutorOptions['fetchSessions']>"
  - "The WASI arm reuses answerFetch from wasm.ts rather than repeating its failure texts, so four barrel functions were added beyond the plan's three (Rule 3)"
  - "A task without a session is offered an empty `o2` namespace, so the engine names `fetch` in the link error. Without it V8 names only the namespace (P2 below)"
  - "The fixture fills its request body from random_get and clock_time_get before it fetches, so a replay that did not restart the entropy stream would send other bytes (advisor). The plan's fixture read nothing before the fetch, which would have left the determinism must-have untested"
requirements-completed: []
---

# Phase 47 Plan 11: The WASI fetch arm Summary

**A WASI command module that imports `o2.fetch` / `o2.fetch_read` beside
`wasi_snapshot_preview1` now runs on `WasiExecutor` by the native arm's trap-and-replay. It is
compiled once, and each run gets a fresh WASI world. The run uses core's per-run imports, core's
verdict and core's answering step. Without a session the module fails at instantiation, naming
`fetch`, on Node and on chromium, firefox and webkit.**

## Performance

- Started 2026-11-22T22:10:23Z, finished 2026-11-22T22:28:30Z (UTC)
- 2 tasks, 2 task commits and 1 census fix, 10 files

## Accomplishments

- **Task 1 (tracer), `e182c3bd`.** `WasiExecutor.run` compiles and checks the memory cap
  once, then loops over a new public `runOnce`. `runOnce` builds stdin, both sinks, the shim,
  the memory ref, the task's entropy stream and both counting wraps per run. It merges
  `buildFetchImports(log, ...)` as `o2` beside `WASI_NAMESPACE`. It reads `fetchRunVerdict`
  before the trap, overflow, exit code and stdout checks. Those checks are otherwise
  unchanged. A pending fetch goes through `answerFetch`.
  Through a session, `wasiFetch` gives ok, its output is the session's response, the session
  is asked once with `{url: 'https://reach.o2.test/wasi', method: 'GET', headers: {}, body}`
  where `body` = 8 bytes of `seededStream(taskSeed(task))` + `FIXED_REALTIME_NANOS` LE,
  compile ran once and instantiate twice, and `hostCalls` is 6. `execMs` is 10 + 3 from an
  injected clock, and the session wait is left out. Two shards of one job send different
  bodies. With no session, or with a session on an equal but different task object, the run
  fails `instantiation-failed`, and the text names `fetch`.
- **Task 2, `e131c675`.** These cases are added:
  - A session refusal ends the task as `{ kind: 'fetch-ended', reason: 'refused-by-node: not granted' }` after one instantiation. Through `execute`, the reason is the same text.
  - `runOnce` with a crafted log answers a byte-equal request from the log. With one body byte flipped, it ends `not-replay-stable: ... request 0 ...`.
  - `AbiExecutor`, over a real `WasmExecutor` and a real `WasiExecutor` that share one store, routes `wasiFetch` to the WASI side. The same task object arrives there, and the native side sees nothing.
  - `'wasi-fetch'` is in the WASI-shape list. The registry's byte-identity cases cover it through `FIXTURES`.
- **Census fix, `24768968`.** The full node lane went red on
  `reachability.node.test.ts > measures what member-expression is worth...`. It named exactly
  `core/buildFetchImports` and `core/fetchRunVerdict`. Every production call to them is inside
  `WasmExecutor.runOnce` or `WasiExecutor.runOnce`, which is the door the 2026-09-30 note
  names. I added both, with a dated note.

## The guard's first run (Task 1, with every barrel line in place, before any register edit)

`npx vitest run --project node packages/node/src/reachability-guard.node.test.ts --reporter=verbose`,
EXIT=1, 3 failed / 32 passed. At that point the barrel also carried `export type { FetchSessions }`.
Verbatim:

```
 × |node| packages/node/src/reachability-guard.node.test.ts > the guard cannot report clean because it looked at nothing > refuses to let the finding list grow silently past its stated size 10ms
   → the guard found 123 unreachable callable barrel exports against a bound of 122. A HIGHER number means a new exported-but-uncalled symbol arrived — run the guard and read the list. A LOWER number is wiring work landing and the bound should be lowered to match it, which is 22-03's register rather than an edit here. **The bound is named once and read here, as of 2026-08-26.** This sentence used to carry the literal `66` while the assertion below read `74`: the number was written twice, the two drifted apart across four raises, and every one of those runs printed a bound that was not the one being applied.: expected 123 to be less than or equal to 122
 × |node| packages/node/src/reachability-guard.node.test.ts > WIRE-02 — every unreachable export is named by a register, in both directions > names every unreachable export in one of the two registers 9ms
   → these callable barrel exports have no call path from any of the five entry points and are in neither register. Wire them, or add a row to OPEN_FINDINGS with a reason a reader can check — a count no longer covers for them: expected [ 'core/FetchSessions' ] to deeply equal []
 × |node| packages/node/src/reachability-guard.node.test.ts > WIRE-02 — every unreachable export is named by a register, in both directions > the reported set and the two registers are the same set 12ms
   → expected [ 'aot/describeWasiFailure', …(122) ] to deeply equal [ 'aot/describeWasiFailure', …(121) ]
```

- Named: `core/FetchSessions`, and nothing else. Its row: **none**. It was taken off the
  barrel instead (see decisions). The second run, on the committed tree, was green (35/35,
  inside the Task 1 verify, EXIT 0, 384 tests).
- Not named: `buildFetchImports`, `parseGuestFetchRequest`, `encodeGuestFetchResponse`,
  `fetchRunVerdict`, `describeGuestFetchRefusal`, `answerFetch`.
- `DISPOSITION_CEILING` (73) and `UNREACHABLE_CEILING` (122) did not move. Neither register
  file is in any commit of this plan.

## Barrel exports for 47-25

| export | kind | guard (Task 1 run) |
|---|---|---|
| `buildFetchImports` | function | not named. Reached via `WasiExecutor.runOnce` / `WasmExecutor.runOnce`, and through member edges only (ablation list, `24768968`) |
| `fetchRunVerdict` | function | not named. Same callers and the same member-edge-only path as `buildFetchImports` |
| `describeGuestFetchRefusal` | function | not named. Callers: `WasiExecutor.runOnce`, `answerFetch`, `WasmExecutor.runOnce`, `WorkerExecutor` |
| `answerFetch` | function | not named. Callers: `WasiExecutor.run`, `WasmExecutor.execute`, `WorkerExecutor.#fetchFor` |
| `parseGuestFetchRequest` | function | not named. No aot caller. Callers in core: `buildFetchImports`, `WorkerExecutor` |
| `encodeGuestFetchResponse` | function | not named. No aot caller. Caller in core: `answerFetch` |
| `FetchLogEntry` | type, not callable | n/a |
| `FetchSessions` | **not exported**. Class, callable by the census | named in the first run, then removed. 47-13 exports the value |

The callers in this table come from reading the source, except the member-edge-only claim for
the first two, which the ablation measured. Which non-member path keeps the other four reached
was not traced.

## Watched plants

I was the only writer. Each plant was restored by its inverse and checked with `cmp` against a
snapshot taken just before it. The command was `npx vitest run --project node packages/aot/src/wasi-executor.test.ts`.

| id | plant | result |
|---|---|---|
| P1 | one entropy stream for the whole process (`globalThis`) | EXIT 1, 5 failed: 2 older entropy cases and 3 CAP-04 cases, `not-replay-stable ... request 0`. **Not a reading of the new case alone**, because the older cases catch it too |
| P1b | one stream per task object, shared across that task's replays | EXIT 1, 4 failed, all CAP-04 (`not-replay-stable`). No older case catches it, so it is the reading for the determinism must-have |
| P2 | `o2` offered only with a session | EXIT 1, 1 failed: the no-session case, `expected 'instantiation failed: WebAssembly.ins...' to contain 'fetch'` |
| P3 | the `needs-fetch` verdict ignored | EXIT 1, 3 failed: `trap during execution: Symbol(o2.needs-fetch)` |
| P4 | the `refused` verdict ignored | EXIT 1, 1 failed: the divergence case |
| P5b | `AbiExecutor` sends WASI modules to native | EXIT 1, 1 failed: the routing case |
| P6b | the session refusal text replaced | EXIT 1, 1 failed: the refusal case |
| P7 | one extra `runOnce` after a refusal | EXIT 1, 1 failed: the refusal case, `expected 2 to be 1` |

**Two readings were not isolated.** P5 (`return this.#native.execute(task)`) could not be
undone by the scripted inverse, because that text occurs more than once in `abi-router.ts`.
So P5 stayed planted while P6 was read, and the P6 reading also showed the routing case red.
I restored P5 by its unique context (`cmp` 0 against P5's snapshot). Then I re-ran both as
P5b and P6b, each alone. The table shows those isolated readings.

## Deviations from Plan

1. **[Rule 3] `packages/aot/scripts/compile-wasi-fixture.mjs` was edited, and files_modified
   does not list it.** Its `FIXTURES` list drives `build:fixtures` and the directory test. A
   `.wat` missing from that list is never compiled, and the registry test goes red.
2. **[Rule 3] Four barrel functions beyond the plan's three, plus `FetchLogEntry`.** The loop
   needs `fetchRunVerdict`, `describeGuestFetchRefusal` and `answerFetch`. Reusing
   `answerFetch` keeps one copy of its failure texts. The aot package calls neither
   `parseGuestFetchRequest` nor `encodeGuestFetchResponse` directly. They are exported because
   the plan names them, and the guard does not name them.
3. **`FetchSessions` is not on the barrel**, though the plan asks for a type export. Reason:
   the decisions entry above. The spec takes the class by relative path
   (`../../core/src/executor/guest-fetch.ts`), as other packages' specs take core fixtures.
4. **[Rule 3] `packages/node/src/reachability.node.test.ts` was edited** (census fix). The brief
   makes a census spec reddened by this plan's change this plan's to fix. The red reading is the
   lane run quoted above. It is the planted-red check, and the case was green after the edit.
5. **`UNREACHABLE_CEILING` read 122 at HEAD, not 121 as the plan says.** It did not move.
6. **The fixture differs from the plan's behaviour line.** Its body carries entropy and the
   clock, and it has a 16-byte body rather than an empty one, for the determinism must-have.
7. **`hostCalls` now counts the final run's `o2` calls as well.** This follows the native arm.
   The `WasiRunOutcome.hostCalls` docblock says so. A task without a session counts as before,
   because the empty `o2` adds no calls.

## What was NOT met, and what is not isolated

- **CAP-04 is not marked complete.** No production code opens a session. Both factories still
  build `WasiExecutor` without `fetchSessions` (`fabric-node.ts:3001`,
  `browser-node.ts:2618`). That wiring is 47-13's.
- **No register row was written.** So the must-have "a `HIDDEN_BY_DISPATCH` row ... or an
  `OPEN_FINDINGS` row" holds vacuously: the guard named none of the plan's three functions.
- **The WASI arm is not on a compute thread.** `WasiExecutor` runs inline. There is no
  WASI `runTask` path, so a WASI guest's replay is not exercised on a Worker. This was not in
  this plan's scope, and no plan of this phase that I read schedules it. I record it here and
  did not add a `47-GAPS.md` row, because whether WASI runs on the worker tier at all is a
  design question, not a defect in these files.
- **P1's reading is not isolated** (see the table). P1b is.

## Test lanes

- `npm run typecheck` EXIT 0 after each of the three commits, read directly.
- Task 1 verify (wasi-executor, mutation-guard, reachability-guard, `--reporter=verbose`):
  EXIT 0, 384 tests, and the CAP-04 describe title printed.
- Task 2 verify (+ wasi-fixtures, abi-router): EXIT 0, 441 tests.
- Browser `wasi-executor.test.ts`: EXIT 0. 140 tests each on chromium, firefox and webkit,
  420 in all. At Task 1 it was 137 each, and the no-session text named `fetch` on all three
  engines.
- **Full node lane after the final code commit (`24768968`):**
  `/usr/bin/time -p npx vitest run --project node` gave **EXIT 0**: 247 passed / 4 skipped
  (251 files), 4070 tests passed, 38 skipped. real 76.37, user 661.57, sys 158.15,
  `(user+sys)/real` 10.73. The host-conditions reporter read load/core 0.62 before and 1.10
  after ("quiet").
  The previous run, at `e131c675`, gave EXIT 1 with one red file, the census case fixed in
  `24768968`: real 69.32, user 656.37, sys 149.66.
- The agents lane was not run. This plan adds and changes no spec that spawns an agent.
- STATE.md, ROADMAP.md, REQUIREMENTS.md and config.json were not touched.

## Self-Check: PASSED

- FOUND (`git merge-base --is-ancestor`) `e182c3bd`, `e131c675`, `24768968`.
- `grep -c "fetchSessions" packages/aot/src/wasi-executor.ts` is at least 2.
  `packages/aot/src/fixtures/wasi-fetch.wasm` is present.
- J2's `find` in `core/src/index.ts` still matches once (mutation-guard green).
