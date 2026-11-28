---
phase: 47-who-may-grant-network-reach-its-scope-and-the-integrity-lane
plan: 08
subsystem: browser tier, app endpoint
status: complete
tags: [app-01, o2-60, app-endpoint, webrtc, browser-tier, e2e]
requires:
  - phase: 47-03
    provides: "BrowserNode.openAppEndpoint and FabricNode.openAppEndpoint, byte-identical; AppProtocolRefusedError"
provides:
  - "the first behavioural test of BrowserNode.openAppEndpoint: two real tabs (e2e) and one tab on three engines (browser)"
affects:
  - "47-22 (the named plant 'openAppEndpoint reuses node.rpc' was also watched red here, on both new specs)"
tech-stack:
  added: []
  patterns:
    - "an e2e tab that needs a BrowserNode the demo keeps private loads the test-only capability.html and builds its own node through a STRING page.evaluate of absolute /packages/... imports"
    - "'direct WebRTC' is read as: every limited connection between the pair closed on both sides, then every open connection on both sides is unlimited and /webrtc, before and after the exchange"
key-files:
  created:
    - packages/node/src/app-endpoint-webrtc.e2e.test.ts
    - packages/browser/src/app-endpoint.browser.test.ts
  modified: []
decisions:
  - "The e2e tabs are driven through packages/browser/harness/capability.html, not the demo page: window.o2 keeps its node private, and exposing openAppEndpoint on it would be a production hook. cold-start-seed-race.e2e.test.ts is the precedent"
  - "The page modules are loaded with a string evaluate, because Vitest rewrites import() inside a function passed to page.evaluate"
  - "The 96 KiB + 13 B echo body is kept for the egress frame match, but the spec states it is NOT a proof of a direct path: measured, with only the circuit held, a new unlimited WebRTC connection was present after the exchange (which dial opened it was not read)"
metrics:
  duration: "no start time was recorded; base commit 0eb9a57d 22:07:44 to last code commit 7df38374 22:19:15 is 11 min 31 s, local, 2026-11-20; plus two full node lanes and this summary"
  completed: 2026-11-20
actuals:
  size_chars_over_4: 5427  # 21708 chars of `git diff 0eb9a57d 7df38374` / 4; key renamed because the vocabulary guard refuses the template's word
  tasks: 2
  commits: 2  # git rev-list --count 0eb9a57d..7df38374; this SUMMARY's own docs commit is not counted
plan_head_before: 0eb9a57d4b63a7bc764313c9600441d5dc9a2b45
plan_head_after: 7df383743671b677cacdbe7d116a7875a6d0d222
requirements-completed: []  # APP-01 is advanced, not marked here: see "What was NOT met"
---

# Phase 47 Plan 08: APP-01 on the browser tier Summary

`BrowserNode.openAppEndpoint` now has behavioural tests. On two real chromium tabs, tab A opens
`/spic/rpc/1.0.0` and serves an echo. Tab B then runs a fabric exec on A over `node.rpc`, and the
exec succeeds. B sends an app request over a WebRTC connection that libp2p reports as unlimited, on
both sides, and A's egress manifest holds the app reply frame. On chromium, firefox and webkit, one
tab refuses `/o2/` ids and a second open by name, and the endpoint it returns is never `node.rpc`.

## Commits

| Commit | Type | What |
|--------|------|------|
| `52fc2bcc` | test | Task 1: `packages/node/src/app-endpoint-webrtc.e2e.test.ts` |
| `7df38374` | test | Task 2: `packages/browser/src/app-endpoint.browser.test.ts` |

Both commits went through `.githooks/pre-commit`, with explicit paths. For `7df38374`, the hook
output shows all 9 guards green (`Tests 422 passed (422)`, `✅ cheap guards passed`). The first
commit's hook output was cut off by a `tail` in my command, but the commit was made, so the hook
did not refuse it. `git show --stat` listed only the plan's file each time. No production file was
changed.

## Lane readings (EXIT read on the line after the command)

| Lane | Command | EXIT | Result |
|------|---------|------|--------|
| e2e | `npx vitest run --project e2e packages/node/src/app-endpoint-webrtc.e2e.test.ts` | 0 | `Tests 1 passed (1)`. The describe title `APP-01 - two browser nodes on /spic/rpc/1.0.0 over direct WebRTC (o2 #60)` is in the output. Wall clock 3.87 s on the first run |
| browser | `npx vitest run --project browser packages/browser/src/app-endpoint.browser.test.ts` | 0 | `Tests 6 passed (6)`: `browser (chromium)`, `browser (webkit)` and `browser (firefox)`, 2 tests each |
| tsc, at HEAD after both code commits | `npx tsc --noEmit -p .` | 0 | no output. `--listFilesOnly` includes both new files. (An earlier run, before Task 2 existed, was also EXIT=0) |
| node, full, run 1 | `npx vitest run --project node` | **1** | `1 failed / 4102 passed / 45 skipped (4148)`, 118.50 s. The red is `enrollment-cost.node.test.ts`, "refuses by name past its stated budget…", 86387 ms: `agent … exited early with 1: … enrollment … failed (unreachable): provider unreachable` |
| node, that spec alone | `npx vitest run --project node packages/node/src/enrollment-cost.node.test.ts` | 0 | `Tests 3 passed (3)`. The same case took 14037 ms |
| node, full, run 2 (final) | `npx vitest run --project node` | **1** | `1 failed / 4101 passed / 46 skipped (4148)`, 117.68 s. The red is the known flake `fs-blockstore.node.test.ts`, "does not count the identity, provider or certificate files as blocks": `Test timed out in 5000ms` |
| node, that spec alone | `npx vitest run --project node packages/node/src/fs-blockstore.node.test.ts` | 0 | `Tests 6 passed (6)` |

**The final full node lane is not green.** Each full run had a different single red, and each of
those specs passed alone. Neither new file runs in the `node` lane. Measured: `grep -c` for `app-endpoint-webrtc` and
`app-endpoint.browser` in both full-lane logs gives 0 and 0. So I attribute both reds to load, but I did not measure that. Host
conditions: run 1 load/core 0.40 to 1.78, run 2 1.01 to 2.01 (ceiling 4.00), `(user+sys)/real`
about 19.9 and 19.7. The skipped count also moved between the two runs (45 vs 46). I did not look
into why.

## What the e2e case reads

1. A opens `/spic/rpc/1.0.0` and serves an echo before anything else happens. The endpoint is not
   `node.rpc`. B opens its own endpoint.
2. Paired negative: before B dials A's `/webrtc` address, B holds no unlimited connection to A.
3. B dials A's `/webrtc` address. The spec then closes every limited connection between the two
   tabs, on both sides. Measured: B closed 1 and A closed 0. Then every open connection on both
   sides is unlimited and contains `/webrtc`. B, the dialer, reads
   `<relay>/p2p-circuit/webrtc/p2p/<A>` and A reads `/webrtc/p2p/<B>`.
4. Criterion 1: B runs `MODULE_ECHOES_INPUT` on A as a public exec over `node.rpc`, and gets
   `{ kind: 'exec', ok: true }`. Only B holds the module, so A pulls it from B.
5. Criterion 2: B's app request carries a `96 KiB + 13 B` echo, and the echo comes back byte for
   byte. A's handler ran once. After the exchange the connections are read again, and the same
   rule holds on both sides.
6. T-47-19: A's manifest grew, and it holds `{ to: B, bytes: <length of {k:'res', id:1, body}> }`,
   which is computed Node-side with `encodeCanonical`.

## Plants (each one was watched red, then restored by its exact inverse and checked with `cmp`)

Before each plant I took a snapshot of the file. After each restore, `cmp` against that snapshot
printed nothing. P1 to P3 ran on a draft from before two later edits to the spec: the docblock
correction below, and the `after` log line. Those edits only moved line numbers. No assertion
changed after the plants, so the line numbers in this table are re-read from `52fc2bcc`. The
failure printed `:269` and `:303`, which are draft line numbers.

| # | Plant | Spec | Observed |
|---|-------|------|----------|
| P1 | `browser-node.ts`: `new RpcEndpoint(this.egress.tap(admitted), options)` changed to `new RpcEndpoint(admitted, options)` | e2e | EXIT=1, `AssertionError: expected 7 to be greater than 7` (the manifest-growth assertion) |
| P2 | `browser-node.ts` `openAppEndpoint`: `return rpc` changed to `return this.rpc` | e2e | EXIT=1, `expected true to be false`, the `opened.isFabricRpc` assertion (`:275` in `52fc2bcc`) |
| P2b | P2, plus the `isFabricRpc` assertion commented out in the spec (**not isolated**, two edits) | e2e | EXIT=1, the exec assertion: received `{ kind: null, ok: false, reason: 'not an exec reply' }`. The app's echo handler had replaced the fabric handler, which is the defect #60 describes |
| P3 | spec: `closeLimitedTo` changed to close the **unlimited** connections (`!==` to `===`) | e2e | EXIT=1, `expected true to be false`, the first `connection.limited` loop (`:309` in `52fc2bcc`): the held connection is now `limited: true`, a `/p2p-circuit/p2p/...` address |
| P4 | P3, plus the three `limited`/`/webrtc` assertion lines commented out (**not isolated**) | e2e | **EXIT=0.** See the finding below |
| P5 | `browser-node.ts`: `startsWith('/o2/')` narrowed to `startsWith('/o2/x')` | browser | EXIT=1, refusal case red on all 3 engines: `expected DuplicateProtocolHandlerError: Handler al… to be an instance of AppProtocolRefusedError` |
| P6 | `browser-node.ts`: the `this.#apps.has(protocol)` guard changed to `if (false)` | browser | EXIT=1, the second-open case red on all 3 engines, the same `DuplicateProtocolHandlerError` text |
| P7 | P2's plant (`return this.rpc`) | browser | EXIT=1, red on all 3 engines: `expected RpcEndpoint{} not to be RpcEndpoint{}` |

**Finding from P4: the 64 KiB relay limit gives no second proof here.** I chose the body size so
that a circuit could not carry it (the shipped relay limit is 128 KiB over both directions). With
only the circuit held and the connection assertions off, the echo still completed. The reading
after the exchange shows that B and A each held a **new** unlimited `/webrtc` connection beside
the circuit. I did not measure which dial opened it. The fabric exec also ran before the app
request, so the exec could have opened it. libp2p's `findExistingConnection` skips limited
connections, which is consistent with what the reading shows. So no run is known to have sent the
body over a circuit, and the claim "direct" rests on the two connection readings. I corrected the spec's
docblock to say this. Before the correction it said an echo of that size "cannot complete over a
circuit". That sentence was never committed. The committed docblock gives the cause as libp2p not opening a stream on a
limited connection when it can dial an unlimited one. That cause comes from reading
`findExistingConnection` in `node_modules/libp2p/dist/src/connection-manager/utils.js`, not from a
measurement.

## Deviations from Plan

### Harness shape

**1. [Rule 3 - Blocking] The tabs load the capability harness page, not the demo page that
`two-tabs.e2e.test.ts` uses**
- **Found during:** Task 1
- **Issue:** `window.o2` (`TabApi`) and `window.o2capability` both keep their `BrowserNode`
  private. Neither has an app endpoint, so through those surfaces the spec cannot call
  `openAppEndpoint` without a production hook. The plan forbids such a hook.
- **Fix:** Each tab loads `packages/browser/harness/capability.html`, a test-only page with no
  consent gate, whose module graph already holds `browser-node.ts`. Each tab then starts its own
  node through `BrowserNode.start`, using imports of absolute `/packages/...` paths in a string
  `page.evaluate`. A function would not work here, because Vitest rewrites `import()`. The
  relay, the two isolated contexts and the wait for WebRTC follow `two-tabs.e2e.test.ts`.
- **Files modified:** `packages/node/src/app-endpoint-webrtc.e2e.test.ts` only
- **Commit:** `52fc2bcc`

**2. [Rule 2 - Correctness] Limited connections are closed before the app request**
- **Found during:** Task 1, at the advisor review
- **Issue:** After the upgrade, a pair still holds its signalling circuit beside the WebRTC
  connection. So "a WebRTC connection exists" does not show which connection carried the request.
- **Fix:** Before the request, close every limited connection on both sides. Then assert that
  every open connection, on both sides, is unlimited and `/webrtc`. Read this before the
  exchange and again after it.
- **Commit:** `52fc2bcc`

The plan's isolation precondition fell back to the main tree (`git-dir == git-common-dir`). The
brief says this is a sequential run, with this executor the only writer. The first half of the
precondition printed `true`, and `npx playwright --version` printed `Version 1.62.0`, so no
`npm ci` was run.

## What was NOT met, or not measured

- **The final full node lane is red (EXIT=1).** See the lane table. The single red passes alone,
  and so did the different red of the first run. That they are load reds is my attribution, not a
  measurement.
- **APP-01 is not marked complete here.** #60's two browser criteria pass as written. But on the
  browser tier, the "same admission" (a tab that pins an issuer and drops an uncertified sender)
  and the "same bounds" (an oversized app message refused) are not tested behaviourally. 47-03
  tested them on `FabricNode`. The browser method has the same text as the node method, and that
  is the only support for the browser tier. Whether APP-01 closes is the orchestrator's decision.
- **The WebRTC criterion is read on chromium only.** The e2e case uses one engine, the local relay
  and no STUN. The three-engine reading covers only the in-tab refusals and the check that the
  endpoint is not `node.rpc`.
- **The body size is not a proof that the path is direct** (P4). No run has sent the app body over
  a circuit.
- P2b and P4 are not isolated readings. Each is a production or spec plant combined with disabled
  assertions.

## Barrel exports

This plan adds no barrel export and no production module, and it writes no reachability register.

## Known Stubs

None.

## Threat Flags

None. T-47-19 (an app frame from a tab) is mitigated as the plan requires: the e2e case asserts that
the app reply frame is in A's egress manifest, and that assertion went red under P1.

## Self-Check: PASSED

- FOUND: `packages/node/src/app-endpoint-webrtc.e2e.test.ts`
- FOUND: `packages/browser/src/app-endpoint.browser.test.ts`
- FOUND: `52fc2bcc` and `7df38374` are ancestors of HEAD (`git rev-list --count 0eb9a57d..HEAD` = 2 before this summary)
- `git status --short` before this summary: only `?? .serena/`, which is not this plan's
- STATE.md, ROADMAP.md, REQUIREMENTS.md and config.json: untouched
