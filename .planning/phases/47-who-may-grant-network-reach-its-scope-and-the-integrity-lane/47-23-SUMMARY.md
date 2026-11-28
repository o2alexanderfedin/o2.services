---
phase: 47-who-may-grant-network-reach-its-scope-and-the-integrity-lane
plan: 23
subsystem: phase gate (lanes, vitest.config.ts counts and spans, criteria map)
status: complete  # 2026-11-23 addendum: B18, B19, B19b and B20 closed; node, agents, browser and e2e lanes each green at e19e9f77
tags: [phase-gate, a12, b1, b9c, b13, b18, b19, slow-specs]
requires:
  - phase: 47-15
  - phase: 47-22
provides:
  - "vitest.config.ts: files 286, tests 4492, unitFiles 189, unitTests 3458, each read off this plan's runs"
  - "MEASURED_NODE_SPANS: five Phase 47 rows retaken, eleven files moved above the cut by solo measurement"
  - "47-GAPS A12, B1, B9(c) closed; B18, B19 recorded open"
affects:
  - "test:unit: eleven files leave it (their solo spans are 1.2 s to 12.5 s)"
actuals:
  size_chars_over_4: 20436  # `git diff cacef66c..d6a30b66 | wc -c` = 81743, before this SUMMARY; key renamed per 47-01
  tasks: 3
  commits: 4  # 2 test (vitest.config.ts, one browser docblock), 1 GAPS, this SUMMARY
plan_head_before: cacef66c
plan_head_after: d6a30b66
key-files:
  created: []
  modified:
    - vitest.config.ts
    - packages/browser/src/reach-advertisement.browser.test.ts  # orchestrator residue: the stale B13 docblock sentence
    - .planning/phases/47-who-may-grant-network-reach-its-scope-and-the-integrity-lane/47-GAPS.md
requirements-completed: []  # verdicts below; the orchestrator marks them
---

# 47-23 SUMMARY: the Phase 47 gate

**Result:** the node, agents and browser lanes are green with every Phase 47 edit landed. The
e2e lane is **red** on one spec, `kill-switch-propagation.e2e.test.ts`. That spec predates
Phase 47, and its cause was not measured (47-GAPS B19). So plan truth 1 ("the three lanes are
each green") is **not met**.

## Commits

| SHA | What |
|-----|------|
| `d69b0c69` | `vitest.config.ts`: span rows retaken and added, `sumOfFileSpansMs`, `files` 286, `unitFiles` 189; the B13 docblock sentence corrected |
| `bafed93a` | `vitest.config.ts`: `tests` 4492, `unitTests` 3458 (47-GAPS A12) |
| `d6a30b66` | 47-GAPS: A12, B1 and B9(c) closed; B18 and B19 added, open |

`npm run typecheck` EXIT=0 after each code commit. Every commit passed the hook's cheap guards.

## Lane readings (each lane run on its own, EXIT read on the next line, 32 cores)

| Lane | EXIT | Files | Tests | real | (user+sys)/real | 1-min load start -> end |
|------|------|-------|-------|------|-----------------|-------------------------|
| node (first, with module-span reporter) | 0 | 251 passed, 4 skipped (255) | 4297 passed, 38 skipped (4335) | 68.13 s | 12.72 | 17.68 -> 44.39 |
| agents | 0 | 30 passed, 1 skipped (31) | 153 passed, 4 skipped (157) | 587.31 s | 2.11 | 18.74 -> 20.91 |
| `O2_UNIT_ONLY=1` node (after the table edit) | 0 | 184 passed, 4 skipped (188) | 3407 passed, 37 skipped (3444) | 10.66 s | 13.86 | 19.73 -> 21.21 |
| `O2_UNIT_ONLY=1` agents | 0 | 1 passed (1) | 14 passed (14) | 28.31 s | 1.06 | not polled |
| browser | 0 | 459 passed (459): 153 files on each of chromium, firefox and webkit | 8163 passed, 12 skipped (8175) | 96.79 s | 7.64 | 22.19 -> 69.42 |
| e2e (coturn on PATH) | **1** | 1 failed, 74 passed, 1 skipped (76) | 1 failed, 382 passed, 3 skipped (386) | 1629.13 s | 1.35 | 44.76 -> 21.18 |
| node (final, after the last code commit) | 0 | 251 passed, 4 skipped (255) | 4297 passed, 38 skipped (4335) | 68.53 s | 12.73 | 17.72 -> 40.84 |

The aot lane was not run as a whole. The plan does not require it. M63 ran in aot through the
ledger script (see below).

**The e2e red (B19).** The only failure is `kill-switch-propagation.e2e.test.ts` > "measures the
window at two poll intervals ...". In the lane, a tab's start threw `no relay could be reached, so
this tab would be addressable by nobody: /ip4/127.0.0.1/tcp/8808/ws/...`. Alone, five runs gave
EXIT 1, 0, 1, 1, 0:

- Solo run 3 failed the same way as the lane.
- Solo runs 1 and 4 measured a 30 s-arm window of 26 076 ms and 27 968 ms. The published figure
  is 29 880 ms with a band of ±1 500 ms.
- Solo runs 2 and 5 passed, at 29 226 ms and 29 147 ms.

The file was last edited in `6387ee58`, before Phase 47. I did not measure whether Phase 47
changed tab start-up cost, so this red is not attributed to the phase and not cleared from it.
The band was not touched.

**Load-sensitive specs named in the brief:**
- `three-regions-readiness` did not recur. In the final lane each case took at most 120 ms. The
  module span was 697 ms in the first lane. Single reading: no investigation was needed.
- `late-combine` (agents lane): MR-07 ran to its end unplanted and passed. This is the first time
  that has been seen since the 47-22 edit. MR-04 skipped on `[criterion 6 / no baseline]`.
- `churn-agents` and `admission-agents` both passed.

## vitest.config.ts (47-GAPS A12, closed)

- **`files` 282 -> 286.** I derived the list two ways: `vitest list --filesOnly` for `node` (255)
  plus `agents` (31), and `git ls-files` spec paths minus `.browser`, `.e2e` and `.perf`. The
  `diff` of the two lists is empty. Four arrivals were never recorded:
  - `reach-feature-callers.node.test.ts` (47-18)
  - `agent-lane-census.node.test.ts` (A14)
  - `child-teardown.node.test.ts` (A22)
  - `worker-thread-fetch.node.test.ts` (A17)
- **`tests` 4055 -> 4492** = 4335 (node) + 157 (agents). Per the A14 note, the field counts both
  projects.
- **`unitFiles` 196 -> 189**, in two steps:
  - The four arrivals bring it to 200: 199 node plus 1 agents, read by
    `O2_UNIT_ONLY=1 vitest list`.
  - Eleven files then cross the cut, so `excludedInNode` goes from 86 to 97, and 286 - 97 = 189.
    `O2_UNIT_ONLY=1 vitest list` reads 188 + 1. The sorted diff against the earlier list is
    exactly those eleven paths.
- **`unitTests` 3280 -> 3458** = 3444 + 14.
- **`MEASURED_NODE_SPANS`.** Each row below is the median of three solo runs by the
  module-lifecycle instrument. The conditions are in each row's dated note. Load was 17 to 28
  throughout, which is about the host's floor today.
  - Retaken: `reach-fetch` 8 120 -> 29 923; `app-endpoint` 12 302 -> 29 800; `agent-handshake`
    16 724 -> 21 363 (agents project); `fabric-node` 8 107 -> 10 462; `host-runtime.node`
    3 908 -> 5 805.
  - Three listed rows crossed the cut: `identity-store` 495 -> 10 237, `fs-blockstore`
    506 -> 4 458, `hosted-identity` 468 -> 4 217. `one-crypto-implementation` was retaken
    316 -> 603 and stays under the cut.
  - Eight unlisted files that were in `test:unit` were added: `worker.test.ts` 12 459,
    `keychain-dek` 11 352, `hosted-seed-sealed` 11 190, `git-flow-rules` 10 979,
    `hosted-keychain-dek` 4 850, `relayed-budget` 3 532, `hosted-enrolment` 2 100,
    `agent-lane-census` 1 232 (the boundary case).
  - `sumOfFileSpansMs` 2 455 005 -> 2 578 621, the net row delta (+123 616). Its note says this
    is a blend of runs, as 47-03 and 47-14 also did.
  - **Not done:** a whole-project retake. The eleven files were found by comparing each table row
    against my loaded lane run (median ratio 2.44, outliers above 2x). A file near the cut that
    the comparison did not flag was not re-read.
- The guards over the final tree are green: `slow-specs`, `mutation-guard`, `vocabulary`,
  `purity` and `reachability-guard`, EXIT=0, 419 passed. They are also green in both full node
  lanes.

## Residue items

| Item | Fate |
|------|------|
| A12 counts | closed, above |
| Stale span rows (reach-fetch, app-endpoint, agent-handshake, fabric-node) plus drift | closed, above. host-runtime.node was retaken too |
| agents lane | run, EXIT=0, recorded above |
| B9(c) | **closed.** All three were planted with `npm run test:mutations` on a clean tree, and the script reported the tree as it was found. `--only=M72,M74` EXIT=0. M72 was caught in node + e2e (`5 failed \| 3 passed (8)`: two unit cases and the e2e case on chromium, firefox and webkit; `the origin published no enrollmentProvider, so this tab cannot enrol`). M74 was caught (`1 failed \| 7 passed (8)`; `expected '0 peer(s) · 8 cubes per rung\n\nn =  …' to contain 'What left this device:'`). `--only=M63` EXIT=0, caught in aot (`1 failed \| 125 passed \| 7 skipped (133)`; `asking for 1600 ms more budget bought 2 ms more wall clock (402 ms → 404 ms): expected 2 to be greater than 800`). That case needs no image |
| `reach-advertisement.browser.test.ts` docblock | fixed in `d69b0c69`. The sentence now names `host-runtime.e2e.test.ts` [47-GAPS B13] and ledger AD1b. Browser lane green after the edit |
| three-regions-readiness | did not recur; single reading above |
| late-combine | MR-07 ran to its end and passed; MR-04 skipped (`no baseline`) |
| B1 (#64) | **closed.** The advisory is patched at 5.1.22 (`gh api`: vulnerable `<= 5.1.21`). `npm ls @libp2p/crypto --all` reads only 5.2.0 (14 references). #64 has been CLOSED since 2026-11-22. I did not comment on or close any issue |
| B2 (PSL) | left open. It is the owner's question |
| 47-04 sovereign coverage (no GAPS row before) | **B18, open.** `complete` admits `network-attested` but `landedForItsOwner` does not, so the "complete implies covered" docblock fails for a sovereign shard that some node answers. Read from the code, not run. The fix is in `submit.ts` (ledger O5) |
| 47-09 row 17 (`reduceSovereign`) | already closed by `f05fa8d7` (a named refusal by class) |
| e2e red | **B19, open** (above) |

## Criteria and requirements, each traced to a case that passed in this plan's runs

Every title below was read as `passed` in this plan's JSON reports: `node2.json` (the final node
lane), `browser.json` (counted on all three engines) and `e2e.json`. `--project` for the file is
given where it matters.

1. **Positive control.**
   - `reach-fetch.node.test.ts` "runs a declared and granted public task: it reaches the HTTPS
     host, and the request is in the manifest".
   - `network-reach-composition.browser.test.ts` "runs a declared and granted public task: the port
     records the request and the manifest has it" (x3 engines).
2. **Refusals before egress, with the requestor text policy-free.** All in
   `reach-fetch.node.test.ts` "CAP-02 - success criterion 2 at a real FabricNode":
   - "refuses a node holding no delegation ..."
   - "refuses a node whose only delegation has expired ..."
   - "refuses a guest request to a host the module did not declare ..."
   - "refuses a declared host the grant does not cover ..."
   - "refuses a guest request that is not HTTPS, by name"
   - "refuses a task that carries no label ..."
   - "refuses a sovereign task whole by CAP-01's own text ..."
   - "refuses a node that runs unsigned artifacts as reach-not-offered (unsigned-artifacts) ..."
   - "[47-GAPS B12] gives the requestor one text ..."

   The browser twins (x3 engines) are "refuses the fetch-level rows on a granting tab ..." and
   "refuses an unlabelled task as not-public and a sovereign one by CAP-01 ...".
3. **Hosts inside the signature.**
   - `naming.test.ts` "refuses the signed set reordered as not canonical, and a host altered,
     added or stripped after signing as bad-signature".
   - `naming.test.ts` "signs a wantsNetworkReach record with no wantedHosts to the exact bytes
     signed before the field existed".
   - `protocol.test.ts` "refuses the WHOLE frame for a malformed host list ...".
   - Each of these is in node and in browser x3.
4. **One fetch service; no advertisement without it.**
   - `reach-fetch.node.test.ts` "serves a guest fetch and a runtime fetch through the one
     FetchService the node built, both in its one manifest".
   - `fabric-node.node.test.ts` "publishes network-reach only on the node with a fetch
     service ..." and "refuses the identical declaring module as a public task on a node that
     offers no reach, by name ...".
5. **network-attested.** All in `submit.test.ts`, node and browser x3:
   - "runs a declaring module on one executor per shard and returns network-attested,
     complete ..."
   - "re-places a shard whose first executor failed, counts two attempts ..."
   - "drops the late answer of an attempt whose lease lapsed ..."
   - "starts no speculative copy of a network-reaching shard ..."
6. **#60 and #61 as written.**
   - #60, `app-endpoint.node.test.ts`: "carries one app request on its own protocol id, and the
     fabric still executes beside it", "refuses any /o2/ protocol id by name ...", "delivers to a
     peer the pinned issuer certified ...", "refuses an app message over the bound ...".
   - #60, `app-endpoint-webrtc.e2e.test.ts`: "serves a fabric exec beside an open app endpoint,
     then carries the app request over direct WebRTC" (passed in the red e2e lane; chromium only).
   - #61, `host-runtime-protocol.test.ts`: "refuses an op or a field naming a secret key, at any
     depth".
   - #61, `host-runtime.node.test.ts`: "carries app request and response both ways through the
     port, and the runtime frame is in the manifest".
   - #61, `host-runtime.e2e.test.ts`: "through the protocol alone: ...".
   - #61, `host-runtime.browser.test.ts`: "says hello first, ..." (x3).
   - #61, `purity.node.test.ts`: "finds no family specifier in any tracked source file under
     packages/".
7. **Ledger entries with observed signatures.**
   - `mutation-guard.node.test.ts`: 286 passed.
   - This plan's script readings: M63, M72 and M74 (above).
   - Earlier plans' script readings: NR3-NR10, NF*, NA1, AE1-AE5b, HR1, STB1, RQ4e, AD1b, HC1,
     SD*, AR*.
   - **Not ledger readings (hand only):**
     - W1 and AR3e (47-24)
     - NG1's browser reading
     - the browser plants of 47-16
     - the gap passes' P-series (47-GAPS-1..4 reports)
     - 47-04's and 47-09's vacuity plants
     - the B15 plants
     - AR5b's first reading by hand
   - **Not isolated:** AE5b's signature is a count (47-22). R1 rests on the rpc case when
     late-combine skips.

**Requirement verdicts:**

| Id | Verdict | Evidence |
|----|---------|----------|
| CAP-02 | met | criteria 1 and 2 above on both tiers; B12 gives one requestor text; B17 tests that onward links narrow (NR10) |
| CAP-03 | met | criterion 3; the wire round trip re-verifies through `accept` (`protocol.test.ts`). B2 (no PSL) is open for the owner. B3 (IDNA) is a stated limit |
| CAP-04 | met | criterion 4; the hermetic positive control; one `o2` namespace for native and WASI ("runs a granted WASI guest through the same service" passed in the node lane). Browser tier cannot pin addresses (A15, stated) |
| CAP-05 | met on the requirement's text | criterion 5. **B18 is open**: a sovereign network-attested shard leaves `complete` and `coverage` disagreeing |
| APP-01 | met | criterion 6 (#60). WebRTC is read on chromium only |
| APP-02 | met | criterion 6 (#61), rule 2 replaced by CAP-04 (47-19), rule 5 deferred by the roadmap |

**COVERAGE.md re-check:** the no-external-API declaration still holds. The fetch is generic egress
to operator-granted hosts. The tests use a hermetic local HTTPS server, a local relay and a local
coturn. Javy (47-15) is a local binary, not a service.

## Open items the plans reported, with their state now

- **Open:**
  - B2 (owner)
  - B18
  - B19
- **Stated limits:**
  - A14's outside-disk-contention limit
  - B3
  - B11(a) and B11(b)
  - A15's DNS query and NAT64
  - A8's runtime-specifier limit
- **Not measured by the plans:**
  - 47-15: no fetching Javy guest; cold-run EXIT not read directly.
  - 47-16: browser-tier plants for expired, undeclared, no-delegation, unsigned and
    no-reach-grants.
  - 47-20/21: the NR/NF entries not read in the browser lane.
  - 47-22: AE1, AE5b and RQ4e read on chromium only.
  - 47-22: B14 held through the BYO surface only.
  - 47-24: the Worker-realm claim is structural.
- Everything else that a plan's "Not met" section listed is closed by a 47-GAPS row with a SHA.

## Not met

- **The e2e lane is not green** (B19). Plan truth 1 and Task 2's acceptance fail on that spec.
- B18 is open, and is outside this plan's files.
- `unitWallClockMs` was not retaken.
- The span table was not retaken as a whole project.
- The aot lane was not run as a whole.

## Addendum, 2026-11-23: the gate re-read after the closure pass

This addendum supersedes the "Not met" list above. The original text is kept.

**Closed since this SUMMARY was written:**
- **B18:** `c21eb061`. A sovereign `network-attested` shard never makes a job complete. 47-REVIEW
  WR-04 (`1480448d`) added the requestor's refusal before placement.
- **B19:** shape 2 at `28940294`; shape 1 named at `deb1b407`.
- **B19b:** `1d371333` (wrangler bump).
- **B20:** `f1867c4d` (with `5a8402f6`).
- **B21** is a stated limit by orchestrator ruling (A14 cluster), and the owner may override it.

**This pass (closure executor):**
- **B22:** `d771f345`, fail closed. A listed host that no configured chain could grant is refused
  at start, by name.
- **47-REVIEW WR-03's stated limit:** `e2635435`. The `live:` thunk of each factory is isolated
  (WR03e for Node, WR03f for the tab).
- **#61 rule 3, the node-local half:** `e19e9f77` (`hostedRuntimes`, HR3a/HR3b). The start-report and
  telemetry half is 47-GAPS B23, an owner question.

**Lanes on the final code tree:**

| Lane | EXIT | Files | Tests | `real` / `user` / `sys` (s) | `(user+sys)/real` | 1-min load start -> end (32 cores) |
|------|------|-------|-------|------------------------------|-------------------|--------------------------------------|
| node | 0 | 251 passed, 4 skipped (255) | 4332 passed, 38 skipped (4370) | 68.55 / 703.63 / 171.45 | 12.77 | 17.44 -> 37.72 |
| agents | 0 | 30 passed, 1 skipped (31) | 156 passed, 3 skipped (159) | 501.24 / 849.13 / 212.21 | 2.12 | 35.74 -> 15.72 |
| browser | 0 | 459 passed (459) | 8190 passed, 12 skipped (8202) | 74.84 / 595.04 / 106.17 | 9.37 | 15.68 -> 41.77 |
| e2e | 0 | 75 passed, 1 skipped (76) | 383 passed, 3 skipped (386) | 1520.58 / 1755.43 / 440.48 | 1.44 | 37.88 -> 20.34 |

Each lane ran alone, one after another, with `npx vitest run --project <lane>` at HEAD `e19e9f77`, and
EXIT was read on the next line (the e2e lane with the coturn prefix on `PATH`). No spec was red, so
nothing had to be re-run alone. Every commit after `e19e9f77` changes docs only.

**Mutation ledger re-observation:** `npm run test:mutations -- --only=<147 ids>` on a clean tree at `e19e9f77`: **EXIT=0, 147 caught, 0
survived, 0 wrong-signature, 0 drifted, 0 not-restored.** The script reported `git status --porcelain
is empty`. `real` 3582.04 s, `user` 2221.70, `sys` 721.71. Load 10.24 at the start and 17.93 at the end.
The ids are every ledger entry added since `120550c1` (115) plus every entry whose text changed since
then (32). The added entries include V1a-c, NF1-NF19, NR3-NR10, RF1/4/5, NA1, RA1-5, FS1-4, FR1-2,
AR1-5(b), SD1-4(b), HC1, AD1(b)/AD2, NG1, RQ1-4(e), RG1-3, AS1-8(b), AE1-5(b), HR1, STB1, B18a,
CR01a-c, WR01a, WR02a/b, IN04a, WR03a-f, WR04a, WR05a, B22a-c and HR3a/b. The changed entries are
M3a/b, M13, M27, M40, M42-45, M50-52, M63, M67, M68, M72, M74, R1, X1/X2, O1/O3/O6/O7, K1/K7, G1/G2
and SB1-4. The entries cover the node, agents, browser, e2e and aot lanes. **Not re-observed,
because they are not ledger entries:** W1, AR3e, NG1's browser half, 47-16's browser refusal plants
and the P-series hand readings.

**Still not met:**
- B2 and B23 wait for the owner.
- B3, B6 and B21 rest on orchestrator rulings.
- `unitWallClockMs`, the whole-project span table and the whole aot lane were not retaken. The one
  aot ledger entry in the mutation set was caught.
- The `tests` count in `vitest.config.ts` (4492) was not moved. The node and agents lanes now
  collect 4370 + 159 = 4529, which includes the four node-lane cases this pass added. No guard
  read the stale count red.

