---
phase: 47-who-may-grant-network-reach-its-scope-and-the-integrity-lane
plan: 17
subsystem: capability-records
status: complete
tags: [cap-04, network-reach-feature, discovery, b12, refusal-text]
requires:
  - phase: 47-12
    provides: "the FetchService construction rule and offersNetworkReach on both tiers"
  - phase: 47-13
    provides: "reach-grant.ts, the reach-not-offered refusal, the grant adapter's not-granted arm"
  - phase: 47-16
    provides: "the success-criterion-2 matrices on both tiers, and 47-GAPS B12"
provides:
  - "NETWORK_REACH_FEATURE = 'network-reach' in @o2/core"
  - "both tiers publish ['network-reach'] in CapabilityRecord.features exactly when a fetch service exists, [] otherwise"
  - "47-GAPS B12 closed: one requestor text for every not-granted refusal on both tiers"
affects:
  - "47-18 (requestors ask for NETWORK_REACH_FEATURE through requiredFeatures)"
  - "47-23 (gate: 47-GAPS B13 is open; MEASURED_NODE_SPANS for reach-fetch.node.test.ts was already stale per 47-16)"
actuals:
  size_chars_over_4: 19415  # measured: `git diff 7c16e2aa..617e0018 | wc -c` = 77659, before the ledger and SUMMARY-fix commits; key renamed because the vocabulary guard refuses the template's word
  tasks: 3  # Task 1, Task 2, and the orchestrator's B12 scope
  commits: 8  # 5 code, test and ledger commits, 1 GAPS commit, 2 SUMMARY commits
tech-stack:
  added: []
  patterns:
    - "a published record is read where a peer reads it: over RPC (serving index) and from the keyspace (publisher), one plant per call site"
    - "a text-equality ruling is pinned by comparing two refusals on the same node, not two template strings"
key-files:
  created:
    - packages/browser/src/reach-advertisement.browser.test.ts
  modified:
    - packages/core/src/executor/reach-grant.ts
    - packages/core/src/index.ts
    - packages/node/src/fabric-node.ts
    - packages/browser/src/browser-node.ts
    - packages/node/src/fabric-node.node.test.ts
    - packages/core/src/executor/network-reach-guard.ts
    - packages/core/src/executor/network-reach-guard.test.ts
    - packages/net/src/fetch-service.ts
    - packages/node/src/reach-fetch.node.test.ts
    - packages/browser/src/network-reach-composition.browser.test.ts
    - packages/node/src/mutation-ledger.ts
    - .planning/phases/47-who-may-grant-network-reach-its-scope-and-the-integrity-lane/47-GAPS.md
key-decisions:
  - "The feature argument is `fetchService !== null`, the same value the grant adapter's offer and `offersNetworkReach` read, so advertisement and refusal cannot disagree"
  - "On the Node tier the fetch service is now built before `ownRecords`, unchanged, so the records can read it; the FR1 and FR2 ledger finds still match once"
  - "B12: the decision-level arm takes the fetch-level form (`refused-by-node: network reach not granted on <node>`), built through the kernel's own `describeGuestFetchRefusal` arm. The kernel was not changed: dropping its prefix would need a string match or a new fetch-step field across both tiers"
  - "The browser lane has no peer to ask a tab over RPC, so the browser spec reads the record the tab put into its keyspace through kad-dht's private `contentFetching.getLocal`, stated in the spec. No accessor was added to BrowserNode"
requirements-completed: []  # CAP-04 also needs 47-18 (requestors ask) and 47-23
coverage:
  - id: D1
    description: "A FabricNode publishes network-reach exactly when it offers it; discoverExecutors selects by it; refusal agrees on the same node"
    requirement: CAP-04
    verification:
      - kind: integration
        ref: "packages/node/src/fabric-node.node.test.ts#CAP-04 - a node advertises network reach exactly when it offers it"
        status: pass
    human_judgment: false
  - id: D2
    description: "A BrowserNode publishes by the same rule on chromium, firefox and webkit; refusal agrees on the same tab"
    requirement: CAP-04
    verification:
      - kind: integration
        ref: "packages/browser/src/reach-advertisement.browser.test.ts#CAP-04 - a tab advertises network reach exactly when it offers it"
        status: pass
    human_judgment: false
  - id: D3
    description: "47-GAPS B12: one byte-identical requestor text for every not-granted refusal on both tiers"
    requirement: CAP-02
    verification:
      - kind: integration
        ref: "packages/node/src/reach-fetch.node.test.ts#[47-GAPS B12] gives the requestor one text for a decision-level and a fetch-level not-granted on the same node; the log tells them apart"
        status: pass
      - kind: integration
        ref: "packages/browser/src/network-reach-composition.browser.test.ts#[47-GAPS B12] gives the requestor one text for a decision-level and a fetch-level not-granted on the same tab; the log tells them apart"
        status: pass
    human_judgment: false
---

# 47-17 Summary: `network-reach` is advertised exactly when a fetch service exists, and B12 is closed

## What was built

**The feature string.** `reach-grant.ts` exports `NETWORK_REACH_FEATURE = 'network-reach'`,
re-exported from `@o2/core`. Its docblock records the owner decisions of 2026-11-20: it follows
only from the fetch service's existence, no engine probe decides it, and it is additive.

**Node tier (`fabric-node.ts`).** `recordsFrom` and `ownRecords` take `offersNetworkReach`.
Both call sites, the serving index and the DHT publisher's thunk, pass `fetchService !== null`.
The fetch service block moved, unchanged, to before `ownRecords`, because it used to be built
after the records. `const anchors` moved with it. The "`features: []` is honest" docblock now
says what is published and why.

**Browser tier (`browser-node.ts`).** The same parameter at the same two call sites. Here the
fetch service was already built before the records.

**B12 (orchestrator scope).** The grant adapter's not-granted arm in `network-reach-guard.ts`
now builds its text through `describeGuestFetchRefusal({ kind: 'refused-by-node', ... })`. So
every not-granted outcome gives the requestor the same text on both tiers:
`refused-by-node: network reach not granted on <node>`. That covers no chain, an expired
chain, grants that cover nothing, a declared host the grant does not cover and (Node tier)
A15's private address. Which case it was is written only to the reach log. The
`fetch-service.ts` docblock says the same.

## Tests

| Spec | What it reads |
|------|---------------|
| `fabric-node.node.test.ts` "CAP-04 - a node advertises network reach exactly when it offers it" | Four shapes in one run: offers, no-grants, unsigned, unenrolled. Records are read over RPC from each node (the serving index) and from each node's own keyspace (the publisher). `discoverExecutors` with `requiredFeatures: ['network-reach']` returns only `offers`. no-grants and unsigned are excluded `missing-features`, unenrolled `no-records`. The control with no feature asked for returns all three enrolled nodes. A declaring public task is refused as `reach-not-offered` with each shape's own `why`, and on `offers` as not-granted. |
| `reach-advertisement.browser.test.ts` (new) | The same four shapes as tabs, on chromium, firefox and webkit. Each tab's record is read from its keyspace, verified, and refusal agreement is checked on the same tab. |
| `reach-fetch.node.test.ts`, `network-reach-composition.browser.test.ts` | Every not-granted row pins the one text with `toBe`, with its own reach-log line. The new `[47-GAPS B12]` case dispatches a decision-level refusal (the module declares only `nowhere.o2.test`) and a fetch-level one (`u.wild.o2.test` under the declared wildcard) to the same granting node. It asserts `decisionText` `toBe` `fetchText`, the whole outcomes `toEqual`, and two distinct log lines. |
| `network-reach-guard.test.ts` | Two pins re-cut to the prefixed text. |

## Mutation readings (each restored by the surgical inverse, `cmp` exit 0 after each)

| Plant | Lane | Reading |
|-------|------|---------|
| `fabric-node.ts` `recordsFrom`: `features: true ? ...` | node | EXIT=1, `expected [ 'network-reach' ] to strictly equal []` |
| `fabric-node.ts` `recordsFrom`: `features: false ? ...` | node | EXIT=1, `expected [] to strictly equal [ 'network-reach' ]` |
| `fabric-node.ts` publisher argument `false && fetchService !== null` | node | EXIT=1, `expected [ [], [], [] ] to strictly equal [ [ 'network-reach' ], [], [] ]` |
| `fabric-node.ts` `ownRecords` argument `false && ...` | node | EXIT=1, `expected [] to strictly equal [ 'network-reach' ]` |
| `browser-node.ts` `recordsFrom`: always on | browser x3 | EXIT=1, `Tests  6 failed | 6 passed (12)`, `expected [ 'network-reach' ] to strictly equal []` |
| `browser-node.ts` `recordsFrom`: always off | browser x3 | EXIT=1, `Tests  3 failed | 9 passed (12)` |
| `browser-node.ts` publisher argument `false && ...` | browser x3 | EXIT=1, `Tests  3 failed | 9 passed (12)` |
| `browser-node.ts` `ownRecords` argument `false && ...` | browser x3 | **EXIT=0, 12 passed: not isolated** (47-GAPS B13) |
| `network-reach-guard.ts` not-granted arm built bare (the old divergent text) | node | EXIT=1, `Tests  4 failed | 48 passed (52)`. The B12 case is red on `expect(decisionText).toBe(fetchText)`: `expected 'network reach not granted on 12D3KooW…' to be 'refused-by-node: network reach not gr…'`. The three decision-level rows are red on their pins. |
| same | browser x3 | EXIT=1, `Tests  12 failed | 48 passed (60)`: the B12 case and the same three rows on every engine |

The B12 plant is ledgered as **NG1** (`project: 'node'`, signature = the Node B12 case title).
`npm run test:mutations -- --only=NG1` gives `NG1 PASS caught 23.8s`, and the tree is clean
afterwards. The two Node call-site plants are ledgered as **AD1** (serving index) and **AD2**
(publisher), `project: 'node'`: `--only=AD1,AD2` gives `PASS caught` for both (11.0 s,
10.8 s), and the tree is clean afterwards. No plan in 47-20..22 names these plants, so they
were ledgered here. The ledger is outside `files_modified`, and the orchestrator's B12 scope
had already opened it. The always-on and always-off plants are not ledgered, because AD1 and
AD2 cover the same lines more narrowly. The browser plants were done by hand, because
`MutationLane` has no browser lane (47-GAPS B11(f)).

## Readings

- `npm run typecheck`: EXIT=0 after each code commit (`5862e573`, `66caee48` + `c5e6d05e`, `e104eb81`).
- Task 1 verify (`fabric-node`, `mutation-guard`, `reachability-guard`, `node-records`,
  `reach-fetch`, `trust-anchors`): EXIT=0, 369 passed.
- Browser at HEAD (`reach-advertisement` + `network-reach-composition`): EXIT=0, 72 passed,
  6 files (3 engines each).
- Final node lane at `ab0cfc02`: **EXIT=0**, `Test Files 250 passed | 4 skipped (254)`,
  `Tests 4217 passed | 38 skipped (4255)`. `real 67.88 user 695.89 sys 167.81`,
  `(user+sys)/real` 12.7, host quiet (load/core 0.53 before, 1.21 after). No load-sensitive
  spec went red.
- No e2e spec was touched, and none pins either not-granted text (repo-wide grep), so no e2e
  run was made. `packages/browser/dist` is not tracked (`git ls-files` lists nothing), so no
  committed bundle carries the old text.
- Task 1's verify with `--reporter=verbose` (`fabric-node`, `mutation-guard`,
  `reachability-guard`): EXIT=0, 285 passed, and the CAP-04 describe title is printed.

## Changes outside the plan

1. **[Orchestrator scope, B12]** `network-reach-guard.ts`, `network-reach-guard.test.ts`,
   `fetch-service.ts` (docblock only), `reach-fetch.node.test.ts`,
   `network-reach-composition.browser.test.ts`, `mutation-ledger.ts` (NG1), and `47-GAPS.md`.
   No existing assertion was weakened. A15's private-address row was tightened from
   `toContain` to `toBe`.
2. **[Rule 2] The publisher call site.** The plan named one `recordsFrom` change. Each tier
   calls it twice, and the first Node test read only the RPC copy. A keyspace reading was
   added so that each call site has its own plant. Commit `c5e6d05e`.

## Not met, not isolated, and stated

- **47-GAPS B13 (new, open): the browser tier's serving-index argument is not isolated.** The
  browser lane cannot ask a tab for `records` over RPC. Planting `false` on the tab's
  `ownRecords` argument leaves the spec green. It is the same expression as the publisher's
  argument, which is isolated. The fix needs the e2e rig and is outside this plan's files.
- **Both readings of the published record depend on a private kad-dht member**
  (`contentFetching.getLocal`) in the browser spec and in the Node keyspace reading. Both specs
  say so. If the member moves, the specs throw a `TypeError` by name, so they do not pass
  silently. The public `get` cannot be used: with an empty routing table its network query
  waits for the first peer and never yields the local value.
- **"The same capability payload it signed before" is read as `features` being exactly `[]`
  with a verifying signature.** The record was not compared byte for byte with a pre-plan
  build. `publishCapabilities` is deterministic over its fields, and only `features` changed.
- **`node-records.node.test.ts:144-150`'s comment is stale.** It says "`features: []` ...
  Populating it is Phase 18's". Its assertion still holds, because that node has no
  `reachGrants`. The file is outside this plan.
- **`MEASURED_NODE_SPANS` for `fabric-node.node.test.ts` may be stale.** It reads 8 107 ms.
  The file gained a five-node case. It took 7 934 ms in a five-file run and 19 854 ms in the
  loaded final lane. It was already above `SLOW_CUTOFF_MS`, so its class does not change, and
  `slow-specs` passed. The row is in `vitest.config.ts`, which belongs to 47-23.
- **A pre-existing stale citation, not caused here.** `reachability-dispositions.ts`'s
  `core/describeNetworkReachRefusal` row cites `fabric-node.ts:2934` and `browser-node.ts:2540`
  for `guardNetworkReach(provenance(abi))`. At `7c16e2aa` those calls were already at 3178 and
  2748. They are now at 3187 and 2757. The row's reachability claim is unchanged, and the
  register belongs to 47-24.
- **`rootpin.sh` was not run directly before two commits.** It ran once before the pair
  `66caee48` + `c5e6d05e`, and once before the failed first attempt at `e104eb81`, but not
  again before the retry. This executor was the only writer throughout.
- **CAP-04 is not completed by this plan**: requestors asking for the feature is 47-18's
  work. `requirements-completed` is therefore empty.

## Barrel exports for 47-25

- `NETWORK_REACH_FEATURE` (`@o2/core`): a `const` string (`other-value`), not callable, read
  by `packages/node/src/fabric-node.ts` and `packages/browser/src/browser-node.ts`. The
  reachability guard passed at each commit. No register file was edited.

## Commits

- `5862e573` feat(47-17): a FabricNode publishes network-reach exactly when it offers it
- `66caee48` feat(47-17): a tab publishes network-reach by the Node tier's rule
- `c5e6d05e` test(47-17): the Node tier reads the keyspace copy too
- `e104eb81` fix(47-17, 47-GAPS B12): one requestor text for every not-granted refusal
- `ab0cfc02` docs(47-GAPS): B12 closed; B13 opened
- `617e0018` docs(47-17): summary
- `18ced638` test(47-17): ledger AD1 and AD2
- this commit: docs(47-17): summary corrections
