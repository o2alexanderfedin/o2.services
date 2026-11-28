# Phase 47 gap closure, batch 4: A13, A14 (the remaining sub-items) and 47.1-GAPS G4

Owner instruction, 2026-11-21: "ensure all gaps are fixed." A row closes only when the fix is
in, a case fails without it, a plant was watched red and restored with `cmp`, and the observed
text is recorded. A13 and G4 meet that. A14 closes two more sub-items. Its five enrolment-cluster
sub-items do **not** close, for a measured reason, and they end this batch at a checkpoint.

Sequential executor on the main working tree. Every commit was made with explicit paths through
`.githooks/pre-commit`, and the 9 cheap guards passed each time. `git show --stat` listed only
this batch's files each time.

## Commits

| Commit | Row | What |
|--------|-----|------|
| `9bbf3c49` | 47.1 G4 | `git-flow-rules` A16 cases: a 60 s budget from a measurement of disk-write contention |
| `29284dd6` | A13 | the reach-fetch abort case fails by name; the app-endpoint P2 plant alone reads both halves |
| `ff2cc44a` | A14 browser-lane-peers | the `rm` retry is gone; the datastore close it hid is measured |
| `d9aa74f1` | A14 speculation-agents | the fixture thaws after both expected duplicates settle, not after the first |
| (docs) | registers | this report, rows A13, A14 and A22 (new), and G4 |

**Plant protocol.** `scratchpad/4/plant.py` is the 3b script, unchanged: one exact-once
replacement, a copy taken just before planting, the command, the restore at the planted offset
in a `finally`, then `cmp` against the copy. Every plant below printed `CMP=0`. One plant at a
time, with no other edit in the tree.

**Contention sources.** The host ran other projects' `cpp2rust` processes (4 at about 100%) and
a Python job throughout. None were touched. Added contention, stopped by recorded PID only:
- CPU burners (`node -e 'for(;;){}'`).
- Disk writers (`ioburn.mjs`): each writes 4 MiB and calls `fsync`, in a loop, in a scratchpad
  directory.

Each reading below names the source and the count.

## 47.1 G4: `git-flow-rules`, the four A16 cases on a 5000 ms default

**Cause, measured.** `gfr-probe.mjs` repeats the A16 `fakeRoot` and `runHook` with a mark per
phase. A spawn calibration (20 x `git --version`) runs beside it in the same run.

| contention | spawn cal. | `init` | `seed` | `hook` | `rm` | case, with runner |
|------------|-----------|--------|--------|--------|------|-------------------|
| none (load 8) | 465 ms | 81 ms | 95 ms | 540 ms | 6 ms | 0.74 s to 0.86 s |
| a full node lane running (load 24 to 96) | 921 to 1004 ms | | | | | 1.37 s to 2.06 s (1.46 to 2.23 calibrations) |
| 128 CPU burners (load 77 to 86) | 783 to 791 ms | | | | | 1.33 s to 1.35 s |
| 16 disk writers | 477 ms | 0.7 s to 1.4 s | 0.6 s to 1.1 s | 0.7 s to 1.1 s | 0.1 s to 0.8 s | 2.8 s to 3.1 s |
| 64 disk writers | 475 to 516 ms | 0.3 s to 12.0 s | 0.5 s to 11.4 s | 2.1 s to 2.7 s | 4.1 s to 5.7 s | 7.8 s to 25.8 s |

- The spawn cost barely moves. CPU contention costs 1.7 times. Disk-write contention costs up
  to 30 times, in the phases that create and remove files.
- `-c core.fsync=none` on the fake root's git calls did not change the 16-writer reading. So the
  cost is file creation, not the flush.
- A file-creation calibration (10 x `mkdtemp`, 25 writes, `rm`) did not track the case: 12.6
  calibrations quiet, 0.6 at 16 writers. So the fix is a budget, not a ratio.

**Fix.** `A16_CASE_BUDGET_MS = 60_000` on the four A16 cases, with the table above in the
docblock.

| Plant | Conditions | Observed |
|-------|------------|----------|
| G4-P1 `A16_CASE_BUDGET_MS = 60_000` to `5_000` | spec alone, 64 disk writers | EXIT=1, `Tests 4 failed \| 27 passed`, each `Error: Test timed out in 5000ms.`, the cases 21.1 s to 29.9 s |
| (control) budget in | spec alone, 64 disk writers, the next run | EXIT=0, 31/31, cases 18.6 s to 25.1 s, `real 94.07`, `user 1.99`, `sys 2.01` |

60 s is twice the worst reading (29.9 s), and five times the worst lane reading (12.2 s).

**Tie to the lanes (A16 as a file-creation gauge).** 22 full node lanes in the scratchpad since
`7d9f36cc` were read:
- 6 lanes had an A16 case at 5.7 s or more. 4 of them also had a red enrolment-cluster file (5
  reds in all).
- 16 lanes had every A16 case at 2.3 s or less. 2 of them had one (3 reds).

The red lanes' own disk activity was not measured, so this is a correlation.

## A13: mutation readings that were not isolated

**47-01, `reach-fetch.node.test.ts`.** The plant diffs were not kept. Each plant was rebuilt from
the effect 47-01 recorded, and re-taken alone.

The abort case used to fail only as `Test timed out in 5000ms.`, which reads the same as a load
red. It now checks that the port settles within one event-loop turn of the abort. The port
rejects inside the abort listener, so a port that ignores the signal fails by name at once.

| Plant | Observed (EXIT=1 each) |
|-------|------------------------|
| A13-L lookup widened (`if (!isTestName(hostname))` to `if (false)`) | `1 failed \| 6 passed`, only the outside-name case: `expected 'ERR_TLS_CERT_ALTNAME_INVALID' to be 'ENOTFOUND'` |
| A13-R 3xx rejection off (`if (status >= 300 && status < 400)` to `if (false)`) | `1 failed \| 6 passed`, only the 302 case: `promise resolved "Response { status: 302, …" instead of rejecting` |
| A13-A abort listener off (`addEventListener('abort', …)` to `void onAbort`) | `1 failed \| 6 passed`, only the abort case: `the port did not settle within one event-loop turn of the abort: expected false to be true` |

The untrusted-CA and second R2 readings were already isolated in 47-01, and were not re-taken.

**47-08 P2b, `app-endpoint-webrtc.e2e.test.ts`.** P2b was P2 plus a disabled assertion. The
`isFabricRpc` assertion is now `expect.soft`, so P2 alone runs on to the exec.

| Plant | Lane | Observed |
|-------|------|----------|
| A13-P2 `browser-node.ts` `return rpc` to `return this.rpc` | e2e | EXIT=1, `Tests 1 failed (1)`. One case, two texts: `expected true to be false` at `:287` (`expect.soft(opened.isFabricRpc)`), then `expected { kind: null, ok: false, …(1) } to deeply equal …` with `"reason": "not an exec reply"` at `:357` |

Unplanted, the e2e file is green: `EXIT=0`, 1/1, `real 14.75`. 47-08's P4 is not in row A13 and
was not re-taken. It stays a finding (EXIT=0), not a reading.

## A14, `browser-lane-peers.ts`: the `ENOTEMPTY` teardown

47-gaps-2 (`fd05a88c`) added the `rm` retry (`maxRetries: 5`) for an `ENOTEMPTY` on
`<dir>/.datastore`. That was before `c92151e7`, which makes `FabricNode.stop()` close its own
datastore.

`blp-probe2.ts` drives `startLanePeer` and `stopLanePeers`. It records every datastore write after
a node's `stop()` resolved, and how the write ended. Two peers per run, 3 runs per arm:

| Arm | Conditions | Writes after `stop()` resolved, per run |
|-----|------------|----------------------------------------|
| tree, provider + enrolled | quiet | 2, both refused (closed) |
| tree, two plain peers, one dialled | quiet, and 64 disk writers | 2, both refused, in every run |
| A14B-P1q `this.#ownDatastore?.close()` removed | quiet, both shapes | 2, both `threw ENOENT`: the write went to the directory after `rm` finished |
| A14B-P1io the same plant | 64 disk writers, plain | 2, both `threw ENOENT` |

- The writer is the one `c92151e7` closed. With the close in, nothing reaches the directory.
- The retry is removed, because it could only hide a regression of that close.
- `datastore-persistence.node.test.ts`'s 47-GAPS A14 case is the one that goes red without the
  close (3b, A14S-P1a and P1b).
- An `ENOTEMPTY` itself was not reproduced. In these runs `rm` finished before the late write.
- The first probe attempt under 64 writers used an enrolling pair. It failed at enrolment before
  any teardown reading, and is not counted (see the enrolment cluster).

Browser lane, `app-endpoint.browser.test.ts` (which loads this module): EXIT=0, 3 files (3
engines), 12 tests, `real 13.61`.

## A14, `speculation-agents`: a race in the fixture

**Cause, read from two red lanes' printed lines** (`lane1.log`, and 3b `lane-final-1.log`):
- `dispatches 23 against 22 shards`: one duplicate, on the tracked public shard (from the shard
  list), `spent 1`.
- `frozen-to-released` 415 ms and 527 ms.
- The paired-owner shard settled at 420 ms and 460 ms, unduplicated.

The fixture resumed all three frozen nodes when the **first** duplicate settled. Read from that,
not observed directly: the paired owner's node was released before the scheduler judged its
shard a straggler, so the node answered and the shard was never duplicated. When the paired
shard was judged was not recorded.

**Fix.** The thaw fires when both expected duplicates, the tracked public shard's and the paired
shard's, have settled. A new assertion holds the order without load: the thaw is decided no
earlier than both settled.

| Plant | Conditions | Observed |
|-------|------------|----------|
| A14SP-P1r1 the thaw back to `if (duplicate) thaw()` | alone, quiet (load 9 to 13) | EXIT=1, `1 failed \| 5 passed`: `the thaw was decided at 4305, and the expected duplicates settled at 4592 and 4548` |
| A14SP-P1r2 the same | the next run | EXIT=1, `1 failed \| 5 passed`: `the thaw was decided at 4313, and the expected duplicates settled at 4313 and 4542` |
| (control) fix in | alone, quiet | EXIT=0, 6/6, `real 9.77`; `dispatches 33`, `spent 11` |
| (control) fix in | alone, 128 CPU burners (load 40 to 84) | EXIT=0, 6/6, `real 38.83`; threshold 357 ms, frozen public shard 1571 ms |

The spec's mutation-ledger entries (`X1`, `X2`) plant `bench.ts`, not the thaw, so their texts
are not affected.

## A14, the enrolment cluster: NOT closed

The five sub-items are `enrollment-cost`, `owner-domain-agents`, `result-signature`,
`quorum-agents` and `closed-fabric-agents`.

**The texts, sorted**, across the past lane logs and this batch's three 32-writer arms:
- `rpc to <provider> timed out after 30000ms`: most of them. Seen at 32 writers (tree arm 2,
  async arm 3).
- `rpc send to <provider> failed: …`, with five endings: `The operation was aborted due to
  timeout` (2), `Cannot write to a stream that is closed`, `Unexpected EOF - stream closed after
  reading 0/1 bytes`, `The connection muxer is …` (cut in the log itself) and `[object Event]`
  (1 each). Seen at 32 writers (tree arm 2, budget arm 1). `[object Event]` was not seen in any
  arm; it is 47.1-GAPS G1's, not this row's.
- `--peer-addr … could not be dialled: The operation was aborted due to timeout` (exit 2,
  closed-fabric). Seen at 32 writers (tree arm 1).
- `result-signature`'s `expected false to be true` at `combineOn`. Seen at 32 writers (budget
  arm 1).

**Cause, measured: awaited datastore writes under disk-write contention.** `enrol-probe.ts` runs
a provider and an enrolling `FabricNode` in one process. It times every `FsDatastore.put` and the
authority's `enrol`, and samples the event-loop lag.

| Conditions | provider start | enrolled start | puts during enrolment | summed put time | longest put | `enrol` entered | loop lag |
|------------|---------------|----------------|----------------------|-----------------|-------------|-----------------|----------|
| quiet | 67 to 184 ms | 122 to 172 ms | 35 | 16 to 17 ms | 1 ms | at 108 to 155 ms | 19 to 61 ms |
| 64 disk writers, run 1 | 6771 ms | 43 996 ms, **failed** `timed out after 30000ms` | 37 | 25 387 ms | 1341 ms | **never** | 6714 ms |
| 64 disk writers, run 2 | 2007 ms | 41 635 ms, **failed**, the same text | 31 | 20 183 ms | 1128 ms | **never** | 6992 ms |

In a quiet run, 55 of 58 writes were `/peers/…` records. Skipping unchanged writes in the store
would remove none of them, and the reason is in libp2p, not in the instrument (whose byte check
keyed values across both nodes' stores, so it does not settle this by itself):
`@libp2p/peer-store`'s `#saveIfDifferent` (`dist/src/store.js`) sets `peer.updated = Date.now()`
and then calls `datastore.put` **unconditionally**. `peerEquals` is computed only for the
`updated` flag it returns. So every patch writes, and the bytes always differ by the timestamp.
The timestamp drives peer expiry (`maxPeerAge`), so a store that dropped such writes would change
expiry.

**What does not fix it, measured A/B.** No repo edit was kept. First, the same probe in one
64-writer session:

| `put` | enrolled start | `enrol` entered | loop lag |
|-------|----------------|-----------------|----------|
| the tree's (sync write + rename) | 18 913 ms, enrolled | at 16 637 ms | 5549 ms |
| async write + rename (a probe-only subclass) | 10 018 ms, enrolled | at 8973 ms | 220 ms |
| in memory | 647 ms, enrolled | at 136 ms | 149 ms |

Then the five agent specs together. A preload in the agent children (`putspan2.mjs`) records
put spans and loop lag, buffered.

| Arm | Writers | EXIT | Files | put settle p50 / p99 / max | loop blocked by a put, max | loop lags over 200 ms |
|-----|---------|------|-------|---------------------------|----------------------------|-----------------------|
| tree | 0 | **0** | 5 passed, 16/16, `real 33.98` | 0.7 / 5.9 / 47.7 ms | 47.7 ms | 59, worst 904 ms |
| tree | 32 | 1 | 5 failed, 6 tests failed, `real 273.78` | 278 / 796 / 1276 ms | 1276 ms | 878, worst 6920 ms |
| async `put` (a candidate edit, reverted) | 32 | 1 | 5 failed, 4 tests failed, `real 219.00` | 375 / 2854 / 5753 ms | 1.2 ms | 48, worst 757 ms |
| tree + `rpcTimeoutMs` 300 000 injected | 32 | 1 | 4 failed, 1 passed, `real 294.05` | 351 / 911 / 1690 ms | 1690 ms | 1050, worst 7399 ms |

- An async `put` removes the loop blocking (1.2 ms), and the specs stay red with the same
  `timed out after 30000ms`. So the cost is the latency of **awaited** writes, not a blocked
  loop. The candidate was reversed by its inverse. `cmp` against the pre-edit copies printed
  nothing, and `git diff --quiet` held for both files.
- With a 300 s RPC budget: 40 agent processes started, and 32 wrote a start record; **8 never
  settled** (killed at teardown, or still waiting). Of the enrolling starts that settled, 15
  resolved, in 6.2 s to 19.0 s. Three threw: two `failed (refused …)` from one provider, which
  are `enrollment-cost`'s own expected refusals (that file passed), and one `unreachable`
  (`rpc send … failed: The operation was aborted due to timeout`) at 20.0 s. The files still
  went red on **other** budgets:
  - `did not announce in time` (60 s), twice;
  - `EncryptionFailedError: The operation was aborted due to timeout` (the Noise handshake);
  - an `ENOTEMPTY` in `closed-fabric-agents`' `afterAll` (row A22 below).

  One announce timeout's stderr also carries `relay reservation refused: PERMISSION_DENIED` for
  `member-at-seed`, an enrolled member. Whether that refusal is a timed-out admission check was
  not checked. So no one budget is the fix.
- An earlier lane was instrumented per put without buffering, so the instrument added writes;
  it is not counted as a clean reading. It read 277 agent processes issuing 99 792 puts in one
  node lane, p99 238 ms, max 5185 ms. The count does not depend on the instrument.

**Why this stops at a checkpoint.** This is a correct node on a slow disk. Every arm with the
writers removed is green, and nothing in the cluster's code is wrong in a way a case can force
without load. Each remaining fix changes something this batch may not decide alone:
1. **The store.** A write-behind or coalescing `FsDatastore` changes what a resolved `put`
   means. That is an owner decision.
2. **A lane.** Run the multi-process agent specs at `fileParallelism: false`, as `aot` does (the
   2026-08-25 precedent), so their own disk writes stop contending with each other. It costs
   lane time, and it is a `vitest.config.ts` change.
3. **A budget lever.** `bin/agent.ts` has no `--rpc-timeout-ms`. Adding a flag to a production
   binary is the owner's call, and the budget arm shows it is not enough alone.
4. **Upstream.** `@libp2p/peer-store` could skip the write when `peerEquals` holds and the last
   write is recent. That is a change to libp2p and to peer expiry, not to this repository.

## A22 (new): agent-spec teardowns resolve before a SIGKILLed child has exited

- `closed-fabric-agents`' `stopChild` sends SIGTERM. After 10 s it sends SIGKILL and **resolves
  at once**, without waiting for `exit`. The `afterAll` then removes the work directory.
- Seen once, in the 32-writer budget arm: `Error: ENOTEMPTY: directory not empty, rmdir
  '…/member-at-seed/.datastore'`.
- An agent outliving the SIGTERM there is consistent with the slow shutdown measured above. It
  was not traced to this helper directly.
- The same helper shape (`child.kill('SIGKILL')` and then `resolve()` in the timer) is in at
  least 19 other `*.node.test.ts` files.
- The fix: resolve only on `exit`, after the SIGKILL too. It is a new row, not done here,
  because it spans those files.

## Lanes

Final node lane, after the last code commit (`d9aa74f1`), nothing staged, no plant live, no
burners and no preload. Run twice, `EXIT=$?` read on the line after the command:

| Run | EXIT | Files | Tests | real / user / sys | (user+sys)/real | load before, after |
|-----|------|-------|-------|-------------------|-----------------|--------------------|
| 1 | **0** | 275 passed, 5 skipped (280) | 4203 passed, 42 skipped | 133.49 / 1854.59 / 559.92 | 18.1 | 11.29, 60.27 |
| 2 | **0** | 275 passed, 5 skipped (280) | 4202 passed, 43 skipped | 128.44 / 1856.66 / 543.71 | 18.7 | 51.61, 83.36 |

No file was red, so no file was re-run alone.

Earlier lanes in this batch, recorded and not counted as final:
- `lane-measure-1` (before any change, with the G4 probe running beside it): EXIT=0, 275 passed.
- `ps-lane0` (a put-timer preload in every agent child, unbuffered): EXIT=1, 8 files failed. The
  instrument added a write per put, so this lane measured the instrument too.

Other lanes, for the files this batch touched:
- e2e, `app-endpoint-webrtc.e2e.test.ts`: EXIT=0, 1/1, `real 14.75`.
- browser, `app-endpoint.browser.test.ts` (loads `browser-lane-peers.ts`): EXIT=0, 3 files, 12
  tests, `real 13.61`.
- node, `git-flow-rules` + `reach-fetch` together: EXIT=0, 38/38.
- node, `speculation-agents` alone: EXIT=0, 6/6.

## What is not met, and what this batch did not do

- **A14 stays open** for `enrollment-cost`, `owner-domain-agents`, `result-signature`,
  `quorum-agents` and `closed-fabric-agents`. The cause is measured, no fix is in, and the
  batch ends at a checkpoint.
- **A22 is new and open.**
- **G4 is a budget, not a removal of the cost.** The file creation stays, because it is what the
  case exercises. The budget's headroom at 64 writers is 60 / 29.9 = 2.0 times.
- **The 64-writer contention is synthetic.** It reproduces the slowdown and the red. The red
  lanes' own disk activity was not measured.
- **`speculation-agents`' interleaving is read from printed lines**, not observed. The new
  assertion holds the order the fix needs, on any host.
- **The G4 docblock differs slightly from the logs.** It says 47.1-05's three reds were "on
  three different cases"; 7623 ms and 12202 ms were the same case (the runner case), so two
  cases. Its 16-writer row gives `seed` up to 1.1 s and the case up to 3.1 s; one 16-writer
  session read `seed` 1.3 s and a case of about 3.7 s. The spec was not edited for this, because
  a spec edit after the final lanes would move their reading. The budget's derivation (the
  64-writer readings) is unaffected.
- **The new thaw assertion reads the first duplicate record per shard**, and the thaw condition
  accepts any settled duplicate of that shard. The tracked shard is held to exactly one
  duplicate (`attempted` has two entries). The paired shard is not. If the paired shard ever
  carried two duplicates and the later settled first, the assertion would go red without a
  defect. That was not observed.
- **`browser-lane-peers`: an `ENOTEMPTY` was not reproduced** in any arm. The evidence is that
  every post-stop write is refused with the close in, and reaches the directory without it.

## Batch 4b (2026-11-22): the serial `agents` lane, and A22

Owner ruling, 2026-11-22: option 2 above, a serial lane for the agent specs, and close A22 in
the same batch.

### Commits

| Commit | Row | What |
|--------|-----|------|
| `f509c732` | A22 | one teardown helper, `child-teardown.ts`, replaces 36 copies; it waits for the exit after SIGKILL |
| `4a4e1abd` | A14 | the `agents` project, `AGENT_SPECS`, the census spec, scripts, deploy gates and CI |
| `c6af52cc` | A14 (lane) | the reachability walk skips `.wrangler`, found by the first final node lane |
| (docs) | registers | this section, rows A14, A22 and A23 (new) |

### The rule, and the measurement behind it

`AGENT_SPECS` in `vitest.config.ts` is derived from the tree each time the config loads. A
`packages/<pkg>/src/**` `.node.test.ts` belongs to `agents` when either of these holds:
- it resolves `./bin/agent.ts` with `new URL(…, import.meta.url)` **and** calls `spawn(`;
- it imports `processFabric` from `./bench-fabric.ts`, which spawns `bin/agent.ts` itself.

**Measured first.** All 280 `node` specs were run one at a time, 6 at once, with a preload
(`census/spawnlog.cjs`) that logged every `child_process` spawn naming a `bin/*.ts` script:
- 30 files started `bin/agent.ts`. The rule selects all 30.
- The rule selects one more, `aot-dispatch.node.test.ts`. Its cases spawn two agents and were
  skipped on this host (no elfconv image), so the measurement could not see them.
- A first draft of the rule matched `processFabric(` anywhere. It also matched
  `bench-driver` and `bench-results`, which only name it inside a string and a comment. The rule
  reads the import instead.
- Three specs start `bin/bench.ts` with `--quick --discover` (`discover-arm`, `sovereign-arm`,
  `bench-attestation`), and `coverage-agents` once. No `bin/agent.ts` was logged under any
  `bench.ts`: that path builds an in-process fabric. They stay in `node`.

Collected by vitest after the change: `node` 250 files, `agents` 31, none in both. Under
`O2_UNIT_ONLY=1`, `agents` holds 1 file (`identity-at-rest`, which has no measured span), so
CI's unit job runs it as a second step rather than dropping it.

### The census: `agent-lane-census.node.test.ts`

It reads both lanes from `vitest list --project <name> --filesOnly`, finds spawners with its
own detector over comment-stripped source, and holds the 30 measured files as a third reading.

| Plant (in `vitest.config.ts`) | Observed (EXIT=1 each) |
|-------------------------------|------------------------|
| CEN-P1 `...AGENT_SPECS,` removed from the `node` exclude | `in both lanes, so it runs twice: expected [ …(31) ] to deeply equal []` |
| CEN-P2 `include: AGENT_SPECS.slice(1)` (one file omitted) | 3 failed: `in neither lane, so it never runs`, `starts an agent but runs in the node lane` and the measured-files case, each naming `admission-agents.node.test.ts` |
| CEN-P3 the `processFabric` clause removed from the rule | 2 failed: `starts an agent but runs in the node lane`, naming `bench-fabric` and `bench-process-ladder` |

`slow-specs.node.test.ts` still models `node` and `agents` as one population, because
`NODE_MEASUREMENT.files` and `MEASURED_NODE_SPANS` were measured over that population. It now
also asserts that the config declares the `agents` project and excludes `AGENT_SPECS` from
`node`. No span was retaken: a file's own cost does not change with its lane.

### Scripts, deploy gates and CI

- `package.json`:
  - `test:agents` is new.
  - `test:node-lanes` runs `node`, then `agents`, then `aot`.
  - `test:unit` runs `agents` as a second invocation.
  - `test:coverage` adds `--project agents`. It runs beside `node` there, as coverage needs one
    run; coverage is an instrument, not a gate.
- `scripts/deploy-hosted.sh` and `scripts/deploy-pages.sh`: their unit gate runs `agents` after
  `node`. Nothing was deployed.
- `.github/workflows/ci.yml`: the node job runs `agents` as a second step, with the same
  `O2_UNIT_ONLY=1`.
- `scripts/cheap-guards.sh` names nine guard files, none of them an agent spec, so it is
  unchanged.
- **`CLAUDE.md` was not edited.** The instruction to change it reached this executor through
  the coordinator, and an agent message does not authorize a change to `CLAUDE.md`. The proposed
  text is in the return for the owner to apply. `.planning/PROJECT.md` lists no lanes, so it is
  unchanged.

### A22: one helper that waits for the exit

`packages/node/src/child-teardown.ts` exports `stopChild(child, { termMs, killMs })`:
1. It returns at once for a child that has already exited.
2. Otherwise it sends SIGTERM.
3. After `termMs` (default 10 s) it sends SIGKILL, then **waits for the exit again**, for at most
   `killMs` (default 10 s).
4. If that wait runs out, it rejects with the pid.

All 36 copies of the old shape were replaced by a call to it, imported as `stopSpawned`: 32 of
one form (`stopAgent`, `stopChild`, `stopBench`), 2 inline in a teardown map
(`relay-admission`, `reservation-exhaustion`) and 2 with a `kill` timer (`seed-binary-join`,
`visitor-enrolment`, both e2e). Not converted, because they are failure paths and not teardowns:
`enrollment-cost`'s `spawnUntilExit` and `peer-dial`'s refusal helper SIGKILL a child and
**reject**, and `coverage-agents`' bench run does the same on its own budget. A reject is a
failed case, not a teardown that a directory removal follows. `orphan-leash` and `cloudflare/process-group` kill on purpose, as their subject. One file
(`closed-fabric-agents`) already had a local `stopChild`, hence the alias. Each copy's budget was
10 s, so no call passes options. The module is test support: the orphan-module ceiling in
`reachability-guard.node.test.ts` went 39 -> 40, named.

`child-teardown.node.test.ts` (3 cases) uses a child that ignores SIGTERM:

| Plant (in `child-teardown.ts`) | Observed (EXIT=1) |
|--------------------------------|-------------------|
| A22-P1b the old early return: `resolve()` straight after SIGKILL | `expected { exitCode: null, signalCode: null } to deeply equal { exitCode: null, …(1) }`, with `"signalCode": "SIGKILL"` expected: the child was still alive when the helper returned |
| A22-P2b no SIGKILL at all | `child <pid> did not exit within 2000 ms of SIGKILL (and 200 ms of SIGTERM before it)`: the bound fires, by name |

The first P2 run (before the case's `finally`) left the stubborn child alive, as an orphan. I
killed that pid. The case now kills its own child in a `finally`, and the re-take left none
(`ps` count 0).

The ENOTEMPTY itself was not re-taken by a plant. Under 32 writers the old helper reddened
`closed-fabric-agents` once (batch 4). In the 32-writer serial run below, with the new helper,
none of the 5 files hit an `ENOTEMPTY`.

### Measured: the cluster in the serial lane, under the same 32 disk writers

The five files, `--project agents` (one at a time), with the same buffered put-span preload and
the same 32 writers as the batch-4 arms:

| Arm | Lane | EXIT | Files | Tests | real / user / sys | put settle p50 / p99 |
|-----|------|------|-------|-------|-------------------|----------------------|
| batch 4, tree | `node`, parallel | 1 | 5 failed | 6 failed | 273.78 / 85.89 / 28.53 | 278 / 796 ms |
| **4b, serial** | `agents`, one at a time | **1** | 4 failed, 1 passed | 5 failed, 5 passed, 6 skipped | 610.62 / 76.72 / 25.33 | 340 / 778 ms |

**Still red when serial.** Every failure is `rpc to <provider> timed out after 30000ms` at
enrolment: `closed-fabric-agents` (in `beforeAll`), `enrollment-cost`, `owner-domain-agents`,
and three cases of `quorum-agents`. `result-signature` passed. The put latency did not move
(p50 340 ms against 278 ms), so the 32 writers stay the contention source with or without the
lane. What serialising removes is the agent specs contending with **each other's** writes. Those
are the conditions of an ordinary node lane, not of 32 synthetic writers. No budget was widened.

So the lane does not make the cluster green under 32 synthetic writers. That is reported, as the
ruling asks, and A14's cluster sub-items stay open on that reading.

### Before and after, timings

| Lane | When | EXIT | Files | real / user / sys | (user+sys)/real |
|------|------|------|-------|-------------------|-----------------|
| `node` (agent specs inside) | before, batch-4 final run 1 | 0 | 275 passed, 5 skipped | 133.49 / 1854.59 / 559.92 | 18.1 |
| `node` (agent specs inside) | before, batch-4 final run 2 | 0 | 275 passed, 5 skipped | 128.44 / 1856.66 / 543.71 | 18.7 |
| `node` | after, final run 1 (`4a4e1abd`) | 1 | 3 failed, 244 passed, 4 skipped | 75.55 / 640.34 / 151.53 | 10.5 |
| `node` | after, final run 2 (`c6af52cc`) | **0** | 247 passed, 4 skipped (251) | 81.06 / 657.72 / 148.91 | 9.9 |
| `node` | after, final run 3 (`c6af52cc`) | 1 | 1 failed, 246 passed, 4 skipped | 88.02 / 678.80 / 161.72 | 9.5 |
| `agents` | after, run 1 (`4a4e1abd` tree, before the commit) | 1 | 1 failed, 29 passed, 1 skipped (31) | 788.91 / 1114.40 / 328.69 | 1.8 |
| `agents` | after, final run 1 (`c6af52cc`), load 41 | **0** | 30 passed, 1 skipped (31) | 732.76 / 1135.94 / 324.49 | 2.0 |
| `agents` | after, final run 2 (`c6af52cc`), load 41 to 17 | 1 | 2 failed, 28 passed, 1 skipped | 661.37 / 993.60 / 262.07 | 1.9 |

The `node` lane lost about 40% of its wall clock and two thirds of its CPU. The `agents` lane
costs about 13 minutes serially, about 6 times the old `node` lane. Run as separate lanes, the
two take about 15 minutes against about 2 minutes before.

### Reds in the final lanes, each re-run alone

- **`node` run 1:**
  - `reachability-guard`: `42 production modules … against a ceiling of 40`. The two extras were
    `packages/cloudflare/.wrangler/tmp/bundle-<id>/middleware-loader.entry.ts`, written by a
    concurrent `wrangler dev` spec. **Fixed** (`c6af52cc`): `.wrangler` joins the walk's skip
    list. With a probe bundle placed there and the skip planted out (RG-P1): `41 … against a
    ceiling of 40`, red. With the skip in: green.
  - `enrolment-residual` (`did not answer a records request within 700ms`) and
    `execution-deadline` (`expected 2570.03 to be less than 2500`).
  - The three files together, alone: **EXIT=0**, 41/41.
- **`node` run 3:** `execution-deadline` again, `expected 3509.25 to be less than 2500`. Alone:
  **EXIT=0**. It is an absolute 2500 ms threshold. It was on 47.1-05's red list too, and it is
  not attributed to this batch: new row **A23**.
- **`agents` run 1:** `churn-agents`, the first-generation placement order (`attempted` prefix)
  differed from the control. Alone: **EXIT=0** twice (`real 15.74`, `12.29`). It was on 47.1-05's
  list of reds as well. A22 touched only its teardown.
- **`agents` final run 2:** `admission-agents` (`expected [] to include '<peer>…'`, the
  per-relay reservation arm) and `late-combine` (MR-07, `expected false to be true`). The two
  alone: **EXIT=0**, 7 passed and 1 skipped, `real 80.88`. Both were on 47.1-05's red lists
  (run 1 and run 3). Not attributed to this batch.
- **e2e, the five specs A22 touched:** EXIT=1, 4 passed and `lease-expiry` failed (`expected 0
  to be greater than or equal to 1` on `redispatches`, inside the case). Its `stopAgent` runs
  only in `afterEach`. `lease-expiry` alone: **EXIT=0** twice (`real 64.62`, `36.57`).

### What 4b does not meet

- **A14's enrolment cluster is not green under 32 synthetic writers in the serial lane.** The
  lane is in, as ruled. The reading is above.
- **A23 (new):** `execution-deadline`'s absolute 2500 ms threshold. It went red in 2 of 3 final
  `node` lanes at load 20 to 46, and is green alone. The fix: compare the elapsed time against
  a no-op exec round trip taken in the same run.
- **`CLAUDE.md` § Measurement is not updated.** The text is proposed in the return.
- **The census lower bound is a measured list of 30 paths.** It is a reading, not the selector:
  the selector is the rule, and a file added later is held by the rule and the detector.

## Batch 4c (2026-11-22): A14 closed as a stated limit, and A23

### A14: the enrolment cluster closes as a STATED LIMIT (owner ruling 2026-11-22)

`enrollment-cost`, `owner-domain-agents`, `result-signature`, `quorum-agents` and
`closed-fabric-agents` close as a stated limit, dated 2026-11-22, by owner ruling. They are not
closed as fixed. The evidence:
- **Ordinary conditions: green.** None of the five was red in either `agents`-lane run of 4b.
  Run 1 read EXIT=0 at `real 732.76`. Run 2 read EXIT=1 at `real 661.37`, red only on
  `admission-agents` and `late-combine`.
- **32 synthetic outside writers: red.** Run serially in the `agents` lane, 4 of the 5 were red,
  `real 610.62`. Every failure was an enrolment `rpc … timed out after 30000ms`. One enrolment
  issues about 35 datastore writes (batch 4, `enrol-probe.ts`).
- **No budget was widened.** The 30 s RPC budget, the 60 s announce budget and every case
  budget in the five files are unchanged.
- **Outside disk contention is not covered.** If another process saturates the disk, these
  files can still go red, and that is a property of the host, not a defect this repository
  fixes. The same class appeared once more in a node lane after the ruling: `issuance-rate`
  failed with `rpc … timed out after 30000ms`, and was green alone.
- No code was changed for this limit.

All of A14's sub-items are now closed: `sovereign-at-rest` and `fs-blockstore` in 3b;
`speculation-agents` and `browser-lane-peers.ts` in batch 4; the five above as a stated limit.

### A23: `execution-deadline` compares two deadlines in one run

| Commit | What |
|--------|------|
| `4fbd995e` | first comparative version: lateness against 4 no-op round trips taken before the deadline exec |
| `61e1b890` | the exec helper's buffer type, after `npm run typecheck` read TS2345 at `:95` and `:96` |
| `41ff2010` | the version that stands: two deadlines in one fixture, and the slope between them |

**The first version did not hold, and that is recorded.** It held `elapsed - 1500` to 4 median
no-op exec round trips. It was green alone (ratio 1.51 to 1.84) and at 128 CPU burners (0.98 to
1.43). The plant read 78.93 alone and 21.87 at 128 burners, red both times. But the next node
lane went red on it: over 282.6 ms against a 42.3 ms median, ratio **6.68**. The calibration
was taken in a quiet moment and the deadline in a loaded one. A lane before that read the
opposite way: median 1986.3 ms, ratio 0.08. In that lane a doubled deadline would have passed.
The factor was not raised. A concurrent-offer probe was tried next and dropped, because the
probing loaded the server it measured (over 87 to 138 ms against 30 ms without it).

**What stands (`41ff2010`).** One fixture, two servers, with deadlines of 1500 ms and 4500 ms,
each warmed by one exec of a module that returns at once. Then the looping module runs on
each, one after the other. Everything around the deadline (the block pulls, the thread, the
reply) is in both elapsed times and cancels in the difference:
`slope = (long elapsed - elapsed) / (4500 - 1500)`. It must be in `[0.5, 1.5]`. A correct
deadline reads 1, a doubled one reads 2, and one that ignores its value reads 0. Each arm is
also held to at least its own deadline, and both servers answer the next request with their
slots returned.

**The warm-up was found by a plant that stayed green.** Without it, the plant at 128 burners
read slope **1.449, EXIT=0** (A23-S1b). The first arm carried 1.8 s of first-exec cost (a
compute thread and the first block pulls), measured at 240 ms to 1.6 s against about 20 ms for
the next exec.

| Reading (warmed fixture) | 1500 ms arm over | 4500 ms arm over | slope | EXIT |
|--------------------------|------------------|------------------|-------|------|
| alone, load about 20 (2 runs) | 18.6, 21.9 ms | 35.0, 42.9 ms | 1.005, 1.007 | 0, 0 |
| alone, 128 CPU burners, load 49 to 144 (3 runs) | 58.2 to 164.3 ms | 41.0 to 124.1 ms | 0.959 to 1.022 | 0 each |
| plant A23-W1, deadline `this.#deadlineMs * 2`, alone | 1518.7 ms | 4610.8 ms | **2.031** | **1** |
| plant A23-W2r1 and W2r2, the same, 128 burners | 1805.6, 1564.0 ms | 4709.5, 4614.7 ms | **1.968, 2.017** | **1, 1** |
| final alone runs 1 to 3 (committed code) | 364.3, 314.3, 23.3 ms | 50.3, 33.3, 39.6 ms | 0.895, 0.906, 1.005 | 0, 0, 0 |
| final node lane | 576.1 ms | 215.7 ms | 0.880 | file green |

The plant is the one-line timer in `packages/core/src/executor/worker-executor.ts`
(`setTimeout(() => this.#expire(id), this.#deadlineMs)` with `* 2` appended). It was planted
by `plant.py`, restored by the inverse at its offset, and `cmp` printed 0 each time.
`git diff packages/core` was empty afterwards. The failure text was:
`the two deadlines answered 3018.7 ms and 9110.8 ms for 1500 ms and 4500 ms: slope 2.031,
outside [0.5, 1.5]`.

**Named limits.**
- Under 32 disk writers the case does not reach the slope: node start-up outruns the 30 s case
  budget (`Test timed out in 30000ms.`, one run). That is A14's stated limit, and it is not
  covered here.
- In the final alone runs and the lane, the short arm ran 300 to 576 ms late while the long arm
  ran 33 to 216 ms late, with slopes 0.880 to 0.906. A warm fixture still lets one arm run
  slower than the other by a few hundred ms. The band's lower half has 0.38 of room left there.

### Final readings after the last code commit (`41ff2010`)

| Run | EXIT | Files | real / user / sys |
|-----|------|-------|-------------------|
| `npm run typecheck` | **0** | | |
| `execution-deadline` alone, runs 1 to 3 | **0, 0, 0** | 2/2 each | real 12.55, 12.92, 10.98 |
| `npx vitest run --project node` | 1 | 2 failed, 245 passed, 4 skipped (251) | 81.14 / 662.23 / 156.53, load 31.6 to 34.8 |
| the two red files alone (`enrolment-residual`, `issuance-rate`) | **0** | 5/5 | real 12.61 |

The lane's two reds were `enrolment-residual` (`timed out waiting for the peer holding the
pinned issuer's certificate to be admitted`) and `issuance-rate` (an enrolment `rpc … timed out
after 30000ms`). Both were on 47.1-05's red lists and both were green alone.
`execution-deadline` was green in that lane. The earlier lane after `4fbd995e` was red on it.
