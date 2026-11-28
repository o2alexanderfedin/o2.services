# Phase 47: Who May Grant Network Reach, and What Its Results Can Prove - Context

**Gathered:** 2026-11-20
**Status:** Ready for planning

<domain>
## Phase Boundary

Phase 46 built the gate: a module's signed wish for network reach (`NameRecord.wantsNetworkReach`)
is refused whole against sovereign data. Phase 47 builds what the gate was built before:

1. **The grant.** The node operator grants network reach to signed modules, for public-data tasks
   only, through the existing capability chain.
2. **Real fetch.** One node-side, grant-checked fetch service that every outbound request goes
   through and the egress tap records.
3. **An honest result claim.** A network-reaching result runs on one executor and carries its own
   integrity class. It is never reported as `agreed`.
4. **The app endpoint (o2 #60).** An app gets its own protocol id beside the fabric's, with the
   same admission, bounds and egress tap.
5. **The host-runtime interface (o2 #61).** A versioned message protocol through which a
   browser-side runtime uses the node for network, blocks, discovery and identity. There is one
   in-tree reference provider (a plain Web Worker). No StackBlitz code enters this repository.

**Not in this phase:** the integrity lane that would let a network-reaching result be *verified*
(for example record and replay of the fetched responses). It is the next phase. This phase only
makes the claim honest.

**Size warning for the planner.** Five deliverables, two of them whole GitHub issues. The owner
chose to keep them in one phase. Plan it in waves, and keep #60 and #61 on plans separate from
the grant and fetch work, so that a failure in one subject does not block the other.

</domain>

<decisions>
## Implementation Decisions

### Locked: rulings carried in, not re-opened
- A module declaring network reach, dispatched against sovereign data, is refused whole (owner ruling 2026-09-17, Phase 46, CAP-01). A grant never applies to a sovereign task.
- A grant uses this repository's ordinary verification chain, not a new mechanism (CAP-01).
- A grant is never decided from an unverified record (Phase 46 `network-reach-guard.ts` docblock). The grant check runs only after `guardModuleProvenance` has accepted the record. A `runs-unsigned-artifacts` node, where `provenance` is the identity wrapper, therefore can never grant reach, and that is a tested case.
- A refusal that consults node-side state (the operator's grant) is shown differently to each party (owner ruling 2026-09-17). The requestor learns that the task was not granted on that node. The operator's log holds the reason (which host, which delegation).
- A task with no label is never treated as public for a grant. `task.label` is supplied by the dispatcher, which was safe for a refusal but is not safe for a grant. Absent label means not granted.

### Scope
- Phase 47 delivers the grant plus real fetch, plus o2 #60 and #61 (owner choice 2026-11-20). The integrity lane is deferred to the next phase.

### Grantor
- The node operator grants, through a `Delegation` with a new `Ability` value for reach. It is signed by the operator's key, names the publisher key or the module CID, the granted hosts and `expiresAt`, and is checked with `verifyChain`. The operator may delegate the ability onward (for example to a fleet authority it trusts), up to `MAX_CHAIN_DEPTH`. — **Reversibility:** one-way — a new `Ability` value is part of the signed delegation format, so records signed with it are read by every future verifier. Rationale (Claude's choice, delegated by the owner): the egress leaves from the operator's machine and IP, so the operator must consent. The requestor already chose the module when dispatching, so a second requestor delegation would add friction and no security.

### Grant scope
- The signed declaration gains a host list: a new optional signed field on `NameRecord`, sibling to `wantsNetworkReach`, under the same spread-omit idiom, listing the exact HTTPS hosts the module wants. The effective grant is the declared hosts intersected with the hosts in the operator's delegation. A request to any other host is refused. — **Reversibility:** one-way — a new signed field in `payloadOf` and in both halves of the wire codec. Rationale (Claude's choice, delegated by the owner): least privilege, and it can be audited before anything runs. The codec trap from Phase 46 CONTEXT §1 applies again. The round trip must re-verify through `SignedNameResolver.accept`, not compare fields.
- HTTPS only. A request for a plain-HTTP or non-HTTP URL is refused by name.

### Grant lifetime
- A grant is time-bounded: the operator's `Delegation` with `expiresAt`, reused across tasks until it expires, the same way delegations already expire (owner choice). — **Reversibility:** costly — revoking a grant means waiting for expiry or changing the operator's anchors, and every issued grant behaves this way.

### Result claim
- A network-reaching task runs on one executor, never as N-version, and its result carries a new integrity class (working name `network-attested`: signed by the node that fetched, and not verified). It is never reported as `agreed`. The next phase's lane may raise it. — **Reversibility:** one-way — a new class in a result type that requestors read is a public contract. Rationale: two honest nodes calling one endpoint can get different answers, so reporting them as `disagreed` would mark honest nodes, which CLAUDE.md forbids ("a mismatch marks the artifact, never the nodes").

### One egress path
- One node-side fetch service. WASM guests reach it through a host import, and host-runtime apps (o2 #61) reach it through a protocol message. Both are checked against the same operator grant and host list, and both are recorded by the same egress tap. — **Reversibility:** costly — both callers and the tap bind to it. Rationale: one policy and one audit trail. This replaces #61's draft rule 2 ("a declared route marks every task non-sovereign") for traffic that goes through the node. A provider whose sandbox has its own route to the internet must still close it or declare it, per #61.

### Plan-time decisions (owner, 2026-11-20, after 47-RESEARCH.md)
These supersede anything above that they contradict.
- Guest wait mechanism: transparent trap-and-replay, the single mechanism on every engine (owner: "decide towards responsiveness and reliability"; Claude chose replay for reliability). The compiled `WebAssembly.Module` is reused, so a replay re-instantiates and never recompiles. The planner must measure one replay's cost on a native guest and on a Javy guest, and record it. A JSPI fast path is a recorded follow-up if the cost is too high, not a second code path in this phase. A run with any fetch still pending is discarded, decided from host state, never from whether the sentinel escaped. — **Reversibility:** costly — the worker protocol and the executors bind to it.
- Guest fetch ABI: `o2.fetch(req_ptr, req_len) -> i32` and `o2.fetch_read(ptr, len) -> i32`, request and response as DAG-CBOR `{url, method, headers, body}` / `{status, headers, body}`. A policy refusal (not granted, not HTTPS, outside the hosts) ends the task, so the guest cannot copy the operator's policy into its output. Remote outcomes are data to the guest: any HTTP status is a response, and a timeout or a network/CORS failure is a fixed shape `{error: 'timeout' | 'network'}`. — **Reversibility:** one-way — a contract with module publishers.
- WASI modules may import the same `o2` fetch namespace (owner choice), so a WASI module that declares reach is not refused for being WASI. A stock Javy guest has no such import yet. This supersedes the research's recommendation to refuse. — **Reversibility:** costly.
- Host-list canonical form: lower-case ASCII hostnames; no scheme, port, path or userinfo; port 443 implied; IP literals and `localhost` refused; deduplicated and sorted inside the signed payload; non-empty; valid only beside `wantsNetworkReach: true`. **Wildcards are allowed** (owner choice) as one leading `*.` label only. `*.example.com` matches any subdomain at any depth and not the apex. At least two labels must follow `*.`, so `*.com` is refused. A request is allowed only when its host matches a declared pattern **and** a granted pattern. — **Reversibility:** one-way.
- Delegation format for reach: ability `'reach'`. New optional signed fields `hosts` (same canonical form, wildcards included) and `subject` (a module CID or a publisher key), spread-omitted so every existing delegation verifies byte-identically, pinned by a signature literal captured at HEAD `120550c1`. `ownerId` is the operator's own public key hex. Every link must carry hosts, and the granted set is the intersection over all links, so an onward link can only narrow it. `parseDelegation` accepts the new ability, and a round trip re-verifies through `verifyChain`. — **Reversibility:** one-way.
- "Publisher" for a `subject` that is a key: `record.delegation?.root ?? record.signer`, so one grant covers every key a publisher delegates to. — **Reversibility:** one-way.
- Execution under silence or failure: **at-least-once, stated openly** (owner choice). Re-placement after silence or failure is allowed. The result records how many attempts ran, and only one answer is ever reported, never compared. Speculative straggler copies and commit-reveal are disabled for these shards, and a network-attested result is never checkpointed as `agreed`. This supersedes success criterion 5's "executed once". — **Reversibility:** costly.
- Result: a fourth `VerificationResult` status `'network-attested'`, carrying its one answering executor, its attempt count and its failures. The requestor derives it from the signed declaration, never from what an executor reports. A job whose shards are all answered is `complete: true` with the class named on each shard. Every `status === 'agreed'` consumer must be reviewed, because an `if` gives no compile error. — **Reversibility:** one-way.
- An unenrolled node (one that signs nothing) does not advertise network reach and refuses a declaring task by name.
- Capability mismatch: a node built **without a fetch service** (no operator reach grants configured, a seed server, a runs-unsigned node, an unenrolled node) does not advertise network reach and refuses a declaring task by name. Success criterion 4's capability clause is tested this way. There is no engine probe.
- APP-02 sessions: the page that starts the app attaches the app's signed `NameRecord`. The node verifies it through the same provenance and checks the operator's reach grant against it. The label is fixed to `public` by page code, never by the app. Without an attached record, the app's fetch requests are refused.
- #61 rule 5 (no raw `RTCDataChannel` in an app realm) stays deferred, per the owner decision of 2026-11-19. It is not part of APP-02's acceptance in this phase.
- [auto] Feature string advertised in `CapabilityRecord.features`: `network-reach` — it is additive only.

### Decided autonomously
- [Placement] Q: 'Where does the grant check run?' → Selected: 'A new adapter composed inside the provenance-verified position, identical in fabric-node.ts and browser-node.ts' — internal composition, changed in two factory lines.
- [Naming] Q: 'How is a not-granted refusal named?' → Selected: 'A new arm of the existing named-refusal union, rendered by an exhaustive describe function with no default arm' — internal naming that follows the Phase 46 pattern.
- [Tests] Q: 'How is each criterion proved?' → Selected: 'Phase 46 pattern: a positive control per refusal, a watched mutation-ledger plant per guard with its signature read off a real run, restore by surgical inverse with cmp' — test shape only.
- [Metering] Q: 'Are fetch calls counted?' → Selected: 'Yes, as host calls in the existing grossHostCalls/usefulHostCalls metering, outside the compared digest' — follows verify.ts rule 3, and it is additive.

### Claude's Discretion
- (Superseded by the plan-time decisions: trap-and-replay.) The guest fetch mechanism was for the phase researcher to measure and the planner to choose (owner choice "Researcher decides"). The candidates are JSPI (`WebAssembly.Suspending`) with a capability refusal where it is missing, and a yield-and-re-enter guest ABI. Constraints: it must run on the Node tier and the browser tier from one code path. It must not depend on `Atomics.wait` or `SharedArrayBuffer` on the GitHub Pages tier, which has no COOP/COEP. A node that cannot supply the mechanism must not advertise the feature and must refuse such a task by name, as a capability mismatch.
- Exact identifiers (the new `Ability` value, the host-list field, the integrity class) are the planner's choice, within the vocabulary guard and Phase 46 §2's rule that a field names a wish and not a permission.

</decisions>

<code_context>
## Existing Code Insights

### Reusable Assets
- `packages/core/src/executor/network-reach-guard.ts`: `guardNetworkReach`, `NetworkReachRefusal`, `describeNetworkReachRefusal`. These are the gate and the refusal pattern to extend.
- `packages/core/src/executor/module-provenance.ts`: `guardModuleProvenance` with `provenance.resolver.accept(record, now)`. This is the only place a record is verified, and the grant must sit after it.
- `packages/core/src/capability.ts`: `Ability = 'execute' | 'read' | 'delegate'`, `Delegation`, `delegate`, `delegateWith`, `verifyChain`, `MAX_CHAIN_DEPTH`, and `ChainFailure` with indexed refusals.
- `packages/core/src/naming.ts`: `NameRecord`, and `payloadOf` with the spread-omit idiom for optional signed fields.
- `packages/net/src/protocol.ts`: `nameRecordToValue` and `parseNameRecord`, the hand-written codec, both halves. `protocol.test.ts`'s delegated-record round-trip case is the template.
- `packages/core/src/job/verify.ts`: `VerificationResult` (`agreed` / `disagreed` / `insufficient`), `AgreeingReplica`, `AttestedResult`, and host-call metering rules 2 to 4.
- `packages/core/src/job/submit.ts`: per-shard label, redundancy selection, and attestation classes (`owner-attested`). The new integrity class sits beside these.
- `packages/net/src/rpc.ts` `RpcEndpoint` (one handler, replaced on `serve`), and `packages/libp2p/src/libp2p-transport.ts` with `O2_RPC_PROTOCOL` hard-coded. These are #60's starting points.
- `packages/net/src/block.ts` `FetchingBlockstore`, `packages/libp2p/src/dht-registration.ts` `publishRecords`, and `packages/core/src/discovery.ts` `RecordIndex`. These back the #61 capabilities.
- The egress tap (DATA-05/06) and the egress manifest. Every outbound byte of both paths goes through them.
- `packages/node/src/mutation-ledger.ts`: entries `NR1` and `NR2`, and the codec-plant template at about `:3715`.

### Established Patterns
- A named refusal is a discriminated union plus an exhaustive describe function with no default arm.
- Guards wrap `Executor`, and the composition is identical in `packages/node/src/fabric-node.ts` and `packages/browser/src/browser-node.ts`: `guardSovereignty(guardNetworkReach(provenance(abi)), sovereignty)`.
- An optional signed field is spread-omitted in `payloadOf` and in the codec, so older signatures still verify byte-identically. This is pinned by a signature literal, not by a second record signed with today's code.
- `packages/node/src/vocabulary.node.test.ts` scans plans, summaries and comments for banned words. Use *grant*, *warrant* or *capability chain*.

### Integration Points
- Both node factories: the grant adapter and the fetch service wiring.
- Node capability advertisement (`CapabilityRecord.features`): a node that can serve network-reaching tasks advertises it. One that cannot does not, and refuses.
- `BrowserNode` / `FabricNode`: `openAppEndpoint(protocol)` (#60), and the host-runtime protocol host (#61).

</code_context>

<specifics>
## Specific Ideas

- o2 #60's acceptance criteria are adopted as written. This includes the plant (make `openAppEndpoint` reuse `node.rpc` and watch the fabric `exec` case go red) and the refusal of any `/o2/` protocol id.
- o2 #61's acceptance criteria are adopted as written, with rule 2 amended by the one-egress-path decision. The reference provider is a plain Web Worker in this repository. A guard enforces that no file under `packages/` imports StackBlitz code.
- The first outside consumer is the photo app (o2alexanderfedin/photo-compression#19): `/spic/hydrate`, sync and share.

</specifics>

<deferred>
## Deferred Ideas

- **The integrity lane** for network-reaching results, for example record and replay of the fetched responses: the fetch is attested by the node that made it, and the computation over the recorded responses is verified by re-execution. This is the next phase.
- **The general byte-reproducibility declaration and a "cannot decide" comparison outcome.** CLAUDE.md describes both, but `packages/` has neither (measured 2026-11-20). They need their own requirement.
- **The direct `RTCDataChannel` exception in the `o2-webcontainer` prototype** (owner decision, 2026-11-19). It lives in the plugin repository, not here. It must be revisited before that plugin leaves prototype status.
- **o2 #58** (owner device pairing) and **#59** (a WebRTC-Direct listener on the Node tier). Not in this phase.

</deferred>
