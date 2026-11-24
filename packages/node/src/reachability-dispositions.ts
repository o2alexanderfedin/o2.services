/**
 * The disposition register — Plan 22-03.
 *
 * ## What a disposition is, and what it is not
 *
 * It is **not an allow-list**. An allow-list says *"ignore this"*; a disposition says *why* the
 * guard cannot reach a symbol, names who owns closing it, and **goes red when it stops being
 * true**. `requirements-ledger.node.test.ts`'s `WITHOUT_A_CHECKABLE_CLAIM` is the precedent — a
 * named exemption rather than a silent filter — and the defences here are the ones
 * `22-CONTEXT.md` § *The disposition register, not an allow-list* asks for:
 *
 * - one entry per symbol, carrying a reason, as **data rather than prose in a comment**;
 * - a **stale entry is a defect**: if a disposed symbol becomes reachable, the guard reddens
 *   rather than letting the entry sit unnoticed;
 * - an entry naming a symbol that is no longer a callable barrel export also reddens;
 * - the register **cannot grow silently** — it carries a ceiling, and the undisposed residue
 *   carries a per-symbol register of its own: see the note where `OPEN_FINDING_CEILING` used
 *   to stand, below.
 *
 * ## Two registers, and the second one is WIRE-02's — added 2026-08-14
 *
 * {@link DISPOSITIONS} says *why the guard cannot reach a symbol that production does reach*.
 * `OPEN_FINDINGS`, in `reachability-guard.node.test.ts`, says the opposite thing about a
 * disjoint population: those have **no call path at all**, they are named one by one, and the
 * guard requires set equality against the walk. Between them the two registers account for
 * **every** unreachable callable barrel export by name, which is what WIRE-02's row asks for
 * and what a ceiling could never give. Why the second one is not in this file is measured, not
 * stylistic — see the note below.
 *
 * ## The criterion this register is written under
 *
 * *"No disposition is granted on the basis of which tier or which factory a symbol belongs to."*
 * Both causes below are **mechanisms**, not tiers. `global-object-hop` is granted to symbols in
 * `@o2/browser`, `@o2/demo` and `@o2/net` alike, because what they share is how they are reached
 * and not where they live — and the spec asserts that spread rather than trusting this sentence.
 * A rule that read differently for `FabricNode` and `BrowserNode` was written once in this
 * repository and retracted at `0314208`.
 *
 * ## Owner decisions taken 2026-08-08, recorded here rather than inferred
 *
 * 1. **The entry-point set stays at five.** `tools/aot/bench-lifted.ts` rescues four `@o2/aot`
 *    symbols and is nonetheless *not* an entry point — it is a benchmark driver, not a way the
 *    fabric is entered. Those four are disposed under {@link BENCHMARK_DRIVER_ONLY} with the
 *    driver named.
 * 2. **Only symbols with a stated cause are disposed.** Everything else stays an **open
 *    finding**. That is why `OPEN_FINDINGS` exists and is large: criterion 1 does
 *    **not** pass clean on this tree, and this file does not pretend otherwise. **Thirty-seven**
 *    callable barrel exports have no production caller at all (re-derived 2026-08-10; it read
 *    *"forty-seven"* until the `global-object-hop` class was measured rather than listed), in a
 *    milestone named *"Wire What Was Built"*, and that number is the honest reading rather than
 *    something to dispose away.
 */

/** Why the guard cannot reach a symbol. A mechanism, never a tier. */
export type DispositionCause =
  | 'global-object-hop'
  | 'benchmark-driver-only'
  | 'deferred-in-source'
  | 'port-member-dispatch'
  | 'proxy-trap-dispatch'

/** One disposed symbol. */
export interface Disposition {
  /** The barrel that publishes it. */
  readonly barrel: string
  /** The exported name. */
  readonly symbol: string
  /** The mechanism that puts it out of the tracer's reach. */
  readonly cause: DispositionCause
  /** Who owns closing it, and what closing it would mean. */
  readonly owner: string
}

/**
 * Reached only across a global-object hop the tracer cannot follow.
 *
 * `packages/browser/demo/main.ts` assigns an object literal to `window.o2`, and
 * `packages/browser/demo/index.html` invokes its methods from an inline `<script type="module">`.
 * Every symbol below has a **real production caller** inside one of those object-literal methods;
 * none has a traced path, because no static graph crosses an assignment to a global followed by an
 * invocation from HTML.
 *
 * Ten of them sit one or more hops further, behind another member of this same list — the chain
 * is named rather than flattened, so a change in the middle of it is visible. `IdbBlockstore`,
 * `VisibilityGovernor` and `browserWorkerExecutor` sit behind `BrowserNode`; `domThread` sits two
 * hops out, behind `browserWorkerExecutor`; `GrantedConsent` behind `readConsent`/`grantConsent`;
 * `browserLabel` and `identifyBrowser` behind `currentBrowserLabel`; `colourOf` behind
 * `verifyColouring`; `readPiPartial` behind `projectPiPartial`; and `startReportFromCounts` behind
 * `start-outcome.ts`'s own `report`, whose reachable caller is `main.ts#startReport`.
 *
 * **Closing this class means making the entry real**, not excusing it: extract the inline script
 * into a module the tracer can root on, or teach the graph the `window.o2` assignment. Until then
 * these are a fact about static tracing, and the guard's own header says so.
 *
 * ## Grown 16 → 26, measured 2026-08-10 — and the list was never derived until now
 *
 * The v1.1 milestone audit's `G14` reported that **four** π symbols (`demo/buildPiInput`,
 * `demo/estimatePi`, `demo/piErrorBound`, `demo/projectPiPartial`) sit in the open findings while
 * being called from `main.ts#runPi`, a method of the `window.o2` literal, exactly as `answerOf` is
 * from `runColouring`. That was true and it was **under-counted, because it was found by reading
 * rather than by measuring** — and this list had the same provenance, which is why the gap existed
 * at all: sixteen symbols somebody noticed, in a class nobody had ever enumerated.
 *
 * **Derived, this time.** The register's own stated closing condition — *"teach the graph the
 * `window.o2` assignment"* — is executable, so it was executed: every declaration in
 * `packages/browser/demo/main.ts` was given an edge from a root, and `unreachableExports` was run
 * before and after. **Exactly 26 symbols flip from unreachable to reachable**, and the 16 already
 * here are a strict subset of them. The other 10 — `browser/GrantedConsent`,
 * `browser/browserLabel`, `browser/identifyBrowser`, `core/startReportFromCounts`,
 * `demo/buildPiInput`, `demo/colourOf`, `demo/estimatePi`, `demo/piErrorBound`,
 * `demo/projectPiPartial`, `demo/readPiPartial` — were sitting in the open findings. The other 10
 * dispositions (4 `benchmark-driver-only`, 6 `deferred-in-source`) do **not** flip, which is the
 * cross-check that the plant separates this class rather than merely reaching more of the tree.
 *
 * **Every terminus was then read individually rather than taken from the plant**, because a plant
 * that roots all of `main.ts` would also rescue a symbol reached only from dead code in that file.
 * Each of the ten walks back to a member of the `api` literal at `main.ts:449`, assigned to
 * `window.o2` at `:1279`: `runPi` (:774), `verifyAnswer` (:983), `startReport` (:680),
 * `grantConsent` (:465), `consentState` (:461), `revokeConsent` (:473), `start` (:483),
 * `discoverRelays` (:592), `autoStart` (:644).
 *
 * **This paragraph said "two of the ten" and the measured answer is six — FIXED 2026-08-11.**
 * `unreachableExports` filtered same-file callers out of the list it reported, so a symbol whose
 * every caller sits in its own file rendered as *"no production code calls it"*. The count was
 * never measured when it was written; running the repaired guard over the same ten gives
 * `browser/browserLabel` (1), `browser/GrantedConsent` (2), `browser/identifyBrowser` (1),
 * `core/startReportFromCounts` (2), `demo/colourOf` (1) and `demo/readPiPartial` (1) — **all six
 * of the non-hop dispositions, each with zero cross-file callers**, which is why every one of
 * them read empty. The filter is gone (`reachability.ts:916`) and the case that proves it is
 * `reachability-guard.node.test.ts`'s one-edge plant, watched red first.
 *
 * **The caveat it raised has been discharged, not inherited**: an empty caller list now means
 * what it says. The chains above were still walked over the raw graph rather than the verdict,
 * and that remains the right method — but it is no longer forced by a defect.
 *
 * **The list is no longer trusted to be complete**: `reachability-guard.node.test.ts` re-derives
 * it on every run and reddens in both directions — an undisposed symbol that flips, and a
 * `global-object-hop` entry that does not.
 *
 * ## Grown 26 → 27, 2026-08-13 — and the guard named the entrant, nobody read it off
 *
 * `core/describeStartReport` joined when `reachability.ts` learned to resolve a name destructured
 * from `await import(…)`. It is worth stating what changed and what did not. Its production caller
 * — `main.ts#startReport`, a member of the `window.o2` literal — was there all along, but the
 * graph had **no edge into the symbol at all**: `const { describeStartReport } = await
 * import('@o2/core')` binds a local `BindingElement`, and the call below it landed on a node id
 * inside `main.ts` that nothing declares. So this symbol was invisible to the closing condition
 * this very docblock states: teaching the graph the `window.o2` assignment would not have rescued
 * it, because an in-degree of zero does not care what is rooted. It was a **third mechanism**
 * hiding a member of this class, and it read as *"no production code calls it"* in the open
 * findings for as long as it existed.
 *
 * **Not read off the source — the derived case above failed and named it**, verbatim: *"these
 * become reachable the moment the window.o2 assignment is traced … expected
 * `[ 'core/describeStartReport' ]` to deeply equal `[]`"*. That is the G14 defence working the
 * way it was built to: the class was re-derived, the register disagreed, and the register was
 * wrong.
 */
const GLOBAL_OBJECT_HOP: readonly string[] = [
  // `libp2p/RelayReask` sat here from 47-GAPS B25 until B26 (2026-11-23), when `FabricNode.start`
  // became a second caller and the guard reached it: *"these symbols carry a disposition but the
  // guard now reaches them — delete the entries: expected [ 'libp2p/RelayReask' ] to deeply
  // equal []"*.
  // 47-GAPS B23, 2026-11-23 (owner ruling: the hosted runtime's name and version in the usage
  // telemetry). `FunnelReporter.hostedRuntime` calls it, and the demo calls that from
  // `main.ts#start` through `node.hostedRuntimes.observe`. `start` is a member of the `api`
  // literal assigned to `window.o2`. Not read off the source: the derived case named it,
  // *"expected [ 'net/funnelRuntimeLabel' ] to deeply equal []"*.
  'net/funnelRuntimeLabel',
  // AUTH-03's browser half, added 2026-08-20 when `TabApi.runJob` began minting a capability
  // chain for an owner-pinned shard. All three reach production through `runJob` ->
  // `sovereignChainsFor` -> `chainsForOwner` -> `delegateWith`, and the guard's own hop-tracing
  // arm reports all three flipping to reachable — which is why they are here rather than in
  // OPEN_FINDINGS. `DelegationSignerMismatchError` is on the same chain: `delegateWith` throws
  // it, so a `throw new` is its call site.
  'browser/chainsForOwner',
  'core/DelegationSignerMismatchError',
  'core/delegateWith',
  'browser/BrowserNode',
  'browser/GrantedConsent',
  'browser/IdbBlockstore',
  'browser/VisibilityGovernor',
  'browser/browserLabel',
  'browser/browserWorkerExecutor',
  // AOT-05's gateway loader and the three symbols behind it, added 2026-08-17 when
  // `TabApi.fetchModule` gave `loadArtifact` a production consumer for the first time.
  //
  // **This is a class change, not a ceiling raise to make room.** All four sat in
  // `OPEN_FINDINGS` under one shared reason — *"nothing in production imports
  // `streaming-load.ts`"*, and, on `loadArtifact`'s own row, *"Nobody has wired a gateway
  // fetch into a page and nobody has decided to."* Somebody has now: `#fetch-byo` in
  // `demo/index.html` calls `window.o2.fetchModule`, which calls
  // `src/gateway-module.ts#fetchModuleForDispatch`, which calls `loadArtifact`, which calls
  // `gatewayUrl` and `cidDefect`; the refusal path renders `describeLoadFailure`. That chain
  // is entirely cross-file and entirely real, and it is invisible here for exactly one
  // reason: its head is a member of the `api` literal assigned to `window.o2`.
  //
  // Not read off the source. The derived case named all four verbatim, *"expected
  // [ 'browser/cidDefect', 'browser/describeLoadFailure', 'browser/gatewayUrl',
  // 'browser/loadArtifact' ] to deeply equal []"* — the G14 defence doing its job for the
  // fifth recorded time, and the first time it has been used to *retire* open findings
  // rather than to catch a missing entry.
  //
  // The three that remain open — `cacheVerdict`, `describeCacheVerdict`, `measureRepeatLoad`
  // — are deliberately not here. They are the two-visit code-cache measurement, which
  // `code-cache.e2e.test.ts` drives and no page calls. Wiring the loader did not wire them,
  // and moving them would be the ceiling absorbing work nobody did.
  'browser/cidDefect',
  'browser/classifyStartError',
  'browser/currentBrowserLabel',
  'browser/describeLoadFailure',
  'browser/domThread',
  // AUTH-02, 2026-08-14. Called from `main.ts#start` — a member of the same `api` literal as
  // `classifyStartError`, `firstGap` and `probeEnvironment` three lines either side of it, and
  // hidden by the same `window.o2` assignment. Not read off the source: the derived case named
  // it verbatim, *"expected [ 'browser/enrolledIssuer' ] to deeply equal []"*, which is the
  // G14 defence doing its job for the second recorded time.
  'browser/enrolledIssuer',
  // AUTH-03, 2026-08-20 — `enrolledIssuer`'s sibling, added by the same route and for the same
  // reason one line up: `main.ts#start` calls it, `start` is a member of the `api` literal
  // assigned to `window.o2`, and that assignment is the one edge this graph cannot trace.
  //
  // What it does, because the name does not say: it reads back the user key of the certificate
  // a *previous* start stored, so the tab can declare itself an owner node of its own owner.
  // Before it existed every demo tab published `sovereignFor: []` and an owner-pinned shard was
  // unplaceable on the owner's own device. `owner-domain-tabs.e2e.test.ts` is the production
  // reading of that chain end to end.
  //
  // Not read off the source. The derived case named it verbatim, *"expected
  // [ 'browser/enrolledUserKey' ] to deeply equal []"* — the G14 defence for the seventh
  // recorded time, and the second on this one file.
  'browser/enrolledUserKey',
  'browser/firstGap',
  'browser/gatewayUrl',
  'browser/grantConsent',
  // AUTH-01/02/04, 2026-08-17 — the visitor-enrolment set, ten symbols arriving together and
  // by the established route. `TabApi.enrolmentOffer`, `acceptEnrolment` and `declineEnrolment`
  // are members of the same `api` literal as `grantConsent` and `enrolledIssuer`, and they call
  // this set; `main.ts#start` calls `readEnrolment` and `visitorEnrolmentOption`. Every one is
  // hidden by the same `window.o2` assignment and by nothing else.
  //
  // **Not read off the source — the derived case named all ten verbatim before this list was
  // touched**, which is the G14 defence doing its job for the sixth recorded time:
  // *"expected [ 'browser/GrantedEnrolment', 'browser/InsecureOriginError',
  // 'browser/acceptEnrolment', 'browser/canHoldVisitorKey', 'browser/forgetVisitorKey',
  // 'browser/readEnrolment', 'browser/revokeEnrolment', 'browser/visitorKeyPair',
  // 'browser/visitorOperatorId', 'core/generateSubtleKeyPair' ] to deeply equal []"*.
  //
  // `core/generateSubtleKeyPair` is on this list rather than in `OPEN_FINDINGS` for a reason
  // worth stating: it lives in `@o2/core` and its only caller is `visitorKeyPair` two barrels
  // away, which is itself behind the hop. CRYPTO-01 is why it is there at all — exactly one
  // production file may perform WebCrypto Ed25519 operations — so this is a symbol whose
  // *location* is a guard's requirement and whose *reachability* is the tracer's limit.
  'browser/GrantedEnrolment',
  'browser/InsecureOriginError',
  'browser/acceptEnrolment',
  'browser/canHoldVisitorKey',
  'browser/forgetVisitorKey',
  'browser/identifyBrowser',
  'browser/loadArtifact',
  'browser/probeEnvironment',
  'browser/readConsent',
  'browser/readEnrolment',
  'browser/revokeConsent',
  'browser/revokeEnrolment',
  'browser/visitorKeyPair',
  // `browser/visitorOperatorId` stood here from 2026-08-17 until 2026-09-16, and its entry is
  // gone rather than rewritten — the same disposal `core/checkpointsInto` got below, for the
  // mirror-image reason. That symbol stopped being *hidden*; this one stopped *existing*. It
  // derived the `operatorId` a tab sent at enrolment; under VER-11 the provider derives that
  // field itself, so `main.ts#visitorEnrolmentOption` stopped calling it and nothing else ever
  // did. **This guard is what found that**, in the commit that removed the caller: a symbol
  // disposed `global-object-hop` that no longer becomes reachable when the hop is traced is
  // one whose entry names the wrong cause, which is exactly what the derived case said.
  // `core/checkpointsInto` stood here from 2026-08-16 until 2026-08-18 and its entry is gone
  // rather than rewritten, because the symbol is no longer hidden by anything. It was on this
  // list for one reason: its only caller was `main.ts#runColouring`, behind the `window.o2`
  // assignment the walk cannot follow. `bin/agent.ts`'s `--coordinate` leg now calls it too,
  // from a Node entry point the graph traces directly, so there is nothing left to dispose.
  // Not read off the source: the derived case went red first and named it verbatim,
  // *"expected [ 'core/checkpointsInto' ] to deeply equal []"* — the same G14 defence that
  // put it here, working in the other direction.
  'core/describeStartReport',
  // AUTH-01, 2026-08-17. See the visitor-enrolment block above for why a `core/` symbol is on a
  // list of things the demo page hides: CRYPTO-01 requires the `generateKey` call to live in
  // `ed25519-backend.ts`, and its only caller is `@o2/browser`'s `visitorKeyPair`, behind the hop.
  // AUTH-07, 2026-09-06 — two symbols arriving together, in the same position as the sibling
  // below and by the same route. `visitorKeyPair` is their only caller and it is already on
  // this list, so they are hidden by the same `window.o2` assignment and by nothing else.
  // They exist because a key that must be SEALED cannot be generated non-extractable: sealing
  // needs bytes and such a key has none to give.
  //
  // **Not read off the source — the derived case named both verbatim before this list was
  // touched**, which is the G14 defence again: *"+ \"core/generateSealableSubtleKeyPair\",
  // + \"core/importSealedSubtleKeyPair\""*.
  // `'core/generateSubtleKeyPair'` stood here from 2026-08-17 until 2026-09-06. It has MOVED
  // to {@link DEFERRED_IN_SOURCE} rather than been deleted, and the derived case is what
  // moved it: *"these carry a global-object-hop disposition but do NOT become reachable when
  // the hop is traced, so whatever keeps them unreachable is not that mechanism — the entry
  // names the wrong cause"*. It was right. The hop no longer reaches it, because
  // `visitorKeyPair` calls the sealable form instead, and the two below are what it calls.
  'core/generateSealableSubtleKeyPair',
  'core/importSealedSubtleKeyPair',
  // AUTH-06, 2026-09-04. `browser-node.ts#resolveProtectedSeed` calls it on every start with a
  // passphrase, to decide whether the key it already derived is the one that opens the envelope
  // it just read; `BrowserNode.start` is its route in, and `browser/BrowserNode` is four lines
  // up on this same list. Its sibling `core/openWithKey` is deliberately NOT here — `openSecret`
  // delegates to it from inside `@o2/core`, so it has a caller the graph traces directly, and a
  // symbol with an in-package caller is not hidden by this hop.
  //
  // Not read off the source: the derived case named it verbatim, *"expected
  // [ 'core/sealedUnderSameKey' ] to deeply equal []"*.
  'core/sealedUnderSameKey',
  'core/startReportFromCounts',
  'demo/answerOf',
  'demo/buildPiInput',
  // The primes trio, added 2026-08-17 when `TabApi.runPrimes` gave the workload a caller and
  // closed audit finding G4's primes half. **Exactly the same mechanism as the pi entries above
  // and the same reclassification G14 was raised about**: nothing here became unreachable or
  // reachable by accident — `demo/main.ts`'s `runPrimes` calls all three, and they read as
  // unwired only because the `api` literal is reached through the `window.o2` hop the walk
  // cannot see. Not read off the source: the derived case named all three verbatim,
  // *"expected [ 'demo/buildPrimesInput', 'demo/projectPrimeCount', 'demo/readPrimeCount' ] to
  // deeply equal []"*, which is the G14 defence doing its job for the fourth recorded time.
  //
  // `readPrimeCount` has no direct call in `main.ts` and belonged here for that reason:
  // `projectPrimeCount` calls it, so it was reachable through the same hop one edge further
  // along.
  //
  // **`demo/projectPrimeCount` and `demo/readPrimeCount` left this list on 2026-08-19, and
  // they are gone rather than rewritten** — the same shape, and the same direction, as
  // `core/checkpointsInto` above. `bin/agent.ts`'s sovereign coordinator leg (AUTH-03/MR-02/
  // VER-09) calls both from a Node entry point the graph traces directly: `projectPrimeCount`
  // is the aggregation's projection and `readPrimeCount` prints each owner's own contribution.
  // Nothing hides them any more, so there is nothing left to dispose. Not read off the source:
  // the derived case went red first and named them verbatim, *"expected [
  // 'demo/projectPrimeCount', 'demo/readPrimeCount' ] to deeply equal []"* — the G14 defence
  // working in the other direction for the second recorded time.
  //
  // `demo/buildPrimesInput` stays: the leg takes each owner's row as **bytes from a file**
  // rather than building one, which is the whole of `--sovereign-row`'s contract, so the
  // builder is still reached only through the page's hop.
  'demo/buildPrimesInput',
  'demo/colourOf',
  'demo/estimatePi',
  'demo/piErrorBound',
  'demo/projectPiPartial',
  'demo/readPiPartial',
  'demo/verifyColouring',
  // RUN-02, 2026-09-02 — the kill switch's two matchers, arriving by the established route.
  //
  // `demo/main.ts` imports `src/kill-switch.ts` at module scope, so the *module* is reached;
  // what is not reached is the call. `switchEndpointFor` and `new KillSwitch` are called from
  // `main.ts#start`, a member of the same `api` literal as `grantConsent` and `enrolledIssuer`
  // above, and `isHaltedFor` is called from `KillSwitch.halted()` — which is what the `paused`
  // closure handed to `BrowserNode.start` calls. `clientVersionFrom` is called from
  // `main.ts#thisPageVersion`, on the same chain. Every one of them is hidden by the same
  // `window.o2` assignment and by nothing else.
  //
  // **They were tried in the barrel one commit earlier and refused**, at `the guard found 118
  // unreachable callable barrel exports against a bound of 116` — correctly, because at that
  // moment nothing on the tree called either one. They were held out of `packages/libp2p/src/
  // index.ts` until this wiring landed rather than registered ahead of it, which is the
  // difference between a register entry and a ceiling absorbing work nobody did.
  //
  // Not read off the source. The derived case named both verbatim: *"these become reachable
  // the moment the window.o2 assignment is traced, so they have a real production caller and
  // are being counted as unwired — add them to GLOBAL_OBJECT_HOP … expected
  // [ 'libp2p/clientVersionFrom', 'libp2p/isHaltedFor' ] to deeply equal []"*.
  'libp2p/clientVersionFrom',
  'libp2p/isHaltedFor',
  'net/findReservedPeers',
  'net/publishStartOutcome',
]

/**
 * Called only from `tools/aot/bench-lifted.ts`, which the owner ruled on 2026-08-08 is **not** an
 * entry point.
 *
 * `22-CONTEXT.md` pinned the five-module entry set on the reading that the three
 * runnable-but-unnamed modules rescue *zero* symbols, and instructed that when that stopped being
 * true the set becomes an owner question. It stopped being true — these four are the difference —
 * and the question was put and answered: the set stays at five, and these carry a stated reason
 * instead. Adding `bench-lifted.ts` as a root would close them, and that is the decision that was
 * declined rather than a gap that was missed.
 *
 * ## This cause is measurably INCOMPLETE as of 2026-08-13, and it is flagged rather than rewritten
 *
 * Rooting `packages/aot/src/wasi-executor.ts#execute` alone flips **five** `@o2/aot` symbols:
 * `aot/describeWasiFailure`, disposed under {@link HIDDEN_BY_DISPATCH}, and all four below.
 * Reading the source confirms the measurement — `shardArgv` at `wasi-executor.ts:818`, and
 * `pinnedWasiImports`, `seededStream` and `taskSeed` at `:825`, all inside `run`, which `execute`
 * calls at `:751` — and `WasiExecutor` is constructed in production at `fabric-node.ts:2248` and
 * `browser-node.ts:1426`.
 *
 * So *"called only from `tools/aot/bench-lifted.ts`"* is **not true**: these four have a second
 * caller, on the production dispatch path, hidden by the port-member mechanism. They are left on
 * this cause on purpose. The owner ruling they record is about the **entry-point set**, which
 * nothing in this repair touches, and re-causing four symbols is a decision to *put* rather than
 * to take in passing. What is not left alone is the sentence: it is corrected here, with the
 * measurement beside it, so the next reader is not misled by a cause that has stopped describing
 * the tree.
 */
const BENCHMARK_DRIVER_ONLY: readonly string[] = [
  'aot/pinnedWasiImports',
  'aot/seededStream',
  'aot/shardArgv',
  'aot/taskSeed',
]

/**
 * Not wired **because the source that would wire it says not to, in writing**.
 *
 * These are the ones the v1.1 audit reported as unwired and that turned out, on reading, to be
 * deliberate deferrals with a stated reason and a stated remedy. A guard that reports a
 * documented decision as a defect trains its reader to ignore it, so each carries the sentence
 * that defers it — and if that sentence is ever deleted or reversed, the entry stops describing
 * the tree and the register goes red.
 *
 * - `net/EgressRefusal` — `packages/net/src/churn.ts` states that an `EgressRefusal` on this
 *   node's own outbound request arrives as `send-failed` and classifies `'node'`, *"and it is
 *   stated here deliberately rather than left to be inferred. If a later phase decides an egress
 *   refusal deserves `'sender'`, it makes `EgressRefusal` carry the `SendRefused` marker; it does
 *   not widen this branch back onto `send-failed`."* Catching it by name is the change that
 *   comment declines.
 * - `net/checkBlockstoreConformance` — it fails any store whose `size !== 0`, so it **cannot**
 *   run at construction on a node that already holds blocks. It is a conformance harness over a
 *   fresh store by construction, not a runtime check, and wiring it into a factory would refuse
 *   every restart.
 * - `bench/sweepNodeCount` — `packages/bench/src/index.ts` says of it, in its own words, that it
 *   *"is a separate question and is not settled here"*. `bin/bench.ts` writes its own ladder
 *   because it varies redundancy per rung, which this signature cannot express.
 * - `net/remoteDispatch` — carries NET-09's `'sender'` classification, which is the same deferral
 *   as `EgressRefusal` seen from the other end.
 *
 * ## The `ed25519-backend.ts` port, added 2026-08-18 — five rows, one ruling
 *
 * `core/createNobleSyncVerifier`, `core/Ed25519NotInitializedError`, `core/getAsyncVerifier`,
 * `core/getSyncVerifier` and `core/initEd25519` sat in `OPEN_FINDINGS` until today, under a
 * reason whose last sentence read *"An open decision, not a decision against wiring."* **That
 * sentence is false, and it was false when it was written** — CRYPTO-03 had already taken the
 * decision, four days earlier, with the measurement beside it. The row was describing the
 * module's docblock, which predates the ruling, rather than the ledger that supersedes it.
 *
 * The sentence this class's contract asks each row to carry is CRYPTO-03's own, verbatim:
 * *"The port therefore stays unwired **as a decision** rather than as a deferral."* What backs
 * it is measured rather than preferred, and it is worth restating because it makes wiring these
 * **affirmatively wrong** rather than merely undone. Routing the nine direct verification sites
 * through the port *"would select nothing"* — `Ed25519Backend` is a one-member union and the
 * initialiser sets the sync verifier to the noble arm unconditionally, discarding the probed
 * backend, so it is the same `ed25519.verify` wrapped the same way. And it *"would only **add**
 * a failure mode the trust path does not have"*: the not-initialised error thrown into a
 * synchronous verification that arrives before three entry points have resolved the promise,
 * whose fail-closed handling is a `catch` returning `false` — i.e. the `catch` that is already
 * there, plus a bootstrap-ordering hazard.
 *
 * **Two things make this a disposition rather than either of the other two moves.** Wiring is
 * refused above. Retiring the barrel exports is *blocked*, not declined:
 * `libsodium-absence.e2e.test.ts` builds its CRYPTO-05 measurement page by importing two of
 * these five **from the `@o2/core` barrel**, gzips the result and holds it against
 * `VERIFIER_BUDGET_BYTES`, so removing them from the barrel deletes a measurement rather than a
 * capability. A published surface with a written owner ruling against wiring it is exactly what
 * this cause is for.
 *
 * **What this does NOT claim**, stated because five rows arriving together is the shape a
 * register grows decorative in: none of the five acquires a call path here. They have none, they
 * are named individually, and `requirements-ledger.node.test.ts` independently holds WIRE-02's
 * own sentence that `getSyncVerifier` has no production caller — a claim that reddens the moment
 * anybody wires one. This entry records who decided and on what measurement; it does not record
 * work being done.
 */
const DEFERRED_IN_SOURCE: readonly string[] = [
  'bench/sweepNodeCount',
  // AUTH-07, 2026-09-06. Moved here from {@link GLOBAL_OBJECT_HOP} because that cause stopped
  // being true: `visitorKeyPair` now calls the sealable form, so the hop no longer reaches
  // this symbol. `ed25519-backend.ts` states the deferral and its remedy at the function —
  // kept because two browser specs need a non-extractable pair and cannot reach the module
  // across a package boundary, deleted the day they stop or a production caller appears.
  'core/generateSubtleKeyPair',
  // Audit finding G7, owner decision 2026-08-08. `discovery.ts`'s docblock now carries the
  // whole argument: a fallback chain needs a genuine second source, and an empty
  // `MemoryRecordIndex` in front of the RPC index would compose the types and demonstrate
  // nothing, because a first link that is always empty always falls through. Composed on
  // those terms the finding would go green and NET-06 would be no truer — which is the one
  // clause of this note that survived 2026-08-18 intact, and the tail of it that read
  // *"so it stays open and says so"* did not. NET-06 is `[x]`, closed on a different leg
  // entirely: no browser-tier path selected executors from an index answer while
  // `bin/bench.ts --discover` did, and `demo/main.ts`'s `discoveredPool` ended that. The
  // deferral of these two is unchanged and rests on its own argument, not on that row's
  // state. **Disposed on the source's stated deferral, not on the finding being tiresome.**
  'core/FallbackRecordIndex',
  'core/MemoryRecordIndex',
  // CRYPTO-03, owner ruling 2026-08-11, moved out of `OPEN_FINDINGS` on 2026-08-18. See the
  // block above for the sentence that defers each of these and for why neither wiring nor
  // retirement is the move. The two with in-file callers are `createNobleSyncVerifier` (from
  // the initialiser) and `Ed25519NotInitializedError` (from both getters); the other three
  // have no caller of any kind.
  'core/Ed25519NotInitializedError',
  'core/createNobleSyncVerifier',
  'core/getAsyncVerifier',
  'core/getSyncVerifier',
  'core/initEd25519',
  'net/EgressRefusal',
  'net/checkBlockstoreConformance',
  'net/remoteDispatch',
]

/**
 * Reached only from a member **nothing in the tree ever names** — a port implementation invoked
 * through its interface, or a `Proxy` handler invoked by the engine.
 *
 * ## Why this is a disposition and not a graph edge
 *
 * `attestResults` returns `{ nodeId, execute }` and `signResult` is called inside that `execute`.
 * `attestResults` is **reached** — `fabric-node.ts:2319` and `browser-node.ts:1504` compose it on
 * every node — and yet `attesting-executor.ts#execute` has an in-degree of **zero**, because every
 * caller in the repository writes `executor.execute(task)` against the `Executor` port and the
 * member edge lands on `packages/core/src/ports.ts#execute`. The interface member is reached; the
 * implementation is not; and the checker cannot say which object is behind the reference, because
 * that is a run-time fact.
 *
 * **Three graph edges were considered and each is over-connection**, which is why this is a
 * register entry instead:
 *
 * 1. *"A member call on an interface member reaches every implementation of that member."* Every
 *    `execute` in the tree becomes reached from any `.execute()` call anywhere — thirteen
 *    implementations off one call site, whether or not anything composes them.
 * 2. *"An object-literal method is reached when the declaration that evaluates the literal is."*
 *    Measured, and it fails on the anchor: `demo/main.ts` writes `const api = { … }` at **module
 *    scope**, so the evaluator is `main.ts#<module>`, which is a root. `demo/estimatePi` would
 *    read reachable, `reachability-guard.node.test.ts`'s over-connection anchor would go green
 *    when it must stay red, and all twenty-seven {@link GLOBAL_OBJECT_HOP} entries would have to
 *    be deleted. Restricting the rule to a non-module evaluator saves the anchor and is not a
 *    principle — it is a rule shaped to preserve a canary, which is how a guard stops guarding.
 * 3. *"Root every declaration with no in-edges."* **Measured 2026-08-13: 71 of the 71 findings
 *    flip.** The plant separates nothing, which is also why this class is **not derived** the way
 *    `global-object-hop` is — no plant distinguishes it from the hop class or from genuinely dead
 *    code. That is a real weakness of this register and it is written here rather than left to be
 *    discovered: *this list is assembled by reading, and reading is what `G14` showed to be
 *    incomplete.*
 *
 * ## What IS checked, per entry, rather than asserted
 *
 * Each row names the member the symbol is reached through, and
 * `reachability-guard.node.test.ts` requires all three legs of the mechanism to hold on the real
 * graph: the member exists and has **zero in-edges** (nothing names it), the interface member it
 * implements is **reached** (the port really is dispatched in production), and rooting *that one
 * member* makes *this one symbol* flip from unreachable to reachable. An entry whose mechanism
 * stops describing the tree reddens, which is the whole contract of this file.
 *
 * `composedAt` is the production site where the object carrying the member is built. It is prose
 * and it is cited, so a reader can check the claim that the symbol runs at all.
 */
export interface HiddenCaller {
  /** `barrel/symbol`, the form the guard's verdict list uses. */
  readonly key: string
  /** The declaration node that calls it, which no call expression in the tree names. */
  readonly through: string
  readonly cause: 'port-member-dispatch' | 'proxy-trap-dispatch'
  /** Where the object carrying {@link through} is composed in production. */
  readonly composedAt: string
}

export const HIDDEN_BY_DISPATCH: readonly HiddenCaller[] = [
  {
    // `attesting-executor.ts:116`, inside the executor `attestResults` returns at `:85`.
    key: 'core/signResult',
    through: 'packages/core/src/executor/attesting-executor.ts#execute',
    cause: 'port-member-dispatch',
    composedAt: 'fabric-node.ts:2319, browser-node.ts:1504 — `attestResults(executor, attestor)`',
  },
  {
    // `module-provenance.ts:133`, inside `const refuse = …` at `:129`, called from the executor
    // `guardModuleProvenance` returns. Two hops, both inside the unnamed member.
    key: 'core/describeModuleRefusal',
    through: 'packages/core/src/executor/module-provenance.ts#execute',
    cause: 'port-member-dispatch',
    composedAt:
      'fabric-node.ts:2183, browser-node.ts:1195, bin/bench.ts:545 — `guardModuleProvenance(inner, …)`',
  },
  {
    // `network-reach-guard.ts`, inside the `execute` member the object literal
    // `guardNetworkReach` returns — same mechanism, same file shape, as the row above
    // for `describeModuleRefusal`. Phase 46 plan 05 wired `guardNetworkReach` into
    // both node factories; this row records that its own `describe*` helper is
    // reached the identical, port-dispatched way theirs is.
    key: 'core/describeNetworkReachRefusal',
    through: 'packages/core/src/executor/network-reach-guard.ts#execute',
    cause: 'port-member-dispatch',
    composedAt:
      'fabric-node.ts:3204, browser-node.ts:2774 — `guardNetworkReach(provenance(abi))`',
  },
  {
    // `wasi-executor.ts:752`, inside `WasiExecutor#execute`. A class member rather than an object
    // literal's, and it makes no difference: the call site still writes the port.
    key: 'aot/describeWasiFailure',
    through: 'packages/aot/src/wasi-executor.ts#execute',
    cause: 'port-member-dispatch',
    // Written descriptively rather than as the constructor call it is, because
    // `trust-anchors.node.test.ts` counts every construction of this class in the tree and a
    // citation is not a construction — the same reason `packages/core/src/index.ts` names two
    // departed exports by description instead of by identifier.
    composedAt: 'fabric-node.ts:2248, browser-node.ts:1426 — the WASI executor is built there',
  },
  {
    // `transport/memory.ts:87` and `:88`, inside `route`, whose only caller is
    // `MemoryTransport#send` — the `Transport` port's member. `bin/bench.ts` IS an entry point, so
    // this one is on a real published driver's dispatch path and not a test fixture's.
    key: 'core/TransportError',
    through: 'packages/core/src/transport/memory.ts#send',
    cause: 'port-member-dispatch',
    composedAt: 'bin/bench.ts:779 — `new MemoryNetwork()`, then `connect(nodeId)` per peer',
  },
  {
    // `reservation-watch.ts:178`, inside `const observe = …`, whose callers are the `apply` and
    // `get` traps of the `Proxy` that `get logger()` returns. **A different mechanism from the
    // four above and it is not a variant of them**: there is no call expression anywhere, in this
    // repository or in libp2p, that names these members — the JavaScript engine invokes them. The
    // graph would have to model the `Proxy` meta-protocol to see it, and it does not.
    key: 'node/classifyReservationFailure',
    through: 'packages/node/src/reservation-watch.ts#get',
    cause: 'proxy-trap-dispatch',
    composedAt:
      'bin/agent.ts:812 — `new ReservationWatcher()`, handed to libp2p at fabric-node.ts:1823',
  },
  {
    // `seed-server.ts:272`, inside `bootstrapInfoFor`, which is called at `:469` inside
    // `configureServer` — a method of the Vite plugin object literal at `:462`. **Same
    // mechanism as the row above and not a variant of it**: no call expression anywhere in this
    // repository or in Vite names that member, because the framework invokes it off the plugin
    // object it was handed. Not a port, so this is the second `proxy-trap-dispatch` row rather
    // than a sixth port row, and the port-grounding case below correctly does not read it.
    //
    // **This row is a ruling being taken, not a finding being discovered.** It sat in
    // `OPEN_FINDINGS` from 2026-08-14 to 2026-08-18 with its whole mechanism already measured
    // and written out, under the reason *"re-causing a symbol is a decision to **put** rather
    // than to take in passing … Moving this row would lower the residue by one on nobody's
    // ruling."* The ruling is now somebody's, and the measurement was re-taken rather than
    // inherited on the day it moved: `configureServer` is a graph node, its in-degree is **0**,
    // and rooting it flips exactly `["node/relayAddrForHost"]` and nothing else.
    key: 'node/relayAddrForHost',
    through: 'packages/node/src/seed-server.ts#configureServer',
    cause: 'proxy-trap-dispatch',
    composedAt:
      'seed-server.ts:462 — the `o2-bootstrap` Vite plugin literal; Vite calls `configureServer`, ' +
      'and every `/bootstrap.json` request runs this symbol through `bootstrapInfoFor`',
  },
]

/** The register: one entry per symbol, with its cause and its owner. */
export const DISPOSITIONS: readonly Disposition[] = [
  ...GLOBAL_OBJECT_HOP.map((entry) => ({
    barrel: entry.split('/')[0] ?? '',
    symbol: entry.split('/')[1] ?? '',
    cause: 'global-object-hop' as const,
    owner: 'demo entry: extract index.html\'s inline script, or teach the graph window.o2',
  })),
  ...BENCHMARK_DRIVER_ONLY.map((entry) => ({
    barrel: entry.split('/')[0] ?? '',
    symbol: entry.split('/')[1] ?? '',
    cause: 'benchmark-driver-only' as const,
    owner: 'owner ruled 2026-08-08 that tools/aot/bench-lifted.ts is not an entry point',
  })),
  ...DEFERRED_IN_SOURCE.map((entry) => ({
    barrel: entry.split('/')[0] ?? '',
    symbol: entry.split('/')[1] ?? '',
    cause: 'deferred-in-source' as const,
    owner: 'the module that would wire it states why it does not; reversing that is a phase decision',
  })),
  ...HIDDEN_BY_DISPATCH.map((entry) => ({
    barrel: entry.key.split('/')[0] ?? '',
    symbol: entry.key.split('/')[1] ?? '',
    cause: entry.cause,
    owner: `reached through ${entry.through}, composed at ${entry.composedAt}`,
  })),
]

// ---------------------------------------------------------------------------
// The other register — WIRE-02's, and it is NOT here. Read this before looking for it.
// ---------------------------------------------------------------------------
//
// `OPEN_FINDING_CEILING` stood on this line until 2026-08-14: a bound, `open.length <= 24`,
// green about twenty-four unwired capabilities without naming one of them and **equally green
// about any other twenty-four**. The owner replaced it with a per-symbol register — a ceiling
// permits any new unreachable export up to N, a named register permits only the ones somebody
// wrote down — and that register, `OPEN_FINDINGS`, together with the whole movement history
// this constant carried, now lives in `reachability-guard.node.test.ts`.
//
// **It lives in the spec rather than beside `DISPOSITIONS`, and the reason was measured twice
// on the day of the move rather than argued.** A register has to spell the symbol names it
// registers, and this module is production source under `packages/`, which four guards scan
// for exactly those names:
//
//  1. `requirements-ledger.node.test.ts` counts `NAME(` over comment-stripped production
//     source as a call site. Quoting `ed25519-backend.ts`'s own sentence about `initEd25519`
//     — with the empty argument list the original writes — put the call form in a **string
//     literal**, which the comment stripper leaves standing, and CRYPTO-01 reddened with
//     *"initEd25519 is called by packages/node/src/reachability-dispositions.ts"*. A citation
//     read as a caller.
//  2. `demo-primes.e2e.test.ts` greps `packages/` and `tools/` for the five symbols that are
//     G4's open half and reddens on any file outside the module and the barrel that names one
//     **on a code line**. Three of the register's rows are those symbols, and a `key:` line is
//     a code line. **That guard is correct and must not be widened**: its own words are *"a
//     third entry here is Option A having landed"*, so admitting a citation would destroy the
//     sentence that makes it worth having. The three are named in the spec's own docblock,
//     which that grep excludes; naming them again here would re-trip it, so this note does not.
//
// Both scans exclude `*.test.ts` by construction, because test files are where symbol names get
// spelled. `ACCEPTED_SIGNATURE_COMPARISONS` lives inside `one-crypto-implementation.node.test.ts`
// for the same reason, and it is the register whose both-directions shape this one copies.
//
// `DISPOSITIONS` stays here: it is imported by the spec and by nothing else either, but no
// guard in this tree watches the symbols it happens to name. That is luck rather than design,
// and it is written down so the next register does not have to rediscover it.

/**
 * How large the register may grow before something reddens.
 *
 * The anti-vacuity device, and the floor's failure mode is itself on record: 19-12 found the
 * mutation ledger's floor stale at 23 while the ledger held 42, and nothing said so.
 *
 * **Raised 26 → 36, 2026-08-10, and the sentence that stood here was itself stale.** It read
 * *"set two above the current 20 so a genuinely-forced addition lands, and a third one has to
 * argue"* — but the register reached 26 when G7-G11 were disposed at `36c2800`/`97a127d` and this
 * ceiling was moved to 26 with it, so the slack the sentence describes had been **zero** for two
 * days while the sentence went on describing it. Recorded rather than quietly rewritten: a
 * comment that survives the arithmetic it explains is how this repository's guards go decorative,
 * and this file's whole subject is entries that stop describing the tree.
 *
 * **Sited at 36, exactly the register's size, with no slack — deliberately.** The "two spare"
 * design assumed a register that grows by somebody's judgement one entry at a time. It does not
 * any more: `reachability-guard.node.test.ts` now *derives* the `global-object-hop` class and
 * reddens if the register disagrees in either direction, so a forced addition arrives with a red
 * test naming the symbol rather than needing a slot to land in quietly. Slack would only let a
 * `benchmark-driver-only` or `deferred-in-source` entry — the two causes that are still
 * judgement — appear without argument.
 *
 * **Raised 36 → 42, measured 2026-08-13.** One `global-object-hop` entrant the derived case named
 * by itself, and five {@link HIDDEN_BY_DISPATCH} rows. The no-slack design above survives the
 * raise on the same terms it was written under: `global-object-hop` is still derived and still
 * reddens in both directions, and the five new rows are the *third* cause class whose membership
 * is machine-checked rather than judged — each carries the member it is reached through, and
 * `reachability-guard.node.test.ts` re-measures all three legs of that claim on every run. The
 * ceiling is again exactly the register's size, deliberately. The guard printed it: *"the register
 * holds 42 entries against a ceiling of 36"*.
 *
 * **Raised 42 → 43, measured 2026-08-14.** One `global-object-hop` entrant, `browser/enrolledIssuer`,
 * and it arrived the way the no-slack design above says a forced addition should: the derived case
 * went red first and named it — *"expected [ 'browser/enrolledIssuer' ] to deeply equal []"* — and
 * the register was edited to agree with a measurement rather than a judgement. It is AUTH-02's
 * production anchor read, called from `main.ts#start`, hidden by the same `window.o2` assignment as
 * the fifteen `browser/` entries it sits among. No new cause class and no new mechanism: had the
 * graph been able to trace that one assignment, this entry would not exist.
 *
 * **Raised 43 → 44, measured 2026-08-16.** One `global-object-hop` entrant, `core/checkpointsInto`,
 * arriving by the same route as the last one: the derived case went red first and named it —
 * *"expected [ 'core/checkpointsInto' ] to deeply equal []"* — and the register was edited to agree
 * with a measurement. It is CHURN-03's checkpoint sink, called from `main.ts#runColouring`, hidden
 * by the same `window.o2` assignment as everything else on that list. No new cause class and no new
 * mechanism: had the graph been able to trace that one assignment, this entry would not exist
 * either. **The direction is worth stating** — this raise records wiring debt being *paid*, not
 * incurred: the symbol exists solely to give criterion 7's write half a production caller.
 *
 * **Raised 44 → 47, measured 2026-08-17.** Three `global-object-hop` entrants at once —
 * `demo/buildPrimesInput`, `demo/projectPrimeCount`, `demo/readPrimeCount` — and they arrived by
 * the established route: the derived case went red first and named all three verbatim, and the
 * register was edited to agree with a measurement rather than a judgement. `TabApi.runPrimes`
 * calls them from `main.ts`, hidden by the same `window.o2` assignment as everything else on that
 * list. No new cause class and no new mechanism.
 *
 * **This is the largest single raise so far and it is the good direction, which is worth saying
 * plainly because a growing register looks like debt accruing.** The three did not appear from
 * nowhere: they came *out of `OPEN_FINDINGS`*, where they sat as the v1.1 audit's G4 primes half
 * with the reason *"zero production callers"*. They now have one. So the register grew by three
 * and the open-findings list shrank by three, and what moved between them is a workload that
 * went from unrunnable to runnable — the owner taking UI-SPEC section 10's Option A. Had the
 * graph been able to trace that one assignment, none of the three entries would exist.
 *
 * **Raised 47 → 51, measured 2026-08-17 — four at once, and the same good direction.**
 * `browser/cidDefect`, `browser/describeLoadFailure`, `browser/gatewayUrl` and
 * `browser/loadArtifact`, by the established route: the derived case went red first and named
 * all four verbatim, and the register was edited to agree with a measurement rather than a
 * judgement. `TabApi.fetchModule` calls `fetchModuleForDispatch`, which calls `loadArtifact`,
 * hidden by the same `window.o2` assignment as everything else on that list.
 *
 * Same direction as the primes three and for a stronger reason. All four came *out of
 * `OPEN_FINDINGS`*, where `loadArtifact`'s row read *"Nobody has wired a gateway fetch into a
 * page and nobody has decided to."* Somebody has: `#fetch-byo` on the bring-your-own surface
 * pulls a module this bundle does not ship, verifies its bytes against the CID, and puts them
 * where the dispatch can reach them — which is the only route by which anything
 * `tools/aot/cli.ts` produces can reach a browser at all. The register grew by four and the
 * open-findings list shrank by four. **What did not move is the point of the row**: the three
 * code-cache measurement symbols in that module (`cacheVerdict`, `describeCacheVerdict`,
 * `measureRepeatLoad`) are still open, because wiring a fetch did not wire a two-visit
 * measurement and a ceiling that absorbed them would be recording work nobody did.
 *
 * **Raised 51 → 61, measured 2026-08-17 — ten at once, the largest raise so far, and the
 * direction is the good one for the plainest reason yet.** `browser/GrantedEnrolment`,
 * `browser/InsecureOriginError`, `browser/acceptEnrolment`, `browser/canHoldVisitorKey`,
 * `browser/forgetVisitorKey`, `browser/readEnrolment`, `browser/revokeEnrolment`,
 * `browser/visitorKeyPair`, `browser/visitorOperatorId` and `core/generateSubtleKeyPair`, by
 * the established route: the derived case went red first and named all ten verbatim, and the
 * register was edited to agree with a measurement rather than a judgement.
 *
 * **None of these came out of `OPEN_FINDINGS`, because none of them existed yesterday** — and
 * that is the distinction this note has to make, since a ten-entry raise is exactly the shape
 * the ceiling exists to sound an alarm about. They are ten symbols created and wired **in the
 * same commit**, closing the v1.1 milestone audit's B1, B2 and B3: a visitor can now enrol this
 * tab by clicking a control on the page, so the tab holds a certificate, so `enrolledIssuer`
 * answers something, so `trustedIssuers` is passed, so the tab stops taking blocks from every
 * connected peer. Every caller is a member of the `api` literal assigned to `window.o2` — the
 * one assignment the graph cannot follow — and `packages/node/src/visitor-enrolment.e2e.test.ts`
 * drives all of it through real clicks in three engines against a spawned `--admit-issuer` seed.
 *
 * Had the graph been able to trace that one assignment, not one of these ten entries would
 * exist. The owner named in every `global-object-hop` row is still the fix: extract
 * `index.html`'s inline script, or teach the graph `window.o2`.
 *
 * **LOWERED 61 → 60, measured 2026-08-18 — the first time this number has ever gone down, and
 * that is worth a sentence.** Every note above it records a raise, and each argues that the
 * raise was the good direction because the register was absorbing *wiring that landed*. This
 * one is the same event with the hop removed: `core/checkpointsInto` left the register because
 * `bin/agent.ts`'s `--coordinate` leg calls it from a **Node** entry point, which the graph
 * traces without needing to follow `window.o2` at all. So the symbol did not become reachable
 * — it was already reachable — it became reachable **by a route the guard can see**, which is
 * the difference between a disposition and a call path.
 *
 * The ceiling is lowered rather than left with one entry of slack, on the no-slack rule this
 * file's earlier notes state: a ceiling that stays above the register's size is a permission
 * for one silent addition, and the whole design here is that the derived case must name a new
 * entrant before the register may admit it.
 *
 * **Raised 60 → 66, measured 2026-08-18, and this raise is a DIFFERENT KIND from every one
 * above it — which is why it is described before it is defended.** Every prior raise absorbed
 * symbols that had *just been created and wired*, hidden behind `window.o2`. Not one of these
 * six is new, and not one of them gains a call path here. All six moved **out of
 * `OPEN_FINDINGS`**, where each had a row, and what changed is the cause written against them:
 *
 * - `node/relayAddrForHost` → {@link HIDDEN_BY_DISPATCH}, `proxy-trap-dispatch`. It **runs in
 *   production**, on every `/bootstrap.json` request, and its own open-findings row said so and
 *   named the mechanism in full. It was held open on the explicit ground that *"re-causing a
 *   symbol is a decision to put rather than to take in passing"*. The decision was put and
 *   taken. Its three legs were re-measured on the day it moved rather than copied from the row
 *   — in-degree 0, and rooting `configureServer` flips exactly that one key — and the guard
 *   re-measures all three on every run, which no other cause in this file can say.
 * - the five `ed25519-backend.ts` rows → {@link DEFERRED_IN_SOURCE}. These do **not** run in
 *   production and are not claimed to. They carry CRYPTO-03's ruling, whose measurement is that
 *   wiring them would select nothing and add a failure mode; see that cause's docblock.
 *
 * **So this number going up is the honest reading of a re-causing, and the population it is a
 * ceiling over went DOWN in the same change**: the guard's total moved 75 → 68 and the
 * undisposed residue 15 → 2, because two symbols were wired into production call sites and five
 * barrel exports were retired. A register that grows while the thing it excuses shrinks is the
 * good direction; a register that grows while the total holds still is the alarm. This is the
 * first, and the arithmetic is stated so the next reader can tell which one they are looking at.
 *
 * The no-slack rule is kept: 66 is exactly the register's size. `global-object-hop` is still
 * derived and still reddens in both directions, and the six arrivals are in the two causes whose
 * membership the guard re-measures or whose sentence a second guard holds.
 *
 * **LOWERED 66 → 64, measured 2026-08-19 — the second time it has gone down, and by the same
 * mechanism as the first.** `demo/projectPrimeCount` and `demo/readPrimeCount` left the register
 * because `bin/agent.ts`'s sovereign coordinator leg (AUTH-03/MR-02/VER-09) calls both from a
 * **Node** entry point, which the graph traces without needing to follow `window.o2` at all.
 * Neither symbol became reachable — both already were, through `TabApi.runPrimes` — they became
 * reachable **by a route the guard can see**, which is the difference between a disposition and
 * a call path, and is exactly what `core/checkpointsInto`'s note one paragraph up records.
 *
 * Lowered rather than left with two entries of slack, on the no-slack rule stated above: a
 * ceiling above the register's size is a permission for a silent addition. Not read off the
 * source — the derived case went red first and named both verbatim.
 */
/**
 * **Raised 64 -> 67 on 2026-08-20**, on the no-slack rule stated above: AUTH-03's browser half
 * added exactly three `global-object-hop` entries — `browser/chainsForOwner`,
 * `core/delegateWith`, `core/DelegationSignerMismatchError` — and the guard's own hop-tracing
 * arm reports all three flipping to reachable, which is the basis for the disposition rather
 * than an `OPEN_FINDINGS` row. Not read off the source: the derived case went red naming both
 * numbers verbatim, and this is the one it printed.
 *
 * **Raised 67 -> 68 later the same day**, same rule and one entry: `browser/enrolledUserKey`,
 * the sibling of `browser/enrolledIssuer` two hundred lines up and hidden by the identical
 * `window.o2` assignment. The hop-tracing arm reports it flipping, so it is a disposition
 * rather than an `OPEN_FINDINGS` row, and its production reading is
 * `owner-domain-tabs.e2e.test.ts` — a sovereign shard placed on the owner's own tabs, which
 * is not possible without it. Not read off the source: the derived case went red first and
 * named it verbatim.
 *
 * **Raised 68 -> 70 on 2026-09-02 (Phase 36, RUN-02)**, same rule and exactly two entries:
 * `libp2p/clientVersionFrom` and `libp2p/isHaltedFor`, the kill switch's two matchers. Both
 * reach production through `main.ts#start` and the `paused` closure it hands
 * `BrowserNode.start`, and both are hidden by the same `window.o2` assignment as every other
 * entry in that list. The hop-tracing arm reports both flipping, so they are dispositions
 * rather than `OPEN_FINDINGS` rows. Not read off the source: the derived case went red first
 * and named both verbatim.
 *
 * **Raised 70 -> 71 on 2026-09-04 (Phase 42, AUTH-06, plan 42-03)**, same rule and exactly one
 * entry: `core/sealedUnderSameKey`. `browser-node.ts#resolveProtectedSeed` calls it on every
 * start with a passphrase, and that caller is reached through `BrowserNode.start` — which is
 * itself on this list, hidden by the same `window.o2` assignment as every other entry. The
 * hop-tracing arm reports it flipping, so it is a disposition rather than an `OPEN_FINDINGS`
 * row. Not read off the source: the derived case went red first and named it verbatim,
 * *"expected [ 'core/sealedUnderSameKey' ] to deeply equal []"*.
 *
 * Its sibling `core/openWithKey` arrived in the same change and is deliberately absent: it has
 * an in-package caller (`openSecret` delegates to it, so `@o2/core` has one decrypt path rather
 * than two) which the graph traces directly, and a symbol the walk can already reach is not a
 * disposition of any kind.
 *
 * **Raised 73 -> 74 on 2026-11-23 (Phase 47, 47-GAPS B23, owner ruling)**, same rule and exactly
 * one entry: `net/funnelRuntimeLabel`. `@o2/browser`'s `FunnelReporter.hostedRuntime` calls it,
 * and the demo reaches that from `main.ts#start` through `node.hostedRuntimes.observe`, hidden by
 * the `window.o2` assignment. It must be on `@o2/net`'s barrel because the caller is in another
 * package. The hop-tracing arm reports it flipping, so it is a disposition, not an
 * `OPEN_FINDINGS` row. Not read off the source: the derived case went red first and named it,
 * *"expected [ 'net/funnelRuntimeLabel' ] to deeply equal []"*, and this case then read 74
 * against 73.
 *
 * **Raised 74 -> 75 on 2026-11-23 (Phase 47, 47-GAPS B25)**, same rule and exactly one entry:
 * `libp2p/RelayReask`. `BrowserNode.start` builds it to ask a gated relay again once the tab can
 * answer `records`, and `BrowserNode.start` is hidden by the `window.o2` assignment. It is on
 * `@o2/libp2p`'s barrel because the caller is in `@o2/browser`. The derived case went red first
 * and named it, *"expected [ 'libp2p/RelayReask' ] to deeply equal []"*.
 *
 * **Lowered 75 -> 74 on 2026-11-23 (Phase 47, 47-GAPS B26)**, exactly that one entry removed:
 * `FabricNode.start` now builds `RelayReask` too, so the guard reaches it without the hop and
 * the derived case named it, *"these symbols carry a disposition but the guard now reaches them
 * — delete the entries: expected [ 'libp2p/RelayReask' ] to deeply equal []"*.
 */
export const DISPOSITION_CEILING = 74

/** `barrel/symbol` for every disposed entry — the form the guard's verdict list uses. */
export function disposedKeys(register: readonly Disposition[] = DISPOSITIONS): Set<string> {
  return new Set(register.map((one) => `${one.barrel}/${one.symbol}`))
}
