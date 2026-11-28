---
phase: 47-who-may-grant-network-reach-its-scope-and-the-integrity-lane
plan: 13
subsystem: grant-adapter
status: complete
tags: [cap-02, cap-04, grant, provenance, reach-log, a15, success-criterion-1]
requires:
  - phase: 47-02
    provides: "wantedHosts, the declared patterns the grant intersects"
  - phase: 47-07
    provides: "the 'reach' ability and the signed hosts and subject on Delegation"
  - phase: 47-10
    provides: "WorkerExecutorOptions.fetchSessions"
  - phase: 47-11
    provides: "WasiExecutorOptions.fetchSessions"
  - phase: 47-12
    provides: "FetchService, its construction rule, reachGrants.resolve, the pinned port"
provides:
  - "packages/core/src/executor/reach-grant.ts: verifyReachGrant, grantNetworkReach, refuseDeclaredReach, ReachScope, ReachFetcher, ReachLogEntry, ReachOffer"
  - "NetworkReachRefusal arms not-public, reach-not-offered, not-granted; ReachNotOfferedWhy; describeNetworkReachRefusalForOperator; printableAscii"
  - "both factories: the provenance ternary composes the grant inside guardModuleProvenance; one FetchSessions shared with the compute WorkerExecutor and the WasiExecutor; reachLog is one ring"
  - "FetchService.note(line), so adapter lines and service lines share one ring"
  - "browserWorkerExecutor forwards fetchSessions"
affects:
  - "47-16 (refusal matrix at real nodes; reuses this plan's reachingNode shape)"
  - "47-17, 47-19 (later edits of reach-grant.ts and both factories)"
  - "47-18 (the --reach-grants file; 47-GAPS B7 needs a ruling that touches its demo rule)"
  - "47-25 (barrel audit: list below)"
actuals:
  size_chars_over_4: 26004  # 104014 chars of `git diff 32a16196..876337da` / 4; key renamed because the vocabulary guard refuses the template's word
  tasks: 3
  commits: 8  # 6 plan commits (5 before the first SUMMARY, 1 after) plus two SUMMARY commits
tech-stack:
  added: []
  patterns:
    - "a grant adapter composed inside the provenance guard, so it reads only a verified record"
    - "a session on a fresh task object, opened per dispatch and closed in a finally"
    - "the node identity written into blockstoreDir before start, so a chain can name the node key at start time"
key-files:
  created:
    - packages/core/src/executor/reach-grant.ts
  modified:
    - packages/core/src/executor/network-reach-guard.ts
    - packages/core/src/index.ts
    - packages/net/src/fetch-service.ts
    - packages/node/src/fabric-node.ts
    - packages/node/src/reach-address.ts
    - packages/browser/src/browser-node.ts
    - packages/browser/src/worker-executor.ts
    - packages/node/src/reach-fetch.node.test.ts
    - packages/node/src/fabric-node.node.test.ts
    - packages/node/src/reachability.node.test.ts
    - packages/core/src/capability.test.ts
    - packages/core/src/executor/network-reach-guard.test.ts
    - packages/browser/src/network-reach-composition.browser.test.ts
    - .planning/phases/47-who-may-grant-network-reach-its-scope-and-the-integrity-lane/47-GAPS.md
key-decisions:
  - "The identifier `provenance` and the composition line are unchanged in both factories; only the ternary's two branches changed"
  - "reach-not-offered reasons are 'no-reach-grants', 'unsigned-artifacts' and 'holds-no-certificate', not the plan's 'runs-unsigned-artifacts' (trust-anchors.node.test.ts keeps that literal out of core) or 'signs-nothing' (serve-agent-hooks counts that serveAgent sentinel once per factory)"
  - "The not-granted requestor reason is exactly the fetch service's text, `network reach not granted on <node>`, with no prefix, so a requestor sees one text for every grant-side refusal"
  - "The first configured chain that covers the module grants, with its own reference and expiry; never a union across chains"
  - "reachLog is one ring: the adapter writes into FetchService.note when the node has a service, and into a node ring of the same bound when it has none"
  - "grantNetworkReach takes `offer: ReachOffer` (offered with operatorKey, chains, fetcher; or not offered with why) instead of separate offered/grants/fetcher options"
requirements-completed: []  # CAP-02 and CAP-04 are not completed here; later plans (47-16..19, 47-23) finish them
coverage:
  - id: D1
    description: "Success criterion 1 at a real FabricNode over real RPC: declared, granted, fetched over TLS, in the manifest (native and WASI arms)"
    requirement: CAP-02
    verification:
      - kind: integration
        ref: "packages/node/src/reach-fetch.node.test.ts#CAP-02 - success criterion 1 at a real FabricNode"
        status: pass
    human_judgment: false
  - id: D2
    description: "verifyReachGrant refusals, intersection, publisher rule, expiry per request, encoding"
    requirement: CAP-02
    verification:
      - kind: unit
        ref: "packages/core/src/capability.test.ts#CAP-02 - verifyReachGrant decides a grant from the operator chain and the verified record"
        status: pass
    human_judgment: false
  - id: D3
    description: "The grant adapter under every refusal, sessions, audience split"
    requirement: CAP-02
    verification:
      - kind: unit
        ref: "packages/core/src/executor/network-reach-guard.test.ts#CAP-02 - the grant adapter"
        status: pass
    human_judgment: false
  - id: D4
    description: "A tab grants reach exactly as a server does (chromium, firefox, webkit)"
    requirement: CAP-02
    verification:
      - kind: integration
        ref: "packages/browser/src/network-reach-composition.browser.test.ts#CAP-02 - a tab grants reach exactly as a server does"
        status: pass
    human_judgment: false
duration: "start not measured; first commit 15:45:18, last code commit 16:03:04, last test commit 16:10:28 local, 2026-11-22 (git log)"
completed: 2026-11-22
plan_head_before: 32a16196
plan_head_after: 23a47015
---

# Phase 47 Plan 13: The grant inside provenance on both tiers, and success criterion 1 at a real FabricNode

A node now grants network reach. The decision runs only inside `guardModuleProvenance`, on the
signed branch of each factory's `provenance` ternary. It reads only a record the resolver has
accepted and whose CID matches the task. A node that runs unsigned artifacts composes
`refuseDeclaredReach` instead, which refuses every declaring task by name. At a real
`FabricNode` over real RPC, a public task whose verified module declares `reach.o2.test` and
which an operator chain covers fetches over a real TLS socket. The request is in that node's
egress manifest. The WASI arm does the same through the same session store.

## Commits

| SHA | Task | What |
|-----|------|------|
| `d2feadde` | 1 | `reach-grant.ts`; the refusal arms and the two describe functions; barrel lines; the factory wiring (`FetchSessions` shared, `writeReach`, `FetchService.note`); `reach-address.ts` frames a body by `content-length`; the CAP-02 real-node block; the Phase 46 public-control case re-cut |
| `ccd033d1` | 2 | verifier cases (`capability.test.ts`), adapter cases (`network-reach-guard.test.ts`), T-47-30 at a real node |
| `99731fbf` | 3 | `browser-node.ts` composes the same ternary; `browserWorkerExecutor` forwards `fetchSessions`; the browser CAP-02 block; the Phase 46 browser public-control case re-cut |
| `72a7f1d6` | gap | 47-GAPS B7 (the two e2e cases, below) |
| `876337da` | census | `'signs-nothing'` renamed to `'holds-no-certificate'`; the collision bound 20 to 21 with a dated note |
| `23a47015` | review | T-47-30 on the tab: a forged record is refused by provenance, no grant is made (plant B4) |

Every commit went through the hook (`cheap guards passed`). `git show --stat` for each listed
only files I wrote. Five of them are outside the plan's `files_modified`: `fetch-service.ts`,
`reach-address.ts`, `worker-executor.ts`, `fabric-node.node.test.ts` and
`reachability.node.test.ts`, plus `47-GAPS.md`. Each one is a listed deviation below.

## Readings

- **Final node lane** (after `876337da`, the last code commit): `npx vitest run --project node`,
  `Test Files 248 passed | 4 skipped (252)`, `Tests 4164 passed | 38 skipped (4202)`,
  **EXIT=0**, `real 68.81`, `user 669.67`, `sys 156.63`. Load averages 21 before and 45 after
  (32 cores, other projects).
- **The first full lane** (after `72a7f1d6`): EXIT=1, 5 failed. Three were mine and are fixed
  in `876337da`: `serve-agent-hooks` twice (`expected 2 to be 1` on `'signs-nothing'`) and
  `reachability` (`expected 21 to be less than or equal to 20`). Two were
  `bench-attestation` (`real/2 reported no strength ... no run of this rung completed`), at load
  25 to 33. Run alone at load 24 it was green, 6 of 6. I did not change it.
- **Typecheck:** `npm run typecheck` EXIT=0 after every code commit, the last after `876337da`.
- **Browser:** `npx vitest run --project browser packages/browser/src/network-reach-composition.browser.test.ts`,
  EXIT=0, 27 of 27, chromium, firefox and webkit with 9 each, re-run after `876337da`. Also
  `--project browser packages/aot packages/browser/src/worker-executor.browser.test.ts` with the
  composition file, after `99731fbf`: EXIT=0, 24 files, 735 passed, 9 skipped.
- **e2e, read alone because no later plan lists these files:**
  - `two-tabs.e2e.test.ts` (whole file) was EXIT=0, 7 of 7, at `d2feadde`. At `99731fbf` it was
    EXIT=1, 1 failed: `[A20] complete=false statuses=insufficient x4 failures=8`.
  - `demo-byo.e2e.test.ts` (whole file) at `99731fbf`: EXIT=1, 1 failed of 19. The failing case
    is "runs it as a declaring module, every shard network-attested and none a failure". Every
    failure reads `... declares network reach, and this node does not offer it (no-reach-grants:
    it was configured with no reach grants): capability mismatch`.
  - Both are 47-GAPS B7, below.
- **Browser lane, whole `packages/browser`** (after `23a47015`): the first run was EXIT=1, with 2
  failed: "runs a sovereign task whose module declares nothing" on chromium and webkit, after 18.4 s and
  16.4 s (`expected false to be true`). That case uses a non-declaring module, which passes
  through both adapters unchanged. Its file run alone was green, 30 of 30, and the lane re-run
  at load 27 was **EXIT=0, 105 files, 1236 passed**. I did not change the case. It is a timing
  reading under load, recorded here with both results.
- **Mutation script** (clean tree, after `23a47015`): `npm run test:mutations -- --only=` every
  entry in `fabric-node.ts`, `browser-node.ts`, `network-reach-guard.ts`, `reach-address.ts` and
  `fetch-service.ts` (26 entries). 23 of 26 were caught with the recorded signature, including
  M28, NR2, FR1, FR2, RA1-RA5 and FS1-FS4. EXIT=1, `real 293.95`, and `git status --porcelain` was
  empty afterwards. M27, M52 and M68 read `wrong-signature` because each log says `No test files
  found`: their specs moved to the `agents` lane in 47.1, and the ledger still runs them in
  `node`. Planted by hand in `--project agents`, all three go red. This is 47-GAPS B8, which
  47-13 did not cause.

## Mutations watched red

Read on the tree at `d2feadde` to `99731fbf`, before `876337da` renamed `'signs-nothing'`
to `'holds-no-certificate'`. N3's quoted text is the old value. B4 was read at `23a47015`.
Each plant was planted alone and restored by its surgical inverse, then checked with `cmp`
against a snapshot taken just before it (`cmp` 0 every time).

| Plant | File | Spec | Observed |
|-------|------|------|----------|
| G1 last link's hosts, no intersection | reach-grant.ts | capability | Pitfall 2: `expected [ 'a.example.com', 'b.example.com' ] to deeply equal [ 'a.example.com' ]` |
| G2 absent label treated as public | reach-grant.ts | network-reach-guard | `expected 1 to be +0` (inner ran) |
| G3 session not closed | reach-grant.ts | network-reach-guard | 3 failed: `expected { fetch: [Function fetch] } to be undefined` |
| G4 publisher = record.signer | reach-grant.ts | capability | the delegated-publisher case: `expected false to be true` |
| G5 isGranted ignores the clock | reach-grant.ts | capability | the expiry probe: `expected true to be false` |
| G6 link 0 subject not required | reach-grant.ts | capability | `Error: expected a refusal, and the grant was made` |
| G7 hosts not required | reach-grant.ts | capability | `a link without hosts: expected 'chain 0: grants [] and the module dec...' to contain 'chain 0: link 0 carries no hosts'` |
| G8 requestor text carries the reasons | reach-grant.ts | network-reach-guard | `expected 'network reach not granted on w0: no r...' to be 'network reach not granted on w0'` |
| G9 the dispatcher's own task object | reach-grant.ts | network-reach-guard | 2 failed: `expected { ...(6) } not to be { ...(6) }` |
| N1 compute WorkerExecutor without fetchSessions | fabric-node.ts | reach-fetch | SC1 and A15 red: `Import #4 "o2" "fetch": function import requires a callable` |
| N2 WasiExecutor without fetchSessions | fabric-node.ts | reach-fetch | WASI case: `Import #5 "o2" "fetch": function import requires a callable` |
| N3 grant never offered | fabric-node.ts | reach-fetch | 5 failed: `... does not offer it (s...` |
| N4 unsigned branch is the identity | fabric-node.ts | fabric-node | the re-cut case: `expected true to be false` |
| N5 adapter lines dropped | fabric-node.ts | reach-fetch | 5 failed: `expected +0 to be 1` |
| N6 node ring not bounded | fabric-node.ts | reach-fetch | `expected 70 to be 64` |
| N7 no content-length on a body | reach-address.ts | reach-fetch | WASI case: `expected +0 to be 17` (also the reading that found the defect) |
| N8 provenance removed around the grant | fabric-node.ts | reach-fetch | T-47-30: `expected true to be false` |
| B1 tab worker without fetchSessions | browser-node.ts | browser, 3 engines | 3 failed; V8 `function import requires a callable`, Firefox `import object field 'fetch' is not a Function`, WebKit `import function o2:fetch must be callable` |
| B2 tab unsigned branch is the identity | browser-node.ts | browser, 3 engines | 3 failed: `expected true to be false` |
| B3 tab grant never offered | browser-node.ts | browser, 3 engines | 6 failed |
| B4 provenance removed around the tab's grant | browser-node.ts | browser, 3 engines | T-47-30 on the tab, 3 failed: `expected true to be false` |

**Not isolated, then re-run.** My first G3 and G7 plants replaced a line with nothing, so the
script's inverse could not find them. G3 stayed planted while G4, G5 and G6 ran, and G7 was
planted on top of G3. I restored both by reinserting the removed line, and `cmp` read 0
against each snapshot. Then I re-ran G3 to G7 one at a time with a marker comment as the
plant. The table shows only those isolated readings.

## Barrel exports for 47-25

| Export | Callable | Reached by |
|--------|----------|------------|
| `grantNetworkReach` | yes | `packages/node/src/fabric-node.ts`, inside the signed branch of the `provenance` ternary in `FabricNode`'s factory body, beside `guardModuleProvenance`; also `browser-node.ts`. Guard green at `d2feadde` with no register edit |
| `refuseDeclaredReach` | yes | the unsigned branch of the same ternary in `fabric-node.ts` (and `browser-node.ts`) |
| `FetchSessions` | yes (class) | `new FetchSessions()` in `fabric-node.ts`'s factory body, beside the `WorkerExecutor` and `WasiExecutor` it is passed to; also `browser-node.ts` |
| `ReachScope`, `ReachFetcher`, `ReachLogEntry` | no (types) | type-only line |
| `verifyReachGrant`, `describeNetworkReachRefusalForOperator`, `printableAscii`, `ReachOffer`, `ReachNotOfferedWhy` | not on the barrel | module exports. Their only production calls are inside an adapter's `execute` member |

`UNREACHABLE_CEILING` did not move (122).

## Hand-offs closed

- **47-11: `FetchSessions` on the barrel, and both factories build `WasiExecutor` with it.**
  Done, on both tiers. The real-node WASI case and plant N2 prove the WASI arm gets fetch.
- **47-12: "every outbound request of both callers goes through the service".** The WASM caller
  is proved at a real node on both arms: the manifest entry, the service's `fetch answered`
  line, and N1/N2. The APP-02 caller does not exist yet (47-14/47-19), so that half is theirs.
- **47-12: the node-level `reachLog` cap.** Proved on both rings: 70 refused dispatches leave
  64 lines on a node with a service and on one without (N6 for the node ring; the service ring
  is `FetchService`'s own bound, unit-tested by 47-12).
- **47-12 / A15 through a real node.** A granted name whose resolver answers `127.0.0.1`, with
  no listing, is refused at a real node. The requestor reads `network reach not granted on
  <node>`, the server count is unchanged, no target is dialled, the manifest has no `https://`
  entry, and the log has `fetch refused (address-not-allowed) host=reach.o2.test ...
  address=127.0.0.1`. It is hermetic: `reachGrants.resolve` answers, and the port refuses any
  target but 127.0.0.1.
- **#63 is left open**, as instructed (47-18).

## Must-haves

| Truth | Status |
|-------|--------|
| SC1: a declaring public task, granted, reaches the HTTPS host and is in the manifest | Met at a real FabricNode over RPC (native and WASI), and at a real BrowserNode on 3 engines with an injected port |
| The grant runs only inside guardModuleProvenance; an unsigned node refuses and reaches no grant code | Met on both tiers (N4, N8 and T-47-30 at a real FabricNode; B2, B4 and T-47-30 at a real BrowserNode on 3 engines) |
| A grant applies only to `label === 'public'` | Met (G2) |
| verifyChain with operator as ownerKey and ownerId, node audience, 'reach'; hosts on every link; intersection; subject rule | Met (14 refusal shapes, Pitfall 2, G1, G4, G6, G7) |
| Effective set = declared matched with granted; an empty set is refused before it runs | Met, including a declaring record with no hosts |
| The not-granted refusal says only "not granted"; the log holds the reason | Met (G8, the audience-split case, the real-node not-granted case) |
| A non-declaring module is unaffected on every node shape | Met at the adapter for every offer and label, and by the full node lane. The full node-shape matrix at real nodes is 47-16's |
| Probes empty, encoding, concurrency | Met (capability.test probes, the two-dispatch session case, G3, G5, G9) |
| Both describe functions exhaustive, no default, ASCII-only | Met for every CAP-02 arm and for every operator line. **The Phase 46 `declared-against-sovereign` requestor text keeps its em dash.** The plan both says "keep its text unchanged" and "every string is ASCII-only", and I kept it unchanged |

## Deviations from Plan

1. **[Rule 3] `packages/net/src/fetch-service.ts`: `note(line)`.** 47-12 replaced the plan's
   `log` callback with the service's own bounded ring. Without `note`, the adapter's lines could
   not share that ring and order.
2. **[Rule 1] `packages/node/src/reach-address.ts`: a body is framed by `content-length`.**
   `node:http` frames a GET body neither by length nor by chunks. The WASI fixture's GET with a
   17-byte body reached the server unframed and was answered 400. Found by this plan's WASI
   case (N7 is the reading). A tab's `fetch` refuses a GET with a body outright, so on that
   tier such a request ends as a network failure. No browser case sends one.
3. **[Rule 3] `packages/browser/src/worker-executor.ts`: forwards `fetchSessions`.** Without
   it the tab's worker could not see a session. The ledger's `browserWorkerExecutor({` find
   still matches once.
4. **[Rule 1, census] `fabric-node.node.test.ts` and the browser composition spec: the Phase 46
   "runs the identical declaring module as a public task" cases are re-cut** to assert the
   named `reach-not-offered` refusal, with a dated note. Observed red at the wiring: `expected
   false to be true`. Phase 47's locked ruling makes that refusal correct.
5. **[census] `reachability.node.test.ts`: the collision bound goes from 20 to 21**, with a
   dated note and the entry pinned by name. `serve-agent-hooks` was fixed by renaming my value,
   not by editing the census.
6. **Names:** `ReachNotOfferedWhy` is `'no-reach-grants' | 'unsigned-artifacts' |
   'holds-no-certificate'`. `grantNetworkReach` takes `offer: ReachOffer`, and
   `refuseDeclaredReach` takes `now`. `verifyReachGrant` takes `nodeId` and a clock thunk.
7. **Task 2's `network-reach-guard.ts` arms landed in Task 1's commit**, because the adapter's
   reasons come from them. Task 2's commit is the tests.

## Not met here, and not isolated

- **47-GAPS B8 (open, owned by 47-20..22): three ledger plants run in the wrong lane.** M27,
  M52 and M68 are not verified by `npm run test:mutations`, though each goes red by hand in
  `agents`.
- **47-GAPS B7 (open, needs a ruling): two e2e cases are red.** A20 in `two-tabs.e2e.test.ts`
  and A21 in `demo-byo.e2e.test.ts` dispatch a declaring public module to tabs that hold no
  reach grants, and expect it to run. The grant decision now refuses that by name. The fix is
  either a granting node in each harness, or a re-cut of both cases. Neither file is in any
  plan of this phase, and I did not weaken their assertions.
- CAP-02 and CAP-04 are not completed by this plan, so `requirements-completed` is empty.
- The refusal matrix at real nodes (expired, host not declared, not HTTPS, no label,
  unenrolled) is 47-16's. Only not-granted (no chain), A15 and the forged record are proved at
  a real node here.
- `MEASURED_NODE_SPANS`' row for `reach-fetch.node.test.ts` (8 120 ms) was not re-measured.
  The new block starts nine more nodes. It stays above `SLOW_CUTOFF_MS`, so its class does not
  change. The row is in `vitest.config.ts`, which is 47-23's.
- Seeds 61 to 66 and 71 to 73 in the two core unit files are also used in unrelated `@o2/net`
  unit files. No chain crosses between files, so no test depends on it.
