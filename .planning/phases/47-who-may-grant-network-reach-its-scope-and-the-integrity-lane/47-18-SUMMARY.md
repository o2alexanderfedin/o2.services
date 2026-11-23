---
phase: 47-who-may-grant-network-reach-its-scope-and-the-integrity-lane
plan: 18
subsystem: discovery-and-agent-cli
status: complete
tags: [cap-02, cap-04, required-features, reach-grants-file, o2-63]
requires:
  - phase: 47-17
    provides: "NETWORK_REACH_FEATURE, advertised exactly when a fetch service exists"
  - phase: 47-12
    provides: "ReachGrantsOption.addresses and reach-address.ts (createAddressPinner, ReachAddressConfigError)"
  - phase: 47-09
    provides: "ordering only: its edits to bin/agent.ts, bin/bench.ts and demo/main.ts landed first"
provides:
  - "requiredFeaturesFor(record) in @o2/net, used by all three discoverCandidates callers"
  - "decodeReachGrantsFile / describeReachGrantsFileFailure in @o2/net, every link through parseDelegation"
  - "bin/agent.ts --reach-grants <path>; start report fields reachGrants and offersNetworkReach"
affects:
  - "47-23 (gate: CAP-04 completion; #63 can be closed, see below)"
  - "47-25 (barrel audit: three callables listed below)"
actuals:
  size_chars_over_4: 12424  # measured: `git diff 4d0db719..23b2f0c1 | wc -c` = 49695; key renamed because the vocabulary guard refuses the template's word
  tasks: 3
  commits: 7  # 3 task commits, 1 docblock commit, 1 ledger commit, 1 GAPS commit, this SUMMARY
tech-stack:
  added: []
  patterns:
    - "an argument no behaviour can observe (every shipped record yields []) is held by a source census over every production call, planted per call site"
    - "the operator file and the wire share one link parser, held by an agreement table: each link edit is refused by the file exactly when it is refused in an exec frame"
key-files:
  created:
    - packages/node/src/reach-feature-callers.node.test.ts
  modified:
    - packages/net/src/discover-candidates.ts
    - packages/net/src/discover-candidates.test.ts
    - packages/net/src/index.ts
    - packages/net/src/protocol.ts
    - packages/net/src/protocol.test.ts
    - packages/node/src/bin/agent.ts
    - packages/node/src/bin/bench.ts
    - packages/browser/demo/main.ts
    - packages/node/src/agent-handshake.node.test.ts
    - packages/node/src/fabric-node.ts  # docblock line only
    - packages/node/src/mutation-ledger.ts  # RQ1-RQ4, RG1-RG3
    - .planning/phases/47-who-may-grant-network-reach-its-scope-and-the-integrity-lane/47-GAPS.md  # B14
key-decisions:
  - "The file carries `addresses` (optional) beside `operatorKey` and `chains`. The plan predates 47-12's A15 listing; without it a running agent could not list an intranet address and #63 would stay unmet. `port` and `resolve` are not accepted from the file (test-only options)"
  - "An unknown top-level field is refused, so a misspelt `addresses` is a named start failure, not a silently empty listing"
  - "An empty chain is refused (`empty-chain`): it grants nothing, so an operator who wrote one meant something else"
  - "The agent checks the address listing with createAddressPinner before FabricNode.start, because the node builds its pinner only when it holds a certificate; an unenrolled agent would otherwise start with a bad listing and say nothing"
  - "The start report gains `offersNetworkReach` (read off the started node) beside `reachGrants`. It is public by construction (the node publishes it as the `network-reach` feature) and it is what lets a test prove the file reached the node; `reachGrants: 'configured'` alone is derived from the flag and stays green if the option is dropped"
  - "In the demo, `discoveredPool` takes each surface's record (PI_RECORD, PRIMES_RECORD, KERNEL_RECORD, and the visitor's own in runJob). The plan said the demo dispatches only the kernel; runJob dispatches whatever record a visitor names, including the declaring records demo-byo sends. runJob's record decode was hoisted above the lookup"
  - "In bin/agent.ts the record at the discovery call is PRIMES_RECORD (the plan's `spec.moduleRecord` does not exist there)"
requirements-completed: []  # CAP-04's requestor half is done here; completion is 47-23's gate call. CAP-02 is not completed by this plan.
coverage:
  - id: D1
    description: "requiredFeaturesFor maps a declaring record to ['network-reach'] and selects only advertising nodes"
    requirement: CAP-04
    verification:
      - kind: unit
        ref: "packages/net/src/discover-candidates.test.ts#CAP-04 - a declaring job asks only for nodes that offer network reach"
        status: pass
    human_judgment: false
  - id: D2
    description: "Every production discoverCandidates query passes requiredFeatures: requiredFeaturesFor(...), and there is no other caller"
    requirement: CAP-04
    verification:
      - kind: unit
        ref: "packages/node/src/reach-feature-callers.node.test.ts"
        status: pass
    human_judgment: false
  - id: D3
    description: "decodeReachGrantsFile parses through parseDelegation and names the first bad field"
    requirement: CAP-02
    verification:
      - kind: unit
        ref: "packages/net/src/protocol.test.ts#CAP-04 - a reach-grants file is decoded by the wire's own delegation parser"
        status: pass
    human_judgment: false
  - id: D4
    description: "--reach-grants: none/configured in the start report; a malformed file exits 2 by name; a valid file reaches the node (an enrolled agent offers network reach)"
    requirement: CAP-04
    verification:
      - kind: integration
        ref: "packages/node/src/agent-handshake.node.test.ts#CAP-04 - an agent reads its reach grants from the file --reach-grants names"
        status: pass
    human_judgment: false
---

# 47-18 Summary: requestors ask for `network-reach`, and an operator grants reach from a file

## What was built

**Task 1, `requiredFeaturesFor`.** `discover-candidates.ts` exports
`requiredFeaturesFor(record: NameRecord | undefined): readonly string[]`. It returns
`['network-reach']` (`NETWORK_REACH_FEATURE`) for a record with `wantsNetworkReach: true` and `[]`
otherwise, as a fresh array each call. The docblock that said "callers pass none" now says what
each caller passes and why. `bin/agent.ts` passes `requiredFeaturesFor(PRIMES_RECORD)` at its
call.

**Task 2, the other two callers.** `bin/bench.ts` passes `requiredFeaturesFor(moduleRecord)`. In
`browser/demo/main.ts`, `discoveredPool` takes a `record` parameter, and each of its four
callers passes its own record: `PI_RECORD`, `PRIMES_RECORD`, `KERNEL_RECORD`, and in `runJob`
the visitor's decoded record. `runJob`'s `nameRecordFromTab` block moved above the lookup. A
malformed record still dispatches nothing, and now it also asks nobody. The demo page passes no
`reachGrants` anywhere (`grep reachGrants packages/browser/demo/main.ts` finds nothing; the
granting tabs of the B9 and B13 e2e cases are started through `capability-harness.ts`, not the
page).

**Task 3, `--reach-grants <path>`.** `protocol.ts` gains `decodeReachGrantsFile(text)`. The file
is JSON `{ operatorKey, chains, addresses? }`. Each link goes through `parseDelegation` (still not
exported). The failure union names the first bad field: `not-json`, `not-an-object`,
`unknown-field`, `bad-operator-key`, `chains-not-an-array`, `chain-not-an-array`, `empty-chain`,
`bad-link` (chain and link index), `addresses-not-an-object`, `bad-address-list`.
`describeReachGrantsFileFailure` is an exhaustive switch. In `agent.ts`:
- `'reach-grants': { type: 'string' }`, with a comment in the `--user-key` style on why only a
  path is on argv. Also updated: the header's "no flag accepts key material" section and `USAGE`.
- `readReachGrants()` reads the file, decodes it and checks `addresses` with `createAddressPinner`.
  Any failure is `refuse(...)`: exit 2 with the usage line, naming `--reach-grants <path>` and the
  field.
- `...(reachGrants === undefined ? {} : { reachGrants })` goes into `FabricNode.start`.
- The start report gains `reachGrants: 'configured' | 'none'` and `offersNetworkReach` (read off
  the node). Hosts and chains are never printed.

## Barrel exports for 47-25

Each one is reached from `packages/node/src/bin/agent.ts`, an entry point. The reachability guard
passed at each commit, and no register file was edited.

- `requiredFeaturesFor` (`@o2/net`): `agent.ts`'s `discoverCandidates` query,
  `requiredFeatures: requiredFeaturesFor(PRIMES_RECORD)`. Also called by `bin/bench.ts` and
  `browser/demo/main.ts`.
- `decodeReachGrantsFile` (`@o2/net`): `readReachGrants()` in `agent.ts`, on the text of the
  file `--reach-grants` names.
- `describeReachGrantsFileFailure` (`@o2/net`): `readReachGrants()` in `agent.ts`, in the
  exit-2 message for a refused file.
- Types only (not callable): `ReachGrantsFile`, `ReachGrantsFileFailure`, `ReachGrantsFileResult`.

## Mutation readings (each run alone, restored by the surgical inverse, `cmp` exit 0 after each)

| Plant | Lane | Reading |
|-------|------|---------|
| `requiredFeaturesFor`: `=== true` to `=== false` | node | EXIT=1, `Tests 2 failed \| 9 passed (11)`: `expected [] to strictly equal [ 'network-reach' ]`, `expected [ 'peer-1', 'peer-0' ] to strictly equal [ 'peer-0' ]` |
| `agent.ts` query key renamed `requiredFeaturesX:` | node | EXIT=1, `Tests 1 failed \| 3 passed (4)`: `expected '{\n        inputCid: contribution.cid…' to match /requiredFeatures: requiredFeaturesFor…/` |
| `bench.ts` same | node | EXIT=1, `Tests 1 failed \| 3 passed (4)`, the bench query named |
| `demo/main.ts` same | node | EXIT=1, `Tests 1 failed \| 3 passed (4)`, the demo query named |
| `decodeReachGrantsFile`: link taken as `value as Delegation \| null` (no `parseDelegation`) | node | EXIT=1, `Tests 2 failed \| 39 passed (41)`: `expected 'decoded' to strictly equal { kind: 'bad-link', chain: 1, link: 1 }`, `expected 'hosts unsorted: file admitted' to be 'hosts unsorted: file refused'` |
| `agent.ts` spread into `FabricNode.start` made `...(true ? {} : { reachGrants })` | agents | EXIT=1, `Tests 1 failed \| 2 passed \| 4 skipped (7)`: `expected false to be true` (the enrolled agent's `offersNetworkReach`) |
| `agent.ts` address check removed (`void createAddressPinner`) | agents | EXIT=1, same counts: `expected 'started' to match /exited early with 2/` (the `10.0.0.0/33` case) |

All seven are ledgered: **RQ1** (the helper), **RQ2-RQ4** (the three call sites), **RG1** (the
decoder's link parser), **RG2** and **RG3** (`project: 'agents'`). 47-20 names none of these
plants (its NR series targets the reach guards), so they were ledgered here, as 47-17 did with
AD1 and AD2. The ledger is outside `files_modified`. RQ2-RQ4 share one signature, the literal
tail of a title templated over the file name, because a rendered signature would grow the
census of unchecked entries (`mutation-guard` pins that list). Each plant fails only its own
file's case, so the shared text does not hide which site was planted.

## Readings

- `npm run typecheck`: EXIT=0 after each code commit (`673804db`, `a32c21f0`, `8d08cadc`,
  `23b2f0c1`).
- Task 1 verify (`discover-candidates`, `reachability-guard`, `mutation-guard`, verbose):
  EXIT=0, 291 passed. The CAP-04 describe title is printed.
- Task 2 verify (`bench-results`, `discover-arm`, `mutation-guard`, `reachability-guard`,
  `reach-feature-callers`): EXIT=0, 5 files, 295 passed.
- Task 3 verify (`protocol`, `mutation-guard`, `reachability-guard`, `discover-candidates`,
  `reach-feature-callers`): EXIT=0, 5 files, 336 passed.
- `agent-handshake.node.test.ts` is in the **agents** lane (auto-collected into `AGENT_SPECS`).
  The plan's `--project node` line would not run it. Run alone with `--project agents`: EXIT=0,
  7 passed (3 new), 28.0 s.
- e2e, after the demo change and before Task 3 (the demo now drops non-advertising peers from a
  declaring job's discovered pool): `demo-byo.e2e.test.ts` EXIT=0, 21 passed, 37.8 s.
  `two-tabs.e2e.test.ts` EXIT=0, 9 passed, 32.3 s. Each was run alone.
- Node lane at `23b2f0c1` (last code commit): EXIT=0, `Test Files 251 passed | 4 skipped (255)`,
  `Tests 4245 passed | 38 skipped (4283)`. `real 69.97 user 704.25 sys 170.96`.
- **Final node lane at `63838035` (after the ledger and GAPS commits): EXIT=0**,
  `Test Files 251 passed | 4 skipped (255)`, `Tests 4252 passed | 38 skipped (4290)`.
  `real 67.84 user 698.06 sys 172.74`, `(user+sys)/real` 12.8. The host was quiet (load/core
  0.50 before, 1.22 after). No census or ceiling spec went red.
- **Full agents lane at `23b2f0c1`: EXIT=0**, `Test Files 30 passed | 1 skipped (31)`,
  `Tests 153 passed | 4 skipped (157)`. `real 637.53 user 1008.17 sys 265.50`,
  `(user+sys)/real` 2.0, host quiet (load/core 1.44 before, 0.61 after). This SUMMARY was written
  while that lane ran (an untracked file); no `git status`-snapshot spec went red.
- `npm run test:mutations -- --only=RQ1,RQ2,RQ3,RQ4,RG1,RG2,RG3` on a clean tree at `63838035`:
  EXIT=0, all seven `PASS caught` with the recorded signature (RQ1 2.7 s, RQ2-RQ4 1.3-1.4 s,
  RG1 2.0 s, RG2 18.4 s, RG3 18.7 s). The tree was clean afterwards. (A first run with this
  file untracked gave the same seven PASS lines and exit 1 for the dirty tree only.)

## o2 #63, point by point

The criteria are the issue's five acceptance bullets. 47-12 met them in code and tests (its
issue comment). The issue was left open for one reason: "no running agent reads `reachGrants`
yet. The file-based configuration flag is plan 47-18."

1. A granted name that resolves to an address outside its configured set is refused before
   connect. **Met by 47-12** (RA2). Unchanged.
2. A granted name with no configured set is refused for 127.0.0.1, 10/8, 169.254/16, ::1,
   fc00::/7 and ::ffff:127.0.0.1. **Met by 47-12** (RA1). Unchanged.
3. Simulated rebinding connects only to the checked address. **Met by 47-12** (RA3, RA4).
   Unchanged.
4. An operator-listed intranet address is reachable. **Met by 47-12** through the option, with
   loopback standing in for 10/8. **Now also configurable by a running agent**: the file's
   `addresses` field reaches `ReachGrantsOption.addresses`.
5. Each refusal has a planted mutation watched red, with a ledger entry. **Met by 47-12** for the
   refusals (RA1-RA5, FS1-FS4, FR1-FR2).
6. (The reason it stayed open) A running agent reads the configuration, including `addresses`.
   **Met here.** `--reach-grants <path>` decodes `{ operatorKey, chains, addresses? }`. A
   malformed listing (`10.0.0.0/33`) exits 2 naming the flag and the entry. An enrolled agent
   with the file reports `offersNetworkReach: true`, and the same enrolment without it reports
   `false` (planted red).

**Not proved through a running agent:** an address refusal or a listed-intranet fetch made by a
spawned agent end to end. The address listing's effect is proved at a real in-process
`FabricNode` (47-12, FR2, 47-13). This plan proves that the agent hands the listing to that same
option. 47-12 also recorded these as uncovered: the DNS query leaves before the record, and
NAT64 and 6to4 are refused as whole ranges. Both are unchanged.

**Assessment for the orchestrator:** every point of #63 is met in code, and the file flag closes
the reason it was left open. The issue was not closed here, as instructed.

## Changes outside the plan

1. **`packages/node/src/reach-feature-callers.node.test.ts` (new).** Every shipped record
   declares no reach, so `requiredFeaturesFor` returns `[]` at all three callers, and deleting the
   argument at any of them changes nothing a running test can see. The plan's only check was a
   grep. This spec reads every tracked non-test `.ts` file under `packages/`, requires the helper
   in each `discoverCandidates({ ... })` query, and requires the set of callers to equal the
   three listed. It lives in `packages/node` because it reads the file system and runs `git`, and no
   `packages/net` test imports `node:fs` today (`packages/net` is the portable tier). No purity
   rule was checked for this; the placement follows the existing pattern.
2. **`packages/node/src/fabric-node.ts`, one docblock line.** "The flag that names the file is
   47-18's" now names `bin/agent.ts --reach-grants <path>`. No code change.
3. **The file format gains `addresses`, and the start report gains `offersNetworkReach`.** See
   key-decisions for the reasons.
4. **`mutation-ledger.ts`: RQ1-RQ4, RG1-RG3.** No later plan names these plants.
5. **`47-GAPS.md`: B14** (open), the demo's discovered-pool drop that no e2e case asserts.

## Not met, not isolated, and stated

- **The caller census sees only `discoverCandidates({ ... })` with an inline object.** A caller
  that passes its query as a variable is invisible to both cases, and `tools/` is not scanned.
  All three callers today pass an inline object.
- **CAP-04 is not marked complete.** This plan delivers the requestor half and the operator flag.
  Completion is 47-23's gate call. CAP-02 is not completed here either.
- **`requiredFeaturesFor` at the callers is held by source, not by behaviour.** No shipped module
  declares reach, so no run through `bin/agent.ts`, `bin/bench.ts` or the demo can observe the
  feature being asked for. The census is what goes red, per call site.
- **The demo's change was read in e2e only through the existing cases.** No new e2e case asserts
  that a declaring job's discovered pool excludes a non-advertising tab. The kernel half
  (`discover-candidates.test.ts`) asserts it, and the census holds the demo's argument. The e2e
  files are outside this plan: registered as **47-GAPS B14**.
- **`reachGrants: 'configured'` reports that the file decoded, not that reach is offered.** An
  unenrolled agent with a valid file reports `configured` and `offersNetworkReach: false`, which
  is the stated contract (no certificate, no fetch service). The two fields are separate for that
  reason.
- **The chains in the file are not verified at start.** Verification happens per dispatch, against
  the clock at that time, as the plan's threat model says. An expired or wrongly signed link in
  the file starts the agent and grants nothing.
- **`MEASURED_NODE_SPANS` has no row for `agent-handshake.node.test.ts`'s new cases.** It reads
  16 724 ms. The file took 28.0 s alone with the three new cases (two spawn several agents). The
  row is in `vitest.config.ts`, which belongs to 47-23. `slow-specs` passed at each commit.

## Commits

- `673804db` feat(47-18): a declaring job's discovery asks for network-reach, from the agent's call
- `a32c21f0` feat(47-18): bench and the demo derive requiredFeatures through the same helper
- `8d08cadc` feat(47-18): --reach-grants reads a file through the wire's own delegation parser
- `23b2f0c1` docs(47-18): the reachGrants docblock names the flag that now exists
- `aad82119` test(47-18): ledger RQ1-RQ4 and RG1-RG3
- `63838035` docs(47-GAPS): B14 opened (47-18: the demo's discovered-pool drop has no e2e case)
- this commit: docs(47-18): summary
