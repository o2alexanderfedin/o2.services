# Phase 47 gap closure, batch 3b: A8, A16, A17, A18, B5, and A14 (fs-blockstore, sovereign-at-rest)

Owner instruction, 2026-11-21: "ensure all gaps are fixed." A row closes only when four things
hold: the fix is in, a case fails without it, a plant was watched red and restored with `cmp`,
and the observed text is recorded. All six rows meet that. The limits are stated at the end.
A14 stays open for its other sub-items.

Sequential executor on the main working tree. Every commit was made with explicit paths through
`.githooks/pre-commit`, and the 9 cheap guards passed on each one. `git show --stat` listed only
this batch's files each time.

## Commits

| Commit | Row | What |
|--------|-----|------|
| `16f29d31` | B5 | `verifyCertificate` and the capability record refuse an unreadable field by name, never throw |
| `7d9f36cc` | A16 | the pre-commit hook and `cheap-guards.sh` refuse when `node_modules/.bin/vitest` is absent |
| `bda3c6aa` | A8 | the StackBlitz guard closes forms (a) to (f), and a seventh form (g) found on the way |
| `4bfa4324` | A17, A18 | a re-post references the compiled Module; a real `node:worker_threads` replay spec |
| `c92151e7` | A14 sovereign-at-rest | a stopped `FabricNode` closes the datastore it created |
| `794ec196` | A14 fs-blockstore | the two sealing cases get a 30 s budget, from a measurement of contention |

**Plant protocol.** Each plant was one exact-once replacement by `scratchpad/3b/plant.py`. The
script copies the file just before planting, runs the command, restores the replacement at its
own offset in a `finally`, and compares the result with the copy using `cmp`. Every plant below
printed `CMP=0`. Each reading is isolated: one plant at a time, no other edit in the tree.

**One incident, recorded.** The first B5 plant batch was started with the test command in one
zsh variable. zsh does not split it, so the script failed to start the command after it had
planted, and it exited before restoring. Seven plants (P1, P3, P4 on `enrollment.ts`; P5 to P8 on
`discovery.ts`) were left in place, stacked. P2 found no target and planted nothing. I reversed
each by hand, last first, and `cmp` against the copies taken before the first plant on each file
(`B5-P1.snap`, `B5-P5.snap`) printed nothing for both. The script now restores in a `finally` and
runs a single-string command through `bash -c`. All B5 readings below are from the re-run.

## B5: `verifyCertificate` and the capability record refuse by name, and never throw

Orchestrator ruling, 2026-11-21: the same as B4.

**Probe, before the fix** (`scratchpad/3b/probe-b5-before.txt`). 28 shapes. The throws:
- `verifyCertificate`: `NotEncodableError` for `expiresAt` Infinity, `issuedAt` NaN, `expiresAt`,
  `operatorId` or `nodeKey` undefined, `relayIds` `[NaN]`, `nextKeyCommitment` NaN; `TypeError`
  for `relayIds` null (`certificate.relayIds is not iterable`) and for `null` itself.
- `verifyCapabilityRecord`: `NotEncodableError` for `expiresAt` Infinity, `issuedAt` NaN (NaN
  passes both date guards), `nodeKey` undefined, `features` `[NaN]`, an extension value NaN or
  undefined; `TypeError` for `features`, `sovereignFor` or `extensions` null, `extensions`
  `[null]`, and `null` itself.

After the fix every row returns. The controls still verify.

**Fix.**
- `enrollment.ts`: `payloadOf` is split as B4 split it. `encodedPayload` builds the same value
  and returns the encoder's result; `payloadOf` still throws, for issuing. The payload bytes
  are unchanged, and the certificate literal cases pass.
- `verifyCertificate` refuses, in A19 and B4's order:
  - first, before any field is read, `malformed-certificate` with `field: 'certificate'` (not a
    record) or `'relayIds'` (not a list). `checkX509Form` reads `relayIds` before the envelope
    signature, so this must come before it.
  - then `untrusted-issuer` and the X.509 checks, unchanged.
  - then `not-encodable`, carrying the encoder's `EncodeError`, just above the signature.
  - then the signature and the dates, unchanged.
- `describeNotEncodable` (exported from `enrollment.ts`, off the barrel) gives one reason text for
  both records. It names the record and the encoder's reason, and says the signature cannot be
  checked. It accuses nobody.
- `discovery.ts`: `checkCapabilityRecord` returns a verdict that names `malformed-record`,
  `not-yet-valid`, `expired`, `not-encodable`, `duplicate-extension` or `bad-signature`.
  `verifyCapabilityRecord` is now its boolean and never throws. It stays the barrel API, so the
  five production callers are unchanged. `checkCapabilityRecord` is off the barrel. Its
  production caller is `discoverExecutors`.
- `discoverExecutors` excludes a node whose record does not encode, or has a list field that is
  not a list, as the new arm `unreadable-capability-record`, carrying the failure. Before, a bare
  `false` would have named it `invalid-capability-record`: an accusation of a bad signature that
  nobody checked. Other failures keep `invalid-capability-record`.

**Not changed, with the reason.** `PeerVerifier`'s `FINAL` set does not list the two new
certificate kinds. Both are unreachable through the wire: `parseResponse` refuses a non-string
field and a non-finite number (`asFiniteNumber`, the `typeof` checks in `protocol.ts`) before
`verifyCertificate` is called. An entry there could not be made to go red, so I did not add one.

**Cases (`codec-refusal.test.ts`).** The two cases that read the throw now read a named refusal.
A new describe, `47-GAPS B5`, holds the probe's rows: certificates with and without the X.509
form, capability records, and a `discoverExecutors` case with a forged-record control.

| Plant | File | Observed (EXIT=1) |
|-------|------|-------------------|
| P1 `if (!encoded.ok) {` to `if (false && …` in `verifyCertificate` | `enrollment.ts` | `expected 'bad-signature' to be 'not-encodable'`; `issuedAt NaN: expected 'bad-signature' to be 'not-encodable/non-finite-float'` |
| P2 `verifyCertificate` back on the throwing `payloadOf` | `enrollment.ts` | `threw NotEncodableError: certificate not encodable: {"kind":"non-finite-float","path":"expiresAt","value":"Infinity"}: expected 'threw' to be 'returned'` |
| P3 the `relayIds` check off | `enrollment.ts` | `relayIds null: … Received: "threw TypeError: certificate.relayIds is not iterable"` |
| P4 the not-a-record check off | `enrollment.ts` | `null: … Received: "threw TypeError: Cannot read properties of null (reading 'relayIds')"` |
| P5 the `notEncodable` arm off in `checkCapabilityRecord` | `discovery.ts` | `expected { kind: 'duplicate-extension', …(1) } to strictly equal { kind: 'not-encodable', …(1) }`, and the discovery case red |
| P6 `checkCapabilityRecord` back on the throwing `capabilityPayload` | `discovery.ts` | `expected { kind: 'threw', …(1) } to strictly equal { kind: 'returned', value: false }`; `Received: "threw NotEncodableError: capability record not encodable: …"` |
| P7 the list-field check off | `discovery.ts` | `features null: … Received: "threw TypeError: record.features is not iterable"` |
| P8 the `unreadable-capability-record` arm off in `discoverExecutors` | `discovery.ts` | `expected [ { …(2) } ] to strictly equal [ { …(3) } ]` |
| P9 the extension-not-a-record check off | `discovery.ts` | `extensions [null]: … Received: "threw TypeError: Cannot read properties of null (reading 'id')"` |

**Found and not fixed: B6.** `EnrollmentAuthority.enrol` still throws `NotEncodableError` on a
request whose `nodeKey` or `userKey` the encoder refuses. Its two `codec-refusal` cases assert the
throw. `enrol` is outside both rulings, so this is a new B row, not a silent skip.

Browser lane: `codec-refusal.test.ts` green on chromium, firefox and webkit (see Lanes).

## A16 (#65): the hook refuses a commit whose guards have no runner

**Fix.** `.githooks/pre-commit`: with no `node_modules/.bin/vitest`, the hook prints that the
commit is refused, names `npm ci` and `O2_SKIP_GUARDS=1` with a reason, and exits 1. It printed a
skip notice and exited 0 before. `scripts/cheap-guards.sh`, which CI calls without the hook, had
the same skip and now refuses too. The hook comment records why the old reason, "a hook that
blocks every commit in a fresh worktree would be removed within a day", no longer holds. Both
files pass `bash -n`.

**Cases (`git-flow-rules.node.test.ts`, describe `47-GAPS A16`).** A copy of the hook,
`git-flow-rules.sh` and `cheap-guards.sh` is placed in a fake root under `tmpdir`. The root is a
real repository on `feature/a16-fake-root`, with one commit and one staged file, so the hook gets
past its branch rules and its empty-index exit. `GIT_*` and `O2_*` are removed from the child's
environment. This checkout's `node_modules` is not touched.
- With no `node_modules`: exit 1, and the text names `node_modules/.bin/vitest`,
  `commit is refused`, `npm ci` and `O2_SKIP_GUARDS=1`.
- Control: `O2_SKIP_GUARDS=1` exits 0.
- Control: a stub runner makes the hook run the guards. The stub's `stub vitest run --project node`
  line and `cheap guards passed` are read, so a pass cannot come from the hook stopping early.
- `cheap-guards.sh` alone, with no `node_modules`: exit 1, naming `npm ci`.

| Plant | File | Observed (EXIT=1) |
|-------|------|-------------------|
| P1 the refusal's `exit 1` to `exit 0` | `.githooks/pre-commit` | the refusal text as the message, then `expected +0 to be 1` |
| P2 the `npm ci` line removed | `.githooks/pre-commit` | `expected '\n❌ no node_modules/.bin/vitest in /p…' to contain 'npm ci'` |
| P3 the same `exit 0` in the script | `scripts/cheap-guards.sh` | `expected +0 to be 1` in the `cheap-guards.sh` case |
| P4 the check off (`if false; then`) | `.githooks/pre-commit` | `expected '\n❌ a cheap guard failed — commit ref…' to contain 'commit is refused'` |

GitHub issue #65 is commented on and closed.

## A8: the StackBlitz guard's silent passes

Each form 47-06 recorded is closed in `purity.node.test.ts`'s APP-02 block, with a unit case and
a scanner plant. Two forms also have a tree-scan case and a real-tree plant.

**Fix, per form.**
- **(a)** `codeOf` is replaced by `splitComments`, which keeps state across lines. A line that
  starts with `*` is code, unless a block comment opened at the start of an earlier line and has
  not closed. A `/*` inside a string, such as a `packages/*` glob, is still read as code, so the
  scanner still errs towards a visible false red.
- **(b)** The comment text is kept, and `import('…')` in it is read. That is JSDoc's type import.
  Comment prose such as `import '…'` or `require('…')` is still prose.
- **(c)** `htmlFamilyReferencesIn`: HTML comments are blanked first. Then an inline `<script>`'s
  module references, an import map's keys and targets, and every `src` and `href` are read. A new
  tree case reads the 4 tracked `.html` files under `packages/`, and asserts the population
  against `git ls-files` and that a `<script>` was read.
- **(d)** `isManifestPath`: every tracked `package.json` at any depth, cross-checked against
  `git ls-files -- ':(glob)**/package.json'`.
- **(e)** `overrides` (nested, `name@range` keys, `npm:` alias values), `resolutions` and
  `bundleDependencies`/`bundledDependencies`.
- **(f)** `lockfileFamilyIn`: every key and every string in `package-lock.json`. A lockfile
  carries no prose. A new tree case asserts that the lock holds `node_modules/libp2p` and more
  than 100 entries (485 on 2026-11-21).
- **(g), found on the way (Rule 2).** `inFamily` matched a scope only at the start of a name, so
  `import 'https://esm.sh/<scope>api'`, a lockfile key `node_modules/<scope>api` and a
  `resolutions` path all passed. A scope after a `/` now counts.

**The tree scan reads more, not less.** Over the same working tree, the source scan's reference
count was 4553 with the old scanner and 4567 with the new one. Both were read in one run, from
temporary copies of the two versions, which were deleted afterwards.

**Named limit.** A specifier computed at runtime (`import(name)` with a variable) is undecidable
by a text scan. A path given to `new URL('…', import.meta.url)` or `new Worker('…')` names a file,
not a package. A template literal whose own line begins with `//` or `/*` is read as a comment.
The APP-02 docblock states all three.

| Plant | Form | Observed (EXIT=1) |
|-------|------|-------------------|
| Pa `*`-lines blanked again | a | `[A8 a]` and the closed-comment case red: `expected [ Array(1) ] to deeply equal [ …(2) ]` |
| Pb the comment scan dropped | b | `[A8 b]`: `expected [] to deeply equal [ …(2) ]` |
| Pc `htmlFamilyReferencesIn` returns `[]` | c | `[A8 c]` unit: `expected [] to deeply equal [ …(4) ]` |
| Pc2 the population filter reads `.htm` | c | the tree case: `expected +0 to be 4` |
| Pd `isManifestPath` back on `packages/<pkg>/` only | d | `[A8 d]`: `expected false to be true` |
| Pe the `overrides`/`resolutions` walk off | e | `expected [ Array(1) ] to deeply equal [ …(5) ]` |
| Pe2 the bundled-dependency read off | e | `expected [ …(4) ] to deeply equal [ …(5) ]` |
| Pf the lockfile walk off | f | `[A8 f]` unit: `expected [] to deeply equal [ …(3) ]` |
| Pg the after-a-slash match removed | g | `[A8 g]`, `[A8 c]`, `[A8 e]` and `[A8 f]` red |
| Rc a module script importing `https://esm.sh/<scope>api` added to `packages/browser/demo/index.html` | c, tree | `packages/browser/demo/index.html:1960 imports https://esm.sh/<scope>api` |
| Rf `"planted": "node_modules/<scope>api"` added to `package-lock.json` | f, tree | `package-lock.json packages > node_modules/libp2p > planted = node_modules/<scope>api` |

(The observed texts name the scope literally. It is written `<scope>` here because this file is
under the guard's own jurisdiction.)

## A17 and A18: the replay on a real `node:worker_threads` thread, and the module sent once

**A18 fix.** `WorkerTaskRequest.reuseModule`. A re-post sends empty `moduleBytes` and
`reuseModule: true`. The thread compiled the Module on the first post and keeps it under
`replay`. A thread that no longer holds the Module refuses the post by name: *"the compute thread
no longer holds the compiled module for replay N, and a re-post carries no module bytes to
compile it from again"*. Without that check, the empty bytes would compile and fail as
`WebAssembly.compile(): BufferSource argument is empty`. No wire framing changed. This ABI is the
cross-thread `postMessage` shape, not a network frame.

**A17 case (`worker-thread-fetch.node.test.ts`, new).** `workerThread()` (the thread `FabricNode`
builds) runs `MODULE_FETCHES_ONCE` through a `WorkerExecutor` with a session. The thread is a
separate realm, so readings are taken at the port, by a wrapper that records every post and every
response. Read: output equals the session's response; responses `['needs-fetch', true]`; the
session asked once; one thread built; fetch logs `[0, 1]`; one replay id; module bytes and reuse
flag `[[247, undefined], [0, true]]`. The in-process stand-in case `compiles once…` also asserts
the per-post byte counts, and `task-run.test.ts` has the named-refusal case.

**A18 reading, one run, two arms.** A 1.43 MB guest (`MODULE_FETCHES_TWICE` padded with a custom
section to 1 430 000 bytes, so two fetches and two re-posts) on a real thread. Arm "before"
reproduces the pre-A18 posting shape: a wrapper puts the bytes back on each re-post, and the
thread still finds its cached Module, as it did then. Arm "after" is this tree. Sizes are asserted
and times are recorded:

| arm | module bytes per post | total module bytes posted | time inside each `post` (ms) | task (ms) |
|-----|------------------------|---------------------------|------------------------------|-----------|
| before (pre-A18 shape) | 1 430 000, 1 430 000, 1 430 000 | 4 290 000 | 0.848, 1.001, 1.083 | 203.7 |
| after | 1 430 000, 0, 0 | 1 430 000 | 0.861, 0.022, 0.019 | 198.3 |

Read on a quiet host (`[host conditions]` load/core 1.77, 32 cores). A full-module re-post cost
about 1 ms inside `postMessage` here, against about 0.02 ms after the fix. The task total did not
differ by more than the noise (5.4 ms). The saving is two module-sized clones per task, and the
fix removes them. The time is not claimed as a speed-up of the task.

| Plant | File | Observed (EXIT=1) |
|-------|------|-------------------|
| A17-P1 `compiledForReplay.set(replay, module)` removed, on the thread's side | `task-run.ts` | through the real Worker: `the compute thread no longer holds the compiled module for replay 0, and a re-post carries no module bytes to compile it from again: expected false to be true`, so the Worker runs this tree's source; 8 cases red in all |
| A18-P1 the re-post back to full bytes | `worker-executor.ts` | `expected [ [ 247, undefined ], …(1) ] to strictly equal [ [ 247, undefined ], [ +0, true ] ]`; `expected [ 1430000, 1430000, 1430000 ] to strictly equal [ 1430000, +0, +0 ]`; the in-process `compiles once…` case red |
| A18-P2 the named refusal off | `task-run.ts` | `"reason": "instantiation failed: WebAssembly.compile(): BufferSource argument is empty"` where the named reason was expected |

Browser lane: `task-run.test.ts`, `worker-executor.test.ts` and `worker-executor.browser.test.ts`
(the real DOM Worker, which now gets the empty-bytes re-post) green on all three engines.

## A14, sovereign-at-rest: `ENOTEMPTY` on `rmdir … /holder/.datastore`

**Cause, measured.** A probe in `sovereign-at-rest.node.test.ts` wrapped `FsDatastore.put` and
`delete`, and every node's `start`, `stop` and the teardown's `rm`, logging time and stack. The
probe was removed afterwards, and `cmp` against the copy taken before it printed nothing. In all
three cases, **alone and on a quiet host**, writes landed after `stop()` had resolved and after
`rm` had begun: 2, 2 and 3 of them, each about 1000 ms after the node's stop began. Each was a
`/peers/<self>` record from `PersistentPeerStore.patch`, called from a timer
(`listOnTimeout`). The caller is libp2p's address manager. It debounces its own peer record by
1000 ms (`debounce(this._updatePeerStoreAddresses…, 1000)`, `libp2p/dist/src/address-manager/index.js:71`).
A `transport:close` during `stop()` schedules one, and `stop()` does not cancel it. An `rm` that
listed the directory before that write and removed it after got `ENOTEMPTY`. In the restart case,
the first node's late write landed in `holder/.datastore` while the second node was running on
it: a stopped node rewrote the live node's record.

**Fix.** `FsDatastore.close()`. After it, `put` and `delete` are refused by name as a rejected
promise (`DatastoreClosedError`), not as a synchronous throw, for the reason `get`'s docblock
gives. Reads stay open. `FabricNode.stop()` closes the store it created, after `libp2p.stop()`
and before `stop()` resolves. A caller-supplied `datastore` is not closed. The address manager
catches the rejection and logs it. **Read again in a full node lane, with the probe in place and
the fix in:** the late writes were still attempted after `rm` began (2, 2, 2) and none reached the
disk. That lane was EXIT 0.

**Cases (`datastore-persistence.node.test.ts`, describe `47-GAPS A14`).**
- `close()` refuses `put` and `delete` by name, as a rejection, and reads stay open.
- A node is started and stopped, and its `.datastore` directory is snapshotted (name, size and
  mtime). The case waits for the late write itself, matched by this node's own key
  `/peers/<self CID>`. It does not wait a fixed time. It then reads the directory unchanged.
  **The first version matched any `/peers/` key and passed with the fix removed (A14S-P1, EXIT
  0).** An earlier case's node writes its own record late too, so the wait ended on that write.
  The key match is the correction, and the re-run plants below are after it.

| Plant | File | Observed |
|-------|------|----------|
| A14S-P1 `this.#ownDatastore?.close()` removed, first case version | `fabric-node.ts` | **EXIT 0, green**: the defect the correction above names |
| A14S-P1a and P1b the same, after the key match | `fabric-node.ts` | EXIT 1 both: `expected [ …(2) ] to strictly equal [ …(2) ]`; the debug reading showed the record's mtime moved by 1002 ms |
| A14S-P2b the `put` refusal off | `fs-datastore.ts` | EXIT 1: `promise resolved "Key(/late)…" instead of rejecting`, and the node case red |

`sovereign-at-rest.node.test.ts` itself is unchanged: its teardown no longer races a write.

## A14, fs-blockstore: the 5 s timeout

**Cause, measured.** `performance.now()` marks on each phase of `does not count the identity,
provider or certificate files as blocks`, plus a calibration workload at its start (40 SHA-256
passes over 1 MiB). One reading alone, one inside a full node lane, the same instrument:

| phase | alone | full node lane | ratio |
|-------|-------|----------------|-------|
| calibration | 85.7 ms | 425.2 ms | 4.96 |
| `import('./identity-store.ts')` | 338.8 ms | 315.0 ms | 0.93 |
| seal the identity file (Argon2id) | 630.2 ms | 2407.5 ms | 3.82 |
| seal the provider file (Argon2id) | 836.1 ms | 2459.4 ms | 2.94 |
| everything else | 7.5 ms | 15.9 ms | |

The lane case took 5631 ms. 87% of it is two Argon2id derivations at `DEFAULT_KDF_PARAMS` (19
MiB each). They slow down no more than the calibration does. The import, which is not
load-dependent, did not slow down. So **the cause is CPU contention on a correct test.** The
derivations are the production writer, and the case reads that writer rather than restating its
file names, so they stay.

**Fix: a budget from that measurement, and nothing else.** `KDF_BUDGET_MS = 30_000` on the two
cases that seal (this one, and `keeps a block retrievable…`, which seals once: 2496 ms in the same
lane). 30 s is about 15 times the case's quiet 1.9 s, three times the slowdown that lane
measured. The table and the reason are in the spec's docblock.

**Reproduced under controlled contention**, CPU burners (`node -e` busy loops), each run once:

| burners | 1-min load | 5 s default (plant) | 30 s budget |
|---------|-----------|---------------------|-------------|
| 48 | 20 to 39 | **green**, case 4638 ms: not enough contention to show it | green, 4816 ms |
| 128 | 74 to 117 | **red**, `Error: Test timed out in 5000ms.` (case 11101 ms) | green, 10757 ms |

The 48-burner plant reading is recorded because it did not go red. The 128-burner pair is the one
that shows the budget is needed and holds.

## Lanes

- Measurement lane (probes in, the sovereign-at-rest fix in, before the fs-blockstore budget):
  `npx vitest run --project node`: **EXIT 0**, 275 passed and 5 skipped (280 files), 4153 tests
  passed. real 139.62, user 1883.20, sys 550.55, ratio 17.4. Host quiet: load/core 0.56 before,
  1.93 after.
- Final lane after the last code commit (`794ec196`), run twice:
  - Run 1: **EXIT 1**, 1 failed and 274 passed, 5 skipped (280 files), 4152 tests passed. real
    138.38, user 1865.99, sys 521.38, ratio 17.3. It started at a 1-minute load of 66.91, which
    was decaying from the 128-burner reading above. The red file was `speculation-agents`, which
    is on A14's list: `no duplicate was dispatched … the frozen public dispatch ran 455ms against
    a threshold of 363ms`, the same form 47-10 recorded. Alone: **EXIT 0**, 6/6, real 9.66,
    ratio 4.83.
  - Run 2: **EXIT 0**, 275 passed and 5 skipped (280 files), 4153 tests passed. real 128.13,
    user 1884.15, sys 543.69, ratio 19.0. Host: load/core 1.28 before, 1.87 after.
  - Nothing in this batch touches speculation. It is not attributed to this batch, and it stays
    open in A14.
- Browser, touched specs (`codec-refusal`, `task-run`, `worker-executor`,
  `worker-executor.browser`): `npx vitest run --project browser …`: **EXIT 0**, 12 files (4 x 3
  engines), 183 tests. No e2e spec was touched.

## What is not met, and what this batch did not do

- **A14 stays open** for `enrollment-cost`, `speculation-agents`, `closed-fabric-agents`,
  `quorum-agents`, `owner-domain-agents`, `result-signature` and the `browser-lane-peers.ts`
  teardown. Only the two named sub-items are closed.
- **B6, new:** `enrol` throws `NotEncodableError` on a request the encoder refuses. It is outside
  the B4 and B5 rulings.
- **The fs-blockstore fix is a budget, not a removal of the cost.** The cost is the KDF, and the
  case keeps it on purpose. The budget's headroom at the 128-burner load is 30 / 10.8 = 2.8 times.
- **The sovereign-at-rest case's wait is bounded at 15 s.** If the address manager's write never
  came, the case fails by name (`the measured writer did not run`) rather than passing. A libp2p
  that stops debouncing would make that assertion the one to revisit.
- **The address manager's debounce is not cancelled.** The fix refuses the write at the store.
  Cancelling the timer would need libp2p's internal `_updatePeerStoreAddresses.stop()`, which is
  not public API.
- **A18's time saving is small at this size on this host** (about 1 ms per re-post). The fix
  removes the clones. It is not claimed as a speed-up of the task.
- A12 (counts in `vitest.config.ts`) is 47-23's. This batch adds one node spec file
  (`worker-thread-fetch.node.test.ts`), inside `FILE_COUNT_TOLERANCE`.
