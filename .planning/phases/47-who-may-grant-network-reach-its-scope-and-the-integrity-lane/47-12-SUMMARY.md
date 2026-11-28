---
phase: 47-who-may-grant-network-reach-its-scope-and-the-integrity-lane
plan: 12
subsystem: fetch-service
status: complete
tags: [cap-04, fetch, egress, ssrf, dns-pinning, a15, issue-63]
requires:
  - phase: 47-01
    provides: "the hermetic HTTPS harness in reach-fetch.node.test.ts (CA, loopback server, R3 port)"
  - phase: 47-05
    provides: "GuestFetchRequest, GuestFetchResponse, FetchStep, MAX_FETCH_RESPONSE_BYTES"
provides:
  - "packages/net/src/fetch-service.ts: FetchService, FetchPort, FetchScope, FetchRefusal, AddressPin, AddressPinner, PinnedAddress, describeFetchRefusalForRequestor, describeFetchRefusalForOperator, DEFAULT_FETCH_TIMEOUT_MS"
  - "EgressGuard.admitOutbound(to, bytes): scan and record in one step, record before refuse"
  - "packages/node/src/reach-address.ts: createAddressPinner, createPinnedHttpsPort, nonPublicRule, NON_PUBLIC_RANGES, ReachAddressConfigError (47-GAPS A15)"
  - "FabricNodeOptions.reachGrants / BrowserNodeOptions.reachGrants (optional), offersNetworkReach, reachLog, REACH_LOG_LIMIT"
affects:
  - "47-13 (grant adapter: builds FetchScope from operatorKey + chains, uses the private #fetchService in both factories; reachGrants.resolve lets a real-node case pin the hermetic reach.o2.test, and a private answer refused THROUGH a real node is 47-13's case, since no caller exists before it)"
  - "47-18 (the file flag that feeds reachGrants, including addresses, to bin/agent.ts)"
  - "47-25 (barrel audit: list below)"
actuals:
  size_chars_over_4: 34642  # 138570 chars of `git diff 7227d3c1..3d8e2bbf` / 4; key renamed because the vocabulary guard refuses the template's word
  tasks: 3
  commits: 9  # 7 plan commits plus the two SUMMARY commits
tech-stack:
  added: []
  patterns:
    - "resolve once, check every address, connect to the checked address by IP with servername = name"
    - "a harness port that refuses every target but 127.0.0.1, so a regressed pinner cannot send a packet off the host"
key-files:
  created:
    - packages/net/src/fetch-service.ts
    - packages/net/src/fetch-service.test.ts
    - packages/node/src/reach-address.ts
  modified:
    - packages/net/src/egress.ts
    - packages/net/src/index.ts
    - packages/node/src/fabric-node.ts
    - packages/browser/src/browser-node.ts
    - packages/node/src/reach-fetch.node.test.ts
    - packages/browser/src/network-reach-composition.browser.test.ts
    - packages/node/src/mutation-ledger.ts
    - vitest.config.ts
    - .planning/phases/47-who-may-grant-network-reach-its-scope-and-the-integrity-lane/47-GAPS.md
key-decisions:
  - "A15 is a service step, not a port detail: the pin runs after the host checks and before admitOutbound, so a refused address has no manifest entry and gets the audience split"
  - "The Node tier's default port is node:https (pinned), not globalThis.fetch: the global fetch has no resolver hook and undici is not a declared dependency"
  - "FetchService keeps its own bounded operator log (logLimit) and the factories pass REACH_LOG_LIMIT; reachLog reads it. The plan's injected `log` callback became this, so the bound is unit-testable"
  - "The pinner is a required option ('browser-resolves-names' on the tab), so a Node node cannot get name-only checking by omission"
  - "BrowserReachGrantsOption has no addresses field: a tab cannot be configured to claim a check it cannot make"
  - "The egress record counts and scans request line + headers + body, so a payload copied into the URL or a header is refused too"
  - "Added refusal arms beyond the plan's seven: url-malformed and address-not-allowed"
requirements-completed: []  # CAP-04 is not completed here; 47-13 (grant adapter) and later plans finish it
coverage:
  - id: D1
    description: "One granted request leaves through the service over a real TLS socket and is in the one manifest"
    requirement: CAP-04
    verification:
      - kind: integration
        ref: "packages/node/src/reach-fetch.node.test.ts#sends a granted request through the service over a real TLS socket, and the manifest records it"
        status: pass
    human_judgment: false
  - id: D2
    description: "Every refusal arm before the port, the audience split, remote outcomes as data, the response cap"
    requirement: CAP-04
    verification:
      - kind: unit
        ref: "packages/net/src/fetch-service.test.ts (32 cases)"
        status: pass
    human_judgment: false
  - id: D3
    description: "Both factories build the service only with reachGrants, verified artifacts and a certificate"
    requirement: CAP-04
    verification:
      - kind: integration
        ref: "packages/node/src/reach-fetch.node.test.ts#CAP-04 - a node offers network reach only when it can"
        status: pass
      - kind: integration
        ref: "packages/browser/src/network-reach-composition.browser.test.ts#CAP-04 - a node offers network reach only when it can (chromium, firefox, webkit)"
        status: pass
    human_judgment: false
  - id: D4
    description: "47-GAPS A15: addresses checked and pinned at connect time on the Node tier"
    verification:
      - kind: integration
        ref: "packages/node/src/reach-fetch.node.test.ts#47-GAPS A15 - the fetch service connects only to an address it checked"
        status: pass
      - kind: other
        ref: "npm run test:mutations -- --only=RA1,RA2,RA3,RA4,RA5,FS1,FS2,FS3,FS4,FR1,FR2"
        status: pass
    human_judgment: false
duration: "start not measured; first commit 14:57, last code commit 15:23 local, 2026-11-22"
completed: 2026-11-22
plan_head_before: 7227d3c1
plan_head_after: 3d8e2bbf
---

# Phase 47 Plan 12: The one fetch service, every refusal before egress, audience split Summary

There is one grant-checked `FetchService` per node. It runs the checks in this order: expiry,
URL, HTTPS, port and userinfo, declared host, granted host, then (Node tier) the connect-time
address pin. After that it records and scans the request in the node's one `EgressGuard`, calls
its port with `redirect: 'error'`, `credentials: 'omit'` and a timeout, and reads the body under
`MAX_FETCH_RESPONSE_BYTES`. It also closes 47-GAPS A15 (o2 #63): the Node tier resolves a granted
name once, checks every address, and connects to exactly the address it checked.

## Commits

| SHA | Task | What |
|-----|------|------|
| `c0953724` | 1 | `fetch-service.ts`, `EgressGuard.admitOutbound`, type-only barrel line, the tracer case over the R3 port |
| `0e6ea7a6` | 2 | `fetch-service.test.ts` (31 cases); `vitest.config.ts` `files` 279 -> 280, `unitFiles` 195 -> 196 |
| `2d7989c8` | 3 + A15 | both factories, `FetchService` on the barrel, `reach-address.ts`, factory cases (node + 3 engines), A15 cases; `reach-fetch` to `MEASURED_NODE_SPANS` (8 120 ms), `unitFiles` 196 -> 195 |
| `9abd9ec2` | A15 | mutation ledger RA1-RA4, FS1-FS3, FR1; FS2's case gets a literal title |
| `b56f3de6` | A15 | 47-GAPS A15 closed |
| `68e5eafa` | fix | FR1 re-cut: the first cut named `'runs-unsigned-artifacts'` in `mutation-ledger.ts`, which `trust-anchors.node.test.ts` forbids (found by the first full lane) |
| `3d8e2bbf` | review | the production port under test (POST body, cap while streaming, silent server, abort); a node that refuses a malformed listing (FR2); the service races its port against the signal (FS4); `ReachGrantsOption.resolve`; ledger RA5, FR2, FS4 |

Every commit went through the hook (`cheap guards passed`). `git show --stat` for each listed only
this plan's files.

## Readings

- **Final node lane** (after `3d8e2bbf`, the last code commit): `npx vitest run --project node`,
  `Test Files 248 passed | 4 skipped (252)`, `Tests 4139 passed | 38 skipped (4177)`, **EXIT=0**,
  `real 69.07`, `user 662.84`, `sys 149.21`. Load averages 25 before and 47 after (32 cores, other
  projects). The lane after `68e5eafa` was also EXIT=0 (4130 passed, `real 72.68`).
- **The first full lane** (after `b56f3de6`): EXIT=1, with 3 failed. `trust-anchors` was mine
  (FR1's find and replace named the opt-out literal), fixed in `68e5eafa`. `enrolment-residual`
  (`did not answer a records request within 700ms`) and `git-flow-rules` (`Test timed out in
  5000ms`) ran at load 31. Both were green in the final lane, and I did not change them.
- **Typecheck:** `npm run typecheck` EXIT=0 after every code commit, the last after `3d8e2bbf`.
- **Browser:** `npx vitest run --project browser packages/browser/src/network-reach-composition.browser.test.ts`,
  EXIT=0, 21/21, chromium, firefox and webkit with 7 each, re-run after `3d8e2bbf`.
- **Mutation script, on a clean tree after `3d8e2bbf`:** `npm run test:mutations --
  --only=RA1,RA2,RA3,RA4,RA5,FS1,FS2,FS3,FS4,FR1,FR2` caught 11 of 11 with the recorded
  signature, EXIT=0, and `git status --porcelain` was empty afterwards. The two earlier runs had
  EXIT=1 only from the script's own "tree not clean" check.

## Mutations watched red (each planted alone, restored by surgical inverse, `cmp` exit 0)

| Plant | File | Red | Observed |
|-------|------|-----|----------|
| egress record skipped (FS3) | fetch-service.ts | tracer case | `expected [] to deeply equal [ { …(2) } ]`, `1 failed \| 7 passed` |
| granted check off (FS2) | fetch-service.ts | ungranted arm + audience split | `2 failed \| 29 passed` |
| requestor text names the host | fetch-service.ts | 4 cases (`Failed Tests 4`) | `expected 'network reach not granted on node-und…' to be …` |
| cap `>` to `>=` | fetch-service.ts | exactly-MAX case | `1 failed \| 30 passed` |
| pinner skipped (FS1) | fetch-service.ts | 3 cases | `expected +0 to be 1` |
| name-only, no public check (RA1) | reach-address.ts | 6 addresses + refusal-recorded | `7 failed \| 21 passed`; `fetch answered host=reach.o2.test …` |
| listing check off (RA2) | reach-address.ts | mixed answer | `1 failed \| 27 passed` |
| re-resolve after the check (RA3) | reach-address.ts | rebind | `1 failed \| 27 passed` |
| port connects by name (RA4) | reach-address.ts | 6 cases | `getaddrinfo ENOTFOUND reach.o2.test` |
| certificate condition dropped (FR1) | fabric-node.ts | no-certificate case | `expected true to be false` |
| anchors condition dropped | fabric-node.ts | unsigned case | `expected true to be false` |
| reachGrants condition dropped | fabric-node.ts | no-grants case | red; **not isolated as to cause**: with `reach` undefined the next line reads `reach.port`, so the red may be that throw and not the getter |
| certificate condition dropped | browser-node.ts | no-certificate case, 3 engines | `expected true to be false`, `3 failed \| 18 passed` |
| port abort listener removed (RA5) | reach-address.ts | abort case | `the port did not settle within one event-loop turn of the abort`, `1 failed \| 32 passed` |
| factory drops `addresses` (FR2) | fabric-node.ts | malformed-listing case | start resolved instead of rejecting, `1 failed \| 32 passed` |
| service does not race the port (FS4) | fetch-service.ts | port-ignores-signal case | `Test timed out in 5000ms.`, `1 failed \| 31 passed` |

## The hermeticity hole found and closed during the plants

The first RA1 run put the production port's socket on `10.1.2.3`, `169.254.169.254` and
`fd00::1`. Packets for a LAN, link-local or metadata address could leave the host while a case
went red. The harness port now refuses every target except `127.0.0.1` and records the target,
so no regression can reach outside loopback. All the readings above were taken after this
change. Under RA4 the system resolver was asked about `reach.o2.test` (RFC 6761 `.test`). That
is a DNS query, and no HTTP was sent.

## Barrel exports for 47-25

| Export | Callable | Reached by |
|--------|----------|------------|
| `FetchService` | yes | `new FetchService(...)` in `FabricNode.#compose` (`fabric-node.ts`), from `FabricNode.start`; also `BrowserNode.#compose`. The guard was green at `2d7989c8` with no register edit |
| `DEFAULT_FETCH_TIMEOUT_MS` | no (const) | read by `FetchService` |
| `AddressPin`, `AddressPinner`, `FetchPort`, `FetchRefusal`, `FetchScope`, `PinnedAddress` | no (types) | type-only line, added at `c0953724` |
| `describeFetchRefusalForRequestor`, `describeFetchRefusalForOperator` | not on the barrel | module exports, spec only |

`reach-address.ts` is not on any barrel. `fabric-node.ts` imports it, so it is not an orphan.

## Must-haves

| Truth | Status |
|-------|--------|
| At most one FetchService per node; every outbound request of both callers goes through it | **Partly.** One per node, over the node's own guard. No caller exists yet: 47-13 opens sessions over it (WASM) and APP-02 is later, so "every request of both callers" is not tested here |
| Refused by name before anything leaves (expired, not HTTPS, port/userinfo, not declared, not granted) | Met (port calls 0, manifest empty, per arm) |
| Requestor text vs operator log | Met (positive and negative assertions) |
| Recorded as `https://<host>` with byte count; scanned against the guarded payloads | Met. Request line, headers and body are scanned, so this is more than the body |
| `redirect: 'error'`, `credentials: 'omit'`, a timeout on every tier; outcomes as data | Met at the service, and on the Node production port: 302 rejected, a silent server ends as `timeout`, abort settles in one turn. Browser CORS failures as `network` are **not measured**, because no browser case calls a real `fetch` |
| Cap while reading | Met on a fake port (exactly MAX, MAX+1, the read cancelled) and on the production port over TLS (`/past-cap`) |
| Construction rule, `offersNetworkReach` | Met on node and 3 engines |
| Reachability guard green at every commit with no register edit | Met |
| Probes empty, encoding, precision | Met (fetch-service.test.ts) |
| `reachLog` never above REACH_LOG_LIMIT | **Met at the unit level only.** `FetchService`'s bound is tested with `logLimit: 3`. The node-level ring cannot be filled before 47-13 opens a session, so the node case checks only that it starts empty and that `REACH_LOG_LIMIT` is 64 |

## Deviations from Plan

1. **[Scope, orchestrator] A15 / #63 folded in.** Created `reach-address.ts` and added the
   `pin` option and the `address-not-allowed` arm. The plan's T-47-28 "accept" and its SSRF
   residual docblock are replaced for the Node tier. They still hold for the browser tier, where
   the limit is stated.
2. **[Rule 2] Node default port is `createPinnedHttpsPort()`, not `globalThis.fetch`.** A15
   needs connect-time pinning, and the global `fetch` gives no resolver hook.
3. **[Rule 3] `log` callback became `logLimit` + `FetchService.log`.** The bound can then be
   tested. `reachLog` reads it.
4. **[Rule 2] The port is raced against the service's signal** (FS4), so the timeout holds
   whatever a port does with `init.signal`. Added after review.
5. **[Rule 2] `url-malformed` arm.** A URL that does not parse is named. Without this arm it
   would throw.
6. **[Measured] `reach-fetch.node.test.ts` is no longer a unit file.** It now starts real nodes:
   `MEASURED_NODE_SPANS` row 8 120 ms (median of 5), and `unitFiles` is back to 195.
7. **[Rule 1] FR1 re-cut** (`68e5eafa`). The full lane found it; details above.
8. **[Rule 2] `ReachGrantsOption.resolve`** (test-only), so a real node can pin a hermetic name.
   Without it, 47-13's real-node control would end at the system resolver with `ENOTFOUND`.

**Total deviations:** 8. **Impact:** the service shape gained one required option (`pin`). 47-13
constructs nothing, so it is not affected.

## A15 / #63

- 47-GAPS A15: **closed** at `2d7989c8`, `9abd9ec2` and `3d8e2bbf` (and `b56f3de6` for the row).
  Through a real node, only the factory wiring is proved (FR2: a malformed listing refuses the
  start). A private answer refused through a real node needs a caller, so it is 47-13's case.
- #63: commented (issuecomment-7087461815) with each of the five acceptance bullets mapped. All
  five are met in code and tests. Bullet 4 is proved with a listed loopback address, because a
  real 10/8 socket would not be hermetic.
- **#63 is left open.** No running agent reads `reachGrants` yet. The file flag is 47-18's, and
  the owner may rule that the code level is enough.

## Not met here, and not isolated

- **CAP-04 is not completed** by this plan, so `requirements-completed` is empty.
- Not tested yet, because no caller exists until 47-13: the node-level `reachLog` bound, and
  "every outbound request of both callers".
- Not measured: a CORS failure on a tab reaching the guest as `network`.
- Not isolated: the "reachGrants condition dropped" plant (row above).
- Stated limits: the DNS query leaves before the egress record, and it carries only the declared
  name. NAT64 and 6to4 prefixes are refused whole, so a v6-only operator must list them.
- `tests`/`unitTests` in `vitest.config.ts` are still stale. That is 47-GAPS A12, for 47-23.
