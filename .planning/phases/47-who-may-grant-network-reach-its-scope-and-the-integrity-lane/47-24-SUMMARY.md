---
phase: 47-who-may-grant-network-reach-its-scope-and-the-integrity-lane
plan: 24
subsystem: host-runtime reference provider (APP-02), app endpoint lifecycle
status: complete
tags: [app-02, o2-61, reference-worker, host-runtime, b11, b13, stop-drain]
requires:
  - phase: 47-08
    provides: "the two-tab harness shape (capability page, string-evaluate module load, local relay)"
  - phase: 47-14
    provides: "the v1 protocol, HostRuntimeNode and HostRuntime"
  - phase: 47-GAPS B10
    provides: "releaseAppEndpoint on both factories and the async HostRuntime.close()"
provides:
  - "packages/browser/src/host-runtime.worker.ts: the in-tree reference provider, a plain module Worker with no runtime"
  - "#61 criterion 1 over real tabs (host-runtime.e2e.test.ts) and against a real BrowserNode on three engines (host-runtime.browser.test.ts)"
  - "both factories' stop() drain app endpoints through releaseAppEndpoint (47-GAPS B11 c/d)"
  - "MutationLane 'browser'"
  - "47-GAPS B11 closed (a, b stated as limits), B13 closed"
affects:
  - "47-19 (extends host-runtime.browser.test.ts with the fetch op)"
  - "47-23 (gate review: B11 (a) and (b) are stated limits; reach-advertisement.browser.test.ts's docblock sentence about RPC is stale)"
  - "47-25 (barrel audit: list below)"
actuals:
  size_chars_over_4: 22739  # measured: `git diff 2f9e4230..7237e654 | wc -c` = 90957, before this SUMMARY; key renamed because the vocabulary guard refuses the template's word
  tasks: 2  # plus the orchestrator's B11 and B13 scope
  commits: 10  # 5 code/test commits, 1 citation commit, 2 GAPS commits, 2 SUMMARY commits
plan_head_before: 2f9e4230d94f66594ddd74e36bc5e8c35b2a8d84
plan_head_after: b881b461  # before the SUMMARY correction commit
tech-stack:
  added: []
  patterns:
    - "a provider Worker that runs no app code: the page says which op to send, the Worker builds the envelope and reports the reply"
    - "stop() reuses the release path instead of a second close path, so the drain and its plants cover both"
key-files:
  created:
    - packages/browser/src/host-runtime.worker.ts
    - packages/browser/src/host-runtime.browser.test.ts
    - packages/node/src/host-runtime.e2e.test.ts
  modified:
    - packages/node/src/fabric-node.ts
    - packages/browser/src/browser-node.ts
    - packages/node/src/app-endpoint.node.test.ts
    - packages/browser/src/app-endpoint.browser.test.ts
    - packages/node/src/mutation-ledger.ts
    - packages/node/src/mutation-guard.node.test.ts
    - packages/node/src/reachability-guard.node.test.ts
    - packages/node/src/reachability-dispositions.ts
    - packages/node/src/reachability.node.test.ts
    - .planning/phases/47-who-may-grant-network-reach-its-scope-and-the-integrity-lane/47-GAPS.md
requirements-completed: []  # APP-02 still needs the fetch op (47-19)
---

# Phase 47 Plan 24: The reference Worker on a real BrowserNode and over real tabs (APP-02, o2 #61) Summary

The in-tree reference provider exists. `host-runtime.worker.ts` is a plain module Worker with
no runtime. Its only path to a node is one `MessagePort`. Through the protocol alone it says
hello, learns who the node is, sends an app request to a remote tab and gets the answer, puts
and gets a block, and finds a provider. This is #61's first acceptance criterion on real tabs.
The same Worker speaks to a real `BrowserNode` on chromium, firefox and webkit.

The orchestrator's extra scope is done as well. Both factories' `stop()` now drain app
endpoints through `releaseAppEndpoint`, and the race with a running release is decided and
tested (B11 c, d). A tab's host close with requests in flight is read in a real tab (B11 e).
The ledger has a browser lane (B11 f). A tab's serving index is read by a peer over RPC (B13).

## Commits

| Commit | Type | What |
|--------|------|------|
| `812bd136` | feat | Task 1: the Worker, the browser spec, `ORPHAN_MODULE_CEILING` 40 -> 41 and its dated entry |
| `91d77277` | fix | B11 (c)(d): `stop()` drains through `releaseAppEndpoint` on both factories; node and tab cases; ledger SD1-SD3, SD1b, SD2b; `MutationLane` gains `browser`; `AppProtocolRefusedError` row deleted, `UNREACHABLE_CEILING` 126 -> 125 |
| `b213a307` | test | Task 2: `host-runtime.e2e.test.ts` (#61 criterion 1, B11e, B13); ledger HC1, AD1b |
| `d4d5360d` | docs | the stale `guardNetworkReach` line citations (47-17's note) |
| `78b48755` | docs | 47-GAPS B11 and B13 closed |
| `7237e654` | test | two census reds the full node lane found, fixed at their cause |
| `b74e2971` | docs | first SUMMARY |
| `b016d120` | fix | the fabric endpoint closes after the app drain (found while closing B11 c); B11b measured and pinned; ledger SD4, AR1b, AR3b, AR4b, AR5b; stale ledger notes dated |
| `b881b461` | docs | 47-GAPS B11 row updated with the above |

Every commit went through `.githooks/pre-commit` (the cheap guards passed each time) with
explicit paths, and `git show --stat` listed only the intended files. `npm run typecheck`
exited 0 after each code commit.

## The CRYPTO-03 reading, verbatim

Taken with the Worker module in place and the ceiling at 40.
`npx vitest run --project node packages/node/src/reachability-guard.node.test.ts`, EXIT=1,
`Tests  1 failed | 34 passed (35)`:

```
AssertionError: 41 production modules have no production importer, against a ceiling of 40. A HIGHER number means a new uncounted module arrived: packages/aot/src/fixtures/memory-limits.ts, packages/aot/src/fixtures/wasi-fixtures.ts, packages/bench/src/perf-gate.ts, packages/browser/demo/nav.ts, packages/browser/demo/status.ts, packages/browser/demo/surfaces/bench.ts, packages/browser/demo/surfaces/byo.ts, packages/browser/demo/surfaces/colouring.ts, packages/browser/demo/surfaces/fabric.ts, packages/browser/demo/surfaces/pi.ts, packages/browser/demo/surfaces/primes.ts, packages/browser/src/capability-harness.ts, packages/browser/src/host-runtime.worker.ts, packages/browser/src/wasm-probes.ts, packages/browser/vite.config.ts, packages/cloudflare/src/do-storage.fixture.ts, packages/cloudflare/src/index.ts, packages/cloudflare/src/process-group.ts, packages/core/src/executor/task-worker.ts, packages/demo/scripts/sign-kernel.ts, packages/demo/src/publish-check.ts, packages/node/src/bin/check-copy.ts, packages/node/src/browser-lane-peers.ts, packages/node/src/capability-fixture.ts, packages/node/src/child-teardown.ts, packages/node/src/commit-scope.ts, packages/node/src/demo-region-properties.ts, packages/node/src/e2e-browser-launch.ts, packages/node/src/e2e-signin.ts, packages/node/src/index.ts, packages/node/src/local-acme.ts, packages/node/src/location-claims.ts, packages/node/src/mutation-guard.mutate.ts, packages/node/src/reachability-dispositions.ts, packages/node/src/reachability.ts, packages/node/src/strip-comments.ts, tools/aot/bench-lifted.ts, tools/aot/echo-guest.ts, tools/aot/measure-wasi.ts, tools/aot/stubs.ts, tools/measure/host-conditions-reporter.ts: expected 41 to be less than or equal to 40
```

The only new path is `packages/browser/src/host-runtime.worker.ts`. The plan's text said
38 -> 39; the tree read 40 at the start (47-GAPS A22 had raised it), so the raise is 40 -> 41,
to the guard's reading. No 47-14 `OPEN_FINDINGS` row moved for the Worker's import. After the
raise, reachability-guard + purity + vocabulary: EXIT=0, 118 passed.

## Barrel exports for 47-25

This plan adds no barrel export. It adds one module with no production importer:

- `packages/browser/src/host-runtime.worker.ts`. **Reason:** test support for #61. Specs build
  it from its URL (`host-runtime.browser.test.ts`, `host-runtime.e2e.test.ts`), and a URL is not
  an import. **Closing condition:** an in-tree page or provider loads it by URL. Its entry is
  beside `ORPHAN_MODULE_CEILING` (`812bd136`).

The register moved twice more, both measured: `libp2p/AppProtocolRefusedError` gained a call
path (`stop` -> `releaseAppEndpoint`), so its `OPEN_FINDINGS` row was deleted and
`UNREACHABLE_CEILING` went 126 -> 125 (`91d77277`). The member-expression ablation in
`reachability.node.test.ts` now loses that class too (`7237e654`).

## Readings

| What | Command | Result |
|------|---------|--------|
| Browser spec (Task 1) | `npx vitest run --project browser packages/browser/src/host-runtime.browser.test.ts --reporter=verbose` | EXIT=0, 6 passed, the APP-02 title on chromium, firefox, webkit |
| e2e spec (Task 2, B11e, B13) | `npx vitest run --project e2e packages/node/src/host-runtime.e2e.test.ts --reporter=verbose` | EXIT=0, 3 passed, both describe titles printed |
| Guards | reachability-guard + purity + vocabulary | EXIT=0, 118 passed |
| B11 node cases | app-endpoint.node + host-runtime.node | EXIT=0, 20 passed |
| B11 tab cases | `--project browser app-endpoint.browser.test.ts` | EXIT=0, 27 passed |
| Final browser | app-endpoint.browser + host-runtime.browser | EXIT=0, 33 passed (6 files) |
| 47-08 e2e (stop changed) | `--project e2e app-endpoint-webrtc.e2e.test.ts` | EXIT=0, 1 passed |
| Ledger | `test:mutations --only=SD1,SD2,SD3,SD1b,SD2b,AR1,AR3` | EXIT=0, all 7 caught, tree clean after |
| Ledger | `test:mutations --only=HC1,AD1b` | EXIT=0, both caught |
| Ledger, after `b016d120` | `test:mutations --only=SD1,SD2,SD3,SD4,SD1b,SD2b,AR1b,AR3b,AR4b,AR5b,HC1,AD1b` | EXIT=0, all 12 caught, tree clean after |
| Typecheck | `npm run typecheck` | EXIT=0 after each code commit and at the end |
| Node lane after `7237e654` | `/usr/bin/time -p npx vitest run --project node` | EXIT=0, 250 files passed and 4 skipped, 4228 tests passed and 38 skipped; real 75.62 s |
| **Final node lane, after `b016d120`** | `/usr/bin/time -p npx vitest run --project node` | **EXIT=0**, 250 files passed and 4 skipped, 4235 tests passed and 38 skipped; real 69.50 s, user 707.81, sys 171.41, (user+sys)/real 12.65 |
| Final browser, after `b016d120` | app-endpoint.browser + host-runtime.browser | EXIT=0, 33 passed (6 files) |
| Final e2e, after `b016d120` | host-runtime.e2e + app-endpoint-webrtc.e2e | EXIT=0, 4 passed (2 files) |

The first full node lane (after `78b48755`) was EXIT=1 with two census reds caused by this
plan, both fixed in `7237e654`:

- `reachability.node.test.ts` "measures what member-expression is worth...": `expected [
  'core/buildFetchImports', …(13) ] to strictly equal [ 'core/buildFetchImports', …(12) ]`, the
  added row `"libp2p/AppProtocolRefusedError"`. Added to the list with a dated note.
- `trust-anchors.node.test.ts` "is spreading no further...": `expected 57 to be less than 56`.
  The two new host-runtime specs named the provenance opt-out. They execute nothing, so they now
  pin a publisher key, and the count is back to 55. The bound did not move.

Both reds are the planted-red reading for their fixes: each was observed red with the change in
place, and is green after the fix.

### Measured spans and figures

- Worker hello/whoami, 3 engines: 4.75 s for the file.
- e2e: criterion 1 case 2408 to 2666 ms; B11e case 152 to 159 ms; B13 case 1042 to 1152 ms.
- B11e in a real tab: the Worker's outstanding request answered `closed` 1 to 2 ms after
  `close()`, the id released at 7 ms, the `stop` event delivered, and tab B read
  `{ error: 'the host runtime closed' }` 10 to 11 ms after the close began.
- B11c: stop with a request past the stop drain bound, 1012 ms (node), 1013 to 1035 ms (tab).
- B11d: stop that joined a 2000 ms release, 2010 ms (node), 2006 to 2023 ms (tab).
- Provider lookups: A's Worker read `[<B's node key>]` for B's block; B's Worker read
  `[<A's node key>]` for the block A's Worker put.

## Plants

Each was planted by hand, watched red, restored by the surgical inverse and checked with `cmp`
against a snapshot taken just before (`cmp`=0 every time).

| Id | Plant | Reading | Ledger |
|----|-------|---------|--------|
| W1 | the Worker sends `v: HOST_RUNTIME_PROTOCOL_VERSION + 1` | browser 6 of 6 red: `expected { v: 1, id: +0, ok: false, …(2) } to deeply equal { …ok: true… }` | not entered (hand reading) |
| SD1 | `fabric-node.ts` stop closes at once (the old body) | node 2 of 13 red; the B11c case at 30162 ms, `timed out after 30000ms` | SD1, caught |
| SD2 | stop skips an endpoint whose release began | node 1 of 13, `expected [ 'stop', 'release' ] to deeply equal [ 'release', 'stop' ]` | SD2, caught |
| SD3 | no `#stopping` check after the transport starts | node 1 of 13, `expected null to be an instance of Error` | SD3, caught |
| SD1b | SD1 on `browser-node.ts` | browser 6 of 27 (B11c, B11d on each engine) | SD1b, browser lane, caught |
| SD2b | SD2 on `browser-node.ts` | browser 3 of 27 | SD2b, browser lane, caught |
| HC1 | `HostRuntime.close()` does not reject the incoming it owes | e2e 1 of 3: B read the release refusal at 5014 ms | HC1, e2e, caught |
| AD1b | `false &&` on the tab's serving-index `ownRecords` argument (B13's plant) | e2e 1 of 3: the granting tab answered `features: []` | AD1b, e2e, caught |
| AR3e | AR3 (close before drain) on `browser-node.ts` | e2e **green**, 3 of 3 | not entered |
| SD4 | `stop` closes the fabric endpoint before the app drain (the tree before `b016d120`) | node: the fabric request during the drain `timed out after 30000ms in 30001 ms`; after the fix, answered in 11 ms | SD4, caught |
| AR5b | AR5 (no explicit unhandle) on `browser-node.ts`, the reading B10 did not take | browser 6 of 27: the B10 drain case and the B11c case on each engine | AR5b, caught; AR1b, AR3b, AR4b also entered and caught |

AR3e surviving is explained, not a hole: the host close rejects the incoming request before it
releases, so its reply goes out before the order AR3 changes matters. B10 recorded the same for
the node-lane close case. AR3 itself is caught by the node lane.

## Deviations

0. **[found, fixed] `stop()` closed the fabric endpoint before the app drain** (my first version,
   `91d77277`). A fabric request arriving during the drain was dropped and its sender timed out
   (30001 ms). `b016d120` closes the fabric endpoint after the drain on both factories. The browser
   stop still terminates the task thread first (BROW-04), then drains, then closes the fabric.

1. **[plan text] Ceiling 40 -> 41, not 38 -> 39.** The tree read 40 at the start.
2. **[plan text] The provider lookup reads the remote tab, both ways.** A node's asking index
   leaves the node itself out (47-14 deviation 4), so a lookup from A's own port can never list
   A. A's Worker finds B for a block B holds, and B's own reference Worker finds A for the block
   A's Worker put through the port. Both are through the protocol.
3. **[nodeKey] `BrowserNode` has no `nodeKey` getter.** Page code derives it with
   `nodeKeyForPeerId(node.peerId)` from `@o2/libp2p`. No production accessor was added.
4. **[harness] The Worker is built from its URL in both specs:** `new URL('./host-runtime.worker.ts',
   import.meta.url)` in the browser lane, and `/packages/browser/src/host-runtime.worker.ts` on
   the Vite dev server in the e2e page. It is not built through `?worker`.
5. **[scope, orchestrator] Files outside the plan's list,** each for the B11/B13 scope or a census
   red: both factories, `app-endpoint.node.test.ts`, `app-endpoint.browser.test.ts`,
   `mutation-ledger.ts`, `mutation-guard.node.test.ts` (a doc comment), `reachability.node.test.ts`
   and `reachability-dispositions.ts` (47-17 assigned the stale citation to this plan).
6. **[B11d decision] `stop` joins a running release with that release's own bound,** and uses
   `APP_STOP_DRAIN_WITHIN_MS` = 1000 ms for the releases it starts. That figure is a stated
   choice, not a measurement. An open that races `stop` is refused with a plain `Error`
   (`the node is stopping, so no app endpoint opens on <id>`), not a new
   `AppProtocolRefusedError` reason, so `@o2/libp2p` is unchanged.

## What was NOT met, and what is not isolated

- **APP-02 is not complete.** The fetch op is 47-19's. `requirements-completed` is empty.
- **B11 (a) is a stated limit:** a message that `admittedOnly` holds for a pending verdict never
  reaches the endpoint. Answering it would send a frame to a peer this node has not admitted.
- **B11 (b) is a stated limit, measured and pinned** (`[B11b]`): a frame on a stream negotiated
  before a release and written after it is accepted (send and close succeed, status `closed`, not
  reset), and nothing goes back. The sender's 30 s wait itself is inferred, not timed by a case.
- **An open still in flight when `stop` begins** stops its own transport when its start resolves,
  which can be after `stop()` has resolved. The B11d case reads the refusal, not that ordering.
- **The "Worker holds nothing but the port" claim is structural.** The Worker module imports
  only `HOST_RUNTIME_PROTOCOL_VERSION` and receives one transferred port. No case probes the
  Worker's realm for a node object.
- **The e2e is one host, one chromium, the local relay, and no STUN** (47-08's limits). The
  three-engine reading is the browser lane, which has no remote peer for the Worker.
- **W1 and AR3e are hand readings,** not ledger entries.
- **Spans not re-measured, for 47-23:** `app-endpoint.node.test.ts` gained about 6 s of cases
  (B11c, B11d, the fabric-during-drain case at about 1 s, B11b at about 1.5 s), and
  `host-runtime.node.test.ts`'s teardown now includes a stop drain. Neither `MEASURED_NODE_SPANS`
  row in `vitest.config.ts` was re-measured; `slow-specs` passed at every commit.
- **`rootpin.sh` was not re-run before the retry that produced `91d77277`** (the first attempt
  failed at `git add` on a zsh word-split, before any commit). This executor was the only writer.
- `reach-advertisement.browser.test.ts`'s docblock still says the tab's serving index is read
  over RPC on the Node tier only. That file is outside this plan's set, and the sentence is now
  stale (noted in the B13 row).

## Threat model

| Threat | Status |
|--------|--------|
| T-47-53 Information Disclosure (Worker realm) | Mitigated: the page transfers one `MessagePort` end and no node object, connection or key. Structural, see above |
| T-47-SC Tampering (installs) | Accepted: nothing installed |

## Self-Check: PASSED

- FOUND: packages/browser/src/host-runtime.worker.ts, packages/browser/src/host-runtime.browser.test.ts, packages/node/src/host-runtime.e2e.test.ts
- FOUND: 812bd136, 91d77277, b213a307, d4d5360d, 78b48755, 7237e654, b74e2971, b016d120, b881b461 (each an ancestor of HEAD)
- `grep -c "host-runtime.worker" packages/node/src/reachability-guard.node.test.ts` >= 1
- `.planning/STATE.md`, `ROADMAP.md`, `REQUIREMENTS.md` and `config.json` were not touched
