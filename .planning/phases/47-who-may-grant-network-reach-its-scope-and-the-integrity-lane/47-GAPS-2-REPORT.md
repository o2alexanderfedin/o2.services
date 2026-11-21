# Phase 47 gap closure, batch 2 of 4: A4, A5, A6, A10

Owner instruction, 2026-11-21: "ensure all gaps are fixed." A row closes only when the fix is in,
a case exists that fails without it, a plant was watched red and restored with `cmp`, and the
observed text is recorded. All four rows meet that. One new row, A20, is opened by A10 and left
open (see the end).

Sequential executor on the main working tree. Every commit was made with explicit paths through
`.githooks/pre-commit`, and all 9 cheap guards passed on each one. `git show --stat` listed only
this batch's files each time.

## Commits

| Commit | Rows | What |
|--------|------|------|
| `2d4a3335` | A5, A6 | `admittedOnly` gains `onRefused`. Both factories count per endpoint and expose `appRefusedAwaitingVerdict(protocol)`. Two node cases |
| `e2a4878f` | A10 | `TabNameRecord` carries `wantsNetworkReach` and `wantedHosts`. `nameRecordFromTab` is `decodeNameRecord`, and `runJob` reads through it. One browser spec |
| `1102ca85` | A4 | `browser-lane-peers.ts` and the browser `commands` in `vitest.config.ts`. Two browser cases. `ORPHAN_MODULE_CEILING` 38 to 39 |
| `fd05a88c` | A4 | The first full node lane named the helper twice. Now `trustAnchors: []`, a store-register row, `STORE_CEILING` 52 to 53 |

Plant restores: each plant was one exact-once string replacement, done by
`scratchpad/plant.py`. It was restored by the inverse replacement and checked with `cmp` against
a copy taken immediately before planting. Every `cmp` printed nothing (`CMP=0`). Each reading
below is isolated: one plant at a time, with no other edit in the tree.

## A5: the per-peer byte bound on messages waiting for a verdict

**Fix (Rule 2: there was no name to expect).** A message past `maxHeldBytes` was dropped by a
bare `return`. Its sender learns only by its own timeout, and a sender the verifier refuses sees
the same timeout. So no case could tell the bound working from the bound absent. `admittedOnly`
now takes an `onRefused` callback. Each factory's `openAppEndpoint` counts it on the endpoint's
entry, and `appRefusedAwaitingVerdict(protocol)` returns the count, or `undefined` for an id
with no endpoint open. This follows `Libp2pTransport.refusedInbound` and `refusedOverBudget`.
The two `admittedOnly` copies and the two `openAppEndpoint` bodies are still byte-identical, read
by `diff` after the edit.

**Case.** `app-endpoint.node.test.ts`, `[47-GAPS A5] drops an app message past the bytes a
sender may hold for a pending verdict, and counts it by name`.
- A pins an issuer nobody holds, with `maxMessageBytes` 16 KiB, so the bound is 64 KiB.
- B's fabric handler never answers, so A's `records` request for B stays pending.
- B sends six app requests one after another, 150 ms apart and not in a burst, so the
  transport's own backlog budget is not what is measured. Each body is `bound / 4 - 200` bytes.
- The case asserts the frame arithmetic itself (`4 * frame <= bound < 5 * frame`). It then
  asserts that the count is exactly 2, that A's verdict on B is still `undefined`, that nothing
  was delivered, and that all six senders got an `RpcFailure`.

| Plant | File | Observed (EXIT=1) |
|-------|------|-------------------|
| P1 `if (held + bytes > maxHeldBytes) {` to `if (false) {` | `fabric-node.ts` | `Error: timed out waiting for A's count of messages past the wait bound` |
| P2 the bound `... * MAX_INBOUND_MESSAGES_IN_FLIGHT_PER_PEER` doubled | `fabric-node.ts` | the same text |

## A6: demoting a lapsed certificate at the inbound gate

**No fix was needed in the code. The case is new.** `FabricNodeOptions` has no clock and no
certificate lifetime, and the comment at `fabric-node.ts` records the owner's reason for not
adding one. `PeerVerifier` binds `Date.now` when it is built
(`this.#now = options.now ?? Date.now`). So the case installs
`vi.spyOn(Date, 'now')` with a mutable offset before any node starts. `afterEach` restores it
after the nodes stop.

**Case.** `[47-GAPS A6] refuses the next app message from a peer whose certificate lapsed after
it was admitted`.
- A pins the provider. C enrolls with the provider and is delivered (`{n:1}` echoed), and A's
  verdict on C is ok.
- The provider is then stopped, so C cannot renew, and the clock moves to
  `DEFAULT_CERTIFICATE_LIFETIME_MS + 60 s`.
- C's next request times out. A's handler count stays 1, A's verdict on C is
  `expired`, and C is still in `a.transport.peers`.

| Plant | File | Observed (EXIT=1) |
|-------|------|-------------------|
| P3 `this.#refresh(peerId)` removed from `admitsInbound` | `peer-verifier.ts` | `AssertionError: expected null to be an instance of RpcFailure` (delivered) |
| P4 `#demoteIfExpired`'s guard: `expiresAt > now \|\| true` | `peer-verifier.ts` | the same text |

P3 shows that `admitsInbound`'s own refresh carries this case: no other `verifiedPeers` reader
demoted C first.

## A10: `TabNameRecord` carries the reach declaration

**Fix.**
- `TabNameRecord` gains `wantsNetworkReach?: true` and `wantedHosts?: readonly string[]`.
  Their docblocks say both are inside the signature.
- `nameRecordFromTab(record)` in `tab-api.ts` is `decodeNameRecord(JSON.stringify(record))`. The
  transport shape is the parsed form of `encodeNameRecord`'s text: `cid` as a string, and
  `delegation` as four plain fields. So 47-02's decoder reads it with every field `payloadOf`
  hashes and with that decoder's own refusals. A non-canonical list is refused, not repaired.
  Nothing is re-encoded.
- `runJob` in `demo/main.ts` now reads its record through this function. Before, it rebuilt the
  record field by field, and that list lost fields twice. A malformed record now throws by name
  before dispatch.
- Kept minimal, as the dispatch asked. The CAP-05 comment that said no shard here is
  `network-attested` was false after this change, and it is rewritten. `failures` now skips a
  `network-attested` shard (47-09 row 16), because its entries are earlier attempts that did not
  answer.
- `nameRecordFromTab` is **not** on the `@o2/browser` barrel. `main.ts` imports it by relative
  path, as it already imports `ice-observer-install.ts`. The first draft did export it. The
  guard then named it in three cases (`expected [ 'browser/nameRecordFromTab' ] to deeply equal
  []`, the hop case, and the ceiling at 123 against 122), because its one caller is inside the
  `window.o2` literal. No package outside `@o2/browser` needs it.

**Cases.** `packages/browser/src/tab-record.browser.test.ts`, 3 cases. Each record crosses a real
`structuredClone` in the harnesses' own shape (`{ ...record, cid: string }`).
- A signed declaring record is read back as declaring.
  - The record: `wantsNetworkReach` is `true`, and `wantedHosts` is canonical.
  - `SignedNameResolver.accept` returns `{ ok: true, cid }`.
  - `submitJob` returns `['network-attested']`.
  - The paired control is the same publisher, module and name, not declaring. It returns
    `['agreed']`.
- The same record with both fields stripped is refused as `bad-signature`. This is the
  fail-closed behaviour 47-09 had only read from the code, now run.
- A reordered host list, and a host list without `wantsNetworkReach`, both decode to `null`.

| Plant | File | Lane | Observed (EXIT=1) |
|-------|------|------|-------------------|
| P5 `nameRecordFromTab` drops `wantsNetworkReach` | `tab-api.ts` | browser, 3 engines | `expected null not to be null` (6 of 9 red) |
| P6 `nameRecordFromTab` drops `wantedHosts` | `tab-api.ts` | browser, 3 engines | `expected undefined to deeply equal [ '*.cdn.example.org', …(1) ]` and `expected { name: 'reacher', …(6) } to be null` (6 of 9 red) |
| P7 `decodeNameRecord` drops `wantsNetworkReach` from its result | `core/src/naming.ts` | browser, 3 engines | `expected undefined to be true` (3 of 9 red) |
| P8 `nameRecordFromTab` drops `delegation` | `tab-api.ts` | e2e `owner-domain-tabs` | `the fabric did not converge inside 20 warm-up dispatches ...: expected false to be true` |

P8 shows that `runJob` really reads through `nameRecordFromTab`: the demo's delegated kernel
record stops verifying when it is dropped there.

## A4: same admission and same bound at `BrowserNode`, on three engines

**What blocked it.** A browser-lane spec runs inside one tab. A tab cannot listen, and the lane
runs no relay, so no remote peer could send to `BrowserNode.openAppEndpoint`.

**Fix (test infrastructure).**
- `packages/node/src/browser-lane-peers.ts` starts real `FabricNode`s (`plain`, `provider`,
  `enrolled`). They listen on TCP and on `/ws` at loopback, with `trustAnchors: []`. Each peer
  can send an app request whose body size is given, and report whether it was answered or what
  kind of `RpcFailure` it got.
- `vitest.config.ts` registers four browser `commands` for it. They load the module by a
  non-literal `import()`, so no project's config load pulls in libp2p. This is the Vitest 4.1.10
  `test.browser.commands` API, read from the installed types; the page side uses `commands` from
  `vitest/browser`.
- The tab dials the peer with `allowPrivateAddrs: true`.

**Cases.** `app-endpoint.browser.test.ts`, 2 new cases.
- A tab that pins the provider's issuer delivers the enrolled peer's request
  (`{ bytes: 64 }`). It drops the stranger's request (`{ answered: false, kind: 'timeout' }`).
  `served` is exactly the certified peer, and the two verdicts are ok and not ok. The stranger
  still holds its connection.
- A tab with `maxMessageBytes` 32 KiB refuses a `cap + 1` request and serves nothing. A `cap / 2`
  request sent after it is delivered. The refused request settled as `timeout` on every engine
  (logged, not asserted).

| Plant | File | Observed (EXIT=1, red on chromium, firefox and webkit) |
|-------|------|------|
| P9 `if (ok) handler(...)` to `handler(...)` | `browser-node.ts` | `expected { Object (answered, reply) } to deeply equal { answered: false, kind: 'timeout' }` |
| P10 `admits` replaced by `Promise.resolve(true)` | `browser-node.ts` | the same text |
| P11 `maxMessageBytes: this.transport.maxMessageBytes,` removed | `browser-node.ts` | `expected true to be false` (the `cap + 1` request was answered) |

**Found while planting.** Under P9 on webkit the teardown also raised `ENOTEMPTY: directory not
empty, rmdir '<tmp>/o2-browser-lane-peer-…/.datastore'`. This is the A14 teardown race. The
helper's `rm` now retries (`maxRetries: 5`). That run left two directories, which were removed by
hand. No later run left any.

**Guards this moved, each red first, raised by one and named in a dated note.**
- `reachability-guard` named the helper as an orphan module: `39 production modules have no
  production importer, against a ceiling of 38 ... packages/node/src/browser-lane-peers.ts`.
- The full node lane named it twice more:
  - `trust-anchors`: `browser-lane-peers.ts:91 names the provenance opt-out outside a test`.
    This was fixed at the source with `trustAnchors: []`. No exemption was added.
  - `stored-value-guard`: `+ packages/node/src/browser-lane-peers.ts media=[filesystem]
    persists=0`. This got a register row, `STORE_CEILING` 52 to 53, and `PERSIST_SITE_CEILING`
    unmoved.
- Both raised ceilings were planted back to their old values and watched red:
  - P13: `the register holds 53 stores against a ceiling of 52`.
  - P14: `39 production modules have no production importer, against a ceiling of 38`.

## Lane readings (EXIT read on the line after the command)

| Lane | Command | EXIT | Result |
|------|---------|------|--------|
| node | `app-endpoint.node.test.ts` | 0 | 8 passed |
| browser (chromium) | `app-endpoint.browser.test.ts tab-record.browser.test.ts`, at `fd05a88c` | 0 | 7 passed |
| browser (firefox) | the same | 0 | 7 passed |
| browser (webkit) | the same | 0 | 7 passed |
| e2e | `two-tabs`, `tab-refusals`, `background-tab`, `owner-domain-tabs` (they drive `runJob`) | 0 each | 6, 3, 3, 1 passed |
| e2e | `app-endpoint-webrtc.e2e.test.ts` | 0 | 1 passed |
| e2e | `demo-byo.e2e.test.ts` (reaches `runJob` through the form) and `funnel-live.e2e.test.ts` (local workerd only, no deployed service, read from its scope fence first) | 0 each | 17 and 2 passed |
| browser, full lane (3 engines) | `npx vitest run --project browser`, at `36ed1c3f` | **1** | 1 failed / 7793 passed / 9 skipped (7803), 447 files, real 102.63 s, load 29 to 68 on 32 cores. `network-reach-composition.browser.test.ts` on chromium, `runs the identical declaring module as a public task`, `expected false to be true` at `outcome.ok`. Green alone on chromium twice (3/3 each). The spec reaches no line this batch changed (it uses no app endpoint and no `TabNameRecord`), and the cause of the one red was not measured |
| cheap guards and `reachability`, `browser-node-contract`, `opt-in-only-sources` | various | 0 | after each fix |
| `npx tsc --noEmit -p .` | | 0 | at each commit |
| node, full, run 1 (at `1102ca85`) | `npx vitest run --project node` | 1 | 2 failed: `stored-value-guard` and `trust-anchors`, both naming the new helper. **Mine**, fixed in `fd05a88c` |
| node, full, run 2 (at `fd05a88c`) | the same | 1 | 3 failed / 4120 passed / 45 skipped, real 122.30 s, `(user+sys)/real` 19.2. `enrollment-cost`, `owner-domain-agents` and `result-signature`, each `enrollment ... provider unreachable ... timed out after 30000ms`. Each green alone: 3/3 at real 25.24 s, 1/1 at 8.36 s, 2/2 at 8.78 s |
| node, full, run 3 (final, at `fd05a88c`) | the same | **1** | 1 failed / 4121 passed / 46 skipped (4168), 279 files, real 131.23 s, `(user+sys)/real` 18.1. `fs-blockstore`, `Test timed out in 5000ms`. Green alone (6/6) |

**The final full node lane is not green.** The lone red is the A14 flake `fs-blockstore`. It
passes alone, and this batch touches no code it exercises. Host conditions: 1-minute load was
18 to 32 at the start of each run and 67 to 71 at the end, on 32 cores (load/core up to 2.2).
Other projects' processes held whole cores: OrbStack at 233% CPU, and several `clang2rust`
binaries at 100% each. Attributing run 2's three enrollment reds to that load is my reading, not
a measurement. Each passed alone, and none of them reaches the code this batch changed: app
endpoints, the tab record, and test support.

## What is not met, not proven, or not isolated

- **A20 (new, open).** `runJob` can now return a `network-attested` shard, and `TabJobReport`
  names the class nowhere. The shard reads as `-1`, `[]` and `0` beside `complete: true`. The
  `failures` exclusion in `main.ts` is not plant-proven, because no spec drives a declaring
  module through `runJob`. It was left open on the dispatch's instruction to keep `runJob`'s
  change minimal. The e2e case looks buildable: CAP-01 refuses a declaring module only against
  sovereign data. **Not tried.**
- **A21 (new, open). The bring-your-own form cannot express a declaring record.** `recordOf`
  (`demo/surfaces/byo.ts:279`) builds the `TabNameRecord` by hand from the form's inputs, and the
  form has no reach inputs. A declaring record entered there loses both fields and is refused as
  `bad-signature`. That refusal is fail-closed and by name. So A10's claim holds for a caller that
  hands `runJob` the record, as every e2e harness does.
- **A20 is a decision for the orchestrator.** Its fix lies inside this batch's files. 47-09's
  disposition for its rows 13 to 16 ("never declares reach") is now false.
- **The browser copy of the A5 counter is not run on the browser lane.** It is byte-identical
  to the node copy by `diff`, and that is its only support.
- **`MEASURED_NODE_SPANS` for `app-endpoint.node.test.ts` is now stale.** The row says
  12 302 ms, and the file took 16.9 s alone in this batch's first run (one reading, not the
  three-run median the row needs). The slow-specs guard stays green because the file is still
  listed as slow. Re-measuring belongs with A12 at 47-23.
- **A6 moves the clock for the whole test file's process.** libp2p's own `Date.now` readers jump
  an hour too. The case passed in every unplanted run here (one solo run and three full lanes), but nothing here shows libp2p is unaffected beyond
  the connection still being open.
- **A4 runs the peers in the Vitest process.** They are not a second machine and not a second
  browser. The case reads a tab's admission and bound against a Node peer over `/ws` loopback,
  not over WebRTC. 47-08's e2e still holds the WebRTC path on chromium only.
- No wire framing was changed (47.1 owns that). No mutation-ledger `find` line was edited.
  `mutation-guard` stayed green throughout.
