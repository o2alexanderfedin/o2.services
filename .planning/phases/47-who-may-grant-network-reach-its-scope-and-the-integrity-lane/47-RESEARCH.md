# Phase 47: Who May Grant Network Reach, and What Its Results Can Prove - Research

**Researched:** 2026-11-20
**Domain:** capability-chain grants, signed-record codecs, guest host imports (WASM), node-side egress, libp2p app protocols, a browser host-runtime message protocol
**Confidence:** HIGH for the in-repo seams (read from source this session); MEDIUM for browser engine support (cited, partly measured); LOW where tagged `[ASSUMED]`

**How the claims here were obtained.** `node_modules` is **absent** in this checkout (measured: `ls -d node_modules` reports no such directory), so no vitest lane was run. Every in-repo claim is from reading source this session. Every engine claim marked *measured* comes from a script run on this host. The scripts are in the session scratchpad, not in the repo: Node `v24.22.0` (V8 `13.6.233.17-node.57`), Google Chrome `157.0.8103.80` headless, and the system JavaScriptCore of macOS 26.2 / Safari 26.2. Nothing about libp2p internals was run; those claims come from reading `packages/libp2p/src`.

<user_constraints>
## User Constraints (from CONTEXT.md)

### Locked Decisions

#### Locked: rulings carried in, not re-opened
- A module declaring network reach, dispatched against sovereign data, is refused whole (owner ruling 2026-09-17, Phase 46, CAP-01). A grant never applies to a sovereign task.
- A grant uses this repository's ordinary verification chain, not a new mechanism (CAP-01).
- A grant is never decided from an unverified record (Phase 46 `network-reach-guard.ts` docblock). The grant check runs only after `guardModuleProvenance` has accepted the record. A `runs-unsigned-artifacts` node, where `provenance` is the identity wrapper, therefore can never grant reach, and that is a tested case.
- A refusal that consults node-side state (the operator's grant) is shown differently to each party (owner ruling 2026-09-17). The requestor learns that the task was not granted on that node. The operator's log holds the reason (which host, which delegation).
- A task with no label is never treated as public for a grant. `task.label` is supplied by the dispatcher, which was safe for a refusal but is not safe for a grant. Absent label means not granted.

#### Scope
- Phase 47 delivers the grant plus real fetch, plus o2 #60 and #61 (owner choice 2026-11-20). The integrity lane is deferred to the next phase.

#### Grantor
- The node operator grants, through a `Delegation` with a new `Ability` value for reach. It is signed by the operator's key, names the publisher key or the module CID, the granted hosts and `expiresAt`, and is checked with `verifyChain`. The operator may delegate the ability onward (for example to a fleet authority it trusts), up to `MAX_CHAIN_DEPTH`. — **Reversibility:** one-way — a new `Ability` value is part of the signed delegation format, so records signed with it are read by every future verifier. Rationale (Claude's choice, delegated by the owner): the egress leaves from the operator's machine and IP, so the operator must consent. The requestor already chose the module when dispatching, so a second requestor delegation would add friction and no security.

#### Grant scope
- The signed declaration gains a host list: a new optional signed field on `NameRecord`, sibling to `wantsNetworkReach`, under the same spread-omit idiom, listing the exact HTTPS hosts the module wants. The effective grant is the declared hosts intersected with the hosts in the operator's delegation. A request to any other host is refused. — **Reversibility:** one-way — a new signed field in `payloadOf` and in both halves of the wire codec. Rationale (Claude's choice, delegated by the owner): least privilege, and it can be audited before anything runs. The codec trap from Phase 46 CONTEXT §1 applies again. The round trip must re-verify through `SignedNameResolver.accept`, not compare fields.
- HTTPS only. A request for a plain-HTTP or non-HTTP URL is refused by name.

#### Grant lifetime
- A grant is time-bounded: the operator's `Delegation` with `expiresAt`, reused across tasks until it expires, the same way delegations already expire (owner choice). — **Reversibility:** costly — revoking a grant means waiting for expiry or changing the operator's anchors, and every issued grant behaves this way.

#### Result claim
- A network-reaching task runs on one executor, never as N-version, and its result carries a new integrity class (working name `network-attested`: signed by the node that fetched, and not verified). It is never reported as `agreed`. The next phase's lane may raise it. — **Reversibility:** one-way — a new class in a result type that requestors read is a public contract. Rationale: two honest nodes calling one endpoint can get different answers, so reporting them as `disagreed` would mark honest nodes, which CLAUDE.md forbids ("a mismatch marks the artifact, never the nodes").

#### One egress path
- One node-side fetch service. WASM guests reach it through a host import, and host-runtime apps (o2 #61) reach it through a protocol message. Both are checked against the same operator grant and host list, and both are recorded by the same egress tap. — **Reversibility:** costly — both callers and the tap bind to it. Rationale: one policy and one audit trail. This replaces #61's draft rule 2 ("a declared route marks every task non-sovereign") for traffic that goes through the node. A provider whose sandbox has its own route to the internet must still close it or declare it, per #61.

#### Decided autonomously
- [Placement] Q: 'Where does the grant check run?' → Selected: 'A new adapter composed inside the provenance-verified position, identical in fabric-node.ts and browser-node.ts' — internal composition, changed in two factory lines.
- [Naming] Q: 'How is a not-granted refusal named?' → Selected: 'A new arm of the existing named-refusal union, rendered by an exhaustive describe function with no default arm' — internal naming that follows the Phase 46 pattern.
- [Tests] Q: 'How is each criterion proved?' → Selected: 'Phase 46 pattern: a positive control per refusal, a watched mutation-ledger plant per guard with its signature read off a real run, restore by surgical inverse with cmp' — test shape only.
- [Metering] Q: 'Are fetch calls counted?' → Selected: 'Yes, as host calls in the existing grossHostCalls/usefulHostCalls metering, outside the compared digest' — follows verify.ts rule 3, and it is additive.

### Claude's Discretion
- The guest fetch mechanism is for the phase researcher to measure and the planner to choose (owner choice "Researcher decides"). The candidates are JSPI (`WebAssembly.Suspending`) with a capability refusal where it is missing, and a yield-and-re-enter guest ABI. Constraints: it must run on the Node tier and the browser tier from one code path. It must not depend on `Atomics.wait` or `SharedArrayBuffer` on the GitHub Pages tier, which has no COOP/COEP. A node that cannot supply the mechanism must not advertise the feature and must refuse such a task by name, as a capability mismatch.
- Exact identifiers (the new `Ability` value, the host-list field, the integrity class) are the planner's choice, within the vocabulary guard and Phase 46 §2's rule that a field names a wish and not a permission.

### Deferred Ideas (OUT OF SCOPE)
- **The integrity lane** for network-reaching results, for example record and replay of the fetched responses: the fetch is attested by the node that made it, and the computation over the recorded responses is verified by re-execution. This is the next phase.
- **The general byte-reproducibility declaration and a "cannot decide" comparison outcome.** CLAUDE.md describes both, but `packages/` has neither (measured 2026-11-20). They need their own requirement.
- **The direct `RTCDataChannel` exception in the `o2-webcontainer` prototype** (owner decision, 2026-11-19). It lives in the plugin repository, not here. It must be revisited before that plugin leaves prototype status.
- **o2 #58** (owner device pairing) and **#59** (a WebRTC-Direct listener on the Node tier). Not in this phase.
</user_constraints>

<phase_requirements>
## Phase Requirements

| ID | Description (REQUIREMENTS.md, v2.1 section) | Research Support |
|----|-------------|------------------|
| CAP-02 | The node operator grants network reach through a `Delegation` signed by the operator's key, with a new reach ability, naming the publisher key or module CID, the granted hosts and `expiresAt`, checked by `verifyChain`. Public tasks only. Decided only after the record is verified, so an unsigned-artifacts node never grants and an unlabelled task is never granted. Requestor sees only "not granted on that node"; the operator's log holds the reason. | §Grant mechanics (the `Delegation` has no scope field today; `parseDelegation` refuses a fourth ability; `verifyChain` cannot intersect hosts across links); §Composition (grant inside the provenance branch); §Audience split; Pitfalls 1–5 |
| CAP-03 | Exact HTTPS hosts in a new signed optional `NameRecord` field, spread-omitted; effective reach = declared ∩ granted; other hosts and non-HTTPS refused by name; wire round trip re-verifies via `SignedNameResolver.accept`. | §Signed host list (there are **three** codecs, not two: `payloadOf`, the JSON-line `encodeNameRecord`/`decodeNameRecord`, and the wire `nameRecordToValue`/`parseNameRecord`); signature-literal pin pattern |
| CAP-04 | One grant-checked fetch service; WASM guests via a host import; APP-02 apps via a protocol message; every request checked and in the egress manifest; a node that cannot supply the waiting mechanism does not advertise and refuses by name. | §The delegated question (measured; recommends transparent trap-and-replay); §Fetch service; §Egress; §Advertisement |
| CAP-05 | One executor; new integrity class; never `agreed`; a mismatch never marks honest nodes. | §Result class (`executeVerified` at one executor returns `agreed`, and `classifyAttestation` labels it `owner-attested`; the loop re-picks and speculates; checkpoint carry-forward rewrites to `agreed`) |
| APP-01 | `openAppEndpoint(protocol)` on both nodes; own protocol id; same admission, bounds and egress tap; fabric keeps serving; `/o2/` refused. #60's AC as written. | §App endpoint (inbound admission is **new work**: `PeerVerifier` gates selection only; per-peer limits and the tap are per-transport instance and must be shared) |
| APP-02 | Versioned message protocol for app RPC, blocks, discovery, identity, fetch; node holds every key; unknown version or op refused by name; in-tree plain-Web-Worker reference provider; guard against StackBlitz imports. #61's AC with rule 2 replaced by CAP-04. | §Host-runtime interface; checkpoint on what an app session presents to the grant check |
</phase_requirements>

## Project Constraints (from CLAUDE.md)

These are binding and the planner must check plans against them:

- **Commit with explicit paths** — `git commit -- <path> …`, never bare; read `git show --stat` afterwards. `git add` after each edit group, **never during a test run** (`discover-arm.node.test.ts` and `bench-attestation.node.test.ts` snapshot `git status --porcelain`).
- **Never `git stash`** or `git checkout --` a path you do not own.
- **Restore a planted mutation by the surgical inverse of your own edit**, then verify with `cmp` against a snapshot taken immediately before planting. The hunk count is an alarm, not a check.
- **Agents that plant must not run in parallel on shared source.** Disjoint `files_modified` is not enough. Give parallel agents disjoint plant targets, or run them sequentially. This phase's plants land in `protocol.ts`, `naming.ts`, `capability.ts`, the new grant adapter, the fetch service, `libp2p-transport.ts` and the factories, so the ledger work must be **sequential**.
- A whole-tree `tsc --noEmit` reports other agents' mid-edit files: re-run before diagnosing, and never "fix" a file outside your own list.
- **Read an exit code directly**: `EXIT=$?` on the next line, with no pipe and no `tail`.
- **Run vitest by project**: `npx vitest run --project node|aot|browser|e2e|perf`. A bare path fans out across all five. Run `aot` on its own.
- **Prefer a comparative reading to an absolute one.** Measure the process (`/usr/bin/time -p`), not the machine. Never write a span you did not measure.
- **A proof that cannot fail is not a proof**: plant, watch it go red, restore, record the observed text. A ledger `signature` is observed output, never predicted.
- **A comment is not a specification. Descoped is not satisfied; unmeasured is not met.**
- **Never put `request.cf` (wrangler dev) into a log, fixture, snapshot or committed file.** This applies if any Cloudflare spec is touched; none is expected.
- **Vocabulary guard**: `packages/node/src/banned-vocabulary.ts` bans five words. `vocabulary.node.test.ts` scans every tracked file, **including PLAN, SUMMARY and RESEARCH files**. Use *grant*, *warrant*, *capability chain*. The guard fired on Phase 46's own CONTEXT draft. Read `banned-vocabulary.ts:49-75` for the exact patterns before writing prose.
- **Contributions**: refused by default (sole authorship). There are no external dependencies to add (see Standard Stack), so no licensing question arises.
- **Deployment** is a separate gate. Nothing in this phase deploys.
- **GSD workflow**: edits go through `/gsd-execute-phase`.
- **Worktrees have no `node_modules`.** Phase 46 ran on the main tree for this reason (STATE.md, 2026-09-23 entry). `config.json` sets `use_worktrees: true`. The executor must either install in each worktree or run on the main tree as Phase 46 did, and must decide this explicitly.

## Summary

Phase 46 shipped a signed wish (`NameRecord.wantsNetworkReach?: true`) and a refusal. Phase 47 adds a grant, a fetch path and an honest result class, and it reuses almost every seam already in place. But six of the task's premises do not hold as written, and the planner must budget for each one.

1. **`Delegation` has no field that can hold hosts or a module/publisher scope.** Its signed payload is exactly `issuer, audience, ownerId, abilities (sorted), expiresAt` (`capability.ts:93-106`). The locked decision needs new signed optional fields, which is a second one-way door the CONTEXT does not list. The wire parser also refuses any ability other than the three that exist (`protocol.ts:1147-1149`).
2. **`verifyChain` cannot express attenuation of hosts.** It checks ability survival and `delegate` re-delegation only. An onward link could therefore *widen* the host list unless the grant verifier intersects hosts across every link.
3. **The grant cannot be composed "after provenance" with the same adapter on both node shapes.** Provenance is the identity function on a `runs-unsigned-artifacts` node, so a grant adapter inside it would grant from an unverified record. The adapter must be built only on the signed branch of the factory's existing ternary, with a refuse-all variant on the unsigned branch.
4. **`PeerVerifier` is not an inbound gate.** It decides whom the node *uses* (`verifiedPeers` feeds block sources and the record index). No `connectionGater` refuses an unverified inbound peer. The only inbound gate in the tree is relay reservation (`connectionGater.denyInboundRelayReservation`). #60's "a peer refused by PeerVerifier cannot reach the app endpoint" is new work, not inheritance.
5. **A second `Libp2pTransport` duplicates the per-peer bounds.** The outbound gate (`MAX_CONCURRENT_STREAMS_PER_PEER = 8`) and the inbound backlog budget are per instance. `constants.ts:288-322` sites the 8 below the muxer's `maxEarlyStreams` default of 10, which counts streams that arrive **before the receiver's `'stream'` listener attaches**, cumulatively; it is not a concurrency count. Past it the muxer aborts the whole connection. The file's own evidence is "the roadmap measured N=8 completing and N=12 aborting". **Inference, not measured:** two independent gates of 8 toward one peer can together exceed that ceiling inside the pre-listener window, so the app endpoint must not get a gate of its own. `EgressGuard` is likewise 1:1 with a transport. "Same bounds, same tap" therefore needs shared state, not a second copy.
6. **On the requestor side, one executor already yields `agreed`, and the label then becomes `owner-attested`.** `executeVerified` with one answering executor returns `status: 'agreed'`, and `classifyAttestation` returns `'owner-attested'` for `agreeing.length <= 1` (`quorum.ts:508`). That describes a sovereign map, not a fetch. The settlement loop also re-places on any non-`agreed` status, speculative copies are compared after settlement, and a checkpoint-carried shard is reported as `agreed` (`submit.ts:1663-1664`). Each of these must be closed for a network-reaching shard.

**The delegated question (guest waiting mechanism) — answered by measurement.** JSPI is on by default in Node 24.22 (also inside a `worker_threads` Worker) and in Chrome 157 (also in a Worker on a non-cross-origin-isolated page). The `--no-experimental-wasm-jspi` flag does **not** remove it on Node 24.22. It is **absent** in this host's Safari 26.2 engine. Firefox 153+ and Safari 27+ ship it per primary sources (cited, not measured). A third variant, **transparent trap-and-replay**, is a refinement of candidate (b) that needs no guest cooperation. The host import throws a sentinel when the response is not yet logged, the host awaits the fetch, and the guest is re-instantiated from its already-compiled `Module` and replayed with the response log. This was measured working on Node **and** on the Safari 26.2 engine that lacks JSPI. It keeps `ComputeThread` request/response one-shot, needs no change to `@bjorn3/browser_wasi_shim`'s synchronous `start`, and keeps `countingHostCalls` unchanged. It also produces, as a by-product, the response log the deferred integrity lane needs.

**Primary recommendation:** Build the guest fetch as **transparent trap-and-replay on the native `o2` ABI**, offered only to tasks the grant adapter has opened a session for. Put the grant adapter inside `guardModuleProvenance` on the signed branch only. Add the scope fields to `Delegation` with spread-omit and pin a pre-change signature literal, and intersect hosts across links. Add a fourth `VerificationResult` status for the single-run class and have `submitJob` break its loop on it, with no speculation, no commit-reveal and no checkpoint carry. For APP-01, share one per-peer limit object and one egress recorder across the fabric and app transports, and add an explicit inbound verdict check.

## Architectural Responsibility Map

| Capability | Primary Tier | Secondary Tier | Rationale |
|------------|-------------|----------------|-----------|
| Signed host-list declaration (CAP-03) | `@o2/core` `naming.ts` (signing payload) | `@o2/net` `protocol.ts` (wire codec) | The signature is a core fact; the wire carries it. All three codecs must agree. |
| Reach grant verification (CAP-02) | `@o2/core` (`capability.ts` + a new pure grant verifier) | — | A pure function of chain, anchors, module and clock. It needs no platform import, so it stays portable (`purity.node.test.ts`). |
| Grant decision at execution | `@o2/core` executor adapter, composed by both node factories | `@o2/node` / `@o2/browser` factories | The guards-wrap-`Executor` pattern. The composition must be identical on both tiers. |
| Fetch service (CAP-04) | `@o2/net` (beside `EgressGuard`; uses global `fetch`) | node factories (construction, operator log) | `fetch` is a global on Node 24 and in browsers, so the service is portable. The egress recorder lives in `@o2/net`. |
| Guest host import + replay loop | `@o2/core` `executor/wasm.ts`, `worker-executor.ts`, `task-run.ts` | `@o2/node` worker thread, `@o2/browser` `task-executor.worker.ts` | The kernel owns the import object (the sandbox). The thread port carries the extra response arm. |
| Single-run result class (CAP-05) | `@o2/core` `job/verify.ts`, `job/submit.ts` | `bin/agent.ts`, `bin/bench.ts`, `browser/demo/main.ts`, `net/reduce-*.ts` | The requestor derives the class from the signed declaration and never from what an executor reports. |
| App endpoint (APP-01) | `@o2/libp2p` `libp2p-transport.ts` | `@o2/net` `rpc.ts`/`egress.ts`; factories | The protocol id, bounds and gate live in the transport; admission uses the factory's `PeerVerifier`. |
| Host-runtime protocol (APP-02) | `@o2/net` (portable message codec) + `@o2/browser` (MessagePort host + reference Worker) | — | The codec must be testable in the `node` lane. The host and provider are browser-only. |
| StackBlitz guard | `@o2/node` `*.node.test.ts` (repo-scan guard) | — | Modelled on `purity.node.test.ts`, which already scans import specifiers across packages. |

## The Delegated Question: How a Synchronous Guest Waits for a Node-Side Fetch

### Measurements (this host, 2026-11-20)

| Probe | Result | How |
|---|---|---|
| Node `v24.22.0`, V8 `13.6.233.17-node.57`, no flags | `typeof WebAssembly.Suspending = function`, `promising = function`; a `Suspending` import awaiting a 20 ms timer returned `42` through a `promising` export in 21.9 ms | `probe.mjs` (scratchpad), `EXIT=0` |
| Same, with `--experimental-wasm-jspi` | identical | `EXIT=0`; `node --v8-options` lists `--experimental-wasm-jspi … default: --experimental-wasm-jspi` |
| Same, with `--no-experimental-wasm-jspi` | **still** `Suspending=function promising=function` | The flag does **not** switch JSPI off on this Node. **No Node-tier flag reproduces "mechanism missing".** |
| Node, inside a `node:worker_threads` `Worker` | JSPI works, result 42, worker exit 0 | `worker-probe.mjs` |
| JSPI misuse: a `Suspending` import reached through a **non**-`promising` export | throws `SuspendError: trying to suspend without WebAssembly.promising` | `nosuspend.mjs` |
| **A guest that catches**: `run() { try { return f(0) } catch_all { return 99 } }` (legacy EH opcodes), with `f` throwing the sentinel | **The guest swallows the sentinel and returns normally** (`returned=99 sentinelEscaped=false pendingSet=true`), identically on Node 24.22 and on JSC 26.2 | `swallow.js`, `EXIT=0` on both |
| `typeof new WebAssembly.Suspending(async () => 1)` | `object` | So `countingHostCalls` (which wraps only `typeof === 'function'` values, `guest-meter.ts:34-47`) would pass a `Suspending` through **uncounted**. |
| A synchronous import that throws a sentinel | unwinds the guest; the caller catches the identical sentinel object | `nosuspend.mjs`: `caught sentinel = true` |
| Chrome `157.0.8103.80` headless, page not cross-origin isolated | main: `Suspending=function promising=function crossOriginIsolated=false`; dedicated Worker: `Suspending=function promising=function SAB=undefined` | `page.html` via `--headless=new --dump-dom`. **A `typeof` probe only**: no suspension was run in Chrome. That JSPI *works* without SAB is measured on Node, not in Chrome. |
| macOS 26.2 system JavaScriptCore (`/System/Library/Frameworks/JavaScriptCore.framework/…/jsc`; installed Safari is `26.2`) | `Suspending=undefined promising=undefined`; `jsc --options` lists no JSPI option | `jsc.js` |
| **Trap-and-replay on JavaScriptCore 26.2** (no JSPI) | guest calling `o2.f` three times; result `20` after `runs=4` | `jsc-replay.js`, `EXIT=0` |
| Replay vs JSPI cost on a **tiny** guest (Node, 200 iterations, compiled `Module` reused) | k=1: 0.0151 vs 0.0129 ms/task; k=8: 0.0649 vs 0.0244; k=32: 0.2651 vs 0.0169; k=63: 0.5859 vs 0.0843 | `compare.mjs`; `/usr/bin/time -p`: real 0.32, user 0.34, sys 0.06 |

**Do not extrapolate the cost row.** It shows that replay is linear in the number of fetches k for an empty guest. For a real guest, replay costs about (k+1) × (instantiate + work up to the fetch). For a 1.43 MB Javy module that means re-running QuickJS start-up k+1 times, which was **not measured here** `[ASSUMED: ms-scale per replay]`.

### Browser support (cited, not measured unless stated)

| Engine | JSPI | Source |
|---|---|---|
| Chromium | Chrome/Edge **137+**; **measured present in Chrome 157**, including in a Worker without COOP/COEP | [caniuse wf-wasm-jspi](https://caniuse.com/wf-wasm-jspi); measurement above |
| Firefox | **153+**, all platforms, pref `javascript.options.wasm_js_promise_integration` (intent to ship, 2026-06-10) | [Mozilla dev-platform intent](https://groups.google.com/a/mozilla.org/g/dev-platform/c/8cOxM-dWaNs); caniuse lists 153+ |
| Safari macOS / iOS | **27+** per caniuse. The WebKit WWDC26 post (2026-06-08) says "Safari 27 beta adds support for WebAssembly JavaScript Promise Integration (JSPI)". **Measured absent in Safari 26.2's engine on this host.** WebKit bug 283054 still reads NEW (last modified 2025-12-02). Its status field lags the shipped feature, so a reader must not use it as the source of truth. | [WebKit WWDC26](https://webkit.org/blog/17967/news-from-wwdc26-webkit-in-saf), [caniuse](https://caniuse.com/wf-wasm-jspi), [WebKit bug 283054](https://bugs.webkit.org/show_bug.cgi?id=283054) |
| Playwright engines used by `--project browser` (chromium/firefox/webkit, `playwright@1.62.0`) | **Unknown**: Playwright browsers are not installed on this host | `ls ~/Library/Caches/ms-playwright` is empty |

### Can a Javy-built guest use either mechanism?

- A stock Javy artifact imports only from `wasi_snapshot_preview1` `[ASSUMED]`. The v2.1 spike recorded "9 imports" and that `poll_oneoff` is not among them (ROADMAP v2.1 block). **The full nine-import list is not recorded in `.planning/`**, so which nine, and that all nine are WASI, was not verified.
- Javy's built-in `Javy.IO.readSync`/`writeSync` take `(fd, data, offset, length)`. They accept **only fd 0 for reads and fds 1 and 2 for writes**; any other fd returns "Unsupported file descriptor" [CITED: docs.rs javy 7.0.0 `src/apis/stream_io/mod.rs`]. **So a stock Javy guest has no import designated for a host fetch.**
- Two routes exist, and **both are guest-side builds that are not in this repo**:
  - a custom Javy plugin that declares an `o2` fetch import `[ASSUMED: plugin API capable of this, not verified this session]`;
  - multiplexing a request over fd 2 and a response over fd 0 alongside the Lambda event, which is fragile.
- Either way the call into the host is **synchronous** (QuickJS host calls are synchronous), so the waiting-mechanism question is the same for Javy as for a native guest. **Both candidates can serve it**: JSPI by wrapping that one import, replay by throwing from it.

### Recommendation: transparent trap-and-replay (one code path, every engine)

**Why not candidate (b) as the owner wrote it.** A guest-cooperative yield ABI (the guest returns a pending-request record, and the host calls a resume export) requires every guest to be written as a resumable state machine. A C program lifted by elfconv, or QuickJS inside Javy, cannot yield from the middle of its stack without Asyncify-style rewriting. Trap-and-replay gives the host the same shape (stop, fetch, run again) with **no guest cooperation**, so it dominates (b).

**How it works.**
1. The grant adapter opens a fetch session for a granted task (below).
2. The kernel executor offers the `o2` fetch imports **only** when a session exists. The import object is the sandbox: an ungranted module that imports them fails at `instantiate`, naming the import (`wasm.ts` header).
3. Fetch import call i:
   - if the response log holds entry i, the import returns it synchronously (after checking that the request bytes equal the logged request i);
   - otherwise the import records pending request i and throws a module-private sentinel.
4. The executor catches the sentinel and hands request i to the session's fetch, which is grant-checked and recorded by the egress tap. It appends the response and re-instantiates the **already-compiled** `WebAssembly.Module`, replaying from `run` (native) or `_start` (WASI).
5. **A run in which any fetch went unanswered is discarded, however it ended.** This matters because a guest can catch the sentinel and return normally (measured, row above). The loop therefore keys on "was a request left pending", **never** on "did the sentinel escape". Once one request is pending, every later fetch call in that run throws again, without being recorded. Output written in that run is dropped.
6. The run that completes with nothing pending is the result. `hostCalls` is that final run's count, which includes every fetch call (the CONTEXT metering decision).

**Why this, and not JSPI, as the one mechanism:**

| Criterion | Trap-and-replay | JSPI |
|---|---|---|
| One code path, Node and browser | Yes — needs only "a throw unwinds the guest", measured on V8 and JSC | Yes where present; absent on Safari ≤26.x (measured) and Firefox ≤152 (cited), so a JSPI build needs a probe, a non-advertisement and a refusal arm |
| `Atomics.wait` / `SharedArrayBuffer` | Not used | Not used. Present in a Chrome Worker where `SharedArrayBuffer` is undefined (a `typeof` check); suspension itself measured on Node only |
| A guest that catches the sentinel | Handled: the run is discarded because a request is pending (measured on V8 and JSC) | Not applicable |
| Worker boundary (`ComputeThread`) | Stays one-shot: the worker answers "needs fetch i"; the main thread fetches and re-posts with the log. **No mid-task message pair.** | Needs a new **mid-task** request/reply pair, worker → main → worker, while the guest is suspended |
| WASI arm (`@bjorn3/browser_wasi_shim` `start` is synchronous) | Unchanged: the sentinel propagates out of `wasi.start` like any non-exit exception | `_start` must be wrapped in `promising`, so the shim's synchronous `start` and its exit-code handling must be re-done |
| `countingHostCalls` | Unchanged (plain functions) | A `Suspending` is an `object`, measured, and passes through uncounted. The count must move inside the async function. |
| Determinism requirement | The guest must reach request i identically on each replay. The native ABI sees only input and partition. WASI clock and entropy are already pinned (`wasi-executor.ts:46-48`, `PINNED_WASI_FUNCTIONS`). A divergent request i is refused by name. | None |
| Cost | (k+1) × (instantiate + prefix); needs a per-task fetch cap | One run |
| Integrity lane (next phase) | The response log **is** the record half of record-and-replay; another node can re-run the guest over the same log | Needs the log built separately |

**What the planner must build for it:**
1. A guest ABI for fetch on the native `o2` namespace. This is a **checkpoint:decision**, because it is a contract with module publishers. A proposal: `o2.fetch(req_ptr, req_len) -> i32` (response length) and `o2.fetch_read(ptr, len) -> i32`. The request and response are DAG-CBOR `{url, method, headers, body}` / `{status, headers, body}`.
   - **A refused fetch ends the task. It does not return an error code to the guest.** A guest can write any value it receives into its output, and the output goes to the requestor. A "host not granted" code would therefore hand the requestor the operator's host policy, which the audience split forbids. Ending the task lets the refusal be split as SC2 requires: the requestor's text says "not granted on <node>", and the operator log names the host and the delegation. It also makes "refused before any request leaves the node" true by construction for that request.
   - Ordinary network outcomes (an HTTP 404, a timeout, a CORS failure on the tab) are facts about the remote host, not about node policy. They may reach the guest as the response or as a fixed error shape. **checkpoint:decision**: which outcomes the guest sees and which end the task.
2. `WasmExecutor` gains an optional per-task fetch session. With one, it runs the replay loop internally (inline use). In the worker, `runTask` returns a new `WorkerTaskResponse` arm, "needs fetch i" with the request bytes, and `WorkerTaskRequest` gains the response log. `WorkerExecutor` drives the loop on the calling thread and arms its deadline **once per task**, not per post, because `DEFAULT_TASK_DEADLINE_MS = 10_000` (`worker-executor.ts:89`) must bound the whole task including fetch waits.
3. Caps, each a stated configuration choice: fetches per task, bytes per response, and total log bytes. Each refusal is named.
4. A divergence check: request i on a replay must equal logged request i, byte for byte, or the task is refused as "guest is not replay-stable". The check is recorded in host state and acted on after the run. It must not be raised as an error from inside the import, because a guest `catch_all` would swallow it (Pitfall 6a).
5. The WASI arm: **checkpoint:decision**. Either offer the same `o2` fetch namespace to WASI modules that import it (`WasiExecutor` supplies a second namespace; `AbiExecutor` already routes on the presence of `wasi_snapshot_preview1`, `abi-router.ts`), or refuse a network-reaching WASI module by name in this phase and leave the Javy route to the Lambda track. **Recommend the refusal** in Phase 47. CAP-04 is met on the native ABI, and a stock Javy guest has no import to call anyway.
6. The capability clause. Under replay every engine supplies the mechanism, so "a node that cannot supply it" is reached by a node constructed **without** a fetch service: the seed server, a node whose operator configured no reach anchors, or a `runs-unsigned-artifacts` node. That node does not advertise the feature and refuses a declaring task as a capability mismatch. **checkpoint:decision**: confirm this reading with the owner, because the CONTEXT pictured the mismatch as "engine lacks JSPI".

**If the planner overrides and picks JSPI:**
- Add an injectable probe. No Node flag switches JSPI off, so a test can only simulate a missing mechanism by injection.
- Add a mid-task `ComputeThread` message pair.
- Wrap `promising(_start)` in the WASI arm.
- Move the host-call count inside the async import.
- Refuse on Safari ≤26.x and Firefox ≤152 tabs.
- Accept that this host's own Safari would be refused.

## Standard Stack

**No new external package is needed.** Everything is a platform built-in or already in the tree:

| Facility | Where | Purpose |
|---|---|---|
| `WebAssembly` (`compile`, `instantiate` from a `Module`, `Module.imports`) | V8/JSC/SpiderMonkey built-in | The replay loop re-instantiates a compiled `Module` |
| `fetch` with `redirect: 'error'`, `credentials: 'omit'`, `AbortSignal.timeout` | Node 24 global (undici) and browsers | The fetch service |
| `MessageChannel` / `MessagePort` / `Worker` | browsers | APP-02 transport, reference provider |
| `@noble/curves` ed25519 (existing) | `capability.ts`, `naming.ts` | Grant signatures, unchanged |
| `encodeCanonical` / `decodeCanonical` (existing, DAG-CBOR) | `@o2/core` | Fetch request/response and host-runtime message bodies |

## Package Legitimacy Audit

Not applicable. This phase installs no external package. The audit seam was not run, because there is nothing to check.

| Package | Registry | Age | Downloads | Source Repo | Verdict | Disposition |
|---------|----------|-----|-----------|-------------|---------|-------------|
| (none) | — | — | — | — | — | — |

**Packages removed due to [SLOP] verdict:** none. **Packages flagged [SUS]:** none. **Explicitly forbidden by APP-02:** anything from StackBlitz (`@webcontainer/*`, `@stackblitz/*`) under `packages/`.

## Architecture Patterns

### System Architecture Diagram

```
 requestor (submitJob)                                serving node (FabricNode | BrowserNode)
 ─────────────────────                                ─────────────────────────────────────
 JobSpec.moduleRecord.wantsNetworkReach ──┐
   └─ true ⇒ requiredFeatures += REACH    │   exec(task)    ┌───────────────────────────────┐
      redundancy forced to 1, no specul.  ├────────────────▶│ CountingExecutor              │
      no commit-reveal, no checkpoint     │                 │  guardSovereignty  (DATA-09)  │
                                          │                 │   guardNetworkReach (CAP-01:  │
 VerificationResult                       │                 │     sovereign+declared⇒refuse)│
   'network-attested' (one executor) ◀────┤   outcome       │    verified(abi):             │
   never 'agreed', never compared         │                 │     signed node:              │
                                          │                 │      guardModuleProvenance    │
                                          │                 │       └▶ grantReach ──────────┼─▶ operator log
                                          │                 │          (label==='public',   │   (bounded; host,
                                          │                 │           verify reach chain, │    delegation)
                                          │                 │           declared∩granted)   │
                                          │                 │          opens FetchSession   │
                                          │                 │           └▶ AbiExecutor      │
                                          │                 │     unsigned node:            │
                                          │                 │      refuse-if-declared       │
                                          │                 └──────────────┬────────────────┘
                                          │                                │ guest calls o2.fetch(i)
                                          │                 log has i? ─yes─▶ return response i
                                          │                    │no
                                          │                 throw sentinel ─▶ executor catches
                                          │                                   │
 host-runtime app (APP-02)                │                 FetchService.fetch(request, session)
  Worker ── MessagePort ─▶ HostRuntime ───┼──(fetch op)───▶  https only? host ∈ effective? caps?
   {v, op, id, …}           (page side)   │                   redirect:'error', credentials:'omit'
                                          │                   EgressGuard.record(host, bytes)  ──▶ egress manifest
                                          │                   sovereign-byte scan of the body
  app RPC ─▶ openAppEndpoint('/spic/…') ──┼─▶ Libp2pTransport{protocol} ─▶ shared PeerLimits
                                          │      inbound: verifier.verify(from) before handler
                                          │      outbound: shared EgressGuard tap
```

### Pattern 1: Grant placement, inside the signed branch only

**What:** Today both factories compute `provenance` with a ternary over `trustAnchors` (`fabric-node.ts:2844-2855`, `browser-node.ts:2210-2221`) and compose:

> `const counter = new CountingExecutor(guardSovereignty(guardNetworkReach(provenance(abi)), sovereignty))` — `fabric-node.ts:2934`, and byte-identical at `browser-node.ts:2540` [VERIFIED: both lines read this session]

`guardModuleProvenance` calls `inner.execute(task)` only after `provenance.resolver.accept(record, provenance.now())` succeeds **and** the signed CID equals `task.moduleCid` (`module-provenance.ts:139-155`). So anything composed **inside** it sees only verified records. On `'runs-unsigned-artifacts'`, `provenance` is `(inner) => inner`.

**Do this.** Change only the ternary, so the composition line itself is untouched:

```typescript
// Sketch — names are the planner's; the shape is the point.
const verified =
  anchors === 'runs-unsigned-artifacts'
    ? (inner: Executor): Executor => refuseDeclaredReach(inner)          // never grants; a declaring task is refused "not granted"
    : (inner: Executor): Executor =>
        guardModuleProvenance(
          grantReach(inner, { grants, operatorKeys, nodeKey, now: () => Date.now(), sessions, log }),
          { resolver: new SignedNameResolver(anchors), now: () => Date.now() },
        )
const counter = new CountingExecutor(guardSovereignty(guardNetworkReach(verified(abi)), sovereignty))
```

The unsigned-node case is then a tested refusal (SC2 "a node that runs unsigned modules") with no grant code reachable. `guardNetworkReach`'s docblock (lines 36-46) must be amended to say that the grant now exists and sits inside provenance, which is exactly the moment its comment says its ordering argument "stops holding".

**How the decision reaches the import object.** A dispatcher must not be able to fill it in. Do **not** add a field to `Task`: `Task` is wire-shaped and dispatcher-supplied (`ports.ts:52-94`). Instead:
- `grantReach` creates a **fresh task object** (`{ ...task }`);
- it registers `sessions.open(freshTask, effectiveHosts, grantExpiresAt)` in a `WeakMap<Task, FetchSession>`;
- it calls `inner.execute(freshTask)` and closes the session in a `finally`;
- the kernel executors are constructed with the same `sessions` registry and look up `sessions.get(task)`.

Object identity cannot be forged across the wire `[ASSUMED: design recommendation; not an existing pattern in the tree]`.

### Pattern 2: Reach grant on `Delegation`

The verbatim current format:

> `export type Ability = 'execute' | 'read' | 'delegate'` — `capability.ts:79`
>
> `Delegation { readonly issuer: PublicKeyHex; readonly audience: PublicKeyHex; readonly ownerId: string; readonly abilities: readonly Ability[]; readonly expiresAt: number; readonly signature: string }` — `capability.ts:82-90`
>
> `payloadOf` value: `{ issuer, audience, ownerId, abilities: [...delegation.abilities].sort(), expiresAt }` — `capability.ts:93-106`
>
> `export const MAX_CHAIN_DEPTH = 8` — `capability.ts:255` [VERIFIED: read this session]

**Required changes:**

1. Add the new ability literal, for example `'reach'`. The planner chooses the name, within the vocabulary guard.
2. Add **optional signed scope fields** to `Delegation`, for example a granted host list and a subject (`moduleCid` or a publisher key). Spread-omit them in `payloadOf` exactly as `naming.ts:206-208` does, so every existing delegation hashes byte-identically.
3. **Pin it with a literal.** Capture the signature of a fixed-seed delegation by running `delegate` from `capability.ts` as it stands at **HEAD `120550c1`** (before the change), and assert `.toBe('<literal>')`. This is the lesson of Phase 46's verification: comparing two outputs of today's code proves nothing (`naming.test.ts:380-420` documents the route).
4. Change both halves of the delegation wire codec: `delegationToValue` (`protocol.ts:1126`) and `parseDelegation`, whose allow-list is hard-coded today:

   > `const parsed: ('execute' | 'read' | 'delegate')[] = []` / `if (ability !== 'execute' && ability !== 'read' && ability !== 'delegate') return null` — `protocol.ts:1147-1149` [VERIFIED]

   A reach chain is held in the node's configuration rather than sent in an `exec` request. But the type is shared, and a field added to the type and the payload and not to the codec is the bug this repo has already shipped once. Add a round-trip case that re-verifies with `verifyChain`.
5. Add a **grant verifier** (pure, in core) that calls `verifyChain(chain, { ownerKey: operatorKey, ownerId, audience: nodeKey, ability: <reach>, now })`. It then:
   - requires every link to carry a host list;
   - computes **granted = the intersection of every link's hosts** (attenuation; an onward link cannot widen);
   - requires the subject of every link to match the verified record: `moduleCid` equals `task.moduleCid`, or the publisher equals `record.delegation?.root ?? record.signer`. **checkpoint:decision**: which key counts as "publisher" when a record is signed by a delegate under an anchor;
   - computes **effective = declared ∩ granted**;
   - refuses on an empty set.
6. **`ownerId` for a reach chain is a signed, one-way choice** (**checkpoint:decision**). `verifyChain` requires every link's `ownerId` to equal `options.ownerId` (`capability.ts:335-337`). The recommendation is the operator's own key hex, because the resource being delegated is that operator's egress.
7. **Where operator anchors live.** No operator-key option exists on either factory today. `trustAnchors` is the build-authority anchor set and must not be conflated with it (`fabric-node.ts:461-504`). Add a new option, mirrored on both factories and on `bin/agent.ts`, for example `reachGrants: { operatorKeys, chains } | 'grants-no-reach'`. Use the repo's named-absence idiom: `trustAnchors` is "Required, with no `?` and no default" (`fabric-node.ts:469`). Keys and chains reach a node from a file, never from argv (`fabric-node.ts:431-436` explains why argv is world-readable).
   - **Node tier:** the operator signs offline with `delegate(issuerPrivateKey, fields)` (`capability.ts:109-117`), using a key from a file. `bin/agent.ts` reads the chain from a file named by a flag. Only public keys may appear on argv.
   - **Browser tier:** the operator of a tab is the person whose device it is. Their owner key is minted `extractable: false`, which is why `delegateWith(signer, fields)` exists (`capability.ts:164-215`). The grant is therefore signed **ahead of time** through `delegateWith`, because `CapabilitySupplier`-style synchronous paths cannot await a signature (`capability.ts:180-186`). It reaches `BrowserNodeOptions` as an option supplied by the page that starts the node, as `trustAnchors` is (`browser-node.ts:245-290`). The GitHub Pages demo passes the named absence, so no visitor's tab grants reach unless that visitor's own page code signs a grant.

### Pattern 3: Signed host list on `NameRecord` — three codecs, not two

`NameRecord` crosses **three** hand-written forms, and each must change together:

| Form | Encode | Decode | Existing test template |
|---|---|---|---|
| Signing payload | `payloadOf` (`naming.ts:180-213`) | — (re-hashed by `accept`) | `naming.test.ts` CAP-01 cases (`:338-376`) |
| JSON line (operator file, `tools/aot`) | `encodeNameRecord` (`naming.ts:247-285`) | `decodeNameRecord` (`naming.ts:~330-400`) | `naming.test.ts:422-443` |
| Wire | `nameRecordToValue` (`protocol.ts:1079-1104`) | `parseNameRecord` (`protocol.ts:1161-1225`) | `protocol.test.ts:122` (delegated), `:173` (network reach) |

Rules carried from Phase 46 and verified in source:
- Spread-omit an absent field.
- Present-and-malformed refuses the **whole** record (`parseNameRecord`'s rule, `protocol.ts:1172-1174`).
- The round trip must re-verify with `SignedNameResolver.accept`.

**Canonical form (checkpoint:decision, one-way):**
- lower-case ASCII hostnames;
- no scheme, port, path, userinfo or wildcard;
- IP literals and `localhost` refused;
- deduplicated and **sorted inside `payloadOf`** as `abilities` already are (`capability.ts:100`), so two signers listing the same hosts sign the same bytes;
- non-empty when present;
- valid only beside `wantsNetworkReach: true`; refuse the record otherwise. A host list without the wish is meaningless.

**Pins (SC3):**
- The existing literal at `naming.test.ts:416-419` (captured from `707ec0e`, no reach fields) must stay green unchanged. It already proves "absent hosts hash as before".
- Add a **second literal**: a `wantsNetworkReach: true` record without the host field, signed by `naming.ts` at HEAD `120550c1`. It proves that a Phase-46-era declaring record still verifies.

### Pattern 4: The fetch service

One object per node, portable (`@o2/net`), constructed by the factory with the node's `EgressGuard`, the operator log and the caps. Per request:
1. A live session exists, and the grant has not expired at request time (re-check `expiresAt`, because a grant can expire mid-task).
2. `new URL(request.url)` parses; `protocol === 'https:'`, otherwise refuse "not HTTPS". This rule depends on nothing node-side, so it may be shown to the requestor in full.
3. The hostname is in the session's effective set. Otherwise refuse. If the host is not in the **declared** set, the requestor may be told so (declared hosts are public, inside the signature). If it is declared but not **granted**, the requestor sees only "network reach not granted on <node>", and the host and delegation go to the operator log.
4. Scan the request body with `EgressGuard.violationIn`, as frames are scanned today (`egress.ts`), and refuse a registered sovereign payload.
5. `fetch(url, { redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(…) })`. Measured on Node: `redirect: 'manual'` returns `type=basic status=302` **with a readable `location`**. Browsers return an unreadable `opaqueredirect` `[ASSUMED: Fetch Standard behaviour, not fetched or measured this session]`. `'manual'` therefore behaves differently per tier, and `'error'` is the single code path. Measured: Node rejects with `TypeError … unexpected redirect`.
6. Cap the response bytes while reading, and record `{ to: 'https://<host>', bytes }` in the **same** `EgressGuard` entries the RPC frames use.
7. **Tier asymmetry to state, not hide:** the browser tier is bound by CORS and the Node tier is not, so a granted host can be reachable from a `FabricNode` and unreachable from a tab. Report it as a per-tier fetch failure, named, never as "not granted" `[ASSUMED: Fetch Standard CORS; not fetched or measured this session]`.

### Pattern 5: The single-run result class (CAP-05)

The verbatim current unions:

> `VerificationResult` arms: `status: 'agreed'` (`verify.ts:171`), `status: 'disagreed'` (`:236`), `status: 'insufficient'` (`:266`)
>
> `AttestationStrength = 'owner-attested' | 'owner-domain' | 'single-issuer' | 'independent'` (`quorum.ts:132-136`); `if (agreeing.length <= 1) return 'owner-attested'` (`quorum.ts:508`)
>
> `ShardEnding = 'agreed' | 'disagreed' | 'no-untried-node' | 'generations-spent' | 'never-placed' | 'carried-from-checkpoint'` (`submit.ts:734-758`) [VERIFIED]

**Build:**
- Add a fourth `VerificationResult` arm, for example `status: 'network-attested'`. It carries `resultCid`, `output`, the one executor as an `AgreeingReplica` (`nodeId` and `attestation`), `failures`, and the fuel, exec-ms, host-call and peak-memory fields with gross equal to useful.
- Add a matching `ShardEnding`.
- **Derive the class on the requestor from the signed declaration** (`JobSpec.moduleRecord?.wantsNetworkReach`, `submit.ts:303`), never from what an executor reports. This follows `classifyAttestation`'s own rule: "A caller that could *declare* a result independently verified would eventually declare one that was not" (`quorum.ts:498-503`).

**Close each of these in `submitJob` for a declaring module:**

| Behaviour today | Where | Required for a network-reaching shard |
|---|---|---|
| Placement takes `redundancy` nodes | `requestFor(..., spec.redundancy)` | Force 1 |
| Commit-reveal when `label === 'public'` and ≥ `MIN_CEREMONY_REPLICAS` | `submit.ts:3318-3324` | Never (it would be a one-replica ceremony anyway; keep it explicit) |
| Loop continues on any status other than `agreed` with replicas ≥ redundancy, or `disagreed` | `submit.ts:3397-3437` | Break on the new status. **A re-pick after an answer would be a second fetch** |
| **Silence**: the lease lapses, `leases.reap` runs, then `placeAgain` puts the shard on a second node | `submit.ts:3412-3417`, then `:3426-3437` | The first node may **still be fetching**. A second generation means a second set of requests from a second operator's IP |
| **Failure**: an answered-but-failed generation is surrendered and re-placed | `submit.ts:3407-3411`, then `:3426-3437` | Requests may already have left before the failure, so a re-place is a repeat fetch |
| Speculative straggler copy | `submit.ts:3335-3345`, `compareOutstanding` (`:3527`) | Disable (`speculation = null`). A late copy compared afterwards would set `disagreed: true` on an honest pair |
| Receipt via `receiptFor` → `classifyAttestation` | `submit.ts:3473-3486` | Do not call. One executor would be labelled `owner-attested`, which is false |
| Checkpoint carry-forward reports `status: 'agreed'` at `replicas: 0` | `submit.ts:1663-1664` | Do not checkpoint a network-attested result, or carry its class. Otherwise a resumed job converts it to `agreed` |
| `JobResult.complete` is true only if every shard `agreed` | `submit.ts:~994` | **checkpoint:decision**: whether a job of network-attested shards is `complete` |

**checkpoint:decision — "executed once" under silence and failure.** SC5 says the result "is executed once". The two rows above make that false unless the loop is limited to **one generation** for a declaring module, at the cost of losing that shard when its one node goes silent. The honest alternative is **at-least-once execution, stated openly**: re-placement is allowed after silence or failure, the class records how many generations ran, and only one answer is ever reported, never compared. The planner must not pick silently. Recommend one generation, with the shard ending `insufficient` and named, because a repeated external request is a side effect the requestor did not ask for.

**Consumers to update** (count of `status === 'agreed'|…` sites in non-test files, from grep): `submit.ts` 16, `mutation-ledger.ts` 7, `browser/demo/main.ts` 7, `bin/agent.ts` 5, `bin/bench.ts` 4, and 1 each in `net/reduce-sovereign.ts`, `net/reduce-job.ts`, `demo/src/job.ts`, `core/executor/task-worker.ts`. A `switch` gets a compile error; an `if (status === 'agreed')` does **not**, and silently treats the new class as a failure. Review each one.

**The "signed by the node that fetched" clause.** A node with no certificate builds `attestor = 'signs-nothing'` (`fabric-node.ts` near the composition), and its results carry `'signed-by-nobody'`. **checkpoint:decision**: may an unenrolled node serve a network-reaching task? Recommend **no**: refuse by name, and do not advertise. Otherwise the class's own definition is false for that node.

### Pattern 6: App endpoint (APP-01)

- `Libp2pTransportOptions.protocol?: string`, defaulting to `O2_RPC_PROTOCOL` (`'/o2/rpc/1.0.0'`, `libp2p-transport.ts:104`) [VERIFIED]. Replace the three uses: `handle` (`:323-324`), `dialProtocol` (`:422`) and `unhandle` (`:553`). **Keep exactly two `runOnLimitedConnection: true` literals in the file**: `relayed-job.node.test.ts` counts them and requires two (comment at `:384-398`).
- **Share per-peer limits across transports on one libp2p node.** Pass one shared limits object, holding the gates map, the queue and the inbound backlog map, to every transport the node starts. The constants are `MAX_CONCURRENT_STREAMS_PER_PEER = 8` (`constants.ts:326`), `MAX_INBOUND_MESSAGES_IN_FLIGHT_PER_PEER = 4` (`:287`), `MAX_QUEUED_SENDS_PER_PEER = 256` (`:341`) and `MAX_INBOUND_MESSAGE_BYTES = 8_388_608` (`:248`) [VERIFIED]. The muxer ceiling of 10, which aborts the whole connection, is documented at `constants.ts:288-322`.
- **Share the egress recorder.** Add a method such as `EgressGuard.tap(inner: Transport): Transport`. It returns a decorator that records into the **same** entries and scans against the **same** guarded payloads, and the app `RpcEndpoint` is built over it. Do not build a second `new EgressGuard(...)`: that would give a second manifest, and the AC is "appears in the egress manifest".
- **Inbound admission is new, and `verify()` alone is the wrong predicate.**
  - What the source does (read this session):
    - `PeerVerifier.verify(peerId)` (`peer-verifier.ts:680-708`) **never checks for an empty issuer set**. It asks the peer for its records over the fabric endpoint (`:749`) and then checks the certificate with `verifyCertificate(certificate, this.#trustedIssuers, …)` (`:813`).
    - The module header states that `verifyCertificate` "refuses against an empty anchor set" (`peer-verifier.ts:50-51`).
    - The open posture lives only in the `verifiedPeers` getter: `if (this.#trustedIssuers.size === 0) return this.#peers()` (`:515`).
  - **So gating the app endpoint on `verify(from).ok` would refuse every caller on every node that pins no issuers**, which is the default node. It would also send an RPC per new caller.
  - **Build a new public method on `PeerVerifier`**, for example `admitsInbound(peerId): Promise<boolean>`, that copies `verifiedPeers`'s posture: true when the issuer set is empty, otherwise `(await this.verify(peerId)).ok`. The app endpoint delivers a request only when it resolves true. Do not "fix" `verifiedPeers`'s early return (`peer-verifier.ts:500-512` explains why).
  - Expect a fail-closed window between connect and verdict. `verify` is memoised and asks over the fabric endpoint, so a caller that tries the app protocol before its verdict settles waits for it rather than being dropped.
- A protocol id starting with `/o2/` is refused by name, with a thrown named error, before `handle`.
- One `RpcEndpoint` per protocol. Two endpoints over one transport would see each other's frames and collide on request ids (`fabric-node.ts:441-444`).
- **Egress-slice contamination** (pitfall): `sliceManifest` windows by entry **index** (`submit-with-egress.ts:131-151`), so app frames and fetch entries recorded during a job land in that job's slice. No production code reads `entries[].to` beyond totals (grep), so the risk is attribution in the manifest, not a crash. Document it.

### Pattern 7: Host-runtime interface (APP-02)

- **Message codec in `@o2/net`** (portable, tested in the `node` lane):
  - `{ v: 1, id, op, …args }` request and `{ v: 1, id, ok, … }` reply, with structured-clone-safe values and transferable `Uint8Array`s;
  - parse every field, as `parseRequest` does;
  - an unknown `v` is refused "unsupported protocol version";
  - an unknown `op` is refused "operation not in the protocol". An op naming a secret key, or any value that is not plain data such as an `RTCDataChannel`, falls in the same arm.
- **Ops mapped to existing node APIs:**

  | Op | Backed by |
  |---|---|
  | app `serve` / `request` | APP-01 `openAppEndpoint` |
  | `block.get` / `block.put` | `FetchingBlockstore` (`net/src/block.ts:53`), verify on fetch |
  | `providers` / `recordsFor` | `RecordIndex` (`core/src/discovery.ts:425-432`), `discoverCandidates` (`net/src/discover-candidates.ts:208`) |
  | `whoami` | node peer id or node key |
  | `verifyChain` | `capability.ts:307` |
  | `fetch` | the CAP-04 service |

- **Publishing app features** would need `CapabilityRecord.extensions`, which is a signed seam (`fabric-node.ts:1376-1381`). It is **not** in #61's AC. Recommend leaving it out of v1 and having the codec refuse it by name.
- **`delegate`** (the node signs on the app's behalf) must **never** mint the reach ability, or an app grants itself egress. If it is included, restrict it to an allow-list of abilities and test that the reach ability is refused.
- **Host** in `@o2/browser`: one `MessagePort` per runtime, owned by the page-side node. **Reference provider**: a plain module Worker in `packages/browser/src/`, beside `task-executor.worker.ts` and `worker-factory.ts`, exercised in the `browser` lane.
- **Guard**: a `*.node.test.ts` in `packages/node/src` modelled on `purity.node.test.ts`. Scan every file under `packages/` for import specifiers, `import()` calls and `require` matching `@webcontainer/` or `@stackblitz/` (or the string `stackblitz` in a specifier). Also scan every `packages/*/package.json` dependency map. Plant: add a fake import and watch it go red.
- **checkpoint:decision — what an app session presents to the grant check.** An app has no `NameRecord`, no task and no label, and the CONTEXT says one grant check governs both paths. Recommendation: the page code that starts the provider (trusted page code, not the app) attaches the app's **signed `NameRecord`**. It is verified with the node's `SignedNameResolver`, so the same declaration (`wantsNetworkReach` plus hosts) and the same operator chain apply. The session label is fixed to `public` by that page code, never by the app. With no record attached, fetch is refused "not granted". **Until the owner rules, the app fetch op must refuse.**
- **#61's comment addenda (rule 5, "no code path posts an `RTCDataChannel` to a Worker… a guard enforces this").** The owner deferred rule 5 for the plugin prototype. Whether the in-repo guard is in "the AC as written" is an **open question**. A cheap, sound in-repo proof is that the codec refuses a non-plain value by name. A source-scan guard over `postMessage(` transfer lists is possible but brittle.

### Pattern 8: Advertisement (CAP-04)

`CapabilityRecord.features: readonly string[]` (`discovery.ts:172`) is published empty on both tiers today (`fabric-node.ts:1410`, `browser-node.ts:1213`). `discoverExecutors` excludes a node missing a `requiredFeatures` entry with `kind: 'missing-features'` (`discovery.ts:672-677`).
- Advertise one feature string, for example `o2:network-reach/1` (**checkpoint:decision**, because it is signed into every capability record), **iff** the node has a fetch service, reach anchors configured, a certificate, and is not `runs-unsigned-artifacts`.
- The requestor adds it to `requiredFeatures` when the module declares reach. Today nobody passes `requiredFeatures`: `discover-candidates.ts:74-78` says "callers pass none". The three callers of `discoverCandidates` are `bin/agent.ts:2481`, `bin/bench.ts:1558` and `browser/demo/main.ts:1572`. Set the feature in one place, either a helper all three call or a field `discoverCandidates` derives from the module record, so the three cannot drift. Update that docblock in the same plan.
- A node without it refuses a declaring task by name as a capability mismatch, which is distinct from "not granted".
- Adding a string to `features` changes no format.

### Anti-Patterns to Avoid

- **Granting inside `guardNetworkReach`.** It reads an unverified record, which its own docblock forbids for grants.
- **A `Task` field carrying the grant.** Dispatchers fill `Task` fields.
- **`Delegation` scope added to the TS type and `payloadOf` but not the wire codec**, or the reverse.
- **Comparing two signatures made by today's code** to prove "byte-identical when absent". Pin a literal from HEAD before the change.
- **Reading `verifiedPeers` as an inbound gate.** It is a selection gate.
- **A second `EgressGuard` or a second limits object per app transport.**
- **`redirect: 'manual'`.** It behaves differently per tier.
- **Re-dispatching a network-reaching shard after it answered.** That is a second fetch.

## Don't Hand-Roll

| Problem | Don't Build | Use Instead | Why |
|---------|-------------|-------------|-----|
| Chain verification for reach grants | a new signature walker | `verifyChain` plus a host-intersection layer | Its link, expiry, depth and audience rules are already tested, and failures are indexed |
| Record verification before granting | a second resolver call in the grant adapter | compose inside `guardModuleProvenance` | `accept` adds rollback protection and the CID check (`module-provenance.ts:26-39`) |
| URL parsing and scheme check | regex | `new URL()` and `url.protocol`/`url.hostname` | IDN, case and userinfo edge cases |
| Redirect handling | a manual `Location` follower | `redirect: 'error'` | A redirect leaves the granted host |
| Wire framing for the app protocol | new framing | `Libp2pTransport` + `RpcEndpoint` with a `protocol` option | NET-08/09 bounds, the relayed-path refusal and chunking are already there |
| Egress record | a parallel log | `EgressGuard` entries (one recorder) | One manifest, plus the sovereign-byte scan |
| Bounded operator log | an ad hoc array | the `ADMISSION_LOG_LIMIT = 64` pattern (`fabric-node.ts:948-967`) | "an unbounded array is a leak with a good justification attached" |
| WASM test guests | a WAT toolchain (none installed: `wat2wasm`, `wasm-tools`, `wasm-opt`, `javy` all absent) | hand-assembled bytes in `core/src/executor/fixtures.ts` (`uleb`, `sleb`, `section`, `build`); add a data segment (section 11) for the request bytes | Fixtures are asserted with `WebAssembly.validate` |

## Common Pitfalls

### Pitfall 1: The grant reads an unverified record on the unsigned node
**What goes wrong:** One `grantReach` composed at the `provenance(...)` position runs unverified on `runs-unsigned-artifacts`. **Avoid:** build it only inside the signed branch, and put a refuse-if-declared adapter on the other. **Warning sign:** a test of an unsigned node with a public declaring task succeeding.

### Pitfall 2: Host widening by an onward link
**What goes wrong:** An operator-to-fleet link grants `a.example`; the fleet-to-node link lists `a.example, b.example`; `verifyChain` passes. **Avoid:** intersect hosts across every link. **Test:** a two-link chain whose second link widens the list, with the widened host refused.

### Pitfall 3: `parseDelegation` drops the new ability
A delegation with the reach ability fails to parse (`protocol.ts:1149`), and the failure surfaces as "no capability" rather than as a codec gap. Extend both halves and round-trip.

### Pitfall 4: The audience leak
**What goes wrong:** A requestor-facing reason contains the granted host list, the delegation signature or the operator key. That makes the refusal an oracle for node-side policy. **Avoid:** two strings per refusal, one from an exhaustive describe for the requestor and one for the operator. Make the refusal union carry both. **Test:** assert that the `RemoteExecutor`-side reason **does not contain** each secret-ish value **and** that the operator log **does**. A positive and a negative assertion, never only the absence.

### Pitfall 5: The unlabelled task
`task.label` is optional (`ports.ts:73`; `Sovereignty = 'public' | 'sovereign'`, `sovereignty.ts:47`) [VERIFIED]. A check written as `label !== 'sovereign'` grants an unlabelled task. **Write `label === 'public'`.** A ledger plant flipping it to `!== 'sovereign'` must go red.

### Pitfall 6: Replay is not deterministic
A guest whose request i differs between replays would loop or mix responses. Compare request i byte for byte against the log, and refuse "not replay-stable" by name. Cap the fetches per task.

### Pitfall 6a: The guest swallows the sentinel
**Measured on V8 and JSC:** a guest that wraps the import call in `try … catch_all` catches the host's sentinel and returns normally, with a fetch still pending. A loop that takes "returned normally" as "done" would report a result computed without the response, and a divergence error thrown from inside the import would be swallowed the same way. **Avoid:** decide every replay from the host's own state (`pending`, `divergedAt`), never from what escaped. Make every fetch call after the first unanswered one throw again without being recorded. **Test:** a hand-assembled `catch_all` guest fixture, legacy EH opcodes `0x06 … 0x19 … 0x0b`, measured to compile on both engines. It must come back with the logged response, not with its catch value.

### Pitfall 7: Deadline per post
`WorkerExecutor` arms its timer per dispatch. A replay loop that re-posts would reset the 10 s bound. Arm it once per task. `execMs` should be the sum of guest time across replays and never include fetch wait. **Checkpoint**: confirm the sum.

### Pitfall 8: The egress tap rewrites refusal text
STATE.md (2026-09-23) records that the sovereign-byte scan matched `0x80` inside an em dash in CAP-01's refusal, and the tap rewrote the refusal before it reached the RPC boundary. New refusal strings that cross RPC must not contain a fixture's sovereign marker byte. Prefer ASCII punctuation in new refusal text, or watch for it.

### Pitfall 9: The vocabulary guard on plans and summaries
The five patterns in `banned-vocabulary.ts:49-75` apply to **every tracked file**, plans and summaries included. Do not write the words out in prose, even to warn about them; this file's first draft did exactly that and failed its own scan. The common phrases for a signed permission object (the "capability ___" and "bearer ___" family) both contain a banned word and come naturally to a grant phase. Use *warrant*, *grant*, *capability chain*, *delegation*.

### Pitfall 10: Parallel planters
The plants in this phase share `protocol.ts` (NameRecord and Delegation codecs), the factories, and `libp2p-transport.ts`. Ledger plans must run sequentially (CLAUDE.md, 2026-08-06 incident).

### Pitfall 11: `runOnLimitedConnection` literal count
Parameterising the protocol must not add a third `runOnLimitedConnection: true` literal, even in a comment (`libp2p-transport.ts:390-398`).

## Code Examples

### Trap-and-replay core (verified pattern, this session)
```typescript
// Source: measured in scratchpad compare.mjs / jsc-replay.js (Node 24.22, JSC 26.2). Shape only.
const NEEDS_FETCH = Symbol('needs-fetch')        // module-private; nothing in the guest can construct it
const module = await WebAssembly.compile(bytes)  // compile ONCE; re-instantiate per replay
const log: { request: Uint8Array; response: Uint8Array }[] = []
for (let replay = 0; ; replay++) {
  if (replay > MAX_FETCHES_PER_TASK) return refuse('fetch-limit')
  let pending: Uint8Array | null = null
  let divergedAt: number | null = null
  let call = 0
  const fetchImport = (ptr: number, len: number): number => {
    if (pending !== null || divergedAt !== null) throw NEEDS_FETCH       // this run is already void
    const request = readGuest(ptr, len)
    const i = call++
    if (i < log.length) {
      if (bytesEqual(log[i]!.request, request)) return stageResponse(log[i]!.response)
      divergedAt = i                                                     // recorded, not thrown as its own error,
      throw NEEDS_FETCH                                                  // because a guest catch_all could swallow it
    }
    pending = request
    throw NEEDS_FETCH
  }
  const instance = await WebAssembly.instantiate(module, { o2: { ...abi, fetch: fetchImport, fetch_read } })
  try { (instance.exports.run as () => void)() }
  catch (e) { if (e !== NEEDS_FETCH) return trap(e) }
  // Decided from the HOST's state, never from whether the sentinel escaped: a guest that
  // wraps the import in try/catch_all swallows it and returns normally (measured, V8 and JSC).
  if (divergedAt !== null) return refuse('not-replay-stable', divergedAt)
  if (pending === null) break                                            // complete run: its output and hostCalls stand
  log.push({ request: pending, response: await session.fetch(pending) }) // grant-checked, egress-recorded; a refusal ends the task
}
```

### JSPI (only if the planner overrides) — measured on Node 24.22 and Chrome 157
```javascript
// Source: scratchpad probe.mjs. Note: typeof new WebAssembly.Suspending(...) === 'object' (measured).
const imp = new WebAssembly.Suspending(async (i) => { calls++; return await askMainThread(i) }) // count INSIDE
const inst = await WebAssembly.instantiate(mod, { o2: { fetch: imp } })
await WebAssembly.promising(inst.exports.run)()   // a non-promising call throws SuspendError (measured)
```

### Fetch call (single code path)
```typescript
// Source: Node 24.22 measured (redirect:'error' rejects "unexpected redirect"); browser behaviour per Fetch Standard.
const response = await fetch(url, { method, headers, body, redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(ms) })
```

## State of the Art

| Old Approach | Current Approach | When Changed | Impact |
|--------------|------------------|--------------|--------|
| Asyncify / Atomics.wait on SAB to block a sync guest | JSPI (`Suspending` / `promising`) | Chrome 137 (2025), Firefox 153 (2026), Safari 27 (2026) | JSPI is now broadly shipped, but not on Safari ≤26.x, which is still installed in the field (this host) |
| `@chainsafe`-era single-protocol nodes | libp2p multi-protocol `handle` per id on one node | libp2p v3 | One libp2p node can serve `/o2/rpc/1.0.0` and `/spic/rpc/1.0.0` side by side; the limits are this repo's to share |

**Deprecated/outdated:** none relevant.

## Runtime State Inventory

Not a rename or migration phase. One related item: **signed artifacts already in the field.** These are the demo's committed kernel records and any Phase-46 `wantsNetworkReach: true` records. They must keep verifying, which is why the two signature literals are required. There is no stored data, live service configuration, OS registration, secret or build artifact to migrate. (Verified by reading the phase scope; nothing renames.)

## Assumptions Log

| # | Claim | Section | Risk if Wrong |
|---|-------|---------|---------------|
| A1 | A per-replay cost for a 1.43 MB Javy module is ms-scale | Delegated question | Replay is slower than expected for fetch-heavy Javy handlers. This phase recommends refusing WASI reach, so the impact is deferred |
| A2 | A custom Javy plugin can declare an `o2` fetch import | Javy | The Lambda track needs the stdio route instead |
| A3 | Playwright 1.62's WebKit and Firefox builds support or lack JSPI | Browser support | Only matters if JSPI is chosen |
| A4 | A `WeakMap<Task, FetchSession>` keyed on a fresh task object is the right unforgeable channel | Pattern 1 | An alternative (an executor option per call) costs a port change |
| A5 | Browsers return an unreadable `opaqueredirect` for `redirect: 'manual'`, and CORS binds the tab | Pattern 4 | Only strengthens the `'error'` choice |
| A8 | A stock Javy artifact imports only from `wasi_snapshot_preview1` | Javy | A Javy guest might already have a usable import; does not change the recommendation |
| A9 | Node's global `fetch` cannot trust a self-signed CA in-process; an injected TLS client or `NODE_EXTRA_CA_CERTS` is needed for a hermetic SC1 control | Validation | Wave 0 harness choice |
| A6 | `two-tabs-hosted-relay.e2e.test.ts` (or a similar e2e) is a usable template for two BrowserNodes over direct WebRTC | Validation | The planner may need a new harness for #60's WebRTC criterion |
| A7 | The operator's own key hex is the right `ownerId` for a reach chain | Pattern 2 | A one-way signed choice; needs the owner |

## Open Questions (each a `checkpoint:decision` unless noted)

1. **Guest fetch ABI**: import names, signatures and the DAG-CBOR request/response shape. A public contract with publishers; one-way.
2. **Host-list field**: name (must read as a wish) and canonical form (case, sort, no port, IP literals refused). One-way.
3. **`Delegation` scope fields, the ability literal, and `ownerId`'s meaning** for a reach chain. One-way. Also **which key counts as "publisher"** when a record is signed by a delegate (`signer` or `delegation.root`).
4. **The new `VerificationResult` status name and shape**, whether `JobResult.complete` can be true, and whether `AttestationStrength` gains a value or the class lives only on the status. One-way.
5. **May an unenrolled node (`signs-nothing`) serve network-reaching tasks?** Recommend no.
6. **What an APP-02 session presents** to the grant check (recommended: page-attached signed `NameRecord`, label fixed `public` by page code). Until ruled, the app fetch op refuses.
7. **The capability-mismatch reading under replay**: "a node without a fetch service" in place of "an engine without JSPI".
8. **The WASI arm**: refuse network-reaching WASI modules in Phase 47 (recommended), or offer the `o2` fetch namespace to them.
9. **#61 comment addenda (rule 5 guard)**: is it in "the AC as written"? (Not a one-way door; an owner ruling on scope.)
10. **Feature string** advertised in `CapabilityRecord.features`. Signed into every record, but only additive.
11. **"Executed once" under silence and failure**: allow one generation only for a declaring module (recommended), or at-least-once stated openly (Pattern 5).
12. **Which network outcomes the guest sees.** A policy refusal ends the task (decided here, for the audience split). A 404, a timeout or a tab-side CORS failure could reach the guest as data.

## Environment Availability

| Dependency | Required By | Available | Version | Fallback |
|------------|------------|-----------|---------|----------|
| Node.js | all lanes | ✓ | v24.22.0 | — |
| `node_modules` (repo deps) | every vitest lane, `tsc` | **✗** | — | **Wave 0: `npm ci` at the repo root** (main tree; worktrees also lack it) |
| Playwright browsers | `--project browser`, `--project e2e` | ✗ (`~/Library/Caches/ms-playwright` empty) | — | `npx playwright install chromium firefox webkit` after `npm ci` |
| Google Chrome | ad-hoc probes | ✓ | 157.0.8103.80 | — |
| Safari / system JSC | ad-hoc probes | ✓ | 26.2 (no JSPI) | — |
| WAT/WASM toolchain (`wat2wasm`, `wasm-tools`, `wasm-opt`), `javy` | building guest fixtures | ✗ | — | hand-assembled bytes (`fixtures.ts` pattern) |
| `gh` | reading #60/#61 | ✓ | — | — |
| GSD seam | research cache | ✓ (`init.phase-op` ran; graphify disabled in config) | — | — |

**Missing with no fallback:** none. **Missing with fallback:** `node_modules` and Playwright browsers (install in Wave 0); WASM toolchain (hand-assemble).

## Validation Architecture

### Test Framework
| Property | Value |
|----------|-------|
| Framework | vitest 4.1.x with projects `node`, `aot`, `browser` (chromium/firefox/webkit), `e2e`, `perf` (`vitest.config.ts:2521-2666`) |
| Config file | `/Users/alexanderfedin/projects/o2.services/vitest.config.ts` |
| Quick run command | `npx vitest run --project node <file>` |
| Full suite command | `npx vitest run --project node` then, separately, `npx vitest run --project browser` and `npx vitest run --project e2e` (never `node` and `aot` together) |

### Phase Requirements → Test Map
| Req ID | Behavior | Test Type | Automated Command | File Exists? |
|--------|----------|-----------|-------------------|-------------|
| CAP-03 | Host list inside the signature (alter or strip gives `bad-signature`); the 707ec0e literal stays green; a new HEAD-120550c1 literal for a declaring record without hosts; JSON-line round trip; malformed refused | unit | `npx vitest run --project node packages/core/src/naming.test.ts` | ✅ extend |
| CAP-03 | Wire round trip re-verifies via `SignedNameResolver.accept`; malformed host list refuses the whole record | unit | `npx vitest run --project node packages/net/src/protocol.test.ts` | ✅ extend |
| CAP-02 | Reach chain: valid, expired, wrong audience, missing ability, widened onward link refused, subject mismatch, depth > 8, a pre-change delegation literal still verifies, delegation wire round trip | unit | `npx vitest run --project node packages/core/src/capability.test.ts packages/core/src/executor/<reach-grant>.test.ts` | ❌ Wave 0 for the grant spec |
| CAP-02 | Composition on both tiers: public + declared + granted runs (positive control); no delegation / expired / no label / sovereign / unsigned node refused; requestor text lacks the policy and the operator log has it | integration | `npx vitest run --project node packages/node/src/fabric-node.node.test.ts` and `npx vitest run --project browser packages/browser/src/network-reach-composition.browser.test.ts` | ✅ extend |
| CAP-04 | Fetch service: https only, host ∉ effective refused, redirect refused, caps, egress entry recorded, sovereign bytes in the body refused; one service serves the guest import and the APP-02 message | unit + integration | `npx vitest run --project node packages/net/src/<fetch-service>.test.ts`; guest replay `npx vitest run --project node packages/core/src/executor/wasm.test.ts packages/core/src/executor/worker-executor.test.ts`; browser thread `npx vitest run --project browser packages/browser/src/worker-executor.browser.test.ts` | ❌ fetch-service spec Wave 0; ✅ extend the others |
| CAP-04 | A positive network control: a real HTTPS host. **Use a local HTTPS server** (Node `https` + self-signed cert, injected trust), not the internet, so CI is hermetic | integration | `npx vitest run --project node packages/node/src/<reach-fetch>.node.test.ts` | ❌ Wave 0 |
| CAP-04 | No service means no feature advertised and a capability-mismatch refusal | integration | `npx vitest run --project node packages/node/src/fabric-node.node.test.ts` | ✅ extend |
| CAP-05 | One executor; new status; never `agreed`; no re-pick, no speculation, no commit-reveal, no checkpoint carry; consumers render it | unit | `npx vitest run --project node packages/core/src/job/submit.test.ts packages/core/src/job/verify.test.ts` | ✅ extend |
| APP-01 | Fabric `exec` still works beside the app endpoint (plant: reuse `node.rpc`, watch red); a refused peer cannot reach it; oversized refused by the same bound; app frame in the manifest; `/o2/` refused | integration | `npx vitest run --project node packages/node/src/transport-bounds.node.test.ts packages/node/src/relayed-job.node.test.ts packages/node/src/<app-endpoint>.node.test.ts`; on a BrowserNode `npx vitest run --project browser packages/browser/src/<app-endpoint>.browser.test.ts`. There is **no** `libp2p-transport.test.ts`; the existing transport specs are the two named here (both exist, checked with `ls`) | ✅ extend the two / ❌ Wave 0 for the new ones |
| APP-01 | Two browser nodes exchange on `/spic/rpc/1.0.0` over direct WebRTC | e2e | `npx vitest run --project e2e packages/node/src/<app-endpoint-webrtc>.e2e.test.ts` | ❌ Wave 0 |
| APP-02 | Codec: unknown version, unknown op and secret-key request refused by name | unit | `npx vitest run --project node packages/net/src/<host-runtime-protocol>.test.ts` | ❌ Wave 0 |
| APP-02 | Reference Worker: request/response with a remote peer, block get+put, provider lookup; runtime frame in the manifest (plant: bypass the tap) | browser | `npx vitest run --project browser packages/browser/src/<host-runtime>.browser.test.ts` | ❌ Wave 0 |
| APP-02 | No StackBlitz import under `packages/` (plant a fake import) | guard | `npx vitest run --project node packages/node/src/<stackblitz-guard>.node.test.ts` | ❌ Wave 0 |
| SC7 | Every new guard has a ledger entry whose `find` occurs once and whose `caughtBy` exists | guard | `npx vitest run --project node packages/node/src/mutation-guard.node.test.ts` | ✅ |
| all | Vocabulary | guard | `npx vitest run --project node packages/node/src/vocabulary.node.test.ts` | ✅ |

### Sampling Rate
- **Per task commit:** the touched spec(s) with `--project node` (or `browser`).
- **Per wave merge:** `npx vitest run --project node`, then `npx vitest run --project browser`, as separate runs.
- **Phase gate:** node, browser and e2e green, run separately; `mutation-guard`, `vocabulary` and `purity` green; each ledger plant observed red and restored by surgical inverse with `cmp` exit 0.

### Wave 0 Gaps
- [ ] `npm ci` (main tree) and `npx playwright install` — nothing runs without them.
- [ ] A hermetic HTTPS fixture for the CAP-04 positive control. **Unprobed, and a harness decision is needed.** Node's global `fetch` takes no CA option, so trusting a self-signed certificate in-process is not available through it `[ASSUMED]`. The host canonical form also refuses `localhost` and IP literals, so the test host needs a name that resolves to the loopback server. Candidate routes, none tested this session:
  - the fetch service takes its `fetch` as an injectable port (default `globalThis.fetch`), and the test injects a real TLS client (`node:https` to 127.0.0.1 with `servername` and `ca` set to the test name). This is a real socket and a real handshake, but not the global `fetch`;
  - a child process started with `NODE_EXTRA_CA_CERTS` plus a resolver override.
  
  The browser tier needs the cert trusted by Playwright, or a test-only route. Decide this in Wave 0, and state which path the SC1 control exercises.
- [ ] Hand-assembled guest fixture importing `o2.fetch`/`o2.fetch_read`, with a data segment holding a DAG-CBOR request, validated with `WebAssembly.validate`.
- [ ] Spec files marked ❌ above.

### Mutation-ledger entries to add (each signature observed, never predicted)
Format (`mutation-ledger.ts:3724-3763`): `{ id, why, file, find, replace, caughtBy, signature, signatureSource: 'test-title' }`. Candidates:
- the NameRecord host-list wire carry (the `|| true` template of NR1);
- the JSON-line codec carry;
- the `Delegation` scope spread in `payloadOf`;
- host intersection across links;
- `label === 'public'` → `!== 'sovereign'`;
- grant-only-on-signed-branch;
- the https check;
- the effective-host check;
- the egress record in the fetch service;
- the `/o2/` refusal;
- the app inbound verdict check;
- the shared egress tap;
- the host-runtime version check;
- the StackBlitz guard;
- the `submitJob` loop break on the new status.

## Security Domain

### Applicable ASVS Categories

| ASVS Category | Applies | Standard Control |
|---------------|---------|-----------------|
| V2 Authentication | no (no new principals; existing ed25519 identities) | — |
| V3 Session Management | partly (fetch sessions per task) | session keyed on an unforgeable object, closed in `finally`, grant expiry re-checked per request |
| V4 Access Control | **yes** | operator-rooted capability chain (`verifyChain`) plus intersection; default deny (`grants-no-reach`); unsigned node never grants |
| V5 Input Validation | **yes** | every codec field validated, present-and-malformed refuses the whole record; `new URL()`; host canonical form |
| V6 Cryptography | yes (signatures only) | existing `@noble/curves` ed25519; never hand-roll |
| V12/SSRF | **yes** | HTTPS only; exact-host allow-list; IP literals and `localhost` refused in canonical form; `redirect: 'error'`; `credentials: 'omit'`; timeouts and byte caps. Node-tier resolution to private or link-local addresses (DNS rebinding of a granted name) is **not** prevented by an allow-list. Flag it as residual risk, or add a resolve-and-check on the Node tier `[ASSUMED: needs a design decision]` |

### Known Threat Patterns

| Pattern | STRIDE | Standard Mitigation |
|---------|--------|---------------------|
| Forged or widened declaration | Tampering | host list inside the signature; grant only after `accept` |
| Onward link widens hosts | Elevation | intersection across links |
| Refusal text as a policy oracle | Information disclosure | audience-split refusal (requestor vs operator log) |
| Sovereign bytes leave through a fetch body or an app frame | Information disclosure | `EgressGuard` scan on every exit (shared recorder) |
| App mints its own reach grant through the APP-02 `delegate` op | Elevation | ability allow-list excludes reach |
| App traffic from an unverified peer | Spoofing | inbound `PeerVerifier.verify` gate on the app protocol |
| Redirect to an ungranted host | Elevation | `redirect: 'error'` |
| Replay divergence used to mix responses | Tampering | byte-equal request check per replay |
| Second fetch through re-pick or speculation | Repudiation / integrity | single executor, loop break, speculation off |

## Suggested Plan / Wave Decomposition

The file overlap drives this ordering: `protocol.ts` is shared by CAP-03 and the Delegation codec, and the factories are shared by APP-01 and the composition. **#60/#61 stay on their own plans**, as the CONTEXT asks.

| Wave | Plan | Requirement | Main files | Notes |
|---|---|---|---|---|
| 0 | 47-00 env + fixtures | — | none in `packages/` beyond fixtures and new spec skeletons | `npm ci`, Playwright install, decide worktree vs main tree, hermetic HTTPS fixture, `o2.fetch` guest fixture. **Start with the `checkpoint:decision` batch (Open Questions 1–8).** |
| 1 | 47-01 signed host list | CAP-03 | `naming.ts`, `protocol.ts` (NameRecord halves), tests | One-way door: checkpoint for the field name and canonical form |
| 1 | 47-06 app endpoint | APP-01 | `libp2p-transport.ts`, `egress.ts` (tap), `rpc.ts` if needed, factories (`openAppEndpoint`), specs, e2e | Independent of the grant subject; touches the factories **before** 47-04 |
| 2 | 47-02 reach grant core | CAP-02 | `capability.ts`, `protocol.ts` (Delegation halves), new grant verifier + refusal union | After 47-01 (shared `protocol.ts`). One-way door: checkpoint for the ability, fields and `ownerId` |
| 2 | 47-07 host-runtime protocol + reference Worker + StackBlitz guard | APP-02 (minus fetch op) | `@o2/net` codec, `@o2/browser` host + worker, node guard spec | After 47-06; the fetch op stubbed as a named refusal until 47-04 |
| 2 | 47-05 single-run class | CAP-05 | `verify.ts`, `submit.ts`, consumers (`agent.ts`, `bench.ts`, `demo/main.ts`, `reduce-*`) | Needs only the existing `wantsNetworkReach`; disjoint files |
| 3 | 47-03 fetch service + replay mechanism | CAP-04 | `@o2/net` fetch service, `wasm.ts`, `task-run.ts`, `worker-executor.ts`, `ports.ts` (thread arm), both worker entry files | Checkpoint for the guest ABI at plan start |
| 4 | 47-04 composition, advertisement, operator log, real-node controls; APP-02 fetch op wired | CAP-02/04 (+APP-02 fetch) | both factories, `bin/agent.ts`, `network-reach-guard.ts` docblock, real-node specs | The SC1 positive control and every SC2 refusal on both tiers |
| 5 | 47-08 ledger + phase gate | SC7 | `mutation-ledger.ts` only (plants are temporary) | **Sequential, one planter at a time**; signatures read off real runs; `cmp` after every restore |

## Sources

### Primary (HIGH confidence — read or measured this session)
- Source read: `packages/core/src/{capability.ts, naming.ts, ports.ts, sovereignty.ts, quorum.ts, discovery.ts, result-attestation.ts}`, `packages/core/src/executor/{network-reach-guard.ts, module-provenance.ts, wasm.ts, worker-executor.ts, task-run.ts, guest-meter.ts, fixtures.ts}`, `packages/core/src/job/{verify.ts, submit.ts}`, `packages/net/src/{protocol.ts, rpc.ts, egress.ts, submit-with-egress.ts, capability-authorizer.ts}`, `packages/libp2p/src/{libp2p-transport.ts, constants.ts, peer-verifier.ts}`, `packages/aot/src/{abi-router.ts, wasi-executor.ts}`, `packages/node/src/{fabric-node.ts, mutation-ledger.ts, purity.node.test.ts, banned-vocabulary.ts}`, `packages/browser/src/browser-node.ts`, `vitest.config.ts`
- Measured: Node 24.22 JSPI default-on (main + worker), the flag does not disable it, `SuspendError` misuse, `typeof Suspending === 'object'`, the sentinel unwinds a handler-free guest and **is swallowed by a `catch_all` guest** (V8 and JSC); Chrome 157 exposes JSPI in a Worker without isolation (`typeof` only); JSC 26.2 has no JSPI and replay works; replay vs JSPI microbenchmark; Node `redirect` modes
- GitHub issues o2alexanderfedin/o2.services #60, #61 (and #61's four comments) via `gh issue view`

### Secondary (MEDIUM — official or primary web sources)
- [caniuse: JavaScript promise integration](https://caniuse.com/wf-wasm-jspi)
- [Mozilla dev-platform: Intent to ship WebAssembly JSPI (Fx153)](https://groups.google.com/a/mozilla.org/g/dev-platform/c/8cOxM-dWaNs)
- [WebKit: News from WWDC26 — Safari 27 beta adds JSPI](https://webkit.org/blog/17967/news-from-wwdc26-webkit-in-saf)
- [WebKit bug 283054 "Support JSPI"](https://bugs.webkit.org/show_bug.cgi?id=283054)
- [docs.rs javy 7.0.0 stream_io source](https://docs.rs/crate/javy/latest/source/src/apis/stream_io/mod.rs)
- [Javy JS API support docs](https://github.com/bytecodealliance/javy/blob/main/docs/docs-using-js-api-support.md)
- [V8 blog: JSPI](https://v8.dev/blog/jspi), [V8 blog: JSPI new API](https://v8.dev/blog/jspi-newapi) (search results; not fetched)

### Tertiary (LOW)
- Fetch Standard behaviour of `redirect: 'manual'` (opaqueredirect) and CORS on the browser tier: from training knowledge, not fetched this session (A5)

## Metadata

**Confidence breakdown:**
- Standard stack: HIGH. No new dependencies; built-ins measured.
- Architecture: HIGH for seams and gaps (read from source); MEDIUM for the recommended new shapes (WeakMap session, shared limits), which are designs, not existing code.
- Mechanism choice: HIGH on the measured facts; MEDIUM on cost for large guests (A1).
- Pitfalls: HIGH. Each is tied to a line read this session.

**Research date:** 2026-11-20
**Valid until:** 2026-12-20 for the in-repo findings (fast-moving tree: re-read line numbers before planting); 2027-02 for engine support.
