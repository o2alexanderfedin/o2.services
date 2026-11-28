---
phase: 47-who-may-grant-network-reach-its-scope-and-the-integrity-lane
plan: 03
subsystem: libp2p-transport, node factories
status: complete
tags: [app-01, o2-60, app-endpoint, peer-limits, egress-tap, inbound-admission]
requires:
  - "47-01: the installed tree and the vitest.config.ts counts it moved first"
provides:
  - "Libp2pTransportOptions.protocol (default O2_RPC_PROTOCOL) and .limits; Libp2pTransport.limits and .maxMessageBytes getters"
  - "PeerLimits: the per-peer gate, peak and inbound-backlog state one libp2p node's transports share"
  - "AppProtocolRefusedError (reason 'reserved-for-the-fabric' | 'already-open')"
  - "EgressGuard.tap(inner): a Transport that records into the same entries and scans the same guarded payloads"
  - "PeerVerifier.admitsInbound(peerId)"
  - "FabricNode.openAppEndpoint(protocol, options?) and BrowserNode.openAppEndpoint, byte-identical"
affects:
  - "47-08 (browser-tier criteria, two-browser WebRTC exchange)"
  - "47-22 (the named plant: openAppEndpoint reuses node.rpc)"
  - "47-25 (barrel export audit)"
  - "o2alexanderfedin/photo-compression#19 (first consumer)"
tech-stack:
  added: []
  patterns:
    - "one shared PeerLimits per libp2p node, passed to every transport started on it"
    - "an inbound admission decorator over a Transport, declared with the same text in both factories"
key-files:
  created:
    - packages/node/src/app-endpoint.node.test.ts
  modified:
    - packages/libp2p/src/libp2p-transport.ts
    - packages/libp2p/src/index.ts
    - packages/libp2p/src/peer-verifier.ts
    - packages/net/src/egress.ts
    - packages/node/src/fabric-node.ts
    - packages/browser/src/browser-node.ts
    - packages/node/src/reachability-guard.node.test.ts
    - vitest.config.ts
decisions:
  - "A second open of one protocol id raises AppProtocolRefusedError with reason 'already-open', not a second error class, so the barrel gains no third callable export"
  - "EgressGuard.tap repeats send's four lines instead of sharing a private method: the walk names no #private method, and the shared form read net/EgressRefusal as reached"
  - "The inbound wait is bounded per peer in BYTES at the transport's own backlog budget, not at a count of MAX_INBOUND_MESSAGES_IN_FLIGHT_PER_PEER messages: the count dropped a burst of small requests on an open-posture node"
  - "admitsInbound runs #refresh first and admits on the standing verdict, so a lapsed acceptance is not served from the verify memo"
  - "The default PeerLimits is constructed in Libp2pTransport's constructor, not in start, so the member-expression ablation list in reachability.node.test.ts does not move"
metrics:
  duration: "about 36 min wall clock (19:52 to 20:29 local, 2026-11-20)"
  completed: 2026-11-20
actuals:
  size_chars_over_4: 14168  # 56673 chars of the f2e868ef..3354ae4f diff / 4; the template's size key is renamed because the vocabulary guard refuses that word
  tasks: 2
  commits: 3
plan_head_before: f2e868ef908ab85b136112ce6e53a5293a8793e8
plan_head_after: 3354ae4f931a76bbc4ab3577054e5357fbcb190f
---

# Phase 47 Plan 03: An app endpoint beside the fabric (APP-01, o2 #60) Summary

An app now gets its own RPC endpoint on its own protocol id, over the same libp2p node as the
fabric. `FabricNode.openAppEndpoint(protocol)` and `BrowserNode.openAppEndpoint(protocol)` refuse
any `/o2/` id by name. Otherwise they start a second `Libp2pTransport` with the fabric transport's
own `PeerLimits` and `maxMessageBytes`, put the inbound admission decorator over it, and build the
`RpcEndpoint` over `this.egress.tap(...)`. The fabric endpoint keeps serving beside it. #60's
node-side criteria hold at real `FabricNode`s, and each criterion was seen to fail under its own
plant.

**The handoff state is not fully green, and one decision is needed (see "Open: the collision
bound").** `reachability.node.test.ts`'s collision pin is red from `8e919bf2` onward. The fix is a
dated raise in a file outside this plan's `files_modified`.

## Commits

| Commit | Type | What |
|--------|------|------|
| `8e919bf2` | feat | Task 1: `protocol`/`limits` options, `PeerLimits`, `AppProtocolRefusedError`, `EgressGuard.tap`, `FabricNode.openAppEndpoint`, the spec, the register row and the ceiling raise |
| `e6772dfb` | fix | The default `PeerLimits` moves into the constructor. `PeerLimits.peakStreamsTo` is removed. The ceiling note is corrected |
| `3354ae4f` | feat | Task 2: `admitsInbound`, `admittedOnly` in both factories, `BrowserNode.openAppEndpoint`, the Task 2 cases, `vitest.config.ts` counts |

All three commits went through `.githooks/pre-commit`, and all 9 cheap guards passed each time.
Each commit was made with explicit paths, and `git show --stat` listed only this plan's files.

## Barrel exports for 47-25

- `@o2/libp2p` `PeerLimits`: reached through `packages/libp2p/src/libp2p-transport.ts`, where `new PeerLimits` is the default when no `limits` option is passed. That construction is in `Libp2pTransport`'s constructor, on the path `FabricNode.start` takes through `Libp2pTransport.start`. It has no register row. The guard did not name it in any run.
- `@o2/libp2p` `AppProtocolRefusedError`: no in-tree caller is reachable. It is constructed only in `FabricNode.openAppEndpoint` and `BrowserNode.openAppEndpoint`, and no entry point calls either method. Its first consumer is o2alexanderfedin/photo-compression#19. It was registered in Task 1's commit `8e919bf2` as `OPEN_FINDINGS` key `libp2p/AppProtocolRefusedError` (`declaredIn: packages/libp2p/src/libp2p-transport.ts`, `callers: 'unreachable-only'`). Task 2 added the browser constructor call, and the guard's re-measurement still reads `unreachable-only` (35/35 green at `3354ae4f`).
- Type-only exports (no call path by construction): `AppProtocolRefusal`.

## The reachability guard's runs, verbatim

**Run 0.** This was the first run, taken on a draft where `EgressGuard.send`'s body had moved into a
private `#sendThrough` that `tap` shared. EXIT=1:

```
     × holds no entry for a symbol that has become reachable 12ms
     × names every unreachable export in one of the two registers 3ms
     × the reported set and the two registers are the same set 4ms
AssertionError: these symbols carry a disposition but the guard now reaches them — delete the entries: expected [ 'net/EgressRefusal' ] to deeply equal []
AssertionError: these callable barrel exports have no call path from any of the five entry points and are in neither register. Wire them, or add a row to OPEN_FINDINGS with a reason a reader can check — a count no longer covers for them: expected [ 'libp2p/AppProtocolRefusedError' ] to deeply equal []
AssertionError: expected [ 'aot/describeWasiFailure', …(120) ] to deeply equal [ 'aot/describeWasiFailure', …(120) ]
      Tests  3 failed | 32 passed (35)
```

The walk names no `#private` method, so it attributed the `new EgressRefusal` inside the private
method to the `EgressGuard` class, which is reached. `EgressRefusal` is disposed under
`DEFERRED_IN_SOURCE` for a reason that did not change. So the draft was the defect, and the
disposition was not: `tap` repeats `send`'s four lines and its docblock says why.

**Run 1.** This was taken on the tree shape that was committed, with the barrel lines in and no
row yet. EXIT=1:

```
     × refuses to let the finding list grow silently past its stated size 9ms
     × names every unreachable export in one of the two registers 7ms
     × the reported set and the two registers are the same set 6ms
AssertionError: the guard found 122 unreachable callable barrel exports against a bound of 121. A HIGHER number means a new exported-but-uncalled symbol arrived — run the guard and read the list. [...]: expected 122 to be less than or equal to 121
AssertionError: these callable barrel exports have no call path from any of the five entry points and are in neither register. Wire them, or add a row to OPEN_FINDINGS with a reason a reader can check — a count no longer covers for them: expected [ 'libp2p/AppProtocolRefusedError' ] to deeply equal []
AssertionError: expected [ 'aot/describeWasiFailure', …(121) ] to deeply equal [ 'aot/describeWasiFailure', …(120) ]
      Tests  3 failed | 32 passed (35)
```

(The `[...]` replaces the guard's standing paragraph about the bound, which is unchanged.)

**Named symbols:** `libp2p/AppProtocolRefusedError` only. Run 0 also named `net/EgressRefusal`;
that was resolved in source, as described above.

**Rows it led to:** one `OPEN_FINDINGS` row, `libp2p/AppProtocolRefusedError`, and
`UNREACHABLE_CEILING` raised 121 to 122 with a dated note. Neither run printed `declaredIn` or
`callers`. They were written from the source, and the guard re-measures both: the
`re-measures whether anything at all calls each open finding` case and the `declaredIn` case went
green at 35/35. **Run 2:** EXIT=0, `Tests 35 passed (35)`.

## Tests and plants

`packages/node/src/app-endpoint.node.test.ts` holds one describe,
`APP-01 - an app endpoint beside the fabric (o2 #60)`, with 6 cases. The spec was red before the
implementation: `TypeError: a.openAppEndpoint is not a function` in all 3 Task 1 cases. There is no
separate RED commit. Each task is one commit, as the plan's protocol requires.

Each plant below was one edit. It was restored by the surgical inverse and checked with `cmp`
against a snapshot taken immediately before planting.

| Plant | Case that went red | Observed text |
|-------|--------------------|---------------|
| `new RpcEndpoint(this.egress.tap(admitted), ...)` changed to `new RpcEndpoint(admitted, ...)` | carries one app request ... | `expected [] to deep equally contain { …(2) }` |
| `/o2/` check narrowed to `/o2/x` | refuses any /o2/ protocol id ... | `expected DuplicateProtocolHandlerError: Handler al… to be an instance of AppProtocolRefusedError` |
| `if (ok) handler(...)` changed to `handler(...)` | delivers to a peer the pinned issuer certified ... | `expected null to be an instance of RpcFailure` |
| `limits: this.transport.limits,` removed | counts app and fabric streams ... | `expected +0 to be 8` (taken again after `e6772dfb` changed the assertion to `b.transport.peakStreamsTo`; same text) |
| `maxMessageBytes: this.transport.maxMessageBytes,` removed | refuses an app message over the bound ... | `expected null to be an instance of RpcFailure` |
| admits fails open while the verdict is pending | delivers to a peer ... (the probe assertion) | `expected undefined to be true` |
| `admitsInbound` returns `true` | delivers to a peer ... | `expected null to be an instance of RpcFailure` |

**Readings that are not isolated.** The first `limits` and `maxMessageBytes` plants (P2 and P3)
were removals whose restore could not be inverted by search. P2 stayed planted while P3 and the
first fail-open plant (P4) ran. Those three first readings are void. The file was restored to the
pre-P2 snapshot by re-inserting the two lines (`cmp`-clean). P2, P3 and P4 were then taken again,
each on its own, and the table shows only those runs. The first P4 run, before the probe assertion
was moved earlier, reddened on B's refusal and not on the probe. The run in the table reddens on
the probe's own assertion.

**The concurrency probe.** In both cases where the window matters, the request left before A's
verdict on its sender existed. Every run printed `APP-01 verdict pending at send: c=true b=true`.
The spec reports this reading and does not assert it, because the race is not controlled.

## Verification

| Reading | Result |
|---------|--------|
| Task 1 verify: app-endpoint, relayed-job, mutation-guard, reachability-guard | EXIT=0, 230 passed. `--reporter=verbose` shows the APP-01 describe title |
| Task 2 verify: app-endpoint, transport-bounds, slow-specs, mutation-guard, vocabulary, reachability-guard | EXIT=0, 288 passed, 1 skipped |
| Also run: relayed-job, egress-manifest, peer-gate, `net/egress.test.ts`, purity, serve-agent-hooks, fabric-node | EXIT=0, 98 passed |
| `npx tsc --noEmit -p .` | EXIT=0 at each commit |
| `grep -c "runOnLimitedConnection: true" libp2p-transport.ts` | 2 |
| Mutation-ledger finds (M3a, M3b, M13, M4, M11, M33, M34, M35, M2a, M2b and every fabric-node and browser-node entry) | each still occurs exactly once (`mutation-guard.node.test.ts` 190/190) |
| `openAppEndpoint` method and `admittedOnly` in the two factories | `cmp`-identical bodies (the docblocks differ by the one sentence naming the other file) |
| Full node lane at `3354ae4f` | EXIT=1, `1 failed / 4038 passed / 45 skipped (4084)`, 279 files, real 123.28 s, host quiet (load/core 0.48 to 1.55 on 32 cores). The one failure is the collision pin below |

### `vitest.config.ts`

- `npx vitest list --project node --filesOnly`: 278 before this plan (47-01's reading, with the tree unchanged since then) and 279 after. The one new path is this spec.
- `O2_UNIT_ONLY=1 ... --filesOnly`: 195, and the new spec is absent from the list.
- The spec starts real nodes, so it became a `MEASURED_NODE_SPANS` row at 12 302 ms. This is the median of three solo module-lifecycle readings: 12 302, 11 514 and 12 480 ms, `(user+sys)/real` 0.77, 0.73 and 0.79, load/core 0.44 to 0.64. `files` 278 -> 279. `sumOfFileSpansMs` 2 438 795 -> 2 451 097. `unitFiles` stays at 195 by the identity `279 - 84`.
- `tests`/`unitTests` were not moved, for the reason 47-01 gives: a `tests` move needs a full-lane reading, and the figure was already behind.

## Deviations from Plan

**1. [Rule 1 - Bug] The shared send path in egress.ts made `net/EgressRefusal` read as reached.**
Found in Task 1 (guard run 0). `tap` repeats `send`'s four lines. Committed in `8e919bf2`.

**2. [Rule 2 - Missing critical] A bound on messages held for a pending verdict.**
Found in Task 2. `readMessage` gives its backlog bytes back before dispatch, so a held message
was counted nowhere. A count cap of `MAX_INBOUND_MESSAGES_IN_FLIGHT_PER_PEER` (4) was tried first.
It dropped requests in a 24-request burst on a node that pins nobody, and the ceiling case hung on
`timed out after 30000ms`. The bound is now in bytes, at
`maxMessageBytes * MAX_INBOUND_MESSAGES_IN_FLIGHT_PER_PEER`. Committed in `3354ae4f`.

**3. [Rule 2 - Missing critical] `admitsInbound` demotes a lapsed acceptance.**
Found in Task 2. `verify`'s memo would return a settled acceptance after its certificate had
lapsed. `admitsInbound` now runs `#refresh` first and admits on the standing verdict. M33's find
is still unique. Committed in `3354ae4f`.

**4. [Rule 1 - Bug] Two side effects of Task 1 on `reachability.node.test.ts`, which is not a cheap guard.**
First, `new PeerLimits` in the static `start` added `libp2p/PeerLimits` to the member-ablation
pinned list. Second, `PeerLimits.peakStreamsTo` collided with `Libp2pTransport.peakStreamsTo`.
`e6772dfb` fixes both inside this plan's files. The third side effect is open (below).

**5. `AppProtocolRefusedError` carries a `reason`.**
The plan asks for "a named error" on a second open of one id. To avoid a third callable barrel
export, that error is `AppProtocolRefusedError` with `reason: 'already-open'`.

**6. `Libp2pTransport.maxMessageBytes` getter (added).**
The plan says `<the fabric transport's own value>`, and nothing exposed that value before this getter.

## Open: the collision bound (decision needed)

`reachability.node.test.ts` > `pins the declarations merged by sharing a file and a name` has been
red since `8e919bf2`. At that commit it read `expected 21 to be less than or equal to 18`, and the
member-ablation case was also red. It now reads `expected 20 to be less than or equal to 18`, and it
is the only red spec in the full node lane. The two collisions that remain are
`packages/net/src/egress.ts#localId` and `packages/net/src/egress.ts#peers`: `tap`'s object-literal
getters share a file and a name with `EgressGuard`'s own. The `Transport` interface sets both names,
in the same way as `core/transport/memory.ts#peers`, which is already on the list. A snapshot
`peers` would break "delegates to `inner`". A computed-key getter would only hide the declaration
from the walk, which is the dodge this case's history refuses three times. The honest fix is a
dated raise from 18 to 20 that names the two entries. That edit is in
`packages/node/src/reachability.node.test.ts`, which is outside this plan's `files_modified`, so it
was not made.

## What was NOT met, and what is unmeasured

- **The node lane is not green at handoff.** The collision pin above is red.
- **`BrowserNode.openAppEndpoint` has no behavioural test in this plan.** Its body is `cmp`-identical to the node one and `tsc` is clean, but no browser or e2e lane was run. The browser-tier criteria belong to 47-08.
- **The per-peer byte bound on held messages is unmeasured.** No case holds a verdict pending while a peer sends past the bound. A peer that never answers `records` is the case it exists for, and building that peer needs a hand-made records responder.
- **The lapsed-acceptance demotion on the inbound gate is unmeasured.** No case lets a certificate expire. T-47-06 is proven for the never-certified peer only.
- **Whether unshared limits really abort the connection was not observed.** P2 reddened on the peak reading first.
- **The concurrency probe's window is reported, not controlled** (`c=true b=true` in every run).
- `enrollment-cost.node.test.ts` failed once in the first full-lane run (`rpc ... timed out after 30000ms`, 87 s in the lane). It passed 3/3 alone (14 s, load/core about 0.36) and passed in the second full-lane run. It reads as load-sensitive, and this plan touches nothing it exercises except `libp2p-transport.ts`'s shared state.

## Threat model

| Threat | Status |
|--------|--------|
| T-47-06 Spoofing | Mitigated: a peer the verifier refuses never reaches the handler (plant-proven). A lapsed certificate is handled in code and unmeasured |
| T-47-07 Information Disclosure | Mitigated: app frames go through `EgressGuard.tap`, which uses the same entries and the same watch list (plant-proven) |
| T-47-08 Denial of Service | Mitigated: one `PeerLimits` per node, and the combined peak stays at 8 (plant-proven). The held-message byte bound is unmeasured |
| T-47-09 Elevation of Privilege | Mitigated: `/o2/` is refused before `handle` (plant-proven) |

## Self-Check: PASSED

- FOUND: packages/node/src/app-endpoint.node.test.ts
- FOUND: 8e919bf2, e6772dfb, 3354ae4f (each an ancestor of HEAD)
- `.planning/STATE.md`, `ROADMAP.md`, `REQUIREMENTS.md` and `config.json` were not touched
