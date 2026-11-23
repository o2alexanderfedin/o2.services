---
phase: 47-who-may-grant-network-reach-its-scope-and-the-integrity-lane
plan: 16
subsystem: testing
status: complete
tags: [cap-02, cap-03, cap-04, success-criterion-2, refusal-matrix, real-node, b9a]
requires:
  - phase: 47-12
    provides: "FetchService and its refusal texts, the pinned port, reachGrants.resolve"
  - phase: 47-13
    provides: "the grant adapter, the not-offered reasons, reachLog, the success-criterion-1 positive control"
provides:
  - "packages/node/src/reach-fetch.node.test.ts: describe('CAP-02 - success criterion 2 at a real FabricNode') and its node-shape helper"
  - "packages/browser/src/network-reach-composition.browser.test.ts: describe('CAP-02 - success criterion 2 at a real BrowserNode')"
  - "47-GAPS B9(a) closed: the two-tabs and demo-byo reach negatives send a module that fetches, beside a paired positive"
affects:
  - "47-23 (phase gate: MEASURED_NODE_SPANS row for reach-fetch.node.test.ts is now stale, see below)"
actuals:
  size_chars_over_4: 18166  # `git diff eedf8e15..379dfc7f` / 4; key renamed because the vocabulary guard refuses the template's word
  tasks: 3
  commits: 7  # 3 plan commits, 2 B9(a) e2e commits, 1 GAPS commit, this SUMMARY
tech-stack:
  added: []
  patterns:
    - "a refusal row asserts the target before the outcome, so a removed refusal reads as the request that landed"
    - "every refusal row of a matrix is paired with a positive control through the same helper in the same run"
key-files:
  created: []
  modified:
    - packages/node/src/reach-fetch.node.test.ts
    - packages/browser/src/network-reach-composition.browser.test.ts
    - packages/node/src/two-tabs.e2e.test.ts
    - packages/node/src/demo-byo.e2e.test.ts
    - .planning/phases/47-who-may-grant-network-reach-its-scope-and-the-integrity-lane/47-GAPS.md
key-decisions:
  - "An unlabelled task is refused at the wire as `malformed request` (T-12-07), so its CAP-02 `not-public` refusal is read through node.executor; both readings are asserted"
  - "One granting node (chain over the publisher, hosts reach.o2.test and api.wild.o2.test, cleared for alice) carries the positive control, the three fetch-level rows, the unlabelled row, the sovereign row and the non-declaring control; every other shape fails exactly one condition"
  - "The undeclared host is u.wild.o2.test, not the plan's other.o2.test: the rig's leaf and the address listing cover it, so a request let through would land"
  - "The plan's 'signs-nothing' and 'runs-unsigned-artifacts' are read as 47-13's holds-no-certificate and unsigned-artifacts"
requirements-completed: []  # CAP-02, CAP-03, CAP-04 are not completed by this plan alone (47-17..19, 47-23)
coverage:
  - id: D1
    description: "Success criterion 2 at a real FabricNode over real RPC: every row refused by name, nothing at the server, the port or the manifest, audiences split; positive control in the same run"
    requirement: CAP-02
    verification:
      - kind: integration
        ref: "packages/node/src/reach-fetch.node.test.ts#CAP-02 - success criterion 2 at a real FabricNode"
        status: pass
    human_judgment: false
  - id: D2
    description: "The same matrix at a real BrowserNode on chromium, firefox and webkit, with an injected recording port"
    requirement: CAP-02
    verification:
      - kind: integration
        ref: "packages/browser/src/network-reach-composition.browser.test.ts#CAP-02 - success criterion 2 at a real BrowserNode"
        status: pass
    human_judgment: false
  - id: D3
    description: "47-GAPS B9(a): the e2e reach negatives send a fetching module, and a paired positive reads the request at a granting tab's route"
    requirement: CAP-02
    verification:
      - kind: e2e
        ref: "packages/node/src/two-tabs.e2e.test.ts#runs the same fetching module on a granting tab, and the route counts its request"
        status: pass
      - kind: e2e
        ref: "packages/node/src/demo-byo.e2e.test.ts#runs the same fetching module on a granting tab, and its route counts the request"
        status: pass
    human_judgment: false
---

# 47-16 Summary: success criterion 2 at real nodes on both tiers

## What was built

**Node tier** (`reach-fetch.node.test.ts`, 12 cases). A helper builds a node shape from
`grants`, `anchors` and `enrolled`. One dispatch reads five things: the outcome, the hermetic
server's new requests, the port's new targets, the new `https://` manifest entries, and the new
reach-log lines. Each refusal row asserts all of these:

- the reason, by name;
- zero requests, zero targets and zero fetch entries;
- the requestor's text holds no granted host, no link signature (full or its 16-character
  reference) and no operator key;
- `reachLog` holds the reason, except on the sovereign row.

| Row | Requestor reads | Reach log holds |
|-----|-----------------|-----------------|
| positive control | ok, `reached /one`, 1 request, 1 manifest entry | `reach granted` |
| no delegation | `network reach not granted on <node>` | `no reach chain is configured on this node` |
| expired delegation | `network reach not granted on <node>` (no expiry value) | `chain 0: link 0 expired at <t>` |
| undeclared host `u.wild.o2.test` | `host-not-declared: u.wild.o2.test ...` | `fetch refused (host-not-declared) host=u.wild.o2.test` |
| `*.wild` declared, `api.wild` granted, `b.wild` asked | not-granted, names neither host | `hosts=api.wild.o2.test`; `host-not-granted host=b.wild.o2.test grant=chain 0 sig <16>` |
| `http://` | `not-https: this node fetches over HTTPS only` | `scheme=http:` |
| no label | over RPC: `remote error from <node>: malformed request`; through `node.executor`: `not-public` text | `reach refused (not-public) ... label=absent` |
| sovereign | CAP-01's text exactly, em dash kept | nothing (CAP-01 writes no reach log) |
| unsigned artifacts | `reach-not-offered (unsigned-artifacts: ...)` | `why=unsigned-artifacts` |
| unenrolled | `reach-not-offered (holds-no-certificate: ...)` | `why=holds-no-certificate` |
| no `reachGrants` | `reach-not-offered (no-reach-grants: ...)` | `why=no-reach-grants` |
| declares nothing, 6 shapes | ok, `{ p: 0 }`, no request, no log line | nothing |

**Browser tier** (`network-reach-composition.browser.test.ts`, 8 cases per engine). The same
rows go through `node.executor` with a recording port. The block's comment says that this tier
proves the policy path with an injected port, not a handshake. A module that declares nothing
(`PROBE_EMITS_TEN`, output 10) runs on all six shapes.

**B9(a)** (`two-tabs.e2e`, `demo-byo.e2e`). Each negative now sends `MODULE_FETCHES_ONCE`. Each
file has a new paired positive that sends the same module to a granting tab and counts the
request at that tab's route. The granting route now answers with
`access-control-allow-origin: *`.

## Readings

| Run | EXIT | Result |
|-----|------|--------|
| `vitest --project node reach-fetch.node.test.ts fabric-node.node.test.ts` | 0 | 2 files, 69 passed; the describe title is printed 12 times by the verbose reporter |
| `vitest --project browser network-reach-composition.browser.test.ts` | 0 | 3 files (chromium, webkit, firefox), 57 passed |
| `vitest --project e2e two-tabs.e2e.test.ts` | 0 | 9 of 9; `[B9a+] complete=true statuses=network-attested hits=https://reach.o2.test/one` |
| `vitest --project e2e demo-byo.e2e.test.ts` | 0 | 21 of 21; `[B9a+]` 6 shards network-attested, 6 hits; real 39.56 s |
| `npm run typecheck` after every code commit | 0 | `tsc --noEmit` |
| **full node lane**, `vitest run --project node`, final | **0** | 250 files passed, 4 skipped; 4214 tests passed, 38 skipped; real 68.90, user 701.33, sys 169.63, `(user+sys)/real` 12.6; load/core 0.59 before, 1.71 after |

## Plants (each one is reversed by the exact inverse of its edit; `cmp` against a snapshot taken just before it printed 0 every time)

| Plant | Tier | Observed |
|-------|------|----------|
| `reach-grant.ts`: `label !== 'public'` changed to `label === 'sovereign'` | node | unlabelled row red: `a request reached the hermetic server: expected [ { GET /one reach.o2.test } ] to deeply equal []` |
| same | browser x3 | `the tab's port was handed a request: expected [ 'https://reach.o2.test/one' ]` |
| `fetch-service.ts`: `isGranted` check bypassed | node | wildcard row red: request `GET /` with host `b.wild.o2.test` landed |
| same, together with the scheme plant (one run) | browser x3 | `expected [ 'https://b.wild.o2.test/' ]` |
| `fetch-service.ts`: scheme check bypassed | node | not-https row red: `GET /one` with host `reach.o2.test` landed at the TLS server |
| same, alone | browser x3 | `expected [ 'http://reach.o2.test/one' ]` |
| `fetch-service.ts`: `isDeclared` check bypassed | node | undeclared row red **by name only**: `refused-by-node: network reach not granted`; the count stays 0 |
| `capability.ts`: `verifyChain` expiry check bypassed | node | expired row red **by text only**: the reason gains the `refused-by-node: ` prefix, because the service's `grant-expired` refuses instead; the count stays 0 |
| `network-reach-guard.ts`: CAP-01 guard bypassed | node | sovereign row red **by text only**: the grant adapter's `not-public` refusal answers instead |
| e2e positive's tab started with `grant: false` | two-tabs | `expected 0 to be greater than 0`; the log reads `why=no-reach-grants` |
| same | demo-byo | same failure |

## Changes outside the plan

1. **[B9(a), brief] `two-tabs.e2e.test.ts` and `demo-byo.e2e.test.ts`.** These files are not in
   `files_modified`. The orchestrator's brief assigned B9(a) to this plan. Every existing assertion
   is kept. `demo-byo`'s `openGrantingTab` gains a `hosts` parameter whose default keeps the old
   behaviour. Its `enterDeclaringRecord` gains a module parameter whose default is the kernel.
2. **[Rule 1] The unlabelled row has two readings.** Over RPC the wire refuses a task without a
   label (`protocol.ts`, T-12-07), so CAP-02 never sees it there. The plan's "no label" refusal
   by name is therefore read through `node.executor`.
3. **The undeclared host is `u.wild.o2.test`, not the plan's `other.o2.test`.** The rig's leaf
   does not cover `other.o2.test`, so a request let through would fail the handshake and never
   be counted.
4. **Names:** the plan's `signs-nothing` is `holds-no-certificate`, and its
   `runs-unsigned-artifacts` is `unsigned-artifacts`, as 47-13 renamed them.

## Not met, not isolated, and stated

- **On the three `reach-not-offered` shapes, zero is structural.** These shapes have no fetch
  service, so a refusal that stops refusing still cannot send a request. Each row is carried by
  the named reason and by `offersNetworkReach === false`. This also holds for the B9(a)
  negatives: their tabs have no fetch service either. Each paired positive shows that the module
  fetches and that the route counts the request. It cannot show that removing a refusal on those
  tabs would produce a request.
- **Three rows are held twice, so the count does not isolate them.** In each case the plant
  turns the row red by name or text, but the count stays 0:
  - undeclared host: the effective set is declared hosts intersected with granted hosts, so
    `isGranted` refuses as well;
  - expired delegation: the scope's `expiresAt` makes the service refuse `grant-expired`;
  - sovereign: the grant adapter refuses `not-public`.
- **Browser plants have no ledger lane.** They were done by hand. In one run the grant plant and
  the scheme plant were applied together, so only the grant plant's assertion showed. The scheme
  plant was then re-run alone. None of these plants is in the mutation ledger, because the
  ledger file is outside this plan.
- **`MEASURED_NODE_SPANS` for `reach-fetch.node.test.ts` is now stale.** It reads 8 120 ms. The
  file took 52 686 ms in the final lane and about 16 s for this block alone. The file was
  already above `SLOW_CUTOFF_MS`, so its class does not change, and `slow-specs` passed. The row
  is in `vitest.config.ts`, which belongs to 47-23 (also recorded by 47-13).
- **CAP-02, CAP-03 and CAP-04 are not completed** by this plan, so `requirements-completed` is
  empty.
- **B9(b) and B9(c) stay open** and are owned by 47-21/22 and 47-23.

## Barrel exports

None. This plan adds no production module and no export.
