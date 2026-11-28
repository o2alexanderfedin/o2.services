---
phase: 47-who-may-grant-network-reach-its-scope-and-the-integrity-lane
plan: 25
subsystem: reachability registers (WIRE-02 guard, CRYPTO-03 orphan count)
status: complete
tags: [reachability, register-audit, ceilings, app-01, app-02, cap-04]
requires:
  - phase: 47-03, 47-05, 47-11, 47-12, 47-13, 47-14, 47-17, 47-18, 47-19, 47-24
    provides: "the barrel exports and modules audited here, and each plan's 'Barrel exports for 47-25' list"
provides:
  - "the audit table: every Phase 47 SUMMARY list line and every Phase 47 register row, with a verdict"
  - "the three ceilings measured equal to their counts (126, 73, 41); no ceiling moved"
  - "a dated correction on the cloudflare/acceptWebSocket row (false closing condition)"
  - "47-GAPS B15 (acceptWebSocket is the superseded listener path) and B16 (host-runtime codec on the @o2/net barrel)"
affects:
  - "47-20 (ordering only: the audit is done before the first plant)"
  - "47-23 (gate review: B15 and B16 are open owner questions)"
actuals:
  size_chars_over_4: 2443  # measured: `git diff 42e9b2b5..ddf72414 | wc -c` = 9773, before this SUMMARY; key renamed because the vocabulary guard refuses the template's word
  tasks: 2
  commits: 5  # 2 register commits, 1 GAPS commit, 2 SUMMARY commits (the second carries the GAPS count fix)
plan_head_before: 42e9b2b5
plan_head_after: e9ecef1e  # last code commit; the SUMMARY commits follow
tech-stack:
  added: []
  patterns:
    - "a register reason that turns false is kept with a dated correction, not rewritten"
key-files:
  created: []
  modified:
    - packages/node/src/reachability-guard.node.test.ts
    - .planning/phases/47-who-may-grant-network-reach-its-scope-and-the-integrity-lane/47-GAPS.md
decisions:
  - "No row deleted, no ceiling moved: none of the three ceilings had slack, and no row was stale"
  - "Phase 47 rows kept: each has a production caller that no entry point reaches (or, for HostRuntime, none in-tree), and each reason was read true against the tree"
  - "acceptWebSocket not deleted here: 8 of the 12 cases of its spec use it as their driver (the owner test for deletion counts tests, and a spec uses it), so deletion rewrites a Phase 30 spec; routed as B15"
  - "The three host-runtime codec functions not taken off the barrel: 47-14's plan put them there for #61's external providers; routed as B16"
---

# Phase 47 Plan 25: the reachability register audit - Summary

The registers agree with the tree. The guard was green before and after (35/35). All three
ceilings equal their measured counts, so none has slack: `UNREACHABLE_CEILING` 126,
`DISPOSITION_CEILING` 73, `ORPHAN_MODULE_CEILING` 41. Every Phase 47 SUMMARY list line agrees
with the registers. Every Phase 47 row's reason is true. One pre-Phase-47 row had a false closing
condition (`cloudflare/acceptWebSocket`). It now carries a dated correction, and its deletion is
routed to the owner.

## Deviations from the plan (named)

The orchestrator's owner instruction for this run ("fix what needs to be fixed, verify and garbage
collect what is just a residue") is wider than the plan. Two deviations follow from it:

1. **Scope: every register row, not only Phase 47's.** The plan audits Phase 47 rows. I also
   triaged the whole register, with three cheap checks (below). I did not re-read 120 old reasons
   line by line, and I did not stamp dates on rows that had nothing wrong.
2. **A reason was edited.** The plan says a false reason is "recorded, not edited". The owner
   instruction says a kept row needs "a dated, true reason". I appended a dated correction to the
   `cloudflare/acceptWebSocket` reason. I did not rewrite the old text (`3a587618`).

No export was deleted. A file outside the two register files was edited only for `47-GAPS.md`,
which the brief requires for gaps outside the plan's files.

## Task 1: the guard run, the counts, the cross-check

**First guard run, before any edit** (`42e9b2b5`, 2026-11-22):
`npx vitest run --project node packages/node/src/reachability-guard.node.test.ts`, **EXIT=0**,
35 passed. No failing case. So no earlier commit passed the hook with the guard red.

**The counts** (scratch script `47-25-counts.ts` in the session scratchpad, run with
`node --experimental-strip-types`. It used `unreachableExports(barrelExports(), buildCallGraph(),
ROOT)` and the spec's `orphanModules` predicate, copied exactly):

| Register | Ceiling (read off the source) | Measured, `42e9b2b5` | Measured, `ddf72414` | Slack |
|---|---|---|---|---|
| `UNREACHABLE_CEILING` (guard spec) | 126 | 126 | 126 | 0 |
| `DISPOSITION_CEILING` (`DISPOSITIONS.length`) | 73 | 73 | 73 | 0 |
| `ORPHAN_MODULE_CEILING` (guard spec) | 41 | 41 | 41 | 0 |

The 126-symbol unreachable list was identical in both runs (`diff` empty). `OPEN_FINDINGS` holds
53 rows, and 53 + 73 = 126.

**Ordering note, against the brief.** The brief gives the order as 47-19 raising to 126 and then
47-24 lowering to 125. The tree's dated notes have the other order: 47-24 lowered 126 -> 125 (row
`libp2p/AppProtocolRefusedError` deleted), then 47-19 raised 125 -> 126 (row
`core/reachSessionForRecord` added). 126 is what was measured.

### The audit table

**Every line of every Phase 47 "Barrel exports for 47-25" list:**

| Symbol or module | Source plan | Register and key, or the reaching call | Verdict |
|---|---|---|---|
| `@o2/libp2p` `PeerLimits` | 47-03 | reached: `new PeerLimits` in `Libp2pTransport`'s constructor, from `FabricNode.start`; not in the unreachable list, no row | agrees |
| `@o2/libp2p` `AppProtocolRefusedError` | 47-03 | was `OPEN_FINDINGS` `libp2p/AppProtocolRefusedError`; 47-24 deleted the row when `stop()` -> `releaseAppEndpoint` reached it. Not in the unreachable list. No row | agrees, superseded by 47-24 (the 47-03 line describes the tree before 47-24) |
| `AppProtocolRefusal` | 47-03 | type, not callable | agrees |
| `GuestFetchRequest`, `GuestFetchResponse`, `FetchStep`, `FetchSession` | 47-05 | types, not callable | agrees |
| `MAX_FETCHES_PER_TASK`, `MAX_FETCH_REQUEST_BYTES`, `MAX_FETCH_RESPONSE_BYTES`, `MAX_FETCH_LOG_BYTES` | 47-05 | consts, not callable | agrees |
| `buildFetchImports`, `fetchRunVerdict` | 47-11 | reached (via `wasm.ts#runOnce` ... `browser/demo/main.ts`); not in the list, no row | agrees |
| `describeGuestFetchRefusal`, `parseGuestFetchRequest`, `answerFetch`, `encodeGuestFetchResponse` | 47-11 | reached (via `WorkerExecutor` <= `FabricNode` <= `bin/agent.ts`); not in the list, no row | agrees |
| `FetchLogEntry` | 47-11 | type, not callable | agrees |
| `FetchService` | 47-12 | reached: `new FetchService` in both factories' `#compose`; not in the list, no row | agrees |
| `DEFAULT_FETCH_TIMEOUT_MS`; `AddressPin`, `AddressPinner`, `FetchPort`, `FetchRefusal`, `FetchScope`, `PinnedAddress` | 47-12 | const and types, not callable | agrees |
| `grantNetworkReach`, `refuseDeclaredReach`, `FetchSessions` | 47-13 | reached in both factory bodies; not in the list, no row | agrees |
| `ReachScope`, `ReachFetcher`, `ReachLogEntry` | 47-13 | types, not callable | agrees |
| `HostRuntime` | 47-14 | `OPEN_FINDINGS` `net/HostRuntime`, `callers: 'none'` | agrees, reason true (below) |
| `parseHostRuntimeRequest` | 47-14 | `OPEN_FINDINGS` `net/parseHostRuntimeRequest`, `unreachable-only` | agrees, reason true; barrel question routed as B16 |
| `encodeHostRuntimeReply` | 47-14 | `OPEN_FINDINGS` `net/encodeHostRuntimeReply`, `unreachable-only` | agrees, reason true; B16 |
| `describeHostRuntimeRefusal` | 47-14 | `OPEN_FINDINGS` `net/describeHostRuntimeRefusal`, `unreachable-only` | agrees, reason true; B16 |
| `HOST_RUNTIME_PROTOCOL_VERSION`, `HOST_RUNTIME_MAX_IN_FLIGHT`, eight `HostRuntime*` types | 47-14 | not callable | agrees |
| `NETWORK_REACH_FEATURE` | 47-17 | const, not callable | agrees |
| `requiredFeaturesFor`, `decodeReachGrantsFile`, `describeReachGrantsFileFailure` | 47-18 | reached from `bin/agent.ts`; not in the list, no row | agrees |
| `ReachGrantsFile`, `ReachGrantsFileFailure`, `ReachGrantsFileResult` | 47-18 | types, not callable | agrees |
| `reachSessionForRecord` | 47-19 | `OPEN_FINDINGS` `core/reachSessionForRecord`, `unreachable-only` | agrees, reason true (below) |
| `ReachOffer`, `ReachSessionRefusal`, `ReachSessionResult` | 47-19 | types, not callable | agrees |
| `packages/browser/src/host-runtime.worker.ts` | 47-24 | orphan note beside `ORPHAN_MODULE_CEILING` (40 -> 41) | agrees, note true (below) |

**Every register entry whose dated note names Phase 47:**

| Row or note | Source | Reason read against the tree | Verdict |
|---|---|---|---|
| `net/HostRuntime` | 47-14 | No production file constructs `HostRuntime`. `fabric-node.ts` and `browser-node.ts` name it only in docblocks. The worker imports only `HOST_RUNTIME_PROTOCOL_VERSION`. `host-runtime.node.test.ts` holds `APP-02 - #61 acceptance criteria against a real FabricNode` | agrees |
| `net/describeHostRuntimeRefusal`, `net/encodeHostRuntimeReply`, `net/parseHostRuntimeRequest` | 47-14 | Called only by `HostRuntime` (`host-runtime.ts:165,171,177`). Their spec imports them relatively. "So a provider can ..." names a use no in-tree provider makes (B16) | agrees |
| `core/reachSessionForRecord` | 47-19 | Called only by `FabricNode.openReachSession` (`fabric-node.ts:3968`) and `BrowserNode.openReachSession` (`browser-node.ts:1847`). No entry point calls either. `reach-fetch.node.test.ts`'s `CAP-04 - one fetch service serves a guest and a runtime` calls `openReachSession` | agrees |
| `UNREACHABLE_CEILING` notes 121->122 (47-03), 122->126 (47-14), 126->125 (47-24), 125->126 (47-19) | those plans | arithmetic matches the rows present; 126 measured | agrees |
| orphan 38->39 `browser-lane-peers.ts` | 47-GAPS A4 | The only value importer is `vitest.config.ts`. `app-endpoint.browser.test.ts` imports its types only | agrees |
| orphan 39->40 `child-teardown.ts` | 47-GAPS A22 | 36 spec files import it, plus its own spec. No production importer | agrees |
| orphan 40->41 `host-runtime.worker.ts` | 47-24 | Loaded only by URL, in `host-runtime.browser.test.ts:104` and `host-runtime.e2e.test.ts:154` | agrees |

No `DISPOSITIONS` row names Phase 47. Every Phase 47 row is named by some SUMMARY line.

### The whole-register triage (deviation 1)

- **Paths in prose.** I extracted 183 backticked file names from both register files and checked
  that each exists. The only real path that is missing is `cert-lifecycle.ts`, which the notes
  themselves record as deleted on 2026-08-24. The others resolved as relative forms
  (`demo/main.ts`, `bin/agent.ts`), `node_modules` paths, or forecast names (`cloudflare-node.ts`,
  labelled "does not exist yet").
- **`callers: 'none'` rows** (the only rows with no caller at all): `net/HostRuntime`,
  `cloudflare/hostedCapabilities`, `cloudflare/acceptWebSocket`, `core/honoursKeyCommitment`,
  `core/signNameDelegation`. Each reason was read. `hostedCapabilities` waits on hosted enrolment,
  `honoursKeyCommitment` on key rotation, and `signNameDelegation` has a real caller in
  `packages/demo/scripts/sign-kernel.ts`. That row says build scripts are "outside the walked
  corpus entirely". Measured, this is imprecise but its effect is true: `sign-kernel.ts` IS in the
  graph's `files` (so it is on the orphan list), but `tsconfig.json`'s `include` does not cover
  `packages/*/scripts`, so `buildCallGraph` gets no source file for it (`if (sourceFile ===
  undefined) continue`) and records no import and no call edge from it. So `callers: 'none'` is
  the right reading, for a slightly different cause than the row states. The `publish-check.ts`
  orphan note ("its importers are that script") is true of the source, and the graph sees no
  importer for the same reason. Neither text was edited: the verdict each gives is right.
  **`acceptWebSocket`'s closing condition is false** (below).
- **No other file names the symbol.** For each of the 126 symbols I grepped for other files
  outside specs and barrels. 33 have none. I opened the four with no spec reference either
  (`cidDefect`, `GrantedEnrolment`, `InsecureOriginError`, `startReportFromCounts`). Each is called
  inside its own file. A count of zero is not dead code.

**Finding: `cloudflare/acceptWebSocket` (Phase 30).** The row said "Same closing condition as the
row above", which is a deploy. That is false. The listener that landed is `acceptInboundSocket`
(`hibernatable-socket.ts:252`), called from `BootstrapObject` (`worker.ts:1183`). It adopts the
socket through `state.acceptWebSocket` and never calls this function. `hibernatable-socket.ts`
records the `socket.accept()` path that this function takes being aborted after six idle minutes.
So this is the superseded path. Its only callers are 8 of the 12 cases of `websocket-connection.test.ts`,
through their `connect()` helper. The row is kept, because the guard still reports the symbol, and
it carries a dated correction. Deleting it would rewrite a Phase 30 spec, so that goes to the
owner as **47-GAPS B15**.

## Task 2: edits

- **No row removed. No ceiling lowered.** No ceiling had slack and no row was stale.
- **One prose correction**, on `cloudflare/acceptWebSocket` (`3a587618`, then `e9ecef1e` to fix a
  case count I had read with `grep -c "it("`, which miscounted: the spec has 12 cases and 8 of them
  use `connect()`). Both went through the pre-commit hook: cheap guards 9 files, 504 tests passed.
- **Gaps routed** (`ddf72414`): B15 (above), and B16. B16 asks whether the three host-runtime codec
  functions stay on `@o2/net`'s barrel for #61's external providers. If they come off, three rows go
  and the ceiling drops by 3.

**Verify run after the edit:** `npx vitest run --project node
packages/node/src/reachability-guard.node.test.ts packages/node/src/vocabulary.node.test.ts
packages/node/src/purity.node.test.ts packages/node/src/mutation-guard.node.test.ts`, **EXIT=0**,
4 files, 381 tests passed, at `ddf72414` and again at `e9ecef1e`. **Count runs** at `ddf72414` and
`e9ecef1e`: 126 / 73 / 41, each equal to its ceiling.

## Before / after

| | Before (`42e9b2b5`) | After (`e9ecef1e`) |
|---|---|---|
| Guard | 35/35, EXIT=0 | 35/35, EXIT=0 |
| `UNREACHABLE_CEILING` / measured | 126 / 126 | 126 / 126 |
| `OPEN_FINDINGS` rows | 53 | 53 (one reason corrected, dated) |
| `DISPOSITION_CEILING` / `DISPOSITIONS.length` | 73 / 73 | 73 / 73 |
| `ORPHAN_MODULE_CEILING` / measured | 41 / 41 | 41 / 41 |
| Phase 47 rows | 5 `OPEN_FINDINGS` + 3 orphan notes | unchanged, all verified true |

## Lane readings

- `npm run typecheck` after each code commit (`3a587618`, `e9ecef1e`): **EXIT=0** both times.
- No `npm run build` was needed: no barrel line changed.
- Full node lane, after the last code commit (`/usr/bin/time -p npx vitest run --project node`):
  at `e9ecef1e`, **EXIT=0**. 251 files passed and 4 skipped. 4276 tests passed and 38 skipped.
  real 68.64 s, user 700.77 s, sys 169.46 s, so `(user+sys)/real` = 12.7. Load per core was 0.54
  before and 1.48 after (32 cores). An earlier run at `ddf72414` read the same counts, EXIT=0.
- No browser, agents or e2e spec was affected: the only code edit is a string in a node-lane spec.

## Plant readings

None. The only code edit is a reason string, which no guard checks. The plan has no planted check,
and a plant on prose would prove nothing.

## Not met / open

- **B15** (owner): delete `acceptWebSocket` and re-drive the 8 spec cases that use it, or keep it as a tested
  alternative listener. Until then, the ceiling stays at 126 with a row whose correction says why.
- **B16** (owner): the three host-runtime codec functions on the barrel.
- **The whole-register triage used checks, not a full re-read.** I did not re-read the 120
  pre-Phase-47 reasons sentence by sentence. A false reason that names an existing file, gives a
  plausible closing condition, and has callers is not caught by the three checks above.
- **The plan's truth 5 and its prohibition "a false reason on it is recorded, not edited" were
  overridden** by the owner instruction for this run (a kept row needs "a dated, true reason").
  The `acceptWebSocket` reason was edited by appending a dated correction. No row was added and no
  ceiling raised, so the other prohibitions hold.
- The SUMMARY lists were cross-checked against the guard's output and the registers. The traced
  paths that 47-11 quotes (the BFS chains) were not re-traced. Only their consequence was
  checked: the symbols are not reported.

## Commits

- `3a587618` test(47-25): cloudflare/acceptWebSocket's closing condition corrected, dated
- `ddf72414` docs(47-25): gaps B15 and B16
- `7f8336e3` docs(47-25): summary
- `e9ecef1e` test(47-25): acceptWebSocket correction counts its spec cases right (8 of 12)
- this SUMMARY correction's commit, which also carries B15's case count

## Self-Check: PASSED
