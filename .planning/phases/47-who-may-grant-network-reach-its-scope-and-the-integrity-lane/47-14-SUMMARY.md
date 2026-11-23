---
phase: 47-who-may-grant-network-reach-its-scope-and-the-integrity-lane
plan: 14
subsystem: host-runtime protocol (@o2/net)
status: complete
tags: [app-02, o2-61, host-runtime, message-port, codec, egress-tap]
requires:
  - phase: 47-03
    provides: "FabricNode.openAppEndpoint and EgressGuard.tap, which every app op goes through"
  - phase: 47-08
    provides: "ordering only (keeps this plan out of wave 3); no code used"
provides:
  - "packages/net/src/host-runtime-protocol.ts: HOST_RUNTIME_PROTOCOL_VERSION, HOST_RUNTIME_MAX_IN_FLIGHT, parseHostRuntimeRequest, encodeHostRuntimeReply, describeHostRuntimeRefusal, types HostRuntimeRefusal, HostRuntimeRequest, HostRuntimeOp, HostRuntimeParse, HostRuntimeOutbound, HostRuntimePort"
  - "packages/net/src/host-runtime.ts: HostRuntime (provider, close), types HostRuntimeNode, HostRuntimeProvider"
affects:
  - "47-19 (wires the fetch op, today refused fetch-not-wired)"
  - "47-22 (the bypass-the-tap ledger plant; R1 below is the hand reading)"
  - "47-24 (reference Worker, browser and e2e specs build on this protocol)"
  - "47-25 (barrel audit: list below)"
  - "o2alexanderfedin/photo-compression#19 (first consumer)"
actuals:
  size_chars_over_4: 30223  # 120893 chars of `git diff ae4917f0..42dbff99` / 4; key renamed because the vocabulary guard refuses the template's word
  tasks: 2
  commits: 7  # two task commits, the stored-value register fix, the 47-GAPS B10 row, the gap-closing commit, and two SUMMARY commits
plan_head_before: ae4917f00d2b69d9cb1216c2ab512f43ca4ac414
plan_head_after: 42dbff993f8c8e1fbc28d4f6ff6ad8fac9c2cdb2
tech-stack:
  added: []
  patterns:
    - "a host over an explicit capability object (HostRuntimeNode) that trusted page code assembles; the boundary is read off one interface"
    - "copy every Uint8Array before transferring it, so a transfer never detaches the blockstore's block or ships a whole frame"
key-files:
  created:
    - packages/net/src/host-runtime-protocol.ts
    - packages/net/src/host-runtime.ts
    - packages/net/src/host-runtime-protocol.test.ts
    - packages/node/src/host-runtime.node.test.ts
  modified:
    - packages/net/src/index.ts
    - packages/node/src/reachability-guard.node.test.ts
    - packages/node/src/stored-value-guard.node.test.ts
    - vitest.config.ts
    - .planning/phases/47-who-may-grant-network-reach-its-scope-and-the-integrity-lane/47-GAPS.md
requirements-completed: []  # APP-02 is not complete: the reference Worker on real tabs is 47-24's, the fetch op 47-19's
---

# Phase 47 Plan 14: The host-runtime protocol v1 and its host (APP-02, o2 #61) Summary

A runtime that holds only one end of a `MessageChannel` now uses a node for app RPC, blocks,
discovery and identity through one versioned message protocol. `parseHostRuntimeRequest`
validates every field before the host acts, and refuses by name. `HostRuntime` answers on the
node's side of the port, over a `HostRuntimeNode` capability object that trusted page code
assembles from a started node. App ops go through the node's `openAppEndpoint`, so admission,
the message bound and the egress tap apply to a runtime's frames. Against two real
`FabricNode`s, the runtime completes app request and response both ways, its frame is in A's
egress manifest, it puts, gets and finds a block, reads records, and verifies a chain. No reply
carries the owner seed.

## Commits

| Commit | Type | What |
|--------|------|------|
| `a2a5a36c` | feat | Task 1: codec, host, barrel lines, the hello/whoami/hello-required cases, four `OPEN_FINDINGS` rows and `UNREACHABLE_CEILING` 122 -> 126 |
| `a8037f28` | test | Task 2: the codec spec (node and browser lanes), the real-node cases, `close()` keeps app endpoints with a refusing handler, `vitest.config.ts` counts and span row |
| `f31643bd` | docs | 47-GAPS B10: a node cannot release an app endpoint |
| `fb95ee5e` | test | `stored-value-guard.node.test.ts`: register entry for `host-runtime.ts`, `STORE_CEILING` 53 -> 54, `PERSIST_SITE_CEILING` 76 -> 77 |
| `94b9a0cd` | docs | first SUMMARY |
| `42dbff99` | test | closes the gaps the first SUMMARY listed inside this plan's files: the host closes when the runtime closes its end; the incoming bound, the incoming timeout and the remote non-bytes / remote-error paths are driven; a body at the bound and a zero-byte put into the real store are pinned |

Every commit went through `.githooks/pre-commit` (9 cheap guards passed each time), was made with
explicit paths, and `git show --stat` listed only the intended files. `npm run typecheck` exited 0
after each code commit.

## The reachability guard's first run, verbatim

Taken with the barrel lines in place and no row yet, on the tree shape that was committed.
`npx vitest run --project node packages/node/src/reachability-guard.node.test.ts`, EXIT=1:

```
     × refuses to let the finding list grow silently past its stated size 13ms
     × names every unreachable export in one of the two registers 9ms
     × the reported set and the two registers are the same set 6ms
AssertionError: the guard found 126 unreachable callable barrel exports against a bound of 122. A HIGHER number means a new exported-but-uncalled symbol arrived — run the guard and read the list. [...]: expected 126 to be less than or equal to 122
AssertionError: these callable barrel exports have no call path from any of the five entry points and are in neither register. Wire them, or add a row to OPEN_FINDINGS with a reason a reader can check — a count no longer covers for them: expected [ 'net/HostRuntime', …(3) ] to deeply equal []
+ [
+   "net/HostRuntime",
+   "net/describeHostRuntimeRefusal",
+   "net/encodeHostRuntimeReply",
+   "net/parseHostRuntimeRequest",
+ ]
AssertionError: expected [ 'aot/describeWasiFailure', …(125) ] to deeply equal [ 'aot/describeWasiFailure', …(121) ]
      Tests  3 failed | 32 passed (35)
```

(The `[...]` replaces the guard's standing paragraph about the bound, which is unchanged.)

**Named symbols, and the row each one got:**

- `net/HostRuntime`: row `key: 'net/HostRuntime'`, `declaredIn: packages/net/src/host-runtime.ts`, `callers: 'none'`
- `net/describeHostRuntimeRefusal`: row, `declaredIn: packages/net/src/host-runtime-protocol.ts`, `callers: 'unreachable-only'`
- `net/encodeHostRuntimeReply`: row, `declaredIn: packages/net/src/host-runtime-protocol.ts`, `callers: 'unreachable-only'`
- `net/parseHostRuntimeRequest`: row, `declaredIn: packages/net/src/host-runtime-protocol.ts`, `callers: 'unreachable-only'`

The run printed neither `declaredIn` nor `callers`. Both were written from the source, and the guard
re-measures both. `UNREACHABLE_CEILING` was raised 122 -> 126 with a dated note naming 47-14 and the
four symbols. The constants on the same barrel lines were not named. **Second run:** EXIT=0,
`Tests 35 passed (35)`.

## Barrel exports for 47-25

| Export | Callable | Disposition |
|--------|----------|-------------|
| `HostRuntime` | yes (class) | no in-tree caller: library surface for an embedder; no in-tree entry point constructs `HostRuntime`; first consumer o2alexanderfedin/photo-compression#19. `OPEN_FINDINGS` `net/HostRuntime` |
| `parseHostRuntimeRequest` | yes | no in-tree caller: library surface for an embedder; no in-tree entry point constructs `HostRuntime`; first consumer o2alexanderfedin/photo-compression#19. `OPEN_FINDINGS` `net/parseHostRuntimeRequest` |
| `encodeHostRuntimeReply` | yes | no in-tree caller: library surface for an embedder; no in-tree entry point constructs `HostRuntime`; first consumer o2alexanderfedin/photo-compression#19. `OPEN_FINDINGS` `net/encodeHostRuntimeReply` |
| `describeHostRuntimeRefusal` | yes | no in-tree caller: library surface for an embedder; no in-tree entry point constructs `HostRuntime`; first consumer o2alexanderfedin/photo-compression#19. `OPEN_FINDINGS` `net/describeHostRuntimeRefusal` |
| `HOST_RUNTIME_PROTOCOL_VERSION`, `HOST_RUNTIME_MAX_IN_FLIGHT` | not callable | constants |
| `HostRuntimeRefusal`, `HostRuntimeRequest`, `HostRuntimeOp`, `HostRuntimeParse`, `HostRuntimeOutbound`, `HostRuntimePort`, `HostRuntimeNode`, `HostRuntimeProvider` | not callable | type-only lines |

Task 2 added no barrel line.

## The protocol as built

- Request `{ v: 1, id, op, ...fields }`; reply `{ v: 1, id, ok: true, ...result }` or `{ v: 1, id, ok: false, refusal, reason }`; event `{ v: 1, event, ... }` (`app.incoming`, `stop`). A reply to an unreadable `id` carries `id: null`.
- Ops: `hello`, `whoami` (peer id, node key, owner key = the certificate's `userKey` or `null`), `app.open`, `app.serve` (inbound requests arrive as `app.incoming` events), `app.request`, `app.reply`, `block.get`, `block.put`, `providers`, `recordsFor`, `verifyChain` (clock supplied by the page). `fetch` is refused `fetch-not-wired`; `delegate` and `publish` are refused `not-offered-in-v1`.
- Refusals: `unsupported-version`, `not-in-protocol`, `secret-key-refused`, `not-plain-data`, `hello-required`, `duplicate-id`, `too-many-in-flight`, `malformed`, `not-offered-in-v1`, `fetch-not-wired`, `body-too-large`, `app-not-open`, `op-failed`, `closed`. `describeHostRuntimeRefusal` is exhaustive with no default arm and ASCII-only.
- Precedence, first match wins, stated in the module docblock and held by a case: object; `v`; `id`; plain data; secret names; `op` present; `delegate`/`publish`; `fetch`; op in the protocol; the op's fields. Then the host's stateful checks: `duplicate-id`, `too-many-in-flight`, `hello-required`.
- `HOST_RUNTIME_MAX_IN_FLIGHT = 64`, a stated choice (16 times the per-peer inbound bound of 4). The same number bounds unanswered `app.incoming` requests, which also time out after `DEFAULT_RPC_TIMEOUT_MS`.
- The host closes itself when the port fires `close` (the runtime closed its end). Node fires it; Chromium, Firefox and WebKit in the browser lane did not (measured), so in a page, page code calls `close()`.
- A body over `maxMessageBytes` is refused `body-too-large` before sending. A body AT the bound passes that check; its frame is over the bound, so the receiving node's transport resets the stream and the runtime reads `op-failed` naming the reset (observed: `... reset the stream carrying a 8388629-byte framed message before accepting it`).

## Tests and plants

`packages/net/src/host-runtime-protocol.test.ts`, 22 cases in three describes
(`APP-02 - the host-runtime codec refuses by name (o2 #61)`, `APP-02 - the host refuses by state:
hello, ids, in-flight bound, close (o2 #61)`, `APP-02 - app requests through the host, over an
in-process network (o2 #61)`), over a fake `HostRuntimeNode` whose `block.get` settles when the
test says and whose app endpoints are real `RpcEndpoint`s on a `MemoryNetwork`. `packages/node/src/host-runtime.node.test.ts`, 6 cases in
`APP-02 - #61 acceptance criteria against a real FabricNode`.

Each plant was one edit, restored by the surgical inverse and checked with `cmp` (0) against a
snapshot taken immediately before planting.

| Plant | File | Case that went red | Observed text |
|-------|------|--------------------|---------------|
| P3 version check accepts any integer | protocol | `takes v exactly 1 ...`, precedence | `expected 'accepted' to be 'unsupported-version'` |
| P4 secret-name check off | protocol | `refuses an op or a field naming a secret key ...`, precedence | `secretKey: expected 'not-in-protocol' to be 'secret-key-refused'` |
| P5 in-flight bound `>=` -> `>` | host | `holds 64 requests in flight and refuses one more` | `expected { peerId: 'peer-under-test', ... } to match object { id: 65, ok: false, ... }` |
| P6 duplicate-id check off | host | `refuses an id still in flight ...` | `expected { peerId: 'peer-under-test', ... } to match object { id: 10, ok: false, ... }` |
| P7 hello-required off | host | `refuses before hello ...` | `expected undefined to be 'hello-required'` |
| P9 no `stop` event on close | host | `on close, refuses every outstanding request closed, then sends stop` | `Error: Test timed out in 5000ms.` |
| P10c no copy before transfer | protocol | `encodes a reply with a copy of every Uint8Array ...` | `TypeError: Cannot perform %TypedArray%.prototype.values on a detached ArrayBuffer` |
| P11b fetch not special-cased | protocol | `refuses an op not in the protocol, ... and fetch`, `refuses a block over the node bound ... fetch ...` | `expected 'not-in-protocol' to be 'fetch-not-wired'` |
| P13b any prototype accepted | protocol | `refuses a value that is not plain data ...` | `MessagePort: expected 'malformed' to be 'not-plain-data'` |
| P14c CID canonical-form check off | protocol | `takes CIDs in canonical string form ...` | `expected 'accepted' to be 'malformed'` |
| P15b cycle check off | protocol | `refuses a value that is not plain data ...` (cycle detail) | `expected 'nested deeper than 16 at message.extr…' to contain 'refers back to an enclosing value'` |
| R1 app endpoint built over `admitted`, not `this.egress.tap(admitted)` | `fabric-node.ts` (temporary) | `carries app request and response both ways ...` | `expected [ { …(2) }, { …(2) } ] to deep equally contain { …(2) }` |
| R2 whoami leaks the owner seed as `ownerKey` | node spec helper | `puts and gets a block, ...` (the scan) and the hello/whoami case | `expected [ Array(1) ] to deeply equal []` |
| R3 `body-too-large` check off in `app.request` | host | `refuses an app body over the node message bound ...` | `expected { v: 1, id: 2, ok: false, …(2) } to match object { Object (ok, refusal) }` |
| R5 close does not settle unanswered incoming requests | host | `on close, ... settles an unanswered incoming one ...` | `RpcFailure: rpc to 12D3KooW... timed out after 30000ms` (30 211 ms) |
| N1 unanswered-incoming bound off | host | `holds 64 unanswered app requests and answers one more by name` | `Error: Test timed out in 5000ms.` |
| N2 unanswered-incoming timeout does not reject | host | `fails an app request the runtime does not answer in time ...` | `Error: Test timed out in 5000ms.` |
| N3 a non-bytes remote reply returned as an empty body | host | `names a remote app that replies with something other than bytes, and one that throws` | `expected { body: Uint8Array[], v: 1, …(2) } to match object { id: 2, ok: false, …(1) }` |
| N4 a remote `{ error }` not named | host | same case | `expected 'the node could not complete the opera…' to contain 'the remote app failed: the photo woul…'` |
| N5 no `close` listener on the port | host | `closes when the runtime closes its end ...` (node lane) | `Error: Test timed out in 5000ms.` |
| S1/S2 stored-value ceilings back to 53 / 76 | stored-value guard | `cannot grow silently past its stated size` | `the register holds 54 stores against a ceiling of 53 ...`; `expected 77 to be less than or equal to 76` |
| V1/V2 `unitFiles` back to 195; span row removed | `vitest.config.ts` | slow-specs `states figures consistent with the table they came from` | `expected 195 to be 196`; `expected 196 to be 197` |

**Readings that are not isolated, and what was retaken.** The first P9 and P13 plants used
replacements my helper could not invert (an empty new string; an old string that occurred more than
once), so both stayed planted while P10, P11, P13 and P14 ran. Those first P10, P11, P13 and P14
readings are void. Both files were restored by hand, `cmp` 0 against their snapshots, and P10, P11,
P13 and P14 were retaken alone (the `b` and `c` rows above). The first clean P14 and P15 runs
**survived**: the base32 upper-case CID never parsed, and the depth bound caught a cycle before the
cycle check named it. The cases were sharpened (a base58btc string of the same CID; the cycle's
detail text) and both went red in the table. V2's restore also failed the same way and was restored
by hand, `cmp` 0.

## Verification

| Reading | Result |
|---------|--------|
| Task 1 verify: host-runtime, reachability-guard | EXIT=0 (guard 35/35; spec 2/2) |
| Task 2 verify, final tree, `--reporter=verbose`: host-runtime-protocol, host-runtime, slow-specs, reachability-guard | EXIT=0, 78 passed. The output holds the describe title `APP-02 - #61 acceptance criteria against a real FabricNode` (6 lines) and `APP-02 - the host-runtime codec refuses by name (o2 #61)` (12 lines) |
| purity, vocabulary, stored-value-guard, reachability (final tree) | EXIT=0, 149 passed. At `a8037f28`: purity, vocabulary, mutation-guard, app-endpoint EXIT=0, 317 passed |
| browser lane, `host-runtime-protocol.test.ts`, final tree | EXIT=0, `63 passed / 3 skipped (66)`: the port-close case skips on chromium, firefox and webkit, because none fires `close` (probed in the case). Earlier, on the 18-case file: one run EXIT=1, webkit `Failed to import test file` right after `Vite unexpectedly reloaded a test`, the first browser run after the new `multiformats/bases/base58` import (`packages/core/src/capability.test.ts` already imports it in the same lane); the next three runs EXIT=0 |
| `npm run typecheck` | EXIT=0 after each code commit |
| Full node lane at `a8037f28` | EXIT=1, `1 failed / 4189 passed / 38 skipped (4228)`: `stored-value-guard` named `packages/net/src/host-runtime.ts`. Fixed in `fb95ee5e` |
| Full node lane at `fb95ee5e` | EXIT=0, `Tests 4190 passed / 38 skipped (4228)` |
| **Full node lane at `42dbff99` (final)** | **EXIT=0, `Test Files 250 passed / 4 skipped (254)`, `Tests 4194 passed / 38 skipped (4232)`**, real 68.20 s, user 680.27, sys 156.47, `(user+sys)/real` 12.27; 1-minute load 19.27 before, 33.84 after (32 cores) |

### `vitest.config.ts`

- `npx vitest list --project node --filesOnly`: 252 at the base (47-12's reading), 254 now; the two new paths are this plan's specs. `files` 280 -> 282.
- `host-runtime.node.test.ts` is a `MEASURED_NODE_SPANS` row at **3 908 ms**: module-lifecycle instrument, three solo runs 4 001, 3 889 and 3 908 ms, `(user+sys)/real` 1.07 each, 1-minute load 17.81 to 18.51. `sumOfFileSpansMs` 2 451 097 -> 2 455 005.
- `host-runtime.node.test.ts` retaken on the final tree: 3 753, 3 735 and 3 745 ms. The row was left at 3 908 (about 4 % off, same class).
- `host-runtime-protocol.test.ts` is a unit file: 700, 768 and 730 ms by the same instrument, and 798, 783 and 781 ms with its final 22 cases (vitest `Duration` 964, 945, 947 ms). `unitFiles` 195 -> 196 (`O2_UNIT_ONLY=1 ... --filesOnly` read 199 before the span row and 198 with it).
- The `files` note's base figure is derived (254 less the two new paths is 47-12's 252), not listed at the base commit.
- `tests`/`unitTests` not moved, for the reason 47-01 gives.

## Deviations from Plan

1. **[Rule 3] Task 1's commit carried every op's code, not only hello and whoami.** The codec is one closed list, and splitting the host across two commits would have committed a v1 that refuses its own ops. Task 2's commit is the cases (and the close fix below). 47-13 split the same way.
2. **[Rule 2] `body-too-large`, `app-not-open`, `op-failed` and `closed` are refusal arms beyond the plan's ten.** Without `body-too-large`, a body over the bound was only learned by a 30 s timeout or an opaque transport refusal. `@o2/net` cannot import `MAX_INBOUND_MESSAGE_BYTES` from `@o2/libp2p`, so `HostRuntimeNode.maxMessageBytes` carries the node's own bound (page code passes `node.transport.maxMessageBytes`). The same bound applies to `block.put`. `closed` answers outstanding requests on `close()`. `op-failed` carries a node error (for example `AppProtocolRefusedError`) by its message.
3. **[Rule 1] `close()` does not close the app endpoints.** The first version called `rpc.close()`. That also dropped the replies to the incoming requests it had just failed, and B waited out its 30 s timeout (observed red: `RpcFailure: rpc to ... timed out after 30000ms`). Each endpoint now keeps a handler that refuses at once by name. A node cannot release an app id, so that half is 47-GAPS B10.
4. **Discovery is asked from B's port, not A's.** A node's asking index excludes itself (`DhtRecordIndexOptions.self`, `dht-record-index.ts:245`), so A's own runtime would never list A. The case opens a second host on B. A is enrolled with B so that A holds records to find.
5. **[census, outside `files_modified`] `stored-value-guard.node.test.ts`.** `block.put` is a write site, and the full node lane named it. Per the brief's census rule, this was fixed with dated notes and planted ceilings (S1, S2).
6. **[Rule 2] The host closes when the port fires `close`.** Without this, a runtime that went away left the app requests waiting on it to time out. Added in `42dbff99`; `HostRuntimePort` gains the `close` event type.
7. **`hello` fields are top-level (`name`, `version`), as the plan's behavior text writes them.** A second `hello` is refused `malformed`.
8. **The plain-data walk is bounded and cycle-safe:** depth 16, 4096 values in all. `undefined`, non-finite numbers, `bigint`, functions, any non-plain prototype (including a `MessagePort`, `ArrayBuffer`, other typed arrays and `Date`) are each `not-plain-data`. Bytes are opaque and are not scanned for secret names.

## What was NOT met, and what is unmeasured

- **APP-02 is not complete.** The reference Worker, its browser spec and the real-tab run of #61's first criterion are 47-24's. The fetch op is 47-19's. The ledger's bypass-the-tap plant is 47-22's (R1 above is the hand reading, not a ledger entry). None of this plan's plants is a mutation-ledger entry: `mutation-ledger.ts` is not in this plan's files.
- **47-GAPS B10 (open):** a node cannot release an app endpoint, so a closed host's app ids stay held, refused by name, until the node stops. A second host on the same node gets `already-open`.
- **The runtime closing its own end is proved in the node lane only.** None of the browser lane's engines fires `close` on a port, so the case skips there. In a page, page code must call `HostRuntime.close()`. The real-tab Worker run that would exercise this is 47-24's.
- **The secret scan's needle is A's owner seed only.** A node's own private key is not reachable from the test, so that key is not scanned for directly. `HostRuntimeNode` holds no key, which is the structural half of T-47-34.
- **The webkit import failure** (one run, on the 18-case file) is read as Vite's first-run dependency reload: the run printed `Vite unexpectedly reloaded a test`, and the four browser runs after it were green. It was not reproduced cold, so it is attributed, not proved.

## Open items for the owner

- `delegate` is refused in v1. The node signs no delegation for a runtime, and an ability allow-list has no consumer yet. The reach ability must never be mintable by an app (T-47-35).
- `publish` is refused in v1. Publishing app features needs a signed `CapabilityRecord.extensions` entry, which breaks older peers.
- Lifecycle notifications beyond `stop` (consent, visibility) are not built. They are not in #61's acceptance criteria.
- 47-GAPS B10: add an app-endpoint release to both factories, or rule that v1 allows one runtime per node per app id.

## Threat model

| Threat | Status |
|--------|--------|
| T-47-34 Information Disclosure (keys) | Mitigated. Secret-naming requests are refused by name (P4). `HostRuntimeNode` holds no key. Every reply in the real-node cases is scanned for the owner seed (R2) |
| T-47-35 Elevation (runtime mints a reach grant) | Mitigated. `delegate` is refused `not-offered-in-v1` |
| T-47-36 Information Disclosure (bypass the tap) | Mitigated. App ops go only through `openAppEndpoint`, and the runtime's frame is in A's manifest (R1) |
| T-47-37 Tampering (malformed / non-plain) | Mitigated. Every field is parsed. The walk is bounded and cycle-safe (P3, P13b, P14c, P15b) |
| T-47-38 DoS (in-flight per port) | Mitigated. 64 per port, one more refused by name (P5). 64 unanswered incoming app requests, one more answered by name (N1), and each times out (N2) |

## Self-Check: PASSED

- FOUND: packages/net/src/host-runtime-protocol.ts, packages/net/src/host-runtime.ts, packages/net/src/host-runtime-protocol.test.ts, packages/node/src/host-runtime.node.test.ts
- FOUND: a2a5a36c, a8037f28, f31643bd, fb95ee5e, 94b9a0cd, 42dbff99 (each an ancestor of HEAD)
- `.planning/STATE.md`, `ROADMAP.md`, `REQUIREMENTS.md` and `config.json` were not touched
