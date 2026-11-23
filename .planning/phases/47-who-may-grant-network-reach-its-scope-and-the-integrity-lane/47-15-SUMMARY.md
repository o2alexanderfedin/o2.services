---
phase: 47-who-may-grant-network-reach-its-scope-and-the-integrity-lane
plan: 15
subsystem: core executor, guest ABI (measurement only)
status: complete
tags: [cap-04, guest-fetch, trap-and-replay, javy, replay-cost]
requires:
  - "47-05: the native replay figure and guest-fetch.perf.test.ts, re-run in this session for a same-session comparison"
  - "47-11: the WASI arm the Javy guest would run on (WasiExecutor); not exercised by this plan's harness"
  - "47-01: the installed tree. The precondition printed true. This is the main tree, not a linked worktree, so the plan ran under 47-01's main-tree fallback with no other plan running"
provides:
  - "packages/core/src/executor/guest-fetch.ts: a dated docblock section with the Javy replay floor, its conditions, and what it does not measure"
affects:
  - "CAP-04's owner decision (measure one replay on a native and on a Javy guest): both halves now have a recorded figure"
actuals:
  size_chars_over_4: 644  # added lines under packages/ over ff6a684d..f1b1f844 (35 lines, 2579 chars)
  tasks: 3
  commits: 1  # one code (docblock) commit; this file's docs commit is not counted
plan_head_before: ff6a684d
plan_head_after: f1b1f844
tech-stack:
  added: []
  patterns:
    - "a replay floor for a guest that cannot fetch: instantiate the compiled Module plus _start, interleaved round by round with an in-tree fixture in the same process"
key-files:
  created: []
  modified:
    - packages/core/src/executor/guest-fetch.ts
decisions:
  - "The Javy binary is the latest official release, v9.1.0, approved in advance by the owner on the condition of checksum verification. The checksum matched before the binary ran"
  - "Two handler builds were measured, not one: the plan's exact shape (defines the handler only) and the same shape plus a call that prints {\"ok\":true}. The second proves _start ran the handler. Both use -J event-loop=y, because the handler is async"
  - "The harness drives the bare shim, as the plan says, not WasiExecutor. So the figure leaves out the executor's own per-run setup. That is stated in the docblock"
requirements-completed: []
---

# Phase 47 Plan 15: One replay's cost on a Javy guest Summary

**One replay of a minimal Javy guest costs at least 0.52 to 0.65 ms at the median and up to
1.17 ms at p95 on this host. That is about 6.5x the in-tree `wasi-echo` fixture in the same
run, and about 5x to 7.5x a native replay (0.087 to 0.105 ms, re-measured in the same
session). This is a floor: a stock Javy module has no `o2` import, so it cannot fetch.**

## Performance

- Started 2026-11-22 18:37, finished 2026-11-22 18:42 (host local time)
- 3 tasks, 1 code commit, 1 file

## Accomplishments

- **Task 1 (tracer).** The harness is
  `/private/tmp/claude-501/-Users-alexanderfedin-projects-o2-services/42ca2eab-146c-49e2-95c8-0f4a503208bc/scratchpad/replay-harness/replay.mjs`.
  It compiles each module once, then times N=200 rounds of `WebAssembly.instantiate` plus
  `wasi.start` after 20 warm-up rounds, interleaved round by round. It uses
  `@bjorn3/browser_wasi_shim` from this checkout's `node_modules`. On `wasi-echo.wasm`
  alone it printed compile 1.18 ms, median 0.046 ms, p95 0.089 ms. EXIT=0. real 0.12,
  user 0.09, sys 0.03. `git status --porcelain` was empty.
- **Task 2 (checkpoint).** The owner approved this earlier in the session: the latest
  official Javy release, with checksum verification. See "Supply chain" below.
- **Task 3, `f1b1f844`.** This commit adds a dated section to `guest-fetch.ts`'s docblock.
  `grep -c "Javy"` gave 2 before and 11 after. Nothing was deleted from the native section.

## Supply chain

| item | value |
|---|---|
| release tag | `v9.1.0` (bytecodealliance/javy, published 2026-07-30) |
| host | `uname -m` = `x86_64`, macOS |
| asset | `javy-x86_64-macos-v9.1.0.gz` (12 343 238 bytes) |
| published SHA-256 (from `javy-x86_64-macos-v9.1.0.gz.sha256` in the same release) | `6eed2927575dc2b3fb5a1563eee1ce0874e6da91c9cec39a728c9377a8cc7b5a` |
| computed SHA-256 (`shasum -a 256`, before the binary ran) | `6eed2927575dc2b3fb5a1563eee1ce0874e6da91c9cec39a728c9377a8cc7b5a` (match) |
| GitHub's asset digest for the `.gz` | same value |
| GitHub's asset digest for the `.sha256` file | `1464e8043c0e46c9334ed4bc88071b1ad06a39f397bd78e3a85730027a871876` |
| SHA-256 of the unpacked binary | `0161167d576a700a0605bd8b53a74612e8efaf1c0de87e6762867e14003fb6ff` |
| `javy --version` | `javy 9.1.0` |

The download went with `gh release download` into a new, empty directory,
`/private/tmp/claude-501/-Users-alexanderfedin-projects-o2-services/42ca2eab-146c-49e2-95c8-0f4a503208bc/scratchpad/javy/`.
The handler sources are in `.../scratchpad/replay-harness/`, and the built modules are in
`.../scratchpad/javy-build/`. Nothing went into the repository, nothing was installed
system-wide, and no sudo was used. The checksum file comes from the same release as the
asset, so it proves the download is intact. It does not prove the release itself is
genuine. That is the trust level the owner approved.

## Javy replay floor, measured

Host: Intel Xeon W-3245 @ 3.20GHz (32 logical cores), macOS, Node `v24.22.0`.
Built modules (`-J event-loop=y`):

- `handler.wasm`: the source is `export const handler = async (event) => ({ ok: true })`.
  1 358 181 bytes. 9 imports, all from `wasi_snapshot_preview1`: `environ_get`,
  `environ_sizes_get`, `clock_time_get`, `fd_close`, `fd_fdstat_get`, `fd_read`, `fd_seek`,
  `fd_write`, `proc_exit`. Exports `memory`, `cabi_realloc`, `config-schema`, `_start`.
  No `o2` import.
- `handler-invoked.wasm`: the same source plus
  `handler({}).then((r) => console.log(JSON.stringify(r)))`. 1 358 320 bytes, the same 9
  imports, and stdout `{"ok":true}` on every run.

| module | run 1 median / p95 | run 2 | run 3 | compile run 1 / 2 / 3 |
|---|---|---|---|---|
| `wasi-echo` (in tree, 364 bytes) | 0.0880 / 0.1762 ms | 0.0797 / 0.2051 | 0.0915 / 0.1624 | 1.54 / 1.23 / 1.37 ms |
| Javy handler | 0.5679 / 0.9407 ms | 0.5241 / 0.8266 | 0.5978 / 0.9122 | 4.48 / 3.13 / 3.56 ms |
| Javy handler, called | 0.6213 / 1.1722 ms | 0.5836 / 1.0937 | 0.6544 / 1.0415 | 4.82 / 3.54 / 3.15 ms |

- `/usr/bin/time -p` over the harness: real 0.52 / 0.46 / 0.50, user 0.71 / 0.65 / 0.69,
  sys 0.23 / 0.19 / 0.22, so `(user+sys)/real` 1.81 / 1.83 / 1.82. EXIT=0 in each run,
  read directly.
- `uptime` load averages were 23.8 to 25.2 (1 min) on 32 cores, before and after.

## Native figure, re-measured in the same session

`O2_PERF=1 /usr/bin/time -p npx vitest run --project perf packages/core/src/executor/guest-fetch.perf.test.ts`:

| run | calibration median | k=1 median | k=2 median | k=2 minus k=1 | real / user / sys |
|---|---|---|---|---|---|
| A | 0.1583 ms | 0.2757 ms | 0.3810 ms | 0.1053 ms | 1.71 / 1.72 / 0.53 |
| B | 0.1595 ms | 0.2714 ms | 0.3583 ms | 0.0869 ms | 1.72 / 1.71 / 0.54 |

Run B's EXIT was 0, read directly. Run A's output went through a pipe, so its EXIT was
not read. It printed "2 passed". The host-conditions reporter read load/core 0.74 to 0.77
("quiet"). These native figures are about 15 to 30% above 47-05's (0.0757 / 0.0823 ms).
The machine load was about twice as high this time (about 25 against about 12).

**The comparison.** The Javy floor divided by the native replay is 0.5241 / 0.1053 = 5.0x
at the lowest and 0.6544 / 0.0869 = 7.5x at the highest. Compile is 3 to 5 ms for the
1.36 MB module, because V8 compiles lazily. A task pays it once, not on every replay.
47-RESEARCH.md assumption A1 (`ms-scale per replay`) holds roughly: the median is below
1 ms and the p95 reaches about 1 ms. A JSPI fast path is not called for by this floor.
That decision is the owner's.

## Deviations from Plan

1. **Two builds, not one.** The plan's shape only defines `handler`, so `_start` runs
   QuickJS start-up and module evaluation but never calls the handler. A second build adds
   the call, to prove that the handler ran. Both are recorded.
2. **`-J event-loop=y`** was passed so that the async handler's promise settles in `_start`.
   The plan did not name a flag.
3. **The harness's shim is bare**: an empty stdin, no argv, no env, no pinned clock or
   entropy. That is the plan's specification, but it is not `WasiExecutor.runOnce`, so the
   executor's own per-run setup is not in the figure. The docblock says so.
4. **Worktree.** The plan says it runs in its own worktree. The brief says to work
   sequentially on the main tree (ISOLATION=none), and the brief wins.

## What was NOT met, and what is not isolated

- **No fetching Javy guest is measured.** A stock Javy module cannot import `o2.fetch`, so
  the figure is a floor. A real Javy replay also re-runs the handler's JS up to the fetch,
  and the executor's per-run setup. Neither is measured. This is the plan's stated scope,
  not a gap in it.
- **The Javy floor and the native figure come from different harnesses** (bare shim
  against `WasmExecutor.execute`) and different processes, run back to back. They are not
  one interleaved run. The in-process comparison is against `wasi-echo`, and that one is
  interleaved.
- **Native run A's EXIT was not read directly** (pipe). Run B's was 0.
- **CAP-04 is not marked complete.** This plan measures only.
- No mutation was planted. This plan adds a docblock and no logic, so no case can go red
  over it.

## Final node lane

`/usr/bin/time -p npx vitest run --project node` at `f1b1f844`: **EXIT=0**, read directly.
Test files 250 passed and 4 skipped (254). Tests 4202 passed and 38 skipped (4240).
real 69.27, user 688.28, sys 158.14, so `(user+sys)/real` is 12.2. The host-conditions
reporter read load/core 0.69 before and 1.69 after. `uptime` read 22.08 before and 54.07
after. No spec went red, so nothing needed a re-run.

## Self-Check: PASSED

- `f1b1f844` is on the branch. `git show --stat` lists only
  `packages/core/src/executor/guest-fetch.ts` (35 insertions).
- `npx vitest run --project node packages/core/src/executor/wasm.test.ts packages/node/src/vocabulary.node.test.ts`:
  EXIT=0, 2 files, 91 tests.
- `npm run typecheck`: EXIT=0, read directly.
- The pre-commit cheap guards passed (9 files, 471 tests). No `--no-verify` was used.
- STATE.md, ROADMAP.md, REQUIREMENTS.md and config.json were not touched. No binary and no
  `.wasm` was added to the repository.
