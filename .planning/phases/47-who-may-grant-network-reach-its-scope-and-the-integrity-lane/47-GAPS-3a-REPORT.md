# Phase 47 gap closure, batch 3a: A7, A11, A20, A21, B4

Owner instruction, 2026-11-21: "ensure all gaps are fixed." A row closes only when the fix is in,
a case exists that fails without it, a plant was watched red and restored with `cmp`, and the
observed text is recorded. All five rows meet that, with the limits stated at the end.

Sequential executor on the main working tree. Every commit was made with explicit paths through
`.githooks/pre-commit`, and the 9 cheap guards passed on each one. `git show --stat` listed only
this batch's files each time. The host was quiet for most of the batch: the hook reported
load/core 0.79 to 0.88 on 32 cores, and `uptime` read 18.5 before the browser run.

## Commits

| Commit | Row | What |
|--------|-----|------|
| `bf3bf079` | B4 | `accept` and `verifyChain` refuse an unencodable field as `not-encodable`, never throw |
| `8abbfb7d` | A11 | the `insufficient` pin in `reduce-job.test.ts` is deleted, with the reason in its place |
| `25954a42` | A7 | the ceremony case gains the assertion that carries the placement mechanism, and names which assertion carries which mechanism |
| `8a9f07ae` | A20 | `TabJobReport.statuses`; the bring-your-own surface renders `network-attested`; a `two-tabs.e2e` case |
| `657ecf3d` | A21 | the form's reach pair, `validity` and `recordOf`; node-lane cases; a `demo-byo.e2e` describe |
| `9edb47cd` | all | this report, the register rows, and the 47-09 correction (first version) |
| `58bf5b84` | A20, B4 | follow-up: the A20 case shows tab C was offered a shard; the empty refusals reading stops overclaiming; `NotEncodableError`'s docblock records B4 |

**Plant protocol.** Each plant was one exact-once replacement by `scratchpad/3a/plant.py`. The
script copies the file just before planting, runs the command, reverses the replacement at its
own offset, and compares the result with the copy using `cmp`. Every plant below printed
`CMP=0`. A7-R3 is the one compound reading: two replacements, done by hand, the same `cmp`.
A11-P1's first restore by the script failed, because its replacement text also occurs later in
the file. I reversed that plant by hand at its offset, and `cmp` against the copy printed
nothing. The script now restores at the planted offset. Each reading is isolated: one plant at a
time (A7-R3 aside), with no other edit in the tree.

## B4: a verifier refuses an unencodable field by name

**Fix.**
- `payloadOf` in `naming.ts` and in `capability.ts` is split. `encodedPayload` builds the
  same value and returns the encoder's result, and `payloadOf` throws on that result. So the
  signing arms (`signName`, `delegate`) still throw. The bytes are unchanged: the 707ec0e and
  120550c1 literal cases still pass.
- `accept` and `verifyChain` call `encodedPayload` where the throw was: after the type checks
  (`malformedField`, `not-a-list`) and before `ed25519.verify`. So the A19 order holds. A failure
  returns a new kind, `not-encodable`. It carries the encoder's own `EncodeError`, which gives
  the kind and the path or detail. Its reason says the signature cannot be checked and does not
  accuse the signer.
- **Found by the probe (Rule 1).** A delegate-signed record whose delegation will not encode
  was not thrown. It read as `bad-delegation-signature`, because `delegationPayloadOf` ran inside
  the `try`. The root was accused of a signature nobody could check. The delegation is now
  encoded above the `try` and refused as `not-encodable` with `part: 'delegation'`.

**Probe, before the fix.** Ten shapes, each a throw of `NotEncodableError` except the
delegation row:
- `accept`: `expiresAt` Infinity, `version` NaN, `version` undefined, `name` undefined, and an
  anchor-signed record with `delegation.expiresAt` Infinity all threw. A delegate-signed record
  with `delegation.expiresAt` Infinity read `bad-delegation-signature`.
- `verifyChain`: `expiresAt` Infinity, NaN and undefined, and `audience` undefined all threw.

After the fix, every row reads `not-encodable`, and the controls are accepted.

**Cases (`codec-refusal.test.ts`).**
- The two cases that read the throw for `accept` and `verifyChain` now read a named refusal,
  through `expectNamedRefusal`. Their "a real forgery is still `bad-signature`" halves are
  unchanged.
- New describe `47-GAPS B4`: the probe's rows as two table cases.
- The certificate, capability-record and challenge cases still read a throw, because B4 names
  only these two functions.
- No caller catches `NotEncodableError` around either function. `capability-authorizer.ts`
  returns `result.reason` verbatim, and `module-provenance.ts` wraps the `ResolveFailure`.
  `describeResolveFailure` and `describeFailure` are the only exhaustive switches. No wire
  enumeration lists these kinds, so framing is unchanged.

| Plant | File | Observed (EXIT=1) |
|-------|------|-------------------|
| P1 `if (!payload.ok) {` to `if (false && !payload.ok) {` in `accept` | `naming.ts` | `expected 'bad-signature' to be 'not-encodable'`; `version NaN: expected 'bad-signature/' to be 'not-encodable/record/non-finite-float'` |
| P2 the same, on the delegation check in `#authorise` | `naming.ts` | `delegate-signed, delegation.expiresAt Infinity: expected 'bad-delegation-signature/' to be 'not-encodable/delegation/non-finite-f…'` |
| P3 the same, in `verifyChain` | `capability.ts` | `expected 'bad-signature' to be 'not-encodable'`; `expiresAt NaN: expected 'bad-signature/' to be 'not-encodable/0/non-finite-float'` |
| P4 `accept` back on the throwing `payloadOf` | `naming.ts` | `threw NotEncodableError: name record not encodable: {"kind":"non-finite-float","path":"expiresAt","value":"Infinity"}: expected 'threw' to be 'returned'` |
| P5 `verifyChain` back on the throwing `payloadOf` | `capability.ts` | `threw NotEncodableError: delegation not encodable: {"kind":"non-finite-float","path":"expiresAt",…}: expected 'threw' to be 'returned'` |

P1 to P3 show that the named refusal is needed, because without it the input is misnamed as a
forgery. P4 and P5 show the pre-B4 behaviour, the throw, turning the cases red.

## A11: the `insufficient` pin in `reduce-job`

**Deleted, with the reason written in its place.** The branch reads only `network-attested`, so
no job without such a shard can go red when the branch is removed. The case that can go red,
`refuses it rather than skipping it, when the shard before it did not answer`, already exists.
The only claim the deleted case could carry is that the branch does not fire on other classes,
and two existing cases carry that.

| Plant | File | Observed (EXIT=1) |
|-------|------|-------------------|
| P1 over-fire: `=== 'network-attested'` to `!== 'agreed'` | `reduce-job.ts` | 4 red, including the two carriers: `refuses a job in which no shard agreed` (`expected { ok: false, …(1) } to deeply equal { ok: false, …(1) }`) and `names every partition it skipped` (`expected false to be true`). The fourth red was the deleted case itself, which was still present at that reading |
| P2 removal: `=== 'network-attested' && false` | `reduce-job.ts` | the two remaining CAP-05 cases, each `expected 'no agreed shard produced a partial' to contain 'network-attested'` |

## A7: the commit-reveal case and its two mechanisms

**The row's premise was wrong, and the fix is not the one it proposed.** The fixture already
has three committing executors, and the plain control runs the ceremony on them. A declaring job
never gives `runOn` more than one executor. Both placement arms and `placeAgain` ask for one
(`placedRedundancy`, `wanted`), and speculation is off. So no fixture can make the ceremony run
with only `runOn`'s early return removed. `submit.ts` is not changed. Instead, the case now
says which assertion carries which mechanism, and it gains the one assertion that was missing.

| Reading | Plant | Observed |
|---------|-------|----------|
| R1 | `runOn`'s early return removed (`networkReaching && false`) | EXIT=1, `expected 3 to be 1` at the `calls` line. The one placed node runs `executeVerified`, agrees at 1 of 3, and is re-placed twice. `commits` stays 0 |
| R2 | `placedRedundancy` forced to `spec.redundancy` | **EXIT=0 before the fix.** The first generation is placed on all three nodes, and `runOn` still runs only `chosen[0]`. No assertion read it |
| R2b | the same, after `attempted` toHaveLength(1) was added | EXIT=1, `expected [ 'a', 'b', 'c' ] to have a length of 1 but got 3` |
| R1b | R1 again, after the addition | EXIT=1, `expected 3 to be 1` (unchanged) |
| R3 | both at once (compound) | EXIT=1, `expected 3 to be +0` at the `commits` line |

So `attempted` is carried by placement, and `calls` and `status` are carried by `runOn`.
`commits` goes red only when both are removed. That is recorded as one compound reading, not as a
proof of either mechanism.

## A20: `TabJobReport` names the `network-attested` class

**Fix.**
- `TabJobReport.statuses`: each shard's `VerificationResult.status`, passed through
  (`main.ts`). The three vectors are unchanged and still read such a shard as not agreed.
- **`byo.ts` `format` reads it (Rule 1).** Before this, a network-attested job rendered as
  `no agreement` on every row, the no-placement sentence, and `Every shard agreed: true`. A
  network-attested shard now renders as `network-attested — one node answered, and nothing
  compared its answer` on the partition, replica and placement rows. It counts as placed. The
  text reads `Every shard answered: true (network-attested shards were not compared)`.

**Cases.**
- `two-tabs.e2e.test.ts`, new last case. A third tab C pins a key that signed nothing. Tab A
  dials C and runs a declaring record (signed by the harness, `wantedHosts`
  `['api.example.org']`) over 4 shards with `includeSelf`. Every shard first placed on C is
  refused there and placed again on A. Read: `complete: true`, `statuses` four times
  `network-attested`, `partitions` `-1`, `replicas` `0`, `agreeing` `[]`, `failures` `[]`.
  Logged: `[A20] complete=true statuses=network-attested,… failures=0`.
  This is also the first run of a declaring public module on a real tab, and the tab ran it.
- `byo-surface.node.test.ts`, describe `A20`: two cases. A network-attested report is rendered
  as such and never as agreed. Agreed and unplaced reports are unchanged.

| Plant | File | Lane | Observed (EXIT=1) |
|-------|------|------|-------------------|
| P1 the `failures` line's `network-attested` arm dropped | `demo/main.ts` | e2e `two-tabs` | `expected [ { …(2) }, { …(2) } ] to deeply equal []`, each entry `"nodeId": "12D3KooWHzbR…"` (tab C), `"reason": "module provenance refused on …: \"o2-two-tabs-partition-fixture\" is signed by 17cb79fb…, which is not a pinned trust anchor"`. Logged `failures=2` |
| P2 `statuses` maps `network-attested` to `insufficient` | `demo/main.ts` | e2e `two-tabs` | `expected [ Array(4) ] to deeply equal [ 'network-attested', …(3) ]` |
| P3 `networkAttested()` returns `false` | `demo/surfaces/byo.ts` | node | `byo/partitions: expected 'shard 0: no agreement' to contain 'network-attested'` |
| P4 (follow-up) `runJob` drops the named peers (`options.peerIds.slice(0, 0)`) | `demo/main.ts` | e2e `two-tabs` | `no frame left tab A for tab C, so no shard was offered to the refusing tab: expected [] to include '12D3KooWDwBn…'`. Logged `failures=0` and four `network-attested`: **before the follow-up this case passed with C never offered a shard.** Two older cases in the file also went red under this plant, as expected |
| P5 (follow-up) the empty refusals reading back on Y10's copy | `demo/surfaces/byo.ts` | node | `expected 'No refusals: no node declined a shard…' not to be 'No refusals: no node declined a shard…'` |

**Follow-up (`58bf5b84`), found on review.**
- **The case could pass without tab C ever being offered a shard.** It now reads
  `report.egress.entries`: a frame must leave tab A for C inside the job's egress window. C's
  provenance check refuses before it fetches anything, so a frame to C is a dispatch to C. The
  logged destinations were exactly C's peer id.
- **The empty refusals reading overclaimed (Rule 1).** For a job with a `network-attested`
  shard, `failures: []` rendered Y10's copy, `No refusals: no node declined a shard`. In this
  case's own fixture, C declined two shards. The reading now says what it does not cover:
  `No refusals listed: a network-attested shard answered, and any node that declined it first is
  not reported here`. The sentence is composed in `byo.ts`, as `NO_PARTITION_FIELD` is. It is not
  in UI-SPEC or the region catalogue.

## A21: the bring-your-own form carries the reach declaration

**Fix (minimal).**
- `ByoForm` gains `wantsNetworkReach` (a checkbox) and `wantedHosts` (one text input, with
  entries separated by commas or white space). Both default to a record that declares nothing.
- `validity` validates through 47-02's canonical form and never repairs. It refuses a list that
  fails `isCanonicalHostList`, and a list without the checkbox. Each refusal names
  `wanted hosts`, and the reason is digit-free and does not echo the entry. An empty list is
  allowed, with or without the checkbox.
- `recordOf` spreads both fields in only when present, so a record that declares nothing is
  unchanged.
- `index.html`: the two inputs, each with a visible label and no placeholder. `readByoForm`
  reads both, and the checkbox is set from `DEFAULT_FORM`.

**Why the e2e needed its own relay (measured).** The page pins an anchor whose private half
nobody holds, so tab D is restarted once through `window.o2.start`, pinning a harness key
(seed 55). On the file's shared relay, the first run found tabs A, B and C by rendezvous. They
refused (`not a pinned trust anchor`, and once `egress refused: … is sovereign`), while the two
shards D ran itself came back `network-attested`. D now uses its own relay, which pins the
harness key and carries no other tab.

**Cases.**
- `byo-surface.node.test.ts`, describe `A21`, 4 cases, with a fixture key (seed 54). Each record
  is read as `runJob` reads it, through `nameRecordFromTab` and then `SignedNameResolver.accept`:
  - a declaring record entered through the form is accepted, with commas or newlines as
    separators;
  - a reordered list, an upper-case entry, and hosts without the declaration are refused by
    name;
  - a record that declares nothing has no reach keys, and a declaration with no list is
    accepted;
  - the pre-fix record, with both fields dropped, reads `bad-signature`.
- `demo-byo.e2e.test.ts`:
  - `restoreDefaults` clears the pair.
  - The labels case counts 10 inputs (9 before, with a dated note) and reads both defaults.
  - New describe: tab D fills the form through its own inputs with a harness-signed declaring
    record over the kernel CID, and dispatches. Logged: `[A21] 399ms complete=true
    statuses=network-attested,network-attested,network-attested,network-attested failures=`.
    The rows say `network-attested`, and the text says `Every shard answered: true`. A second
    case reads the two validity refusals on the page.

| Plant | File | Lane | Observed (EXIT=1) |
|-------|------|------|-------------------|
| P1 `recordOf` drops `wantsNetworkReach` | `byo.ts` | node | `expected undefined to be true`; `expected 'bad-signature' to be 'accepted'` |
| P2 `recordOf` drops `wantedHosts` | `byo.ts` | node | `expected undefined to deeply equal [ '*.cdn.example.org', …(1) ]` |
| P3 the canonical check off (`if (false)`) | `byo.ts` | node | `expected true to be false` |
| P4 the declaration check off | `byo.ts` | node | `expected true to be false` |
| P5 `recordOf` drops both (the pre-A21 form) | `byo.ts` | e2e `demo-byo` | `expected [ { …(2) }, … ] to deeply equal []`. Logged `complete=false statuses=insufficient,…`, each `"o2-byo-reach-fixture" has an invalid signature for 2c848ad8…`: the `bad-signature` A21 recorded |
| P6 `readByoForm` ignores the checkbox | `index.html` | e2e `demo-byo` | `TimeoutError: page.waitForFunction: Timeout 120000ms exceeded` (the control stayed disabled), and `expected 'Not dispatchable — the record lists w…' to contain 'not in canonical form'` |

## 47-09 rows 13 to 16

Corrected in `47-09-SUMMARY.md` with a dated note above "Row 17 in detail". The rows themselves
are kept as written. Disposition (c), "never declares reach", is false since `e2a4878f`.
- Rows 13 to 15 are now (a), through `statuses`.
- The skip that row 16 predicted is in, and A20-P1 proves it with a plant.

## Lane readings (EXIT read on the line after the command)

| Lane | Command | EXIT | Result |
|------|---------|------|--------|
| node | `codec-refusal`, `naming`, `capability`, `capability-authorizer`, `module-provenance` (after B4) | 0 | 110 passed |
| node | `reduce-job.test.ts` (after A11) | 0 | 22 passed |
| node | `submit.test.ts` (after A7) | 0 | 124 passed |
| node | `packages/browser/src` node specs (after A21) | 0 | 23 files, 331 passed |
| `npx tsc --noEmit -p .` | | 0 | at each commit |
| browser, touched specs (3 engines) | `codec-refusal`, `naming`, `capability`, `reduce-job`, `submit`, `tab-record.browser`, at `657ecf3d` | **0** | 18 files (6 x 3), 720 passed, real 10.96 s, `(user+sys)/real` 3.9 |
| e2e, at `657ecf3d`, one spec at a time | `two-tabs`, `demo-byo`, `tab-refusals`, `background-tab`, `owner-domain-tabs`, `attestation-ui`, `demo-liveness`, `demo-primes` | **0 each** | 7, 19, 3, 3, 1, 8, 6 and 14 passed |
| node, full, run 1 (at `657ecf3d`) | `npx vitest run --project node` | 1 | 1 failed / 4131 passed / 43 skipped (4175), 279 files, real 137.57 s, `(user+sys)/real` 18.1, load 26.9 to 60.7 on 32 cores. `fs-blockstore`, `does not count the identity, provider or certificate files as blocks`, `Test timed out in 5000ms`. Alone: EXIT=0, 6/6, real 4.84 s |
| node, full, run 2 (at `657ecf3d`) | the same | 1 | 1 failed / 4131 passed / 43 skipped (4175), real 137.73 s, `(user+sys)/real` 18.0, load 43.7 to 60.6. `quorum-agents`, `degrades to owner-domain on the default dial …`, `enrollment … failed (unreachable): provider unreachable … rpc … timed out after 30000ms`. Alone: EXIT=0, 4/4, real 34.96 s |

| e2e, at `58bf5b84`, one spec at a time | `two-tabs`, `demo-byo`, `attestation-ui`, `owner-domain-tabs` | **0 each** | 7, 19, 8 and 1 passed |
| node, full, run 3 (final, at `58bf5b84`) | `npx vitest run --project node` | **1** | 1 failed / 4132 passed / 42 skipped (4175), real 136.75 s, `(user+sys)/real` 18.2, load 24.8 to 55.9. `fs-blockstore` again, `Test timed out in 5000ms`. Alone: EXIT=0, 6/6, real 4.60 s |

**The final full node lane is not green.** Each of the three runs has a single red:
`fs-blockstore` in runs 1 and 3, and `quorum-agents` in run 2. Both specs are on A14's list of
load-sensitive specs, and each passed alone. Neither reaches code this batch changed:
`fs-blockstore` tests the filesystem blockstore, and `quorum-agents` failed in agent enrollment,
before any job ran. Host conditions during run 2: other projects' processes held whole cores
(`python` at 758% CPU, another project's `tsc` at 375%, OrbStack at 331%, and two more `python`
at 214% each). Attributing these reds to that load is my reading, not a measurement. The test
count moved from 4168 (gaps-2's final lane) to 4175. That is this batch's net +7 node cases:
B4 +2, A11 -1, A20 +2, A21 +4.

## What is not met, not proven, or not isolated

- **A7 does not isolate `runOn`'s early return on the `commits` assertion, and cannot without a
  change to `submit.ts`.** No input gives a declaring job's `runOn` two executors. The two
  mechanisms are redundant on purpose, and only the compound reading turns `commits` red. Each
  mechanism has its own carrier: `attempted` for placement, and `calls`/`status` for `runOn`.
- **B4 covers the two verifiers it names.** `verifyCertificate`, `verifyCapabilityRecord` and the
  enrollment challenge builders still throw `NotEncodableError`, and their cases still read the
  throw. This is the codec-refusal file's documented design for input this package built. No
  ruling covers them, so they are left as they are.
- **The `not-encodable` reason quotes `EncodeError.detail` verbatim** for `codec-rejected` (the
  `@ipld/dag-cbor` message). It is not peer-authored. It is printed as the encoder wrote it.
- **The A21 e2e restarts tab D through `window.o2.start`**, because the page pins an anchor no
  harness can sign under. It shows the form's path from the inputs through `readByoForm`,
  `validity`, `recordOf` and `runJob` to a run. It does not show a visitor doing this, because a
  visitor's tab pins only the demo's anchor. That is the page's design, which `byo.ts`'s header
  records.
- **The A21 e2e does not say which nodes ran the shards.** D's relay pins the harness key and may
  have executed some of them. The P5 reading names two refusing node ids. The claim is only that
  nothing refuses the record for its signer.
- **The A20 e2e case shows that C was offered a shard (follow-up), but not which shard.** The
  report does not expose per-shard attempts, so an earlier refusal is visible only under P1.
- **B5 (new, needs a ruling).** `verifyCertificate` and `verifyCapabilityRecord` still throw on
  a peer's unencodable field. That is B4's class. B4's ruling named two functions, so these two
  are recorded as a section B row, not fixed.
- No wire framing was changed (47.1 owns it). No mutation-ledger `find` line was edited, and
  `mutation-guard` stayed green at each commit.
