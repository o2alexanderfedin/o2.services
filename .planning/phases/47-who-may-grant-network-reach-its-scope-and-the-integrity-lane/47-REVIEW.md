---
phase: 47-who-may-grant-network-reach-its-scope-and-the-integrity-lane
reviewed: 2026-11-23T15:52:41Z
depth: deep
files_reviewed: 27
files_reviewed_list:
  - packages/net/src/fetch-service.ts
  - packages/net/src/host-runtime.ts
  - packages/net/src/host-runtime-protocol.ts
  - packages/net/src/rpc.ts
  - packages/net/src/egress.ts
  - packages/net/src/protocol.ts
  - packages/net/src/discover-candidates.ts
  - packages/net/src/reduce-job.ts
  - packages/net/src/reduce-sovereign.ts
  - packages/net/src/index.ts
  - packages/node/src/reach-address.ts
  - packages/node/src/fabric-node.ts
  - packages/node/src/bin/agent.ts
  - packages/node/src/fs-datastore.ts
  - packages/node/src/child-teardown.ts
  - packages/browser/src/browser-node.ts
  - packages/browser/src/host-runtime.worker.ts
  - packages/browser/src/tab-api.ts
  - packages/browser/src/capability-harness.ts
  - packages/core/src/executor/reach-grant.ts
  - packages/core/src/executor/network-reach-guard.ts
  - packages/core/src/executor/guest-fetch.ts
  - packages/core/src/executor/task-run.ts
  - packages/core/src/executor/worker-executor.ts
  - packages/core/src/capability.ts
  - packages/core/src/reach-hosts.ts
  - packages/core/src/job/submit.ts
findings:
  critical: 1
  warning: 5
  info: 7
  total: 13
status: issues_found
fix_pass: 2026-11-23 (all findings dispositioned; see Outcomes)
---

# Phase 47: Code Review Report

**Reviewed:** 2026-11-23T15:52:41Z
**Depth:** deep
**Files Reviewed:** 27
**Status:** issues_found

## Summary

Scope: `git diff 2b6f44cb^..HEAD -- packages/` with tests excluded. Phase 47.1's framing
changes are in that range. The review went deepest on the files the request named. It also
read `packages/libp2p/src/libp2p-transport.ts` (framing), `packages/aot/src/wasi-executor.ts`
and `abi-router.ts`, the WASM replay path in `packages/core/src/executor/wasm.ts`, and, for
cross-module facts, `packages/net/src/agent.ts` and `packages/net/src/sovereign-egress.ts`.
`packages/node/src/mutation-ledger.ts` (test-infrastructure data) and the browser demo files
were not reviewed. Nothing was run, edited or planted, because a verifier is reading the tree
at the same time.

Necessity review was not done. `$HOME/.claude/gsd-core/references/necessity-review.md` was
not loaded, so no `necessity:` count is given.

What holds up under adversarial reading:
- The grant is not widened. `verifyChain` checks root, owner, audience, ability, the
  `delegate` gate and the earliest expiry. Hosts are intersected across all links and then
  with the declared set. Patterns that are not canonical match nothing. Subject checks are
  exact strings.
- The grant reads only a verified record, because it is composed inside
  `guardModuleProvenance`.
- B12: the requestor text is the same byte for byte across the task up-front path, the
  per-request fetch-service path, the app-session path and the host-runtime path (when it has
  no session).
- The pinner checks every resolved address, connects only to the checked address, keeps SNI
  and the certificate check on the name, refuses 3xx, and treats IP literals as addresses.
- The replay machinery reads completeness from host state.
- The 47.1 framing refuses truncation and trailing bytes by name.

The defects found are about **sovereignty outside the task path** and **edges of the
policy**, not about the grant algebra.

## Critical Issues

### CR-01: A host runtime can read sovereign blocks and fetch them off the node; neither `block.get` nor the session checks sovereignty

**File:** `packages/net/src/host-runtime.ts:273-276`, `packages/net/src/host-runtime.ts:292-301`, `packages/core/src/executor/reach-grant.ts:380-382`, `packages/net/src/fetch-service.ts:367-369`

**Issue:** `block.get` returns `node.blockstore.get(request.cid)` with no check. Both in-tree
harnesses pass `node.blockstore` (`host-runtime.browser.test.ts:84`,
`host-runtime.e2e.test.ts:135`), which is the node's `FetchingBlockstore` over the local
store. So a runtime gets the raw bytes of any sovereign block the node holds. The
peer-facing `block` branch refuses that same CID through `sovereignCids.has` (`agent.ts:1173-1175`).
`HostRuntimeNode` has no such predicate, so the at-rest refusal is skipped.

The same runtime can then send those bytes out through the `fetch` op. Its session is
"public by construction" (`reach-grant.ts:380-382`: *"A sovereign app has no fetch path at
all"*), but nothing ties the session to what the runtime has read. The only check left is
`EgressGuard.admitOutbound`'s byte scan (`fetch-service.ts:367-368`). That scan matches only
payloads under an active hold, and a hold exists only while a sovereign-labelled task is
running (`sovereign-egress.ts:71-79`). It also matches only raw copies.

The protocol docblock claims the node "keeps admission, sovereignty, the egress manifest and
every key" (`host-runtime-protocol.ts:6-7`). That claim does not hold for sovereignty.

**Failure scenario:**
1. The owner's node holds sovereign block `C`. The owner's sovereign job has finished, so no
   hold is registered.
2. Page code opens a `HostRuntime` for a third-party app whose signed record is granted reach
   to `api.vendor.example`.
3. The runtime sends `block.get {cid: C}` and receives the plaintext.
4. It sends `fetch` with body `base64(C)` to `https://api.vendor.example/`.
5. The guard has no registration, and base64 would not match one anyway, so the request
   leaves. The manifest records a fetch entry, and nothing refuses it.

The Core Value ("without any raw data leaving its owner's device") is broken through a
documented, shipped surface. Mitigating fact: no in-tree entry point constructs `HostRuntime`
yet (`index.ts` names it library surface for an embedder). The defect is in the shipped API,
not in a test.

**Fix:** Give the host the at-rest predicate, refuse by name, and keep one rule:
```ts
// HostRuntimeNode
readonly isSovereign: (cid: CID) => boolean   // node.sovereignCids.has(cid.toString()), named absence otherwise

// host-runtime.ts, block.get / providers
case 'block.get': {
  if (node.isSovereign(request.cid)) return { ok: false, refusal: 'refused-by-node', detail: `block ${request.cid} is sovereign` }
  ...
}
```
If an owner's own app must read its own sovereign blocks, then a runtime that has read one
must lose its `fetch` and `app.request` paths for the life of the port. Flip a per-port flag
on the first sovereign read, and refuse `fetch` with the one not-granted text from then on.
On a node with `'forgets-sovereignty-between-jobs'`, refuse `block.get` of every block, or
offer no session at all.

## Warnings

### WR-01: Network reach is offered on a node that cannot detect a sovereign input relabelled `public`

**File:** `packages/node/src/fabric-node.ts:2937-2967`, `packages/core/src/executor/reach-grant.ts:264`, `packages/net/src/agent.ts:1470-1482`

**Issue:** The grant depends on `task.label === 'public'`. The requestor chooses that label
on the wire (`protocol.ts:1611-1647`). The only serving-side check that a `public` dispatch
does not name a sovereign input is `sovereignCids.has(inputCid)`. On a `FabricNode` with no
`blockstoreDir` that check is skipped entirely (`'forgets-sovereignty-between-jobs'`,
`agent.ts:1474`), but the fetch service is still built (`fabric-node.ts:2956-2967`
requires only `reachGrants`, signed artifacts and a certificate). That residual existed
before this phase and leaked only to the requestor. A fetch now sends it to a third-party
host.

**Failure scenario:** A node with no `blockstoreDir` and with `reachGrants` runs the owner's
sovereign job over input `C`. `C` stays in the in-memory store. A requestor then dispatches
`{inputCid: C, label: 'public'}` with a granted, reaching module. The relabel check does not
run, and `guardSovereignty` / `guardNetworkReach` see `public`. The guest POSTs a transform of
`C` to the granted host. No hold is registered, so the egress scan passes it.

**Fix:** Build the fetch service only when the node keeps a durable sovereign set. Add the
fourth `ReachNotOfferedWhy`, e.g. `'forgets-sovereignty'`:
```ts
const fetchService =
  reach !== undefined &&
  anchors !== 'runs-unsigned-artifacts' &&
  certificate !== null &&
  sovereignCids !== 'forgets-sovereignty-between-jobs'
    ? new FetchService({...}) : null
```

### WR-02: Operator address-listing keys are neither canonicalised nor validated, so a mis-keyed listing is silently ignored and the pin widens to "any public address"

**File:** `packages/node/src/reach-address.ts:180-201`, `packages/net/src/protocol.ts:1310-1318`

**Issue:** `listed.get(host)` looks up the key by `new URL(url).hostname` (lower-case,
A-label, IPv6 literal with brackets). The keys in `addresses` are taken as written.
`decodeReachGrantsFile` checks only that each value is an array of strings, and
`createAddressPinner` validates only the entries. A key such as `API.Corp.Example`,
`api.corp.example.`, `*.corp.example` (wildcards are never looked up), `ünicode.example` or
`fd00::1` (no brackets) never matches. A key that matches no host and no granted pattern
starts cleanly with no diagnostic.

**Failure scenario:** The operator means to pin `api.corp.example` to `203.0.113.10/32` and
writes `"API.corp.example": ["203.0.113.10"]`. The node starts. The listing is never consulted,
so `api.corp.example` may resolve to any publicly routable address. Whoever controls that
name's DNS can steer granted traffic to any public host, which is the exact restriction the
operator configured. (A private-only listing fails closed, so the widening is limited to
public addresses.)

**Fix:** At construction, require each key to pass `canonicalHostPatterns([key])` as a
non-wildcard name (or be a bracketed IPv6 / IPv4 literal), and throw
`ReachAddressConfigError` otherwise. Also refuse to start, by name, when a listed key is
matched by no pattern of any configured chain.

### WR-03: `stop()` keeps the fabric endpoint accepting new `exec` requests during the app drain, then drops their replies

**File:** `packages/node/src/fabric-node.ts:4193-4203`, `packages/browser/src/browser-node.ts:3702-3712`

**Issue:** `#stopping` is set and the app endpoints are drained, for up to
`APP_STOP_DRAIN_WITHIN_MS` (1 s), or up to 5 s when `stop` joins a release a `HostRuntime`
started with the default bound. During that time `this.rpc` serves new `exec` requests as
usual. Then `this.rpc.close()` runs and `#compute.terminate()` ends the tasks. The replies
hit `#closed` in `RpcEndpoint.#receive` and are dropped, so each requestor waits out its
30 s timeout. That is the same failure B11 fixed for app endpoints, moved to the fabric
endpoint.

Also, the task fetch path has no `live()` check (only app sessions do,
`reach-grant.ts:453`). So a reaching task accepted inside the window performs outbound
fetches after the operator asked the node to stop.

**Failure scenario:** A requestor dispatches to a node 200 ms after `stop()` began. The task
starts, fetches `https://granted.example/`, and the egress records it. `terminate()` kills
the task, and the reply is dropped because the endpoint is closed. The requestor times out
after 30 s and re-dispatches elsewhere. The fetch has been made once already.

**Fix:** Drain the fabric endpoint in parallel with the app endpoints, so new requests are
refused by name while the drain runs:
```ts
this.#stopping = true
const fabricDrain = this.rpc.drain({ refusal: `node ${this.peerId} is stopping`, withinMs: APP_STOP_DRAIN_WITHIN_MS })
await Promise.all([fabricDrain, ...appReleases])
this.rpc.close()
```
Also make `grantNetworkReach`'s session `fetch` read the same liveness thunk that app
sessions use.

### WR-04: The requestor dispatches sovereign shards of a network-reaching job and only discounts them afterwards (B18)

**File:** `packages/core/src/job/submit.ts:2739`, `packages/core/src/job/submit.ts:3368`, `packages/core/src/job/submit.ts:3738-3752`

**Issue:** `submitJob` knows before placement that the job is network-reaching
(`spec.moduleRecord.wantsNetworkReach`). It also knows which shards are labelled
`sovereign`, and CAP-01 forbids that pair outright. Even so, every such shard is placed and
dispatched through `executeNetworkAttested`. B18 only keeps the result out of `complete`, and
the output is still stored (`submit.ts:3550-3553`) and returned in `shards`. Any executor
that skips CAP-01 (an older build, a modified node, or a `runs-unsigned-artifacts`
misconfiguration where `guardNetworkReach` is absent) runs a reaching module over the owner's
data. A requestor that can refuse up front, for free, should not depend on every executor to
refuse.

**Failure scenario:** A job with one sovereign shard and a reaching module is placed on the
owner's node, which runs an older agent without `guardNetworkReach`. The module fetches with
sovereign-derived bytes. The requestor's `JobResult` reports `complete: false` and still holds
the output CID, with no named refusal anywhere.

**Fix:** Refuse in `submitJob` before placement:
```ts
if (networkReaching && spec.shards.some((s) => s.label === 'sovereign')) {
  return { ok: false, error: { kind: 'reach-against-sovereign', moduleCid: spec.moduleCid.toString() } }
}
```

### WR-05: The response body read is not raced against the timeout, though the code comment claims a port cannot hold a task past it

**File:** `packages/net/src/fetch-service.ts:381-409`

**Issue:** The port call is wrapped in `untilAborted` *"so a port that ignores `init.signal`
still cannot hold a task past its timeout"* (`:383-384`). The body loop that follows,
`await reader.read()` (`:398`), is not wrapped. If a port does not honour `init.signal`
while the body streams (an injected `ReachGrantsOption.port` /
`BrowserReachGrantsOption.port`, or a future port), a server that sends one byte per second
under the 1 MiB cap holds `fetch()` indefinitely. A host-runtime session has no task
deadline, so nothing bounds it there. The two production ports do honour the signal today,
so this is a robustness gap rather than a live exploit.

**Fix:**
```ts
const { done, value } = await untilAborted(reader.read(), signal).catch(async (cause) => {
  await reader.cancel().catch(() => {})
  throw cause
})
```

## Info

### IN-01: A refused address can be told apart from an ungranted host by latency (B12 timing oracle)

**File:** `packages/net/src/fetch-service.ts:346-363`
**Issue:** `host-not-granted` is refused at once. `address-not-allowed` is refused only after
a DNS round trip. The text is the same, but the timing tells a requestor whether a host is
granted and the address policy rejected it, or the host is not granted at all.
**Fix:** If that matters, delay the refusals to a fixed floor, or accept and document the
oracle.

### IN-02: The pin connects to the first answer only, with no fallback across families

**File:** `packages/node/src/reach-address.ts:199-215`
**Issue:** `target = answers[0]`. With `order: 'verbatim'`, a resolver that puts AAAA first
on a host with no IPv6 route turns every fetch into `{error: 'network'}`. The guest sees a
network failure, and the operator log says only `fetch failed (network)`.
**Fix:** Try each checked address in order (all of them were already checked), or prefer the
family the host can route.

### IN-03: NAT64 and 6to4 prefixes are refused wholesale, which breaks reach on DNS64 / IPv6-only hosts

**File:** `packages/node/src/reach-address.ts:93-98`
**Issue:** On an IPv6-only host with DNS64, every IPv4-only granted name resolves into
`64:ff9b::/96` and is refused. The requestor reads "not granted". This fails closed, which is
correct for security, but the failure is silent from the requestor's side.
**Fix:** Decode the embedded IPv4 and classify it, instead of refusing the prefix. Or log it
at start-up when the host has no IPv4 route.

### IN-04: `3fff::/20` (RFC 9637 documentation range) is missing from `NON_PUBLIC_RANGES`

**File:** `packages/node/src/reach-address.ts:74-103`
**Fix:** Add `{ cidr: '3fff::/20', name: 'documentation' }`.

### IN-05: The first chain that covers a module wins, so the granted set depends on chain order in the file

**File:** `packages/core/src/executor/reach-grant.ts:189-205`
**Issue:** Suppose chain 0 covers a module for `{a}` and chain 1 for `{b}`. A module that
declares both gets only `{a}`, and reordering the file swaps the result. This narrows rather
than widens, but the result can surprise an operator.
**Fix:** Document the rule in `ReachGrantsFile`, or choose by a stated rule (e.g. the largest
effective set) and log the chains that were passed over.

### IN-06: A fetch already in flight outlives its task; an app endpoint still opening outlives `stop()`

**File:** `packages/core/src/executor/worker-executor.ts:329-355`, `packages/core/src/executor/reach-grant.ts:296-300`, `packages/node/src/fabric-node.ts:4193-4198`
**Issue:** When the task deadline fires during `answerFetch`, the session is closed but the
request goes on. Its egress record arrives after the task ended, and `sliceManifest`
attributes it to whatever job window is open then. Separately, `stop()` skips entries with
`rpc === null` and does not await them. Their `Libp2pTransport.start`/`stop` can therefore
finish after `libp2p.stop()` and `#ownDatastore.close()`.
**Fix:** Pass an abort signal from the executor into the session. Track opening entries in
`stop()` and await their cleanup.

### IN-07: The browser tier does not check addresses; the network exposed is the visitor's, and the docblock does not say so

**File:** `packages/browser/src/browser-node.ts:2533-2541`, `packages/net/src/fetch-service.ts:57-59`
**Issue:** On a tab, `pin: 'browser-resolves-names'`. The node is the *visitor's* tab, while
`reachGrants` is set by the *page operator*. So a granted name that the publisher re-points
by DNS sends the request to the visitor's private network. The HTTPS-only rule and the
browser's certificate check on the name stop any LAN service that has no certificate for
that name, so a request body cannot practically reach a LAN service. What remains is a
connect and TLS-handshake probe of the visitor's LAN on port 443 (success vs failure timing
through `{error:'network'}`), plus the visitor's IP and the page `Origin` sent to the
publisher's host. This is a design limitation, not a code defect. The docblock names PNA as
the only control but does not say whose network is exposed.
**Fix:** State in `BrowserReachGrantsOption`'s docblock that the exposure falls on the
visitor. Consider `referrerPolicy: 'no-referrer'` in the fetch `init`.

## Outcomes (fix pass, 2026-11-23)

Each finding was checked against the code before any change. Every fix has a case that was
watched red first, then a plant watched red and restored by the surgical inverse with `cmp`
exit 0. Each plant also has a ledger entry. After the last code commit,
`npm run test:mutations -- --only=<18 ids>` reported every one `caught` with its recorded
signature, and the tree was left clean. That run covered all of the ids below except CR01c, which was
added afterwards and was observed by hand only.

| Finding | Outcome | Commit | Proof (ledger id: observed reading) |
|---|---|---|---|
| CR-01 | **fixed** (confirmed: `block.get` had no check) | `1ec07d49`, `cc6ce51f` | `HostRuntimeNode.sovereignCids` is required and typed as the node's own set, so every adapter passes it through in one line. `block.get` checks it **before** the store, which is a `FetchingBlockstore`. A node that forgets sovereignty between jobs refuses every `block.get`. The text is the peer branch's `egress refused: <cid> on <node>`, with nothing added. CR01a (sovereign arm) and CR01b (forgets arm): `host-runtime.node.test.ts`, `expected {...} to match object { ok: false, ... }` at :317 and :333. **The live half** (`cc6ce51f`): the peer branch is `durable ?? refusedReason(scan)`, and `block.get` had only the durable lookup. It now scans the bytes against the node's egress holds through a required `HostRuntimeNode.egress` (`violationIn` only), so bytes under a running sovereign task's hold are refused while the hold lasts. The control reads them back after `release()`. CR01c: `expected {...} to match object { ok: false, ... }` at :332, by hand. **`providers`, which the review named beside `block.get`: no change.** It returns other nodes' keys, never bytes, and a node does not advertise a block it would refuse (`withholdingFrom`, 18-02) |
| WR-01 | **fixed** (confirmed: the relabel check is skipped at `agent.ts:1474`) | `b41b0e0c` | The fetch service is built only when `sovereignCids !== 'forgets-sovereignty-between-jobs'`. A fourth `ReachNotOfferedWhy` was added, `forgets-sovereignty`, with its own text. The advertisement and the refusal both read `fetchService`. WR01a: `reach-fetch.node.test.ts`, `expected true to be false` on `offersNetworkReach`. The case also reads, over the wire, the features the node publishes (`[]`). FR1's `find` was re-cut and re-observed. **Browser tier: not applicable.** A tab always opens `IdbSovereignCids` (`browser-node.ts`), and its type has no forgets arm |
| WR-02 | **fixed** | `4ca200f3` | `foldListedHost` (`protocol.ts`) is one rule, used by the file decoder and by `createAddressPinner`, so a programmatic listing is covered too. It lower-cases the key and drops one trailing dot. The result must be a canonical name that is not a wildcard. A wildcard, IP literal, U-label or bad label is refused as `bad-address-host`. Two keys that fold to one host are refused as `duplicate-address-host` and are never merged. The agent exits 2 naming `addresses["*.example.com"]` (`agent-handshake.node.test.ts`, agents lane, alone: EXIT=0, 7 passed; with the decoder plant: `expected 'started' to match /exited early with 2/`). WR02a (decoder) and WR02b (pinner). **Not met: the review's second half**, refusing at start a key that no configured chain matches. The chains are fixed at start (`reachOffer`), so this check could be made. A canonical key with a typo (`api.crop.example` for `api.corp.example`) still pins nothing, and the host it meant to pin may still resolve to any public address. That is the same silent widening, by a narrower route. Left open as an owner question: whether a listing key must be matched by a granted pattern (a grant could be added later in the file's life), or whether an unmatched key is only a warning in the reach log. **Closed 2026-11-23, `d771f345` (47-GAPS B22, fail closed by orchestrator ruling; the owner may override).** Plants B22a-c were caught. |
| WR-03 | **fixed, both tiers** (confirmed: an exec during the drain ran and answered `ok: true`) | `b119bcd2` | Each factory now holds one lifecycle cell, which `stop()` sets. The exec refusal, the task fetch sessions and the app sessions all read it. `refusesWhileStopping` sits directly inside the signing layer, so an `exec` or `commit` during the drain is answered at once with `stopping: <node> is stopping and takes no new work`, and its reply leaves before the close. **The review's `rpc.drain` fix was not taken.** It would refuse every fabric kind, and `[B11c] the fabric keeps answering while stop drains an app endpoint` requires `providers` to be answered. `GrantNetworkReachOptions.live` is required, and a task session's fetch is refused with the one B12 text `network reach not granted on <node>` once the node is stopping. WR03a (helper), WR03b (session), WR03c and WR03d (Node and tab wiring). M51, SD3 and AS4b were re-cut and re-observed. A `combine` runs no executor and is not gated. **Stated limits:** an exec already running when `stop()` began is still terminated, and its reply is still dropped. An `offer` is still answered during the drain, and the exec that follows it is refused by name. No plant isolates the `live:` argument each factory passes to `grantNetworkReach`. The field is required, so leaving it out is a type error, but `live: () => true` would stay green. WR03b carries the session rule only in the core unit test. **Superseded 2026-11-23, `e2635435`:** the `live:` thunk of each factory is now isolated by a case on each tier (WR03e Node, WR03f tab, `() => true` watched red). |
| WR-04 | **fixed** | `1480448d` | New `SubmitError` `reach-against-sovereign {partitionIndex, moduleCid}`, returned before any executor is called (call counter 0). A mixed public and sovereign job is refused whole, by the rule every other `SubmitError` arm follows. WR04a. **Consistent with CAP-01 and CAP-05.** CAP-01 requires the pair to be refused whole and by name. The executor refusal is unchanged, and the requestor now refuses the same pair earlier, which is stricter and is never a partial run. CAP-05's "a job whose shards are all answered is complete" is untouched, because no such shard is ever placed. This adds option (a) of 47-GAPS B18 beside its option (b) and does not replace it. B18's `complete` clause stays as defence in depth in the exported `jobCompleteOver`, and B18's case now reads that predicate over a real `network-attested` result, so B18a is still caught. O3 and B18a were re-cut and re-observed |
| WR-05 | **fixed** | `7e2801c2` | `reader.read()` is raced against the same signal. The cancel is fire-and-forget, because a port that ignores the signal may not settle a cancel either. WR05a: `Error: Test timed out in 2000ms.` In `cc6ce51f`, the response-cap arm's `reader.cancel()` was also made fire-and-forget, for the same reason. No case isolates that change |
| IN-01 | **accepted** | — | Padding both refusals to a fixed floor delays every refused fetch. The text is still byte-identical (B12), and no requestor-visible text was changed. The oracle is the time between "host not granted" and "address refused". It tells a requestor that a grant covers the host, not which address was refused |
| IN-02 | **accepted** | — | A fallback across checked addresses changes the `AddressPin` contract to many targets, which reaches into both ports. That is not small. The failure is closed (`{error: 'network'}`), and an operator can pin a reachable family with `addresses` |
| IN-03 | **accepted** | — | It fails closed, which is correct for security. Decoding embedded IPv4 is a new classification rule that needs its own cases |
| IN-04 | **fixed** | `4ca200f3` | `3fff::/20` was added as `documentation`, and the edge `3fff:1000::1` reads public. IN04a: `expected null to be 'documentation 3fff::/20'` |
| IN-05 | **fixed (documented)** | `24a76efd` | `ReachGrantsFile`'s docblock states the first-chain rule, with the swap example, and notes that the reach log names the chain used |
| IN-06 | **accepted** | — | Passing an abort into the session from the executor, and tracking endpoints that are still opening in `stop()`, are two changes in the executor and lifecycle code with no failing case today. WR-03's `live` check stops a stopping node's sessions from sending anything new. A fetch already in flight still finishes, and it is recorded |
| IN-07 | **fixed (documented); `referrerPolicy` accepted** | `24a76efd` | `BrowserReachGrantsOption` now says that the exposure falls on the visitor's network, IP address and `Origin`. `referrerPolicy: 'no-referrer'` was not added. The default policy already sends only the origin cross-origin, and `Origin` goes anyway, so it buys little and is a behaviour change with no case |

**Lanes after the last code commit (`cc6ce51f`).** Node: EXIT=0, 251 files passed, 4 skipped;
4321 tests passed, 38 skipped; `real` 68.83 s, `(user+sys)/real` 12.55. Browser: EXIT=0, 459
files passed; 8181 tests passed, 12 skipped; `real` 75.08 s, `(user+sys)/real` 9.35. Each lane was run
alone. Each of these was also run alone at `cc6ce51f`, and each read EXIT=0: `host-runtime.e2e` (3
passed), `app-endpoint-webrtc.e2e` (1), `demo-byo.e2e` (22) and `two-tabs.e2e` (9). In the agents lane,
`agent-handshake.node.test.ts` read EXIT=0, 7 passed, at `4ca200f3`. The full e2e and agents lanes
were not run; the next agent runs them.

---

_Reviewed: 2026-11-23T15:52:41Z_
_Reviewer: Claude (gsd-code-reviewer)_
_Depth: deep_
