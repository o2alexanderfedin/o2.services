---
phase: 47-who-may-grant-network-reach-its-scope-and-the-integrity-lane
plan: 19
subsystem: host-runtime fetch (APP-02) through the one fetch service (CAP-04)
status: complete
tags: [app-02, cap-04, cap-02, open-reach-session, host-runtime, success-criterion-4, b12]
requires:
  - phase: 47-14
    provides: "host-runtime.ts / host-runtime-protocol.ts, incl. the fetch-not-wired arm removed here"
  - phase: 47-16
    provides: "the reach-fetch.node.test.ts rig and node-shape pattern"
  - phase: 47-17
    provides: "reach-grant.ts (extended here), NETWORK_REACH_FEATURE, B12's one not-granted text"
  - phase: 47-24
    provides: "the reference-Worker harness in host-runtime.browser.test.ts; #stopping on both factories"
provides:
  - "reachSessionForRecord in @o2/core (types ReachOffer, ReachSessionRefusal, ReachSessionResult)"
  - "FabricNode.openReachSession(record) and BrowserNode.openReachSession(record)"
  - "HostRuntimeNode.reach; the host-runtime fetch op served through it"
  - "HostRuntimeRefusal 'refused-by-node' replaces 'fetch-not-wired'"
  - "OPEN_FINDINGS core/reachSessionForRecord; UNREACHABLE_CEILING 125 -> 126"
  - "ledger AS1-AS8 (node), AS5b, AS4b, AS1b (browser)"
affects:
  - "47-23 (gate: APP-02 fetch done; MEASURED_NODE_SPANS row for reach-fetch.node.test.ts, already stale per 47-16, is staler)"
  - "47-25 (barrel audit: list below)"
  - "o2alexanderfedin/photo-compression#19 (first consumer of openReachSession)"
actuals:
  size_chars_over_4: 21177  # measured: `git diff 1a72a88e..70aaf6ae | wc -c` = 84707; key renamed because the vocabulary guard refuses the template's word
  tasks: 3
  commits: 7  # 3 task commits, 1 ledger commit, 1 review-gap commit, 2 SUMMARY commits
plan_head_before: 1a72a88e
plan_head_after: 7c8f410e
key-files:
  created: []
  modified:
    - packages/core/src/executor/reach-grant.ts
    - packages/core/src/index.ts
    - packages/node/src/fabric-node.ts
    - packages/browser/src/browser-node.ts
    - packages/net/src/host-runtime.ts
    - packages/net/src/host-runtime-protocol.ts
    - packages/node/src/reach-fetch.node.test.ts
    - packages/browser/src/host-runtime.browser.test.ts
    - packages/node/src/reachability-guard.node.test.ts
    - packages/net/src/host-runtime-protocol.test.ts   # outside files_modified: pinned fetch-not-wired
    - packages/node/src/host-runtime.node.test.ts      # outside files_modified: pinned fetch-not-wired
    - packages/node/src/mutation-ledger.ts             # outside files_modified: AS entries
key-decisions:
  - "One SignedNameResolver per node, hoisted out of the provenance closure and shared by provenance and openReachSession (built over [] on an unsigned node, where the offer is never made). accept() keeps per-name version memory, so an app record below a version a task already showed is a rollback; pinned by a case."
  - "One ReachOffer per node, hoisted; the grant adapter's signed branch and openReachSession both read it. Its not-offered why checks unsigned first, so the app path reads 'unsigned-artifacts' exactly as the task path does."
  - "The reachSessionForRecord call sits in the openReachSession method body, not in a factory closure, so the reachability guard measures what is true: no entry point reaches it."
  - "The fetch op's one field is `request`, the guest's own DAG-CBOR bytes, parsed in the codec by parseGuestFetchRequest under MAX_FETCH_REQUEST_BYTES (over the cap: body-too-large). Any other field, label included, is malformed. The reply is `response: GuestFetchResponse`."
  - "HostRuntimeRefusal 'refused-by-node' is described as exactly 'refused-by-node', so the host's `<description>: <detail>` reason equals the kernel's describeGuestFetchRefusal text byte for byte. No reach attached reads `refused-by-node: network reach not granted on <peerId>` (B12's one text)."
  - "A session outlives a task, so the record's expiry and the node's liveness are re-read at every request (refused with the one not-granted text, detail in the reach log). This was not in the plan; it was raised as a gap in review and closed."
  - "openReachSession's refusal names (reach-not-offered, provenance, declares-no-reach, not-granted, node-stopping) go to trusted page code only. The runtime never sees them: without a session it reads the one not-granted text."
requirements-completed: []  # APP-02's fetch capability works through CAP-04's one service (see below). Completion is the orchestrator's / 47-23's call; REQUIREMENTS.md is not in this plan's files.
coverage:
  - id: D1
    description: "One FabricNode, one FetchService, one manifest, two callers (guest task over RPC and runtime over a MessageChannel); a declared-but-ungranted host gives the runtime the guest's text"
    requirement: CAP-04
    verification:
      - kind: integration
        ref: "packages/node/src/reach-fetch.node.test.ts#CAP-04 - one fetch service serves a guest and a runtime"
        status: pass
    human_judgment: false
  - id: D2
    description: "Session refusals: no record, label on fetch, provenance, declares-no-reach, not-granted, rollback across paths, record expiry, after stop, reach-not-offered"
    requirement: APP-02
    verification:
      - kind: integration
        ref: "packages/node/src/reach-fetch.node.test.ts#CAP-04 - one fetch service serves a guest and a runtime"
        status: pass
      - kind: unit
        ref: "packages/net/src/host-runtime-protocol.test.ts#[47-19] takes fetch with one field, the guest DAG-CBOR request, decoded by the guest parser; a label or any other field is refused"
        status: pass
    human_judgment: false
  - id: D3
    description: "The reference Worker fetches through a real BrowserNode's session on chromium, firefox and webkit; refused without one; nothing after stop; the tab refuses a record by name (provenance, no declared reach, no covering chain, expired)"
    requirement: APP-02
    verification:
      - kind: integration
        ref: "packages/browser/src/host-runtime.browser.test.ts#APP-02 - the reference provider fetches through the node"
        status: pass
    human_judgment: false
completed: 2026-11-22
---

# 47-19 Summary: APP-02's fetch op through CAP-04's one fetch service

## What was built

- **`reachSessionForRecord`** (`reach-grant.ts`, on the `@o2/core` barrel). Trusted page code attaches an app's signed record. The steps run in this order:
  1. Does the node offer reach? If not: `reach-not-offered`.
  2. The node's own resolver must accept the record. If not: `provenance`.
  3. The record must declare reach. If not: `declares-no-reach`.
  4. `verifyReachGrant` runs with the record's own CID as the module CID. If no chain covers it: `not-granted`.

  The function takes no label input, so the label is public by construction. A successful call returns a `FetchSession`. On every request the session re-reads the record's expiry and the node's liveness, then calls the node's fetcher. Every refusal gives the requestor the requestor text and writes the operator text to the reach log. Record-derived strings pass through `printableAscii`.
- **`openReachSession(record)`** on `FabricNode` and `BrowserNode`. It reads the resolver and offer that the factory names once, and the one `writeReach`. It passes `live: () => !this.#stopping`.
- **`HostRuntimeNode.reach`** and the fetch op. With no session the reply is `refused-by-node` and the one not-granted text. With a session it calls `session.fetch`: a refused step becomes `refused-by-node`, and a response becomes `{ response }`.

## The reachability guard's first run, verbatim

The barrel line was in place and no row existed yet. Command: `npx vitest run --project node packages/node/src/reachability-guard.node.test.ts`, EXIT=1. The long standing sentence about the bound is cut at `[...]`.

```
     × refuses to let the finding list grow silently past its stated size 11ms
     × names every unreachable export in one of the two registers 8ms
     × the reported set and the two registers are the same set 7ms
AssertionError: the guard found 126 unreachable callable barrel exports against a bound of 125. A HIGHER number means a new exported-but-uncalled symbol arrived — run the guard and read the list. [...]: expected 126 to be less than or equal to 125
AssertionError: these callable barrel exports have no call path from any of the five entry points and are in neither register. Wire them, or add a row to OPEN_FINDINGS with a reason a reader can check — a count no longer covers for them: expected [ 'core/reachSessionForRecord' ] to deeply equal []
+ [
+   "core/reachSessionForRecord",
+ ]
AssertionError: expected [ 'aot/describeWasiFailure', …(125) ] to deeply equal [ 'aot/describeWasiFailure', …(124) ]
+   "core/reachSessionForRecord",
      Tests  3 failed | 32 passed (35)
```

The run named one symbol, which got one row: `key: 'core/reachSessionForRecord'`, `declaredIn: packages/core/src/executor/reach-grant.ts`, `callers: 'unreachable-only'`. The run printed neither `declaredIn` nor `callers`. Both were written from the source, and the guard re-measures both. `UNREACHABLE_CEILING` was raised 125 -> 126, with a dated note naming 47-19. The run did not name any 47-14 host-runtime row, and none moved. Second run, in the Task 1 verify set: EXIT=0. The guard stayed green at every later commit, because the pre-commit hook passed each time. Task 3 added a second unreached caller (`BrowserNode.openReachSession`), and the row's `callers` value did not move.

## Barrel exports for 47-25

| Export | Callable | Disposition |
|--------|----------|-------------|
| `reachSessionForRecord` | yes | No in-tree caller is reached from an entry point: it is library surface for an embedder. Its only callers are the two `openReachSession` methods; page code calls them and no in-tree entry point does. First consumer: o2alexanderfedin/photo-compression#19. Registered in Task 1's commit (`77a596e2`) as `OPEN_FINDINGS` key `core/reachSessionForRecord`. |
| `ReachOffer`, `ReachSessionRefusal`, `ReachSessionResult` | no | type-only |

Task 3 added no barrel line.

## Mutation readings

Each plant was taken by hand first. Each was restored by the surgical inverse of its edit, and `cmp` against a snapshot taken just before the plant exited 0. All eleven were then run through the ledger script on a clean tree after `7c8f410e`: `npm run test:mutations -- --only=AS1,AS2,AS3,AS4,AS5,AS6,AS7,AS8,AS5b,AS4b,AS1b`, **EXIT=0** read directly, every entry `PASS caught` with its recorded signature, and `git status --porcelain is empty` afterwards. (An earlier run with the ledger edit still uncommitted tripped only the script's clean-tree check.)

| Id | Plant | Reading |
|----|-------|---------|
| AS1 | `accept` result ignored | 2 failed, provenance and rollback: `expected { ok: true, session } to deeply equal { ok: false, ... }` |
| AS2 | `wantsNetworkReach` check off | 1 failed, declares-no-reach |
| AS3 | record-expiry re-check off | 1 failed, `a request reached the hermetic server: expected 5 to be 4` |
| AS4 | session `live()` check off | 1 failed, stop case, `expected { kind, response } to deeply equal { kind: 'refused', ... }` |
| AS5 | app offer's fetcher a second FetchService over a second EgressGuard | 2 failed, `expected FetchService{} to be FetchService{}` (spy contexts) and the ungranted-host log count `expected 1 to be 2` |
| AS6 | `label` admitted to `FIELDS.fetch` | node spec 1 failed; codec spec (node lane) 1 failed |
| AS7 | no-session arm answers ok | 1 failed, `expected { v: 1, id: 1, ok: true } ...` |
| AS8 | `'refused-by-node'` described with its own sentence | 3 failed, `expected 'the node refused this fetch: network ...' to be 'refused-by-node: network reach not gr...'` |
| AS5b | tab's app offer dropped | browser 3 failed of 12, one per engine |
| AS4b | tab ignores stop | browser 3 failed of 15, one per engine |
| AS1b | tab's `accept` wiring always succeeds | browser 3 failed of 18, the tab refusal case on each engine, `expected { ok: true, session } to deeply equal { ok: false, ... }` |

**Not isolated:**
- AS1 reddens two cases, not one, because the rollback case also depends on acceptance.
- AS5's second red line is a consequence of the first.
- AS6 has no browser-lane reading. The codec spec also runs in the browser lane, where it is green (69 passed, 3 skipped), but the label plant was not run there.

## Readings

| Run | EXIT | Result |
|-----|------|--------|
| Task 1 verify (reach-fetch, mutation-guard, reachability-guard, host-runtime-protocol, host-runtime.node) | 0 | 5 files, 372 passed; the CAP-04 describe title printed |
| Census set (trust-anchors, serve-agent-hooks, stored-value-guard, reachability, vocabulary, fabric-node.node) | 0 | 6 files, 153 passed |
| Task 2 verify (reach-fetch, host-runtime-protocol, host-runtime.node, reachability-guard) | 0 | 4 files, 129 passed |
| `--project browser host-runtime.browser.test.ts`, final | 0 | 18 passed: chromium, firefox and webkit, 6 each, both APP-02 describe titles |
| `--project browser network-reach-composition.browser.test.ts reach-advertisement.browser.test.ts` (the tab's task path through the changed ternary) | 0 | 6 files (2 specs x 3 engines), 72 passed |
| `--project browser host-runtime-protocol.test.ts` | 0 | 69 passed, 3 skipped |
| Task 3 node guards (mutation-guard, vocabulary, reachability-guard, trust-anchors, serve-agent-hooks, browser-node-contract, stored-value-guard, reachability) | 0 | 8 files, 427 passed |
| `npm run typecheck` after every code commit | 0 | `tsc --noEmit` |
| Full node lane after `70aaf6ae` | 0 | 251 files passed, 4 skipped; 4275 passed, 38 skipped; real 71.12 |
| **Full node lane, final, after `7c8f410e`** | **0** | 251 files passed, 4 skipped; 4276 tests passed, 38 skipped; real 71.68, user 700.79, sys 170.19; `(user+sys)/real` 12.1; load average 35 (1 min) at the end, which is other work on a 32-core host |

Every commit went through `.githooks/pre-commit` (`cheap guards passed`) with explicit paths, and `git show --stat` listed only the intended files.

## Changes outside the plan

- **`packages/net/src/host-runtime-protocol.test.ts` and `packages/node/src/host-runtime.node.test.ts`:** both pinned `fetch-not-wired`. They now pin `malformed` (fetch with no request), `refused-by-node`, and the one not-granted text. The codec spec gained the fetch-op cases (label, other fields, not DAG-CBOR, missing key, the cap boundary).
- **`packages/node/src/mutation-ledger.ts`:** AS1-AS8, AS5b and AS4b, so the hand plants stay durable. 47-22 does not cover them.
- **Task 2's protocol change landed in Task 1's commit**, because the runtime fetch in Task 1 cannot work while the codec refuses `fetch`.
- **Two added scope items:** record expiry and stop are re-checked per request. Review raised both as gaps; each has a case and a plant on both tiers (stop) or the node tier (expiry).
- **Review-gap commit `7c8f410e`:** the tab refusal case and AS1b; the `@o2/core` barrel note and the `reach-grant.ts` header now name the second grant path (`reachSessionForRecord`).

## Not met, not isolated, and stated

- **The browser tier proves the policy path only.** It uses an injected port, so it proves neither a TLS handshake nor CORS. The node tier proves the path over a real TLS socket to the hermetic server.
- **Record expiry *mid-session* has no browser case.** The tab refuses an already-expired record at open (case and AS1b). The per-request re-check is one line of `@o2/core`, shared by both tiers; the tab adds no wiring to it beyond `now: () => Date.now()`. AS3 reads it in the node lane. This is a statement, not a 47-GAPS row: nothing tab-specific is untested.
- **`MEASURED_NODE_SPANS` row for `reach-fetch.node.test.ts`** (`vitest.config.ts`) was already stale per 47-16. This plan adds 11 cases, including one that waits about 1.5 s for a record to expire. The slow-specs guard passed. Re-measuring the row is 47-23's.
- **No e2e run.** This plan changed no e2e spec. But `browser-node.ts`'s provenance ternary changed (the resolver and the offer were hoisted), and the e2e reach cases (`two-tabs.e2e`, `demo-byo.e2e` B9a, `host-runtime.e2e` B13) run that ternary in a bundled tab; they were **not re-run** after the change. The same ternary was read in the browser lane by `network-reach-composition` and `reach-advertisement` (72 passed).
- **APP-02:** the fetch capability now works through CAP-04's one service with the owner's session rules. This was the last piece 47-14 and 47-24 named as missing. REQUIREMENTS.md was not edited (it is not in files_modified).

## Commits

| SHA | What |
|-----|------|
| `77a596e2` | Task 1: `reachSessionForRecord`, barrel lines, `FabricNode.openReachSession` (resolver and offer hoisted), the fetch op and `HostRuntimeNode.reach`, `fetch-not-wired` replaced, the CAP-04 describe (two cases), the register row and ceiling raise, and the two re-cut pins |
| `417a3d40` | Task 2: the refusal, label, rollback, expiry, stop and not-offered cases |
| `d47f2d42` | Task 3: `BrowserNode.openReachSession`; the browser APP-02 fetch describe (three cases per engine) |
| `70aaf6ae` | Ledger AS1-AS8, AS5b, AS4b |
| `e2051b83` | first SUMMARY |
| `7c8f410e` | review gaps: the tab refusal case, ledger AS1b, two docblocks |
