import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { playwright } from '@vitest/browser-playwright'
import { defineConfig } from 'vitest/config'

/**
 * The measured cut. A file at or above this is excluded by `test:unit`.
 *
 * Read by `MEASURED_NODE_SPANS` below and by
 * `packages/node/src/slow-specs.node.test.ts`, which parses this file's source. The
 * threshold is a stated judgement rather than a discovered boundary — the curve is
 * smooth below `lift.node.test.ts`, so no cut falls in a natural gap.
 */
const SLOW_CUTOFF_MS = 1000

/**
 * The runs `MEASURED_NODE_SPANS` came from, as data rather than as prose.
 *
 * Every figure that used to sit in the paragraph below is here instead, because the
 * paragraph is what went wrong: it stated a file count, a test count and a wall clock,
 * all three were false, and nothing read them. `slow-specs.node.test.ts` reads these.
 *
 * `load` is recorded because it changes the answer. See the note on reproducibility in
 * `MEASURED_NODE_SPANS`.
 *
 * **Since 2026-08-25 this object describes TWO projects rather than one**, because
 * `tools/**` now has a vitest project of its own. An unprefixed field is the `node`
 * project; an `aot`-prefixed one is the `aot` project. The two fields that mix them —
 * {@link NODE_MEASUREMENT.sumOfFileSpansMs} and
 * {@link NODE_MEASUREMENT.sumOfReportedSpansMs} — say so in their own docblocks, and
 * every other field names the run it came from.
 */
const NODE_MEASUREMENT = {
  /**
   * **SPLIT AND RETAKEN 2026-08-25.** The layer this one replaces — summarised, not kept
   * verbatim, under "The 209-file layer" below — recorded one run of a `node` project that
   * collected 209 files because `tools/**` was still in it. That project no longer exists.
   * `tools/**\/*.node.test.ts` moved to a new `aot` project with `fileParallelism: false`,
   * by owner ruling, to stop five container specs failing together under contention; the
   * measured case for the move is in that project's own docblock. The `node` project now
   * holds **198** files and `aot` holds **11**.
   *
   * **Three runs, all 2026-08-25, and nothing here is carried from the 209-file run:**
   *
   * | run | population | wall clock | `(user+sys)/real` | 1-min load at start |
   * |---|---|---|---|---|
   * | `--project node`, reporter only | 198 / 2853 | 162.47 s | 5.37 | 6.68 |
   * | `--project aot` | 11 / 240 | 1182.34 s | 0.090 | 18.95 |
   * | `--project node`, **both instruments** — the node rows below | 198 / 2853 | 163.21 s | 5.35 | 5.20 |
   *
   * The two `node` runs are 45 minutes apart and reproduce each other: 162.47 s against
   * 163.21 s, ratio 5.37 against 5.35, the same 198 files, the same 2853 cases and the same
   * two foreign reds. That agreement is what lets the third run replace the first without
   * re-opening anything else.
   *
   * ## THE FINDING: there are THREE windows onto a file's cost, not two
   *
   * The third run carried `--reporter=json` **and**
   * `tools/measure/module-span-reporter.js`, which is step 3 of the procedure below, and
   * the pair of them turned out to be three readings rather than two. Same run, same file,
   * three numbers:
   *
   * | window | what it brackets | sum over 198 files |
   * |---|---|---|
   * | `--reporter=json` | first case start -> last case end | 979 703 ms |
   * | the module reporter's `collectedToEndMs` | end of collection -> module end | 995 675 ms |
   * | `prepareDuration + collectDuration + setupDuration + duration` | the whole file, import included | **1 098 805 ms** |
   *
   * **The third is the one this table records, and step 3 already said so** — it names
   * those four fields and says why: *"`collectDuration` as the module's import — so
   * together they cover both halves of the blind spot by construction."* The middle window
   * shares the reporter's blind spot for anything a file does at **import** time, because
   * its clock starts after collection.
   *
   * **The difference is not academic and this repository's own guard specs are where it
   * bites.** `vocabulary.node.test.ts` reads every tracked file; it does that at module
   * scope, so its cost is `collectDuration`:
   *
   * | file | reporter | `collectedToEndMs` | accounted |
   * |---|---|---|---|
   * | `vocabulary.node.test.ts` | 6 | 9 | **1 535** |
   * | `opt-in-only-sources.node.test.ts` | 5 | 7 | **2 083** |
   * | `start-reporting.node.test.ts` | 96 | 336 | **1 442** |
   * | `datastore-persistence.node.test.ts` | 192 | 198 | **1 615** |
   *
   * A window under which a spec that scans the whole tree costs 9 ms is measuring around
   * the work rather than measuring it. **And the accounted figure is independently
   * bracketed**: the same reporter records `queuedToEndMs`, a plain wall-clock stamp from
   * enqueue to module end, and it sums to **1 098 581 ms** — 0.02 % from the accounted sum,
   * on two instruments that share no arithmetic. `collectedToEndMs` is 103 s short of both,
   * and the shortfall is exactly the collection it excludes.
   *
   * **So the morning layer's figures were confirmed, not retracted.** It read `vocabulary`
   * at 1 138 ms and `opt-in-only-sources` at 1 909 ms; today, by the same definition, they
   * are 1 535 and 2 083. The seven files a previous version of this docblock listed as *"a
   * gap — they may be rejoining `test:unit` wrongly"* are all sixteen-crossing files after
   * all, and the gap is closed in the direction the older reading pointed.
   *
   * ## What the two instruments agree and disagree about
   *
   * - **The pre-first-case HOOK shadow is nearly absent in this project.** Of the 62 files
   *   the reporter puts at or above the cut, exactly one — `closed-fabric-agents` — differs
   *   from the wall-clock bracket by more than 10 %. Zero files disagree about which side
   *   of the cut they fall on when the reporter is compared with `collectedToEndMs`. That
   *   half of the earlier worry was real and is now measured to be small.
   * - **The IMPORT shadow is the large one.** Against the accounted window, **16** files the
   *   reporter puts below the cut are above it, and **none** crosses the other way. See
   *   {@link NODE_MEASUREMENT.hookShadowCandidates}.
   *
   * ## Why the node files got SLOWER while the run got faster
   *
   * `admission-agents` read 46 988 ms in the 209-file run and reads 98 043 ms here;
   * `coverage-agents` 13 263 against 46 475. The run itself went from 869 s to 163 s.
   * **Both are the same measured fact**: `(user+sys)/real` was **1.12** when the container
   * specs were in this project and is **5.35** now. The old run spent most of its wall clock
   * with idle cores waiting on a VM, so the node specs had CPU to spare; with the containers
   * gone, eight workers of genuinely CPU-hungry specs contend with each other. The suite is
   * five times quicker and each file inside it is dearer. Nothing became fast when the
   * containers left — the *project* did.
   *
   * ## The 209-file layer, kept because deleting it would delete the reason for the rule
   *
   * That pass read *"RETAKEN IN FULL 2026-08-25"* and it was: every field and every row
   * came from one run, with nothing carried forward from 2026-08-18. What it found is
   * still the standing account of how this record drifts. `slow-specs/file-count-drift`
   * had fired at *"the node project holds 209 test files, the recorded measurement covered
   * 203"*, and only one of the six missing files was new work — five had landed on
   * 2026-08-23 (`certificate-renewal`, `key-rotation`, `certificate-renewal-loop`,
   * `certificate-cache`, `datastore-persistence`) and the sixth, `do-datastore.test.ts`,
   * rode in with the commit that repaired it. **The record's own arithmetic is how they got
   * in**: `d4573a0` recorded `files: 204` against a tree that really held 204, then
   * `a96096b` deleted one spec and wrote `204 - 1 = 203` **by subtraction**, calling the
   * figure *"a reading of what went and not of what is left"*. It was exactly that, and by
   * then the tree held 208. Subtracting a known departure from a stale total is wrong by
   * everything that arrived and looks more careful than counting. **Counting is cheaper
   * than the arithmetic that replaced it**, which is why step 4 of the procedure says
   * re-derive rather than adjust.
   */
  date: '2026-08-25',
  /**
   * 1-minute load average at the start of the `node` run the rows below come from.
   * `aotLoad` is the same reading for the `aot` run.
   *
   * **No run in this layer was load-polled, so `loadAtEnd` and `loadPeak` are gone rather
   * than carried forward.** The 209-file layer polled every 40 s and recorded 5.10 / 32.21
   * / 7.64; those describe a project that no longer exists, and keeping them beside these
   * runs would make them look like readings of these runs. What was read is what is here:
   * the node run started at 1-minute **5.20** with the 5- and 15-minute averages at
   * **10.95** and **11.51** — a host coming down off something rather than idle — and the
   * `aot` run at **18.95**.
   *
   * **Measure the process, not the machine, and here the two ratios are the finding.**
   * `/usr/bin/time -p` read `real 163.21  user 701.81  sys 170.87` for `node`, i.e.
   * `(user+sys)/real` = **5.35**, and `real 1182.34  user 94.44  sys 11.99` for `aot`, i.e.
   * **0.090**. The earlier reporter-only node run read 5.37 on the same population, so the
   * ratio reproduces to within 0.4 %. Every run of this suite before the split mixed the
   * two populations and landed between 1.12 and 2.19. **The separated numbers say what the
   * blend could not**: the `node` project is CPU-bound and keeps more than five cores busy
   * across eight workers, while the `aot` project spends 91 % of its wall clock waiting on
   * a container. A wall-clock budget over the second population measures the host's
   * contention and never the toolchain — which is the measured case for
   * `fileParallelism: false` recorded in the `aot` project's docblock.
   */
  load: 5.20,
  aotLoad: 18.95,
  /**
   * Files and tests the `node` project ran, i.e. with no `test:unit` exclusions.
   *
   * **Four routes that share no code agree exactly, and the LISTS were diffed rather than
   * the counts:**
   *
   * | route | reading |
   * |---|---|
   * | the filesystem walk `slow-specs.node.test.ts` derives `NODE_PROJECT_FILES` from | **198** |
   * | `git ls-files packages`, filtered by the same globs | **198** |
   * | `find packages -type f -name '*.test.ts'`, filtered by the same globs | **198** |
   * | the two instruments' own row counts for the run below | **198** and **198** |
   *
   * `diff` is empty in every direction, and `git status --porcelain --untracked-files=all`
   * adds **0** untracked test files, so the `git ls-files` route is a real cross-check
   * rather than a subtraction. The `aot` project reads **11** by the same routes.
   *
   * **209 to 198 is not drift and the guard would have called it drift**, which is why this
   * field had to move in the same edit as the project split: eleven files left the `node`
   * project for the `aot` project and none left the repository. `MEASURED_NODE_SPANS` still
   * measures and still excludes all 209, because `SLOW_NODE_SPECS` feeds both projects'
   * `exclude`.
   *
   * **The tolerance was not moved**, for the third pass running — see
   * `FILE_COUNT_TOLERANCE` in `packages/node/src/slow-specs.node.test.ts`.
   *
   * **206 -> 212 on 2026-08-28, by a COMPARATIVE reading rather than a re-run of the table.**
   * Six files landed after the run above. The span table is untouched because none of them
   * belongs in it, and that is measured rather than assumed: the three added this session ran
   * in the same invocation as `slow-specs.node.test.ts` — 646 ms, 2 ms and 5 ms against the
   * 1000 ms cut, taken together so host load cancels instead of being assumed away. The host
   * was at 3.5 load per core, under the ceiling the run's own conditions banner enforces.
   * `tests` below is left at its run's figure for the same reason `files` moved: the count is
   * what the tolerance reads, and inventing a test total nobody counted would be the defect
   * this table exists to prevent.
   *
   * **212 -> 213 on 2026-08-28**, one file: `packages/core/src/executor/core-count.test.ts`,
   * landing with the worker pool. Comparative reading again rather than a re-run of the span
   * table, and it does not belong in that table — it ran in the same invocation as
   * `slow-specs.node.test.ts` at well under the 1000 ms cut, with no thread, no process and
   * no socket in it. `unitFiles` moves by the same one, because the file is not excluded in
   * the node lane and the two counts are joined by an assertion rather than by hand.
   *
   * **214 -> 215 on 2026-08-30**, one file:
   * `packages/cloudflare/src/inbound-listener.e2e.test.ts`, landing with Phase 30. It spawns
   * `wrangler dev`, binds a port and opens real sockets, so it is in the **`e2e`** lane where
   * `fileParallelism: false` holds — the `node` lane would make it contend with 198 files for
   * one port.
   *
   * **`unitFiles` moves with it, and it took a red test to establish that.** Written first
   * as "`files` moves, `unitFiles` does not", on the reasoning that a `unitFiles` count should
   * not include an e2e file. `slow-specs.node.test.ts` refused it at `expected 136 to be 137`:
   * that guard asserts the IDENTITY `unitFiles === files - excludedInNode`, where the
   * subtrahend is the explicitly-listed slow node specs and nothing else. So `unitFiles` is
   * not "files in the node lane" — it is "files minus the ones named slow", and a new file
   * that is not on that list moves both sides whichever lane it runs in. The identity is the
   * definition; my reading of the name was not.
   *
   * **213 -> 214 on 2026-08-30**, one file:
   * `packages/node/src/licensing-consistency.node.test.ts`, landing with the move from the
   * source-available trial licence to AGPL-3.0-or-later. Same treatment and for the same
   * reason: it reads six markdown files and asserts on their text, so it holds no thread, no
   * process and no socket, and it ran well under the 1000 ms cut. `unitFiles` moves by the
   * same one.
   */
  /**
   * **215 -> 217 on 2026-08-30 (Phase 31)**, two files:
   * `packages/cloudflare/src/hosted-capabilities.test.ts` (node lane) and
   * `packages/cloudflare/src/hosted-record-store.e2e.test.ts` (e2e lane — it spawns
   * `wrangler dev`, binds port 8792 and opens real sockets, so it belongs where
   * `fileParallelism: false` holds).
   *
   * `unitFiles` moves by the same two, and the identity is why: it is
   * `files - excludedInNode`, where the subtrahend is the explicitly-named slow node specs
   * and nothing else. Neither new file is on that list, so both sides move whichever lane
   * the file runs in — the correction recorded in the 213 -> 214 note above.
   */
  /**
   * **217 -> 219 on 2026-08-30 (Phase 32, NET-14)**, two files:
   * `packages/libp2p/src/traffic-split.test.ts` (node lane — a classifier and its arithmetic,
   * no sockets) and `packages/libp2p/src/traffic-split.e2e.test.ts` (e2e lane — three libp2p
   * nodes on ephemeral ports, including a circuit relay). `unitFiles` moves by the same two,
   * for the identity recorded above.
   */
  /**
   * **219 -> 228 on 2026-09-02 (Phase 37, the connectivity funnel)**, nine files. Seven are
   * this phase's own — `packages/net/src/funnel-schema.test.ts`,
   * `packages/cloudflare/src/funnel-journal.test.ts`,
   * `packages/cloudflare/src/funnel-collector.test.ts`,
   * `packages/browser/src/funnel-reporter.test.ts`,
   * `packages/browser/src/funnel-reporter.node.test.ts` and
   * `packages/browser/src/ice-observer.test.ts` and
   * `packages/node/src/proxy-figures.node.test.ts` — and two arrived from other work between
   * the 2026-08-30 reading and this one.
   *
   * **COUNTED, not adjusted, and the difference is this table's own rule.** The figure comes
   * from re-running the guard's walk (`228`) rather than from adding seven to 219, which is the
   * arithmetic the `d4573a0`/`a96096b` note above records going wrong: subtracting a known
   * departure from a stale total is wrong by everything that arrived and looks more careful
   * than counting. Cross-checked against `git ls-files` filtered by the same globs, which reads
   * **224** with **4** of this phase's specs still untracked at the moment of the reading —
   * 224 + 4 = 228, and the two routes agree.
   *
   * **The span table is untouched and that is measured rather than assumed.** None of the seven
   * belongs in it: all are pure — ports, constants, a fake `RTCPeerConnection` and two text
   * scans, with no thread, no process and no socket — and each ran in the same invocation as
   * `slow-specs.node.test.ts` at well under the 1000 ms cut. This phase's three e2e specs do
   * NOT move this field: `relative()` filters the `.e2e.` suffix out of `NODE_PROJECT_FILES`,
   * which is what the drift assertion reads.
   *
   * `unitFiles` moves by the same nine, for the identity recorded above:
   * `files - excludedInNode`, where the subtrahend is 78 and none of the nine is on that list.
   */
  /**
   * **228 -> 229 on 2026-09-02 (Phase 36, RUN-02)**, one file:
   * `packages/libp2p/src/admission-directive.test.ts` (node lane). A matcher and a string
   * split — no thread, no process, no socket — and it ran at `Duration 127ms` in its own
   * invocation, well under the 1000 ms cut, so the span table is untouched.
   *
   * `unitFiles` moves by the same one, for the identity recorded above: it is
   * `files - excludedInNode`, and this file is not on the explicitly-named slow list.
   *
   * Moved rather than left to `FILE_COUNT_TOLERANCE`, which is 5 and would have absorbed it
   * silently — a tolerance that hides a known arrival is worse than no tolerance, because the
   * next arrival is then measured against a number nobody has checked.
   *
   * **229 -> 230 on 2026-09-02 (Phase 36, RUN-02)**, one more:
   * `packages/cloudflare/src/admission-flag.test.ts` (node lane). Storage over the complete
   * fake, a key comparison and a region check — no thread, no process, no socket — and it ran
   * at `Duration 621ms` in its own invocation, under the 1000 ms cut. `unitFiles` moves by the
   * same one.
   *
   * **230 -> 231 on 2026-09-02 (Phase 36, RUN-02)**, one more:
   * `packages/cloudflare/src/admission-slices.e2e.test.ts` (**e2e** lane — it spawns three
   * `wrangler dev` children on ports 8801–8803 and opens real sockets, so it belongs where
   * `fileParallelism: false` holds). `unitFiles` moves by the same one, for the identity
   * recorded above and for the reason the `inbound-listener.e2e.test.ts` note gives: the
   * subtrahend is the explicitly-named slow node specs only, and an e2e file is on neither
   * side of that list. Measured `Duration 5.75s` in its own invocation, host quiet at
   * load/core 0.71 — the span table is untouched because `relative()` filters the `.e2e.`
   * suffix out of `NODE_PROJECT_FILES`, which is what the drift assertion reads.
   *
   * **231 -> 232 on 2026-09-02 (Phase 36, RUN-02)**, one more:
   * `packages/browser/src/kill-switch.test.ts`. A bare `*.test.ts`, so it runs in the `node`
   * lane **and** the `browser` lane — the portability claim is the module's own and a spec
   * that only ran where `fetch` exists could not tell a port from a global. It counts once
   * here, as `computing-indicator.test.ts` does. Two ports and a scripted fetch: no thread,
   * no process, no socket. `unitFiles` moves by the same one.
   *
   * **232 -> 234 on 2026-09-02 (Phase 36, RUN-02 / RUN-03)**, two files:
   * `packages/node/src/status-page-address.node.test.ts` (node lane — it reads two files off
   * disk and compares them, which is why it carries the `.node.` suffix: the bare glob runs in
   * the `browser` lane too and `readFileSync` does not exist there) and
   * `packages/node/src/kill-switch-volunteer.e2e.test.ts` (**e2e** lane — it runs the real
   * production build, spawns `wrangler dev` on 8807, stands a static server and launches
   * chromium). `unitFiles` moves by the same two, for the identity recorded above.
   *
   * **234 -> 235 on 2026-09-02 (Phase 36, RUN-02)**, one more:
   * `packages/node/src/kill-switch-regions.e2e.test.ts` (**e2e** lane — three `wrangler dev`
   * children on 8804–8806, a Vite dev server and a chromium with three contexts).
   * `unitFiles` moves by the same one.
   *
   * **235 -> 236 on 2026-09-02 (Phase 36, RUN-02)**, one more:
   * `packages/node/src/kill-switch-propagation.e2e.test.ts` (**e2e** lane — one `wrangler dev`
   * on 8808, a Vite dev server and a chromium with six contexts). Measured
   * `real 41.76 / 42.55 / 41.65` s across three runs on a quiet host; it is long because it
   * waits out a 30 000 ms poll twice, which is the thing it measures. `unitFiles` moves by the
   * same one.
   */
  /**
   * **236 -> 242 on 2026-09-04, DERIVED and not adjusted — and deriving it found a standing
   * offset of four that adding to the old value would have carried forward silently.**
   *
   * Three routes sharing no code, and the LISTS were diffed rather than the counts:
   *
   * | route | what it models | reading |
   * |---|---|---|
   * | `npx vitest list --project node --filesOnly` | the runner's own collection | **242** |
   * | `git ls-files`, filtered by the project's globs | the index | **242** |
   * | `find packages` for `*.test.ts` under a `src` path, filtered in the shell | the filesystem | **242** |
   *
   * `diff` is empty in all three pairwise directions, so this is three identical LISTS and
   * not three counts that happen to agree. The routes disagree about what they model — one
   * asks vitest, one asks git, one asks the disk — so an untracked spec would have split
   * route two from the other two, and none did. The guard's own reimplemented walk printed
   * 242 in its refusal; that is a fourth reading and it is the one that is not independent,
   * so it is quoted for corroboration and not counted as a route.
   *
   * **The offset, which is why this entry states a derived number and no arithmetic on the
   * old one.** At `cb8bc0d`, the commit that wrote 236, the node project held **232** files
   * by the index route — the field was already four above the population the drift assertion
   * actually reads. Traced across every commit that has ever written this line: the offset
   * was **0** at `0aa467f` (228) and **4** at `cb8bc0d` (236), and every one of the four
   * steps that opened it was an `.e2e.` arrival — `admission-slices`, `kill-switch-volunteer`,
   * `kill-switch-regions`, `kill-switch-propagation`. The 219 -> 228 entry above had already
   * ruled that *"this phase's three e2e specs do NOT move this field"*; the four entries
   * written after it moved it anyway. `relative()` in `slow-specs.node.test.ts` filters the
   * `.e2e.` suffix out of `NODE_PROJECT_FILES`, so an e2e arrival cannot move the number the
   * assertion compares against, and a field that counts one is describing a different
   * population from the one being checked. **Their `unitFiles` reasoning stands and their
   * `files` increment does not** — `unitFiles` is fixed by the identity
   * `files - excludedInNode` whatever lane a file runs in, which is the 213 -> 214 correction
   * above, and that identity is satisfied by the derived pair below.
   *
   * So the drift the guard refused at 6 was **ten arrivals less a four-file inflation**, and
   * the same guard passing at 5 the day before was passing on two errors that happened to
   * partly cancel. That is the failure mode step 4 names: *"a defensible-looking move that
   * was wrong by five, because five had arrived while it was not counting."*
   *
   * **Ten files arrived over `cb8bc0d..HEAD` and none left**, all node lane, none `.e2e.`.
   * Median accounted span of three runs of one shared 16-file invocation, with what
   * `--reporter=json` said in the same runs beside it:
   *
   * | file | accounted | reported | in the table |
   * |---|---|---|---|
   * | `packages/core/src/sealed-secret.test.ts` | **3 576** | 3 298 | **row added** |
   * | `packages/node/src/platform-geolocation.node.test.ts` | **1 592** | **5** | **row added** |
   * | `packages/cloudflare/src/turn-credential.test.ts` | 635 | 81 | no — under the cut |
   * | `packages/cloudflare/src/turn-regions.test.ts` | 521 | 2 | no — under the cut |
   * | `packages/node/src/turn-mint-payload.node.test.ts` | 148 | 6 | no |
   * | `packages/browser/src/turn-credentials.test.ts` | 89 | 38 | no |
   * | `packages/node/src/built-pages.node.test.ts` | 69 | 6 | no |
   * | `packages/browser/src/ice-configuration.test.ts` | 45 | 5 | no |
   * | `packages/cloudflare/src/turn-regions-source.node.test.ts` | 33 | 3 | no |
   * | `packages/browser/src/ice-configuration-library.node.test.ts` | 31 | 2 | no |
   *
   * **`platform-geolocation` is this table's own defect caught live, and it is the reason
   * step 3 is not optional.** `--reporter=json` reads it at **5 ms**; the module lifecycle
   * reads **1 592**, of which 1 575 is `collectDuration` — the module's import. A factor of
   * about 320, straddling the 1 000 ms cut, on a file that has no `beforeAll` at all. Had
   * this pass used the reporter alone, a spec costing more than a second would have stayed
   * in `test:unit` forever and nothing would have said so. Confirmed by a third instrument
   * that shares no code with either: solo `/usr/bin/time -p`, `real 2.39 / 2.10 / 2.16` s
   * against a boot floor of `1.02 / 0.81 / 0.97` s taken in the same window from the
   * cheapest of the ten — **1.19 s net**, above the cut on the wall clock too.
   * `sealed-secret` is above it on every instrument and by a wide margin: solo
   * `real 3.58 / 3.46 / 3.61` s, **2.61 s net of the same floor**, and it is a memory-hard
   * key derivation, so the cost is the thing it measures.
   *
   * **Conditions, recorded because the host was checked and was quiet rather than because it
   * had to be waited for.** It did have to be waited for: the 1-minute load was 20.84 when
   * this pass started, and it was polled — never signalled — until three consecutive samples
   * sat under 6.0. The measured runs then ran at 1-minute load `5.29 / 5.02 / 4.94` before
   * and `5.18 / 4.94 / 5.42` after, i.e. **0.61 to 0.72 per core** on 8 cores against the
   * ceiling of 4.00 the conditions banner enforces. `/usr/bin/time -p` over the three shared
   * runs: `real 4.16 / 5.01 / 4.47`, `user 10.50 / 10.50 / 10.41`, `sys 1.60 / 1.56 / 1.34`,
   * so `(user+sys)/real` is **2.91 / 2.41 / 2.63**. **What was NOT polled: the peak load
   * during a run.** Only start and end were sampled, so nothing here may be read as a peak,
   * and the 2026-08-25 rows' own missing peak is not borrowed to cover it.
   *
   * **A comparative reading, because sixteen files are not one hundred and ninety-eight.**
   * Six files that already carry a row rode in the same invocation, and their medians against
   * their recorded spans are **0.81, 1.17, 1.23, 1.60, 1.79, 1.96** — `core/enrollment`,
   * `job/submit`, `one-crypto-implementation`, `requirements-ledger`, `slow-specs`,
   * `libp2p/identity`. So this window reads high for small files and the two new rows are
   * upper readings rather than like-for-like with their neighbours. It does not change any
   * decision the table drives: at the most favourable anchor both new rows still clear the
   * cut (3 576 x 0.81 = 2 897 and 1 592 x 0.81 = 1 290), and the eight left out clear it in
   * the other direction at the least favourable one (635 / 0.81 = 784, under 1 000).
   *
   * **`tests` and `unitTests` are left at their run's figures**, for the reason the 219 -> 228
   * entry gives: the count is what the tolerance reads, and inventing a test total nobody
   * counted is the defect this table exists to prevent. They date to 2026-08-25, as do
   * `date`, `load`, `wallClockMs` and the cross-check counts, none of which this pass
   * re-established.
   *
   * **This is the NODE half only, and Phase 39 still owes its own re-measurement.** The plan
   * that owns this file, `39-07`, was written to re-measure Phase 39's specs and has not run;
   * it is not discharged by this entry. See `aotCrossCheckedFiles` for a second half this
   * pass measured and deliberately did not retake.
   */
  /**
   * **242 -> 248 on 2026-09-06 (Phase 43, AUTH-07 criterion 5), DERIVED and not adjusted.**
   *
   * Two routes sharing no code, both run on the tree as this entry was written, and the
   * LISTS were diffed rather than the counts: a filesystem walk applying the node project's
   * own globs and suffix filter reads **248**, `git ls-files` filtered by the same predicate
   * reads **248**, and the pairwise difference is empty in both directions.
   *
   * **Six arrivals, and one of them cannot be named — which is the reason this is derived.**
   * Five are identifiable: `packages/node/src/stored-value-guard.node.test.ts` (this phase's
   * criterion 5), plus `packages/browser/src/signin.test.ts`,
   * `packages/cloudflare/src/hosted-keychain-dek.node.test.ts`,
   * `packages/cloudflare/src/hosted-seed-sealed.node.test.ts` and
   * `packages/node/src/keychain-dek.node.test.ts` from criteria 2-4. The sixth arrived
   * between the 2026-09-04 reading and this one and no list survives to name it — exactly
   * the standing offset the 236 -> 242 entry above records finding, and the reason adding to
   * the old value is forbidden here.
   *
   * **The move was forced rather than chosen.** `FILE_COUNT_TOLERANCE` is 5 and the tree had
   * already consumed all five before criterion 5's file arrived; the sixth turned
   * `slow-specs.node.test.ts` red. That is the tolerance doing its job, and the fix is a
   * count, not a raise.
   *
   * **THE SPAN TABLE IS NOT MOVED, AND THREE OF THE ARRIVALS ARE ABOVE THE CUT — stated
   * here rather than left to be discovered.** All five were measured in ONE invocation so
   * host load cancels instead of being assumed away, host quiet at load/core 0.89:
   *
   * | file | span | vs the 1 000 ms cut |
   * |---|---|---|
   * | `stored-value-guard.node.test.ts` | 355 ms | under |
   * | `signin.test.ts` | 5 ms | under |
   * | `hosted-keychain-dek.node.test.ts` | 2 559 ms | **over** |
   * | `keychain-dek.node.test.ts` | 5 234 ms | **over** |
   * | `hosted-seed-sealed.node.test.ts` | 6 394 ms | **over** |
   *
   * The three that are over are slow by construction — they drive Argon2id, which is
   * deliberately memory-hard, and a keychain whose KDF they exercise three ways. Putting a
   * span here for them would put them on `SLOW_NODE_SPECS`, which takes them OUT of the
   * `O2_UNIT_ONLY` lane CI narrows to — the precise hole `scripts/cheap-guards.sh` was
   * written to close, where three guards were correct and unreached for a day. That is a
   * decision about coverage with a cost on both sides and it is not criterion 5's to take,
   * so the measurements are recorded here and the table is left alone. `unitFiles` therefore
   * moves by the full six: `excludedInNode` is unchanged, and the identity is
   * `files - excludedInNode`.
   *
   * `tests` is left at its run's figure, for the reason the 219 -> 228 entry gives: the
   * count is what the tolerance reads, and inventing a test total nobody counted is the
   * defect this table exists to prevent.
   */
  /**
   * **248 -> 257 on 2026-09-07 (Phase 39, RUN-01), DERIVED and not adjusted.**
   *
   * Three routes sharing no code, run on the tree as this entry was written, and the LISTS
   * were diffed rather than the counts:
   *
   * | route | what it models | reading |
   * |---|---|---|
   * | `npx vitest list --project node --filesOnly` | the runner's own collection | **257** |
   * | `git ls-files`, filtered by the project's globs and suffixes | the index | **257** |
   * | `find packages` for `*.test.ts` under a `src` path, filtered in the shell | the filesystem | **257** |
   *
   * `diff` is empty in all three pairwise directions — three identical lists, not three
   * counts that agree. `git status --porcelain --untracked-files=all` reports **0**
   * untracked test files, which is what makes the index route a real cross-check rather
   * than a restatement of the disk. The guard's own reimplemented walk printed 257 in its
   * refusal; that is a fourth reading and it is the one that is not independent, so it
   * corroborates and is not counted as a route.
   *
   * **Nine node-lane files arrived over `b8a771d..HEAD` and none left, and every one is
   * named here** — because the entry above records the failure of not naming them: *"the
   * sixth arrived between the 2026-09-04 reading and this one and no list survives to name
   * it."* Six are Phase 39's own; three arrived from Phase 38 between the 2026-09-06 reading
   * and this one. Four `.e2e.` files also arrived and move nothing, because `relative()` in
   * `slow-specs.node.test.ts` filters that suffix out of `NODE_PROJECT_FILES`, which is the
   * population the drift assertion reads: `packages/node/src/funnel-probe.e2e.test.ts`,
   * `packages/cloudflare/src/relay-counters.e2e.test.ts`,
   * `packages/node/src/any-one-relay-is-enough.e2e.test.ts` and
   * `packages/node/src/embedded-webview.e2e.test.ts`. That is the standing offset the
   * 236 -> 242 entry above found and closed; it has not reopened.
   *
   * Median accounted span of three runs of ONE shared twelve-file invocation — nine
   * arrivals plus three already-rowed anchors, so host load cancels instead of being
   * assumed away — with what `--reporter=json` said in the same runs beside it:
   *
   * | file | phase / lane | accounted | reported | in the table |
   * |---|---|---|---|---|
   * | `packages/node/src/switch-observation.node.test.ts` | 39-06, node | **8 957** | 8 194 | **row added — above the 1 000 ms cut** |
   * | `packages/browser/src/funnel-probe.test.ts` | 39-02, node (bare `.test.ts`, so `browser` collects it too and it counts once here) | **731** | 48 | **row added** |
   * | `packages/node/src/check-copy.node.test.ts` | 38, node | **656** | 558 | **row added** |
   * | `packages/node/src/machine-claim-guard.node.test.ts` | 39-04, node | **451** | 5 | **row added** |
   * | `packages/node/src/go-no-go-checklist.node.test.ts` | 39-01, node | 116 | 53 | no — below the 300 ms listing floor |
   * | `packages/bench/src/participants.test.ts` | 39-04, node | 94 | 2 | no — below the listing floor |
   * | `packages/browser/src/embedded-webview.test.ts` | 38-01, node | 55 | 4 | no — below the listing floor |
   * | `packages/browser/src/hidden-gap.test.ts` | 38-02, node | 44 | 5 | no — below the listing floor |
   * | `packages/node/src/stage-budget.node.test.ts` | 39-05, node | 35 | 5 | no — below the listing floor |
   *
   * **Only one arrival crosses the 1 000 ms cut and it is the only one whose row changes
   * behaviour.** `switch-observation` spawns two `wrangler dev` children and waits out a
   * kill-switch flip against both, so the cost is the thing it measures. Its row puts it on
   * `SLOW_NODE_SPECS`, so `excludedInNode` moves **80 -> 81** and `unitFiles` is
   * `257 - 81 = 176` — **computed, not assumed to move by the same nine as `files`.** A pass
   * that assumed would have written 177 and the identity would have refused it, which is the
   * check the 158 -> 162 entry says matters here.
   *
   * **Confirmed by a third instrument sharing no code with either.** Solo
   * `/usr/bin/time -p npx vitest run --project node <file>`, three rounds over Phase 39's
   * six, all eighteen exit 0, taken in one window against a boot floor of
   * `real 0.81 / 0.81 / 0.83` s read in the same window from the cheapest of them
   * (`stage-budget`): `switch-observation` **9.34 / 9.39 / 9.35** s, i.e. **8.54 s net** —
   * within 4.7 % of the accounted 8 957 ms, on two instruments that share no arithmetic, and
   * over the cut by a factor of eight on both. The other five are `funnel-probe`
   * 1.16 / 1.16 / 1.16 (0.35 s net), `machine-claim-guard` 1.06 / 1.10 / 1.08 (0.27 s),
   * `participants` 1.06 / 1.02 / 1.06 (0.25 s), `go-no-go-checklist` 0.83 / 0.89 / 0.84
   * (0.03 s) and `stage-budget` 0.81 / 0.81 / 0.83 (the floor itself). None of the five is
   * within a factor of two of the cut on any instrument, so the only decision this table
   * drives is unambiguous whichever window is believed.
   *
   * **`machine-claim-guard` is an import shadow of about 90x and is the reason step 3 is not
   * optional here either.** `--reporter=json` reads it at **5 ms** and the module lifecycle
   * at **451**, because it reads the tree in top-level constants — the mechanism the
   * `vocabulary` / `opt-in-only-sources` rows record. `funnel-probe` is 48 against 731 for
   * the same reason. Neither straddles the cut, so nothing behavioural turns on it; it is
   * recorded because a pass that used the reporter alone would have called both of them
   * a sub-50 ms file.
   *
   * **A comparative reading, because twelve files are not two hundred and fifty-seven.**
   * The three already-rowed anchors read high in this window against their recorded spans:
   * `libp2p/identity` 542 against 304 (**1.78**), `slow-specs` 477 against 338 (**1.41**),
   * `one-crypto-implementation` 393 against 316 (**1.24**). So these rows are upper readings
   * rather than like-for-like with their neighbours, the same direction the 236 -> 242 entry
   * found. It changes no decision: at the least favourable anchor `switch-observation` is
   * still 5 032 ms, five times the cut, and the five unlisted files are still under the
   * listing floor at the most favourable one. `machine-claim-guard` at 451 is the one row
   * that straddles the **listing** floor under that correction (451 / 1.78 = 253) — it is
   * listed anyway, because the floor is a presentation choice about which neighbourhood is
   * visible and nothing behavioural turns on it.
   *
   * **Conditions, recorded because the host was checked and was quiet rather than because it
   * had to be waited for.** Nothing had to be waited for: the three shared runs ran at
   * 1-minute load `4.96 / 4.75 / 4.63` before and `4.88 / 4.63 / 4.54` after, i.e. **0.57 to
   * 0.62 per core** on 8 cores against the ceiling of 4.00 the conditions banner enforces,
   * and the solo window ran at 4.13 falling to 3.57, with every solo run printing its own
   * banner at load/core **0.45 to 0.52** — those runs keep the banner because they pass no
   * CLI `--reporter=`. `/usr/bin/time -p` over the three shared runs: `real 10.53 / 9.76 /
   * 9.82`, `user 4.53 / 4.27 / 4.45`, `sys 1.07 / 0.91 / 0.90`, so `(user+sys)/real` is
   * **0.53 / 0.53 / 0.55** — well under 1, and that is waiting rather than starving: nine of
   * the twelve files are trivial and the wall clock is dominated by one file blocked on two
   * `wrangler dev` children. **What was NOT polled: the peak load during a run.** Only start
   * and end were sampled, so nothing here may be read as a peak. **And the three shared runs
   * carry CLI `--reporter=` flags, so they printed no `[host conditions]` banner** — their
   * load figures are `uptime` read immediately before and after, which is a weaker reading
   * than the banner's and is said here rather than left to be assumed.
   *
   * **`tests` 2 948 -> 3 687 and `unitTests` 2 317 -> 2 966, re-derived this pass**, unlike
   * at 236 -> 242 and 242 -> 248 where both were left at their run's figures on the rule that
   * inventing a test total nobody counted is the defect this table exists to prevent. Nothing
   * is invented here: this pass ran both lanes to green and read the totals off them.
   * `npx vitest run --project node` exited **0** at `Test Files 257 passed (257)`,
   * `Tests 3685 passed | 2 skipped (3687)` — and **257 is the check on the derivation above**,
   * because a config saying 257 while the runner collects 258 is the same defect one number
   * later. `O2_UNIT_ONLY=1 npx vitest run --project node` exited **0** at
   * `Test Files 176 passed (176)`, `Tests 2966 passed (2966)`, no skips. Both fields record
   * the COLLECTED total, as they always have.
   *
   * **The counts are sound and the durations from those two runs are not, and the difference
   * is the whole reason the banner exists.** The node lane ran `real 289.79  user 979.39
   * sys 238.39`, ratio **4.20**, starting at load/core 1.02 and ending at 3.48 — foreign work
   * arrived during it. The unit lane's own banner printed **HOST WAS OVERSUBSCRIBED**, 2.98
   * before and **12.38** after, i.e. a 1-minute load of 99 on 8 cores, and said in terms that
   * every duration in that run is void. So `unitWallClockMs` is deliberately NOT moved and
   * neither is `wallClockMs`: a count is not affected by contention and a wall clock is
   * nothing else. The 289 s figure is recorded in this sentence rather than in
   * `wallClockMs`, for the same reason — that field means the wall clock of the run the span
   * table came from, and this pass did not retake the table.
   *
   * `date`, `load`, `wallClockMs`, `crossCheckedFiles` and the shadow counts still date to
   * the 2026-08-26 full retake and this pass did not re-establish them; see
   * `crossCheckedFiles` for what it did cross-check, what it did not, and for a discrepancy
   * between those fields and their own prose that this pass found while reading them.
   *
   * **257 -> 263 on 2026-09-10 (Phase 39 — NET-12's provider scheme and AUTH-01's hosted
   * issuance), DERIVED and not adjusted.**
   *
   * Three routes sharing no code, and the LISTS were diffed rather than the counts:
   *
   * | route | what it models | reading |
   * |---|---|---|
   * | `npx vitest list --project node --filesOnly` | the runner's own collection | **263** |
   * | `git ls-files`, filtered by the project's suffixes | the index | **263** |
   * | `find packages` for `*.test.ts` under a `src` path | the filesystem | **263** |
   *
   * `diff` is empty in both pairwise directions — identical lists, not counts that agree.
   * The filesystem route needed one exclusion the other two do not: `__screenshots__`
   * directories hold files whose names end `.test.ts` and which are build output, not specs.
   * That is a property of the walk rather than of the tree, and it is recorded because an
   * unexplained 293 against 263 is exactly the kind of disagreement a reader should not have
   * to rediscover.
   *
   * **Six node-lane files arrived and none left, and every one is named** — the discipline
   * the 248 -> 257 entry above adopted after a sixth file went unnamed:
   * `packages/browser/src/nostr-bootstrap.test.ts`,
   * `packages/cloudflare/src/hosted-enrolment.test.ts`,
   * `packages/cloudflare/src/turn-minter-selection.test.ts`,
   * `packages/node/src/hermetic-fixtures.node.test.ts`,
   * `packages/node/src/nostr-publish.node.test.ts` and
   * `packages/node/src/deploy-preserves-enrolment.node.test.ts`. `257 + 6 = 263` agrees with
   * all three routes, which is the arithmetic check on the naming rather than a substitute
   * for it.
   *
   * Three `.e2e.` files also arrived and move nothing, because `relative()` in
   * `slow-specs.node.test.ts` filters that suffix out of the population the drift assertion
   * reads: `packages/browser/src/nostr-bootstrap.e2e.test.ts`,
   * `packages/cloudflare/src/turn-provider-join.e2e.test.ts` and
   * `packages/cloudflare/src/hosted-enrolment.e2e.test.ts`.
   *
   * **`tests` 3 687 -> 3 796, read off a run rather than derived.** `npx vitest run --project
   * node` collected `Test Files (263)` and `Tests 3793 passed | 2 skipped (3796)` — and 263 is
   * the check on the derivation above, because a config saying 263 while the runner collects
   * 264 is the same defect one number later. The single red in that run was this very drift
   * assertion, which is the entry being written; nothing else failed.
   *
   * **No duration is moved by this pass and none may be quoted from it.** The run's own
   * banner printed **HOST WAS OVERSUBSCRIBED** — load/core 0.70 before, 5.57 after against a
   * ceiling of 4.00, foreign work arriving mid-run — and says in terms that every duration in
   * it is void. A count is not affected by contention; a wall clock is nothing else. The span
   * table was not retaken, so `wallClockMs`, `unitWallClockMs`, `load` and the shadow counts
   * all stand where they were.
   *
   * **`unitFiles` 176 -> 182 and `unitTests` 2 966 -> 3 068, both read off a run.** The first
   * is not a choice: `slow-specs.node.test.ts` asserts `unitFiles === files - excludedInNode`,
   * so it moves by the same six or the guard reddens — which it did, at `expected 176 to be
   * 182`, and that is the check on the six rather than a second statement of them. The second
   * was measured rather than left: `O2_UNIT_ONLY=1 npx vitest run --project node` collected
   * `Test Files (182)` and `Tests (3068)` on a host its own banner called quiet. It is
   * recorded here because inventing a total nobody counted is the defect this table exists to
   * prevent, and so is leaving one stale beside a number that moved.
   */
  /**
   * **`tests` 3796 -> 3802 on 2026-09-13 (Phase 33, plan 01), and `files` did NOT move.** Six
   * cases arrived in `packages/cloudflare/src/hosted-identity.test.ts`, an EXISTING file, not a
   * new one — `hosted-tier-deploy.node.test.ts:198-215` pins the set of tracked `.ts` files
   * that so much as name the one platform call that sites a stub to exactly two, so a new spec
   * file asserting on `euJurisdictionOf`/`samLocationHint` would have been a third and reddened
   * that guard. The
   * cases therefore went into the block that already held the one-call-site cases, and `files`
   * stays at 263 while `tests` alone moves. Counted rather than added: `npx vitest run
   * --project node` collected `Test Files (263)` and `Tests 3794 passed | 4 skipped | 4 failed
   * (3802)`. **The 4 failures are unrelated to this plan** — none is in `packages/cloudflare`
   * or names `hosted-object`/`hosted-identity`; they are
   * `packages/node/src/closed-fabric-agents.node.test.ts`,
   * `packages/node/src/enrolment-residual.node.test.ts`,
   * `packages/node/src/requirements-ledger.node.test.ts` (a dated stale-promise finding that
   * moves with the calendar, not with this edit) and
   * `packages/node/src/result-signature.node.test.ts` (a real subprocess enrollment timing out
   * — the run's own banner did not flag contention for this particular file, but the failure
   * text is a network RPC timeout, not an assertion on placement). `3802 - 3796 = 6` agrees
   * with the six cases named above, which is the arithmetic check on the count rather than a
   * substitute for having run it.
   */
  /**
   * **`tests` 3802 -> 3812 on 2026-09-13 (Phase 33, plan 02), and `files` did NOT move.** Ten
   * cases arrived in `packages/node/src/hosted-tier-deploy.node.test.ts`, an EXISTING file —
   * two more `it.each` iterations of the "builds at all" envelope case (now covering all three
   * region configurations, not only `us`), one `.get(` call-count case, four `HOST-06`
   * placement-pinning cases and three `it.each` iterations of the new four-way-agreement case.
   * Counted rather than added: `npx vitest run --project node` collected `Test Files (263)` and
   * `Tests 3805 passed | 2 skipped | 5 failed (3812)`. **The 5 failures are unrelated to this
   * plan's SUBJECT, and three of them were this plan's own regression, already fixed in the
   * same commit**: `packages/node/src/reachability.node.test.ts` carried three assertions
   * hardcoded against `ENTRY_POINTS.length === 6` (`toBe(6)`, a roots-count `toBe(6)`, a wider
   * roots-count `toBe(9)`) — this plan raised `ENTRY_POINTS` to 8 members
   * (`worker-eu.ts`/`worker-sam.ts`) in `reachability.ts`, and those three counts moved to 8, 8
   * and 11 in this same file. Re-run alone: 37/37 green. The other two —
   * `packages/node/src/closed-fabric-agents.node.test.ts` (passes alone, 7/7, on a quiet host;
   * the full run's own banner reported the host OVERSUBSCRIBED at load/core 5.79) and
   * `packages/node/src/requirements-ledger.node.test.ts` (the same dated `AOT-03` stale-promise
   * finding every commit this session already surfaced as "outside this commit, not blocking")
   * — are neither in `packages/cloudflare` nor name anything this plan touches. `3812 - 3802 =
   * 10` agrees with the ten cases named above.
   */
  /**
   * **`files` 263 -> 264 and `tests` 3812 -> 3820 on 2026-09-13 (Phase 33, plan 03).** One new
   * file, `packages/cloudflare/src/jurisdiction-closed.node.test.ts` — criterion 1's negative
   * proof, taken at the compiler rather than at a local runtime that cannot see the property
   * (see that file's own header docblock). Eight cases arrived with it. Counted rather than
   * added: `npx vitest run --project node` collected `Test Files 3 failed | 261 passed (264)`
   * and `Tests 3815 passed | 2 skipped | 3 failed (3820)`. **The 3 failures are unrelated to
   * this plan and none is in `packages/cloudflare`**: `packages/node/src/coverage-agents.node.test.ts`
   * and `packages/node/src/speculation-agents.node.test.ts` both pass alone (2/2 and 1/1) on a
   * re-run whose own banner still called the host oversubscribed at the START but not by the
   * time each finished — attributed by isolated re-run rather than by plausibility, and
   * `packages/node/src/requirements-ledger.node.test.ts` is the same dated `AOT-03`
   * stale-promise finding every commit this phase has already surfaced as "outside this
   * commit, not blocking", reproduced identically in isolation. `3820 - 3812 = 8` agrees with
   * the eight cases named above.
   *
   * **The other file this plan adds, `packages/cloudflare/src/placement-runtime.e2e.test.ts`,
   * moves NEITHER of these two fields.** It runs in the `e2e` project, and `files`/`tests`
   * here track the `node` project only — every prior dated note in this pair of fields names
   * `npx vitest run --project node`, never `--project e2e`, as its counting command. Named here
   * rather than left to be inferred, because this plan's own task text requires both arriving
   * files to be named beside this count, even the one that moves nothing in it.
   */
  /**
   * **`files` 264 -> 265 and `tests` 3820 -> 3838 on 2026-09-13 (Phase 33, plan 04).** One
   * new file, `packages/node/src/location-claims.node.test.ts` — HOST-07's guard, the term
   * list and matcher `location-claims.ts` shares with it. Eighteen cases arrived with it.
   * Counted rather than added: `npx vitest run --project node` collected `Test Files 2
   * failed | 263 passed (265)` and `Tests 3 failed | 3833 passed | 2 skipped (3838)`. **The
   * 3 failures are unrelated to this plan and none is in this plan's two files**:
   * `packages/node/src/requirements-ledger.node.test.ts` is the same dated `AOT-03`
   * stale-promise finding every commit this phase has already surfaced as "outside this
   * commit, not blocking", and `packages/node/src/switch-observation.node.test.ts` carries
   * two cases that failed only inside the full run — re-run alone, on the same
   * still-oversubscribed host: 25/25 green, attributed by isolated re-run rather than by
   * plausibility. `3838 - 3820 = 18` agrees with the eighteen cases named above.
   *
   * One transient defect in THIS plan's own commit was caught by this same full run before
   * it was fixed, named here rather than only in the plan's summary: the new spec's own
   * docblock named an identifier by mistake that a DIFFERENT, pre-existing guard
   * (`hosted-tier-deploy.node.test.ts`'s two-file closed-set check) also scans the tracked
   * tree for, and the new file's prose became the count's third file. Reworded once, without
   * naming that identifier, and the pre-existing guard returned to its own two-file count —
   * unrelated to and untouched otherwise.
   */
  /**
   * **`files` 265 -> 266, `tests` 3838 -> 3850 on 2026-09-14 (Phase 33, plan 05, Task 3).**
   * One new node-lane file, `region-loss-drill-schedule.node.test.ts`, carrying 12 cases —
   * `3850 - 3838 = 12` agrees with the count and is not a substitute for it. Measured off a
   * real `npx vitest run --project node`: `Test Files 1 failed | 265 passed (266)`, `Tests
   * 1 failed | 3847 passed | 2 skipped (3850)`. **The one failure is unrelated to this
   * plan**: `closed-fabric-agents.node.test.ts`'s own `until` timed out on a host its own
   * banner called OVERSUBSCRIBED (load/core 26.25 against the 4.00 ceiling) — re-run alone,
   * on the same still-oversubscribed host (load/core 21.61-24.53): 7/7 passed. Attributed by
   * isolated re-run, not by plausibility, per `CLAUDE.md` § Measurement.
   */
  /**
   * **`files` 266 -> 267, `tests` 3850 -> 3857 on 2026-09-14.** One new node-lane file,
   * `three-regions-readiness.node.test.ts`, carrying 7 cases — `3857 - 3850 = 7` agrees with
   * the count and is not a substitute for it. It guards `scripts/three-regions-readiness.sh`,
   * the pre-deploy read for `HOST-06`'s three placements.
   *
   * **One of its own cases was watched red before it was right, and the red is worth the
   * line.** The case asserting the script cannot create anything first scanned the whole file
   * and failed on the script's own header, which says in prose that `wrangler deploy` and
   * `wrangler dev` appear nowhere in it. `wrangler.jsonc`'s header records the identical
   * collision twice before — a guard that cannot tell a claim from a call. The scan now covers
   * executable lines only, and a real creating call planted on one was watched red naming the
   * line, then restored `cmp`-clean.
   *
   * The `e2e`-lane file added the same day (`two-tabs-hosted-relay.e2e.test.ts`) is NOT in
   * these counts and must not be added to them: `slow-specs.node.test.ts` derives them from a
   * `--project node` run, measured rather than assumed — it stayed green across that file's
   * arrival.
   */
  /**
   * **`files` 267 -> 268, `tests` 3857 -> 3861 on 2026-09-14.** One new node-lane file,
   * `ledger-plan-staleness.node.test.ts`, carrying 4 cases — `3861 - 3857 = 4` agrees with the
   * count and is not a substitute for it. It catches an open ledger row that names a DELIVERED
   * plan as the work it still awaits, which is how `AUTH-06` reported itself blocked for eight
   * days by a plan that had landed.
   */
  /**
   * **`tests` 3861 -> 3863 on 2026-09-15**, `files` unchanged at 268. Two cases added to the
   * existing `packages/net/src/sovereign-execution.test.ts` — no new file — closing issue #15:
   * a public exec over a CID the node holds in its durable sovereign set, and the paired
   * positive that keeps the refusal from being satisfied by a node that refuses everything.
   * Both were watched red under their own plants and restored `cmp`-clean.
   */
  /**
   * **`tests` 3863 -> 3865 on 2026-09-15**, `files` still 268. Two more cases in the same
   * `packages/net/src/sovereign-execution.test.ts`, arriving with the second half of #15: the
   * gate written earlier that day was sited BETWEEN the admission offer and the `finally` that
   * releases it, so every refusal consumed a slot and never gave it back — a denial of service
   * introduced by the fix for a disclosure. One case reads the slot table across a refusal and
   * the dispatch after it; the other sends the same attack on a `commit` frame, which shares
   * the branch, so it goes red if anyone ever splits the two. Each has its own watched-red
   * plant; the slot case has two, because its two assertions answer to different faults.
   */
  /**
   * **`files` 268 -> 269 on 2026-09-15, `tests` unchanged at 3865.** One new node-lane file,
   * `until-helper-drift.node.test.ts`, and it carries **no new case**: the `until`-copies
   * structural guard MOVED out of `closed-fabric-agents.node.test.ts`, so the total is the
   * same test in a different file. A `+1` on `files` with `tests` flat is the signature of a
   * move and is the reading to expect here.
   *
   * **Why it moved, since a count note is where the next reader looks.** That file's
   * `beforeAll` is file-level and stands the whole fabric up — every agent and seed as real
   * processes — before any test in it runs, including four that need none of it. The guard is
   * pure filesystem: 178 sibling reads, **0.10-0.14 s** standing alone, and over the 5 000 ms
   * budget inside that file because each of its 178 sequential `await`s yielded into an event
   * loop saturated by the children's output. Its siblings in the same describe stayed green —
   * they touch no I/O, which is the discriminator.
   *
   * **This retires an attribution made twice in the notes above.** `files 265 -> 266` and
   * `files 263 -> 264` both recorded this same failure and both attributed it to an
   * oversubscribed host on the strength of an isolated re-run reading 7/7. On 2026-09-15 it
   * failed ALONE on a host its own banner called quiet (load/core 2.36 before, 3.62 after),
   * reproducibly, and still failed with every sibling skipped by `-t`. Whether the margin
   * eroded or those isolated re-runs were lucky is **not established** and is not guessed at
   * here. The earlier readings are left standing as what was seen at the time.
   *
   * Counted, not derived: `npx vitest run --project node` collected `Test Files 4 failed |
   * 265 passed (269)` and `Tests 4 failed | 3857 passed | 4 skipped (3865)`. **The four
   * failures are pre-existing and none names anything this commit touches** —
   * `deploy-preserves-enrolment`, `fs-blockstore`, `issuance-rate` and `result-signature`;
   * the first two were re-run alone on a quiet host and still fail, and are being carried
   * separately rather than folded in here.
   *
   * **269 -> 270 and `tests` 3 865 -> 3 907 on 2026-09-16 (Phase 45, VER-12), COUNTED and not
   * derived.** One file arrived: `packages/node/src/attestation-claims.node.test.ts`, the guard
   * holding criterion 3 — no non-test source may compare an attestation strength against a
   * string literal. It reads tracked source off disk with no subprocess, so it clears
   * `SLOW_CUTOFF_MS` and joins the unit set; the pair below moved by the same one file, and the
   * identity `unitFiles === files - excludedInNode` gives `270 - 83 = 187`, which is what was
   * measured rather than what was assumed.
   *
   * **The 42-test rise is four plans' worth of cases, not one file's.** The arriving file
   * carries 25; the remaining 17 are the issuer rule's own cases in `quorum.test.ts` (24 -> 32),
   * the census arms added across the node project, and the two `mutation-guard` cases that the
   * ledger's new `M81`/`M82` entries generate one each.
   *
   * Counted: `npx vitest run --project node` collected `Test Files 270 passed (270)` and
   * `Tests 3905 passed | 2 skipped (3907)`, `EXIT=$?` read on the line immediately after the
   * command with no pipe. `O2_UNIT_ONLY=1 npx vitest run --project node` collected
   * `Test Files 187 passed (187)` and `Tests 3138 passed (3138)`, likewise exit 0 — **measured,
   * not derived from `files - excludedInNode`**, because a number satisfying its own check is
   * not a reading.
   *
   * **Both runs were taken on an oversubscribed host and both banners say so** — load/core 1.65
   * before / 13.03 after on the full lane, 9.69 / 7.13 on the unit lane, against a ceiling of
   * 4.00. `/usr/bin/time -p` on the unit lane read `real 39.53 user 124.20 sys 15.56`, ratio
   * **3.53**. That voids every DURATION in those runs and **not** the counts: a file count and a
   * test count are collected, not timed, and both lanes finished green with nothing skipped for
   * load. No wall clock from either run is recorded here, and `unitWallClockMs` below is
   * deliberately left at its earlier quiet-host reading rather than overwritten with a number
   * this session cannot support.
   */
  /**
   * **270 -> 271 on 2026-09-23 (Phase 46, CAP-01, plan 03).** One new file arrives:
   * `packages/core/src/executor/network-reach-guard.test.ts`, the `guardNetworkReach` proof.
   * A bare `*.test.ts` with no `.node.`/`.browser.`/`.e2e.` suffix, so — per the `node`
   * project's bare `*.test.ts` include glob, with no matching `exclude` entry —
   * it runs in BOTH the `node` project and the `browser` project, exactly the
   * `kill-switch.test.ts` precedent this table's `231 -> 232` entry already records: it
   * counts once here.
   *
   * Derivation route: `npx vitest list --project node --filesOnly | wc -l` — collection
   * only, no test execution — measured `271` before this file was staged into a commit.
   * Deliberately not a full `--project node` run: the guard's own installation of the state
   * update, once run, is not what this reading needs, and the surrounding wave-shared-tree
   * caution this plan's own header names no longer applies once 46-02 is committed and this
   * plan runs alone — but the collection-only route is kept anyway, on this table's own
   * standing rule that a number satisfying its own check (a full run happening to print the
   * expected total) is not a reading; collection-only is the narrower instrument and is
   * preferred for that reason, not for the wave.
   *
   * `tests`/`unitTests` are LEFT UNCHANGED at their current values, on the same precedent
   * the `236 -> 242` and `242 -> 248` entries elsewhere in this table already establish:
   * "at their run's figures on the rule that inventing a test total nobody counted is the
   * defect this table exists to prevent." The six cases this file actually carries are not
   * folded into `tests`/`unitTests` here — that full-lane count is deferred to
   * `46-06-PLAN.md`'s sweep, the first point in this phase where a full `node`-project run
   * against the complete, merged tree is safe to take.
   */
  /**
   * **`tests` 3907 -> 3924 on 2026-09-23 (Phase 46, CAP-01 — completing the derivation).**
   * This is that deferred sweep: the first point in the phase where every one of plans
   * 01-05's edits are landed together on a clean tree and a full `--project node` run is
   * safe to take (no concurrent agent mid-edit, per this repository's own standing
   * concurrency rule). `files` does not move here — 46-03 already measured 271 by
   * collection, and this run's own `Test Files` line agrees with it directly rather than by
   * the `unitFiles === files - excludedInNode` identity.
   *
   * Measured, not derived: `npx vitest run --project node` collected
   * `Test Files  270 passed | 1 skipped (271)` and `Tests  3913 passed | 11 skipped (3924)`,
   * `EXIT=$?` read on the line immediately after the command, no pipe — `EXIT=0`. The one
   * skipped file is `packages/aot/src/elf-fixtures.node.test.ts` (9 skipped tests), gated by
   * that file's own `CAN_BUILD` — "native arm64 plus a Docker that answers," read from its own
   * docblock rather than assumed. This host is arm64 but its Docker daemon did not answer
   * (`docker version` failed to reach the OrbStack socket), so the arch half passed and the
   * Docker half did not; the file's `it.skipIf(!CAN_BUILD)` skips all nine on that one check.
   * The other two skipped tests are `late-combine.node.test.ts` and
   * `transport-bounds.node.test.ts`, both pre-existing single skips unrelated to this phase.
   * Nothing failed: `deploy-preserves-enrolment.node.test.ts` and `fs-blockstore.node.test.ts`,
   * both named elsewhere in this file as sometimes-failing on some hosts, passed on this run.
   *
   * **`3924 - 3907 = 17`, and only 16 of it is this phase's own — checked, not assumed.** The
   * `270 -> 271` layer above moved `files` but deliberately left `tests` unmoved, so
   * `network-reach-guard.test.ts`'s 6 cases were NOT yet in the `3907` figure and arrive here
   * for the first time. Measured directly against the pre-phase snapshot (`707ec0e`, the
   * commit immediately before `46-01`'s first task) and the current tree, by planting each
   * base file back, running it alone, and restoring (`cmp` exit 0 after each): `naming.test.ts`
   * 29 -> 32 (+3), `protocol.test.ts` 22 -> 24 (+2), `fabric-node.node.test.ts` 15 -> 18 (+3),
   * `network-reach-guard.test.ts` 0 -> 6 (new file), and `mutation-ledger.ts`'s NR1/NR2 moving
   * `mutation-guard.node.test.ts`'s dynamically-generated total 187 -> 189 (+2) —
   * `3 + 2 + 3 + 6 + 2 = 16`. **The remaining +1 is NOT this phase's:** `3907` was set on
   * 2026-09-16 (Phase 45, VER-12) and this is the first full-lane run since, so it is also the
   * first point anything re-measured the tree against commits that landed on this branch
   * between that baseline and `707ec0e` — release/deploy fixes, none of them part of this
   * phase. `git log --oneline 026a7e9..707ec0e -- packages/node/src/browser-client-publish.
   * node.test.ts` names exactly one: `7a27074` ("the release now carries the issuance budget,
   * so a released node issues certificates"), which added one case to that file (14 -> 15,
   * measured the same way, `cmp`-restored).
   * That case was real and correct; it was simply never folded into this table because nobody
   * ran the full lane between 2026-09-16 and today. Recorded here rather than folded silently
   * into "this phase's own," on this table's own standing rule that a number satisfying its
   * own check is not a reading.
   *
   * **Host conditions, and why no duration is recorded**: banner read `HOST WAS
   * OVERSUBSCRIBED — load/core 0.97 before, 11.23 after (8 cores, ceiling 4.00)`. Nothing
   * failed, so pass/fail and the counts stand; every duration in this run is void per the
   * banner's own rule, and none is quoted here.
   *
   * **`tests` 3924 -> 3925 on 2026-09-23 (Phase 46 verification gap, CAP-01 criterion 1).**
   * `files` does not move — the arrival is one new `it` inside the existing
   * `packages/core/src/naming.test.ts`, not a new file. The prior case at that file's
   * `CAP-01` describe block ("leaves a record that declares nothing hashing exactly as it
   * did before the field existed") compared two records BOTH signed under today's
   * `signName`, so a regression collapsing `payloadOf`'s spread-omit to `?? false` would move
   * both sides together and that case would stay green — confirmed by planting exactly that
   * change and watching it pass. The new case instead asserts the signature against a
   * hardcoded literal captured by running `signName` from `naming.ts` as it stood at commit
   * `707ec0e` (the last commit before this phase touched the file) against a fixed fixture.
   * Route: `git show 707ec0e:packages/core/src/naming.ts` written to a temporary file inside
   * `packages/core/src/`, imported under Node's `--experimental-strip-types`, run once, the
   * signature printed and pasted into the test, then the temporary file deleted — confirmed
   * absent by `git status --porcelain` before anything was staged. `canonical/encode.ts` and
   * `capability.ts`, everything `payloadOf` depends on besides the field list itself, are
   * unchanged between `707ec0e` and `HEAD` (`git log 707ec0e..HEAD` over both is empty), so
   * the comparison isolates exactly the property CAP-01 claims.
   *
   * **Plant watched RED before this note was written.** Same `?? false` plant as above,
   * restored by surgical inverse (`cmp` against a pre-plant snapshot, exit 0). Observed
   * failure: `expected '61f5f41af6c2685532cb4466d6bd92d3fa227…' to be
   * 'f8b1d88ff2295bd82d89fda0771600e248202…'` — the new case moved, and none of the other 32
   * cases in the file did.
   *
   * Measured, not derived: `npx vitest run --project node` collected `Test Files  270 passed
   * | 1 skipped (271)` and `Tests  3914 passed | 11 skipped (3925)`, `EXIT=$?` read
   * immediately after, no pipe — `EXIT=0`. Same one skipped file as the layer above
   * (`elf-fixtures.node.test.ts`, Docker unavailable on this host); same two other
   * pre-existing skips. Host banner: `HOST WAS OVERSUBSCRIBED — load/core 1.26 before, 16.56
   * after (8 cores, ceiling 4.00)`. Nothing failed; no duration quoted.
   *
   * **`tests` 3925 -> 3929 on 2026-09-23, two arrivals, no new file, `files` unchanged.**
   * `state-frontmatter.node.test.ts` gained three cases proving `.planning/STATE.md`'s
   * `milestone`/`milestone_name` name the same milestone ROADMAP.md's last `## Milestone`
   * heading is on — a mismatch between the two had stood for five days on 2026-09-17 with
   * this file's prior 8/8 never reading the roadmap at all. `mutation-ledger.ts` gained one
   * entry, `KDF1`, for today's earlier `DEFAULT_KDF_PARAMS` -> median-of-five fix
   * (`9e05ff2`), which added `mutation-guard.node.test.ts` one more per-entry case. `3 + 1 =
   * 4`, and the read below confirms it rather than assuming it.
   *
   * Measured, not derived: `npx vitest run --project node` collected `Test Files  269
   * passed | 1 failed | 1 skipped (271)` and `Tests  3917 passed | 1 failed | 11 skipped
   * (3929)`, `EXIT=$?` read immediately after, no pipe — `EXIT=1`. The one failure is
   * `requirements-ledger.node.test.ts`'s stale-promise case, unrelated to this arrival:
   * `git diff 8d6ad94 HEAD --stat` touches only `mutation-ledger.ts` and
   * `state-frontmatter.node.test.ts`, and the failing case's own findings name `BENCH-06`
   * and `NET-12` outstanding 15 days against a 14-day bound in a register this arrival never
   * touched — a date crossing a fixed bound, not a regression, and it fails identically with
   * no commit scope on `8d6ad94` itself for the same reason (confirmed by reading the
   * register's `reread` dates, not by re-running the base commit). Same one skipped file as
   * the layer above; same 11 pre-existing skips. Host banner: `HOST WAS OVERSUBSCRIBED AND 1
   * TEST(S) FAILED — load/core 0.96 before, 6.98 after (8 cores, ceiling 4.00)`. Per that
   * banner's own rule the wall clock (235.95 s) is void and not quoted as a reading; the
   * counts are not — they survive an oversubscribed host, durations do not.
   *
   * **`files` 271 -> 272, `tests` 3929 -> 3937 on 2026-09-24, one new file, eight cases.**
   * `readme-status.node.test.ts` arrived to guard `README.md`'s `## Status` section
   * against `.planning/STATE.md`'s milestone and `.planning/REQUIREMENTS.md`'s checkbox
   * counts, the fix for the section describing v1.1 at 5/14 phases and a 40/42 ledger
   * seven weeks after v1.1 shipped 15/15 and the ledger moved to 123/13. `1 + 1 = 272`,
   * `8 + 8 = 3937`, read below rather than assumed.
   *
   * Measured, not derived: `npx vitest run --project node` collected `Test Files  271
   * passed | 1 skipped (272)` and `Tests  3926 passed | 11 skipped (3937)`, `EXIT=$?`
   * read immediately after, no pipe — `EXIT=0`. Same one skipped file as the layer
   * above (`elf-fixtures.node.test.ts`, Docker unavailable on this host); same ten other
   * pre-existing skips. Host banner: `HOST WAS OVERSUBSCRIBED — load/core 16.90 before,
   * 21.64 after (8 cores, ceiling 4.00)`. Nothing failed; no duration quoted.
   */
  /**
   * **`tests` 3 937 -> 3 950 and `unitTests` 3 165 -> 3 178 on 2026-09-27, `files`/`unitFiles`
   * unchanged at 272/189 — and the +13 is attributed rather than accepted, because two commits
   * moved it and neither re-measured.**
   *
   * `a0b6570` (the README not-demonstrated audit) added **11**: three literal `it(` blocks plus
   * **eight generated** — `readme-status.node.test.ts:272,276` uses `it.each(NOT_DEMONSTRATED_IDS)`
   * twice, and that section of `README.md` currently names four requirement ids (`AOT-03`,
   * `BENCH-06`, `RUN-01`, `RUN-07`). `3a52684` (the lease heartbeat fix) added the other **2**.
   * Neither touched this file, so the recorded totals were stale for three days.
   *
   * **A coupling that is new in this file's history and that the next reader must know about:
   * these two counts now move when somebody edits PROSE.** Adding or removing a requirement id
   * from `README.md`'s not-demonstrated list changes the generated case count by two, with no
   * spec file touched. `it.each` was the right call for its diagnostics — a failure names the
   * offending id — so the coupling is recorded rather than engineered away, but a count drift
   * with no spec change is now an expected outcome rather than a symptom.
   *
   * **3950 -> 3953 and 3178 -> 3179 on 2026-09-27, three absence checks and no new file.**
   * File counts are unchanged at 272/189 because all three landed in specs that already
   * existed, and each closes a hole the same shape: a guard that checked the NEW wording was
   * present and never that the OLD wording was gone.
   *
   * - `licensing-consistency.node.test.ts` gains one — *"states no retired contribution policy
   *   outside a sentence that names the ruling"*. It found six live statements of the policy the
   *   owner overruled on 2026-09-27, one of them in `README.md`'s own opening blurb, 390 lines
   *   above the `## Contributions` section that contradicted it.
   * - `disclosure-gate.node.test.ts` gains two — the `## Deployment` section had claimed *"no
   *   deploy workflow file may exist in this repository at all"* for a month while
   *   `.github/workflows/deploy.yml` sat on `develop` and on `main`. Every assertion in that
   *   suite passed throughout, because they read the workflow and nothing read the sentence.
   *
   * **`unitTests` moves by one, not by three, and the reason is lane membership.**
   * `disclosure-gate.node.test.ts` costs more than `SLOW_CUTOFF_MS`, so `O2_UNIT_ONLY=1`
   * excludes it — measured on these two runs rather than reasoned about: the file appears once
   * in the full lane's output and not at all in the unit lane's, while
   * `licensing-consistency.node.test.ts` appears in both. So 3178 + 1 = 3179, exactly.
   *
   * Worth keeping because the first explanation written here was wrong. It blamed the
   * `it.each` coupling above, which is a real coupling in this file and had nothing to do with
   * this delta; the numbers fit and the mechanism was invented. A derived figure that agrees
   * with a theory is not the theory's proof, and the only thing that settled it was grepping
   * the two logs for the filename.
   *
   * **3953 -> 3955 and 3179 -> 3181, the same day and the same shape.** Auditing the one
   * README section left unaudited found a third stale front-page claim, and chasing its dangling
   * `[Disclosure](#disclosure)` link found a fourth: there has been no `## Disclosure` heading
   * since that section was renamed `## Deployment`. `readme-status.node.test.ts` gains two —
   * every in-page link resolves to a heading, plus the anti-vacuity case that guards it. Both
   * lanes move by two because that file runs in both. The anti-vacuity case justifies itself
   * immediately: blinding the anchor regex leaves the resolution rule GREEN and fires only that
   * one.
   *
   * Measured, not derived: `npx vitest run --project node` collected `Test Files 272 passed
   * (272)` and `Tests 3953 passed | 2 skipped (3955)`, exit 0; `O2_UNIT_ONLY=1 npx vitest run
   * --project node` collected `189 passed (189)` and `3181 passed (3181)`, exit 0. **Both runs
   * were on an oversubscribed host and both banners said so** — load/core 15.37 against a
   * ceiling of 4.00 — so the counts stand, nothing failed, and no duration from either run is
   * recorded. *
* **3955 -> 3976 and 272 -> 273 on 2026-09-29, and NONE of it was this pass's work.** Three
   * commits from other sessions landed in this shared tree while the counts sat still:
   * `a043bce` (the region-loss drill) added `packages/cloudflare/src/process-group.node.test.ts`,
   * which is the one arriving FILE, and `2b1928b` (a job reports its guests' run time) plus
   * `2ae3650` (a disagreeing shard's fuel is counted) added cases to files that already existed.
   * Nobody updated these fields, so they were stale by one file and twenty-one tests, and the
   * last commit to touch this one was two days earlier and mine. **Recorded here rather than
   * left for whoever notices**, because a count nobody owns is a count nobody re-measures.
   *
   * Measured, not derived: `/usr/bin/time -p npx vitest run --project node` collected
   * `Test Files 273 passed (273)` and `Tests 3973 passed | 3 skipped (3976)`, exit 0 read from
   * a status file rather than from a wrapper's own code; `O2_UNIT_ONLY=1` collected
   * `190 passed (190)` and `3202 passed (3202)`, exit 0.
   *
   * ## Why there is still no quiet wall clock here, and why there may never be one
   *
   * This pass was taken on a deliberately cleared machine — a peer session had finished a build
   * and was holding a three-to-six-hour job for it, 1-minute load 3.07 on 8 cores before the
   * start, no foreign compiler, no coverage run. **The banner still printed `HOST WAS
   * OVERSUBSCRIBED`, load/core 0.33 before and 4.60 after**, and `uptime` sampled during the
   * node lane read a 1-minute load of **36.77**. That load is this lane's own worker pool.
   *
   * So the banner samples load AROUND the run and cannot tell a parallel test run from foreign
   * contention — it invalidates its own durations whenever the thing it measures is parallel.
   * `wallClockMs` and `unitWallClockMs` are therefore NOT moved again, and the reason has
   * changed: it is not that this host was busy, it is that this measurement cannot be taken
   * with this instrument. A wall clock for this lane needs a different instrument or a
   * different claim.
   *
   * **What IS valid from this pass is the ratio, because it measures the process rather than
   * the host's mood** — `(user+sys)/real`, the comparability key `CLAUDE.md` asks for:
   *
   * ```
   * node   real 200.43  user 951.75  sys 197.48   ratio 5.73
   * unit   real  22.06  user 111.51  sys  12.41   ratio 5.62
   * ```
   *
   * Read comparatively rather than absolutely: `CLAUDE.md` records the node lane alone at
   * ratio **5.37**, so at 5.73 this run took 6.8 % more CPU per wall second than that
   * reference — the signature of a process that was less starved, which is the quietness claim
   * the wall clock could not carry. No absolute duration from this pass is recorded anywhere.
   *
   * ## 2026-09-30: 3976 -> 3980 and 3202 -> 3206, four cases and no new file
   *
   * `packages/node/src/region-loss-drill-schedule.node.test.ts` gained four cases reading the
   * drill workflow's checkout step: that it parses at all, that it names `develop` rather than
   * inheriting whatever branch the firing came from, that the ref is a literal so a dispatch
   * exercises the same line a scheduled firing takes, and that the run prints the sha it got.
   * `files` and `unitFiles` do NOT move — the cases arrived in a file both lanes already held.
   *
   * Measured: `npx vitest run --project node` collected `Test Files 273 passed (273)` and
   * `Tests 3978 passed | 2 skipped (3980)`; `O2_UNIT_ONLY=1` collected `190 passed (190)` and
   * `3206 passed (3206)`. Both exit 0, read on the line immediately after the command with no
   * pipe between them.
   *
   * **No duration is recorded from this pass, and the reason is the one directly above**: the
   * banner printed `HOST WAS OVERSUBSCRIBED` at load/core 2.31 before and 20.17 after, which
   * is this lane's own worker pool rather than foreign contention — the inversion recorded in
   * `tools/measure/host-conditions-reporter.ts`. Pass and fail stand; every span in that run
   * is void.
   *
   * **One thing moved that was not mine, named rather than quietly absorbed**: the skipped
   * count went 3 -> 2, so a case that was skipped in the pass above now runs. Nothing in this
   * change touches a `skipIf`, so the condition is environmental — most of this tree's skips
   * are conditioned on a gitignored artifact being present. Not chased; recorded so the next
   * reader does not read it as a case somebody deleted.
   *
   * ## 2026-09-30, same day: 3980 -> 3981, one case, and `unitTests` does NOT follow
   *
   * `packages/node/src/vocabulary.node.test.ts` gained one case: a NUL inside a file whose
   * extension is spelled in upper case is a declared binary, not a file that escaped the scan.
   * `isDeclaredBinary` compared with `endsWith` against a lower-case list, so a camera's
   * `.PNG` reddened the tree over its filename. `unitTests` stays at 3206 because that file is
   * the first entry in `scripts/cheap-guards.sh`'s list, so the unit lane never runs it —
   * measured, not assumed: `O2_UNIT_ONLY=1` returned `3206 passed (3206)` before and after.
   *
   * Measured: `npx vitest run --project node` collected `Test Files 273 passed (273)` and
   * `Tests 3979 passed | 2 skipped (3981)`, exit 0 on the line after the command.
   *
   * ## 2026-10-05: 273 -> 277 and 3981 -> 4055, and only one file of that is this pass's
   *
   * `packages/node/src/audit-gate.node.test.ts` arrives with 11 cases: the audit lane stopped
   * being a bare `npm audit` and became `scripts/audit-gate.sh` over a dated allowlist, and this
   * spec reads that allowlist independently of the gate while executing the shipped gate program
   * against synthetic reports.
   *
   * **The other three files are not mine, and that is the finding worth recording.** The counts
   * above were measured on 2026-09-30 against a tree that did not yet hold
   * `packages/demo/src/publish-check.{ts,test.ts,node.test.ts}`, which arrived with another
   * session's commits inside `28fd2ce2`. Those commits did not move these numbers, so the gap
   * this pass closes is four files wide rather than one. Nothing here reproaches anybody: the
   * convention is that a spec's arrival updates this block, and a shared tree makes a missed
   * update invisible until the next person measures.
   *
   * Measured: `npx vitest run --project node` collected `Test Files 276 passed | 1 failed (277)`
   * and `Tests 4049 passed | 3 failed | 3 skipped (4055)`; `O2_UNIT_ONLY=1` collected
   * `194 passed (194)` and `3280 passed (3280)`, exit 0. Both read on the line immediately after
   * the command. `unitFiles` stays exactly `files` minus 83, as it was at 273/190.
   *
   * **The three failures are named rather than absorbed, and they are not a host artefact.**
   * All three are in `packages/node/src/aot-dispatch.node.test.ts`, all with
   * `memory-uncapped: the module declares its memory with no maximum`. That rule arrived with
   * `4fa297de`, and the pre-lifted AOT fixture this machine holds declares memory without a
   * maximum — so the red is a census of what relied on the absent cap, not a defect in this
   * pass. Re-running the file alone kept all three red and took 1211 ms where the full lane took
   * 3806 ms: a timeout would have spent the same budget, so the banner's `OVERSUBSCRIBED` verdict
   * is not what this is. **CI does not see it**: the describe is `skipIf(!MEASURABLE)` and the
   * fixture is gitignored, so the case skips where the fixture is absent.
   *
   * ## 2026-11-20 (Phase 47, plan 01, CAP-04): 277 -> 278, and `tests` does NOT follow here
   *
   * `packages/node/src/reach-fetch.node.test.ts` arrives with 7 cases: the hermetic HTTPS
   * harness for CAP-04's positive control and its self-test. Later Phase 47 plans append to
   * the same file, so it is one arrival for the whole phase, not one per plan.
   *
   * Measured by two routes that share no code, and the lists diffed rather than the counts
   * compared: `npx vitest list --project node --filesOnly` went 277 -> 278 and its sorted diff
   * is exactly that one path; `git ls-files` over `packages/*` spec files minus the three
   * suffixes this project excludes reads 278. Both read with the file staged and nothing else
   * changed.
   *
   * **`tests` is left at 4055 on purpose, and the reason is a gap this note does not close.**
   * The untouched tree already collected `Tests 5 failed | 4007 passed | 45 skipped (4057)`
   * under `npx vitest run --project node`, so the recorded figure was two behind before this
   * file arrived. A `tests` move is a full-lane reading, and folding a +7 onto a number that is
   * already wrong would make it wrong by a different amount. The five failures on that
   * untouched-tree run are all dated ledger guards — `acceptance-traceability`, `audit-gate`
   * (`today is 2026-11-21`), `readme-status`, `requirements-ledger`, `state-frontmatter` — and
   * none of them reads this file.
   *
   * ## 2026-11-20 (Phase 47, plan 03, APP-01): 278 -> 279, and `tests` again does NOT follow
   *
   * `packages/node/src/app-endpoint.node.test.ts` arrives with 6 cases: #60's node-side
   * acceptance criteria at real `FabricNode`s. Measured by collection, not derived:
   * `npx vitest list --project node --filesOnly` read 278 before the file existed (47-01's
   * reading above, the tree unchanged since) and **279** with it in the tree, and the one path
   * that appeared is this file. It starts real nodes and clears `SLOW_CUTOFF_MS` by a wide
   * margin, so it is a `MEASURED_NODE_SPANS` row (see the entry there), not a unit file.
   * `tests` stays at 4055 for the reason 47-01 gives above: a `tests` move is a full-lane
   * reading, and this plan took none.
   *
   * ## 2026-11-22 (47-GAPS A14): the population this counts is now two projects
   *
   * The 31 specs that start agent processes moved to the `agents` project (`AGENT_SPECS`).
   * They were measured inside this population and they are still in `MEASURED_NODE_SPANS`, so
   * this field keeps counting what it measured: the `packages/**` node-environment specs, in
   * `node` and `agents` together. `slow-specs.node.test.ts` models it the same way. No span
   * was retaken for the move: a file's own cost does not change with the lane it runs in.
   *
   * ## 2026-11-22 (Phase 47, plan 12, CAP-04): 279 -> 280, and `tests` again does NOT follow
   *
   * `packages/net/src/fetch-service.test.ts` arrives with 31 cases: every refusal arm of the one
   * fetch service before its port, the audience split, the response cap at its boundary.
   * Measured by collection: `npx vitest list --project node --filesOnly` read 251 before the
   * file existed and 252 with it, and the sorted diff is exactly this one path (the `agents`
   * project's 31 are unchanged, so the two-project figure moves by the same one). `tests`
   * stays at 4055 for the reason 47-01 gives above.
   *
   * ## 2026-11-22 (Phase 47, plan 14, APP-02): 280 -> 282, and `tests` again does NOT follow
   *
   * Two files: `packages/net/src/host-runtime-protocol.test.ts` (the host-runtime codec and the
   * host's stateful refusals, no node) and `packages/node/src/host-runtime.node.test.ts` (#61's
   * criteria at real `FabricNode`s). Measured by collection with both files in the tree:
   * `npx vitest list --project node --filesOnly` reads **254**, and both new paths are in it. The
   * base figure is derived, not listed: 254 less these two is 252, which is 47-12's reading above
   * (the `agents` project's 31 are unchanged). `tests` stays at 4055 for the reason 47-01 gives
   * above.
   *
   * ## 2026-11-23 (Phase 47, plan 23, the gate): 282 -> 286, four arrivals nobody recorded
   *
   * Re-derived by two routes that share no code, and the lists diffed: `npx vitest list
   * --project node --filesOnly` (255) plus `--project agents` (31), sorted, against `git ls-files
   * 'packages/*'` spec files minus the `.browser`, `.e2e` and `.perf` suffixes (286). `diff` of the
   * two lists is empty. The four files that arrived after 47-14 without moving this field:
   * `reach-feature-callers.node.test.ts` (47-18, `a32c21f0`), `agent-lane-census.node.test.ts`
   * (47-GAPS A14, `4a4e1abd`), `child-teardown.node.test.ts` (A22, `f509c732`) and
   * `worker-thread-fetch.node.test.ts` (A17, `4bfa4324`). Confirmed by the full node lane of the
   * same day, `Test Files 251 passed | 4 skipped (255)`, EXIT=0, read directly.
   *
   * **`tests` 4055 -> 4492 on 2026-11-23 (47-GAPS A12), read off two full-lane runs of this
   * plan, both on the tree that carries every Phase 47 edit.** `npx vitest run --project node`:
   * `Test Files 251 passed | 4 skipped (255)`, `Tests 4297 passed | 38 skipped (4335)`, EXIT=0,
   * `real` 68.13 s at `(user+sys)/real` 12.72, 1-minute load 17.68 at start and 44.39 at end
   * (32 cores). `npx vitest run --project agents`: `Test Files 30 passed | 1 skipped (31)`,
   * `Tests 153 passed | 4 skipped (157)`, EXIT=0, `real` 587.31 s at `(user+sys)/real` 2.11, load
   * 18.74 at start and 20.91 at end. This field counts the two projects together (the A14 note
   * above), so `4335 + 157 = 4492`. The 4055 it replaces was already two behind on 2026-11-20
   * (47-01's note) and was never moved during the phase, on purpose, so the gap is the whole
   * phase's cases plus those two, not one plan's.
   *
   * **`tests` 4492 -> 4529 on 2026-11-23, after the 47-REVIEW fixes and the closure pass**, read
   * off that pass's lanes at `e19e9f77`, each run alone: node `Tests 4332 passed | 38 skipped`
   * (4370), EXIT=0, `real` 68.55 s; agents `Tests 156 passed | 3 skipped` (159), EXIT=0, `real`
   * 501.24 s. `4370 + 159 = 4529`. `files` did not move.
   *
   * ## 2026-11-23 (Phase 47, 47-GAPS B25): 286 -> 292, two arrivals of B25 and four before it
   *
   * Re-derived by the same two routes, and the lists diffed: `npx vitest list --project node
   * --filesOnly` plus `--project agents`, sorted and de-duplicated, against `git ls-files
   * 'packages/*'` spec files minus the `.browser`, `.e2e` and `.perf` suffixes, with B25's two
   * files staged. Both read **292**, and `diff` is empty. B25 adds
   * `packages/libp2p/src/relay-reask.test.ts` and `packages/node/src/relay-reask.node.test.ts`.
   * The four that arrived after the 286 reading without moving this field, read off `git log
   * --diff-filter=A e19e9f77..HEAD`: `fabric-dht-gate.test.ts` and `fabric-dht-gate.node.test.ts`
   * (B24, `68f18fe1`), `seed-enrolment.node.test.ts` (B24, `0a766fc6`) and
   * `public-suffix.test.ts` (B2, `e808dab9`). Their drift of 4 sat inside the tolerance of 5;
   * B25's two took it to 6 and `slow-specs.node.test.ts` refused the commit. `tests` stays at
   * 4529 for the reason 47-01 gives above.
   *
   * **`tests` 4529 -> 4671 on 2026-11-25 (47 re-verification R4)**, read off two full-lane runs
   * at `51e21d91` (this note is the only change after it), each run alone: `npx vitest run --project
   * agents`: `Test Files 1 failed | 30 passed (31)`, `Tests 3 failed | 157 passed (160)`, EXIT=1,
   * `real` 1168.12 s at `(user+sys)/real` 0.80, 1-minute load 8.73 -> 10.82 (32 cores); the
   * one red file is `aot-dispatch` (`elfconv exited 137`, `Killed ... elflift`, a linux/arm64
   * image on a linux/amd64 platform), whose three cases are collected and counted. `npx vitest
   * run --project node`: `Test Files 257 passed | 4 skipped (261)`, `Tests 4473 passed | 38
   * skipped (4511)`, EXIT=0, `real` 79.02 s at 11.25, load 10.70 -> 17.46. `4511 + 160 = 4671`.
   * No spec reads this field; it is a full-lane reading kept as documentation. `files` did not
   * move.
   *
   * **`tests` 4671 -> 4754 on 2026-11-26 (Phase 47.2, plan 09, the phase gate)**, read off two
   * full-lane runs at `f05e7661`, each run alone: `npx vitest run --project node`: `Test Files
   * 257 passed | 4 skipped (261)`, `Tests 4556 passed | 38 skipped (4594)`, EXIT=0, `real` 82.21 s
   * at `(user+sys)/real` 11.07, 1-minute load 19.48 -> 42.67 (32 cores, other projects' jobs).
   * `npx vitest run --project agents`: `Test Files 2 failed | 29 passed (31)`, `Tests 1 failed |
   * 155 passed | 4 skipped (160)`, EXIT=1, `real` 1748.60 s at 0.61, load 15.34 -> 10.62. The two
   * red files are `aot-dispatch` (`Hook timed out in 900000ms`, the emulated lift 47.2-01
   * measured; its three cases are collected and counted) and `admission-agents` (one case,
   * 47.2-GAPS G13). `4594 + 160 = 4754`. `files` did not move (261 + 31 = 292).
   *
   * **`tests` 4754 -> 4767 on 2026-11-27 (Phase 47.2, plan 11, the final gate)**, read off two
   * full-lane runs at `73ff56dc`, each run alone: `npx vitest run --project node`: `Test Files
   * 257 passed | 4 skipped (261)`, `Tests 4569 passed | 38 skipped (4607)`, EXIT=0, `real` 94.03 s,
   * 1-minute load 19.15 -> 87.34 (32 cores, other projects' jobs). `npx vitest run --project
   * agents`: `Test Files 1 failed | 30 passed (31)`, `Tests 157 passed | 3 skipped (160)`, EXIT=1,
   * `real` 1725.88 s, load 20.53 -> 22.82; the red file is `aot-dispatch` (SC5's limit). The 13
   * new node-lane cases came in 47.2-10 and 47.2-11 (G13's unit cases). `4607 + 160 = 4767`.
   * `files` did not move.
   *
   * **`tests` 4767 -> 4772 on 2026-11-27 (Phase 47.2, plan 12, the final gate)**, read off two
   * full-lane runs at `9339ab96`, each run alone: `npx vitest run --project node`: `Test Files
   * 257 passed | 4 skipped (261)`, `Tests 4574 passed | 38 skipped (4612)`, EXIT=0, `real` 109.28 s,
   * load 25.88 -> 20.43. `npx vitest run --project agents`: `Test Files 1 failed | 30 passed (31)`,
   * `Tests 157 passed | 3 skipped (160)`, EXIT=1, `real` 1707.09 s, load 16.78 -> 17.58; the red
   * file is `aot-dispatch` (SC5's limit). The 5 new node-lane cases are 47.2-12's G13 (1') work:
   * +3 cases (two `[G13e]` retired, four `[G13f]` unit cases and one node case added) and +2
   * per-entry cases in `mutation-guard.node.test.ts` (ledger TDG13e retired, TDG13f/g/h added).
   * `4612 + 160 = 4772`. `files` did not move.
   */
  files: 292,
  tests: 4772,
  /**
   * Sum of the per-file costs the table below records, over **every** file of **both**
   * projects: 1 098 805 ms for the `node` project's 198 files by the accounted window, plus
   * 1 181 599 ms for the `aot` project's 11 as serial execution derives them.
   *
   * **The two halves are commensurable on purpose.** Both are whole-file costs with the
   * module's import inside them — the `aot` half because an end-to-end delta cannot exclude
   * anything, the `node` half because the accounted window adds `collectDuration` back. Had
   * the node half been taken from `collectedToEndMs` instead, the table would have mixed a
   * whole-file figure with an import-excluding one and the two projects' rows would not
   * have meant the same thing.
   *
   * **The definition changed on 2026-08-25 and the old one is no longer available.** It
   * used to mean "one run's spans, summed". There are two runs now and they cannot be added
   * as if there were one: the `aot` half alone exceeds the whole `node` half. So this is a
   * sum over two runs, stated as such, and it is not a wall clock in either direction —
   * `node` ran eight files at a time, `aot` ran one at a time for 1 182 s.
   *
   * The guard in `slow-specs.node.test.ts` checks `>=` against the rows the table actually
   * lists (2 269 462). The slack is **10 942 ms**, which is the 77 files below the listing
   * floor, to within the millisecond each row is rounded to. A sum that did not cover the
   * listed rows would mean the table and this field came from different events.
   */
  /**
   * **2 420 917 -> 2 427 656 on 2026-09-04, a THIRD contribution stated as such.** The ten
   * files that arrived after the run above sum to **6 739 ms** by the module-lifecycle
   * instrument, medians of three runs of one shared 16-file invocation — see
   * {@link NODE_MEASUREMENT.files} for the per-file figures and the conditions. Two of them
   * are now listed rows and eight are not, so the listed total moves by 5 168 and this field
   * by 6 739; the slack over the listed rows goes from **13 092 to 14 663**, and the extra
   * 1 571 is exactly the eight that stay below the listing floor.
   *
   * **The paragraph below states the listed total as 2 269 462 and the slack as 10 942, and
   * both were stale before this pass touched anything** — summing the rows as the guard does
   * reads **2 407 825** before this edit and **2 412 993** after. Rows were added between
   * 2026-08-25 and now without that sentence being re-derived. It is left standing and dated
   * rather than quietly corrected, because the figure it misstates is prose and the figure
   * the guard reads is this constant, and saying which is which is the point.
   *
   * The field's own definition already says it is a sum over runs rather than a wall clock in
   * either direction, so a third run does not change its kind — but it does mean 0.28 % of
   * this number was taken under different weather from the rest, and that is said here rather
   * than left to be discovered. It moves no consumer: the guard checks only that this figure
   * covers the rows the table lists.
   */
  /**
   * **2 427 656 -> 2 438 795 on 2026-09-07 (Phase 39, RUN-01), a FOURTH contribution stated
   * as such.** The nine node-lane files that arrived after the 2026-09-06 reading sum to
   * **11 139 ms** by the module-lifecycle instrument, medians of three runs of one shared
   * twelve-file invocation — see {@link NODE_MEASUREMENT.files} for the per-file figures,
   * the three-instrument cross-check and the conditions. Four of them are now listed rows
   * and five are not, so the listed total moves by 10 795 and this field by 11 139; the
   * slack over the listed rows goes from **14 663 to 15 007**, and the extra 344 is exactly
   * the five that stay below the 300 ms listing floor.
   *
   * The listed total the guard actually sums is **2 423 788** after this edit, against
   * 2 412 993 before — so the paragraph below, already dated stale by the entry above, is
   * stale by one more layer and is still left standing rather than quietly corrected, for
   * the reason that entry gives.
   */
  /**
   * **2 438 795 -> 2 451 097 on 2026-11-20 (Phase 47, plan 03, APP-01), a FIFTH contribution
   * stated as such.** One file, `app-endpoint.node.test.ts`, at **12 302 ms** by the
   * module-lifecycle instrument (`prepareDuration + collectDuration + setupDuration +
   * duration`), the median of three solo runs; see its `MEASURED_NODE_SPANS` row for the three
   * readings and the conditions. It is a listed row, so the listed total and this field move by
   * the same 12 302 and the slack over the listed rows does not change.
   */
  /**
   * **2 451 097 -> 2 455 005 on 2026-11-22 (Phase 47, plan 14, APP-02).** One file,
   * `host-runtime.node.test.ts`, at **3 908 ms** by the same module-lifecycle instrument, the
   * median of three solo runs; see its `MEASURED_NODE_SPANS` row. It is a listed row, so the
   * listed total and this field move by the same 3 908. The other arrival of that plan,
   * `packages/net/src/host-runtime-protocol.test.ts`, is a unit file (700, 768 and 730 ms by the
   * same instrument) and is not listed.
   */
  /**
   * **2 455 005 -> 2 578 621 on 2026-11-23 (Phase 47, plan 23, the gate), a SEVENTH contribution
   * stated as such.** Nine listed rows were retaken and eight files were added, each the median of
   * three solo runs by the module-lifecycle instrument; see each row's dated note. The retaken rows
   * move the listed total by +65 922 (`reach-fetch` +21 803, `app-endpoint` +17 498,
   * `agent-handshake` +4 639, `fabric-node` +2 355, `host-runtime` +1 897, `identity-store`
   * +9 742, `fs-blockstore` +3 952, `hosted-identity` +3 749, `one-crypto-implementation` +287)
   * and the added rows by +57 694, so the listed total and this field move by the same 123 616
   * and the slack over the listed rows does not change. **This is a blend of runs**, which the
   * procedure below forbids inside one project; it is the same blend 47-03 and 47-14 made, stated
   * here so nobody reads this field as one run. A whole-project retake was not done.
   */
  /**
   * **2 578 621 -> 2 588 013 on 2026-11-24 (47-GAPS B26, B29, B30).** One listed row retaken,
   * `enrol-through-a-closed-door.node.test.ts`, 63 601 -> 72 993 ms (+9 392), the median of
   * three solo runs by the module-lifecycle instrument; see its row. The listed total and this
   * field move by the same 9 392, so the slack over the listed rows does not change. Still a
   * blend of runs, as the note above says.
   */
  /**
   * **2 588 013 -> 2 597 636 on 2026-11-24 (47-GAPS B32, B34).** Two listed rows retaken by the
   * module-lifecycle instrument, medians of three solo runs: `execution-deadline.node.test.ts`
   * 3 359 -> 12 409 (+9 050) and `enrol-through-a-closed-door.node.test.ts` 72 993 -> 73 566
   * (+573); see their rows. The listed total and this field move by the same 9 623. Still a
   * blend of runs.
   */
  /**
   * **2 597 636 -> 2 595 277 on 2026-11-24 (47-GAPS B32).** `execution-deadline.node.test.ts`
   * retaken again, 12 409 -> 10 050 (-2 359); see its row.
   */
  /**
   * **2 595 277 -> 2 602 517 on 2026-11-26 (47.2-GAPS G9, 47.2-10).** Three listed rows retaken
   * by the module-lifecycle instrument, medians of three solo runs: `enrolment-residual`
   * 13 344 -> 14 585 (+1 241), `enrol-through-a-closed-door` 73 566 -> 73 097 (-469) and
   * `app-endpoint` 29 800 -> 36 268 (+6 468); see their rows. The listed total and this field
   * move by the same +7 240. Still a blend of runs. `admission-agents` was read too, because
   * G13 changed what its wrong-issuer arm sends: 59 377, 60 183 and 59 794 ms on the fixed tree
   * against 59 506, 60 141 and 60 480 with G13's wiring disabled, so G13 does not move it. Its
   * row (104 662, a lane reading) was not retaken here.
   */
  /**
   * **2 634 702 -> 2 622 889 on 2026-11-26 (47.2-11, G16).** `tools/aot/cli.node.test.ts` retaken,
   * 38 570 -> 26 757 (-11 813), the median of three solo runs by the module-lifecycle instrument;
   * see its row. The listed total and this field move by the same amount.
   */
  /**
   * **2 602 517 -> 2 634 702 on 2026-11-26 (47.2-10, G2).** `tools/aot/cli.node.test.ts` retaken,
   * 6 385 -> 38 570 (+32 185), the median of three solo runs by the module-lifecycle instrument;
   * see its row. The listed total and this field move by the same amount.
   */
  sumOfFileSpansMs: 2_622_889,
  /**
   * What `--reporter=json` alone said the same two runs summed to: 979 703 ms for the
   * `node` project plus **343 313** ms for the eleven `aot` files as the `aot` run's own
   * reporter read them.
   *
   * **Both halves are now a real contrast, which is new.** For `aot`: 343 313 reported
   * against 1 181 599 derived, so the reporter cannot see **70.9 %** of that project's
   * cost. For `node`: 979 703 reported against 1 098 805 accounted, i.e. **10.8 %** unseen
   * in aggregate — a far smaller fraction than `aot`'s, and concentrated rather than spread:
   * sixteen files carry most of it, and sixteen files is what moves the cut.
   *
   * For the record the earlier layers read 65.7 % (2026-08-25, 209 files), 51.0 %
   * (2026-08-18), 50.1 % (2026-08-15) and 44 % (2026-08-11) — all blended figures over a
   * project that contained `tools/**`, so none is comparable with either number above. The
   * blend is exactly what the split was for: 10.8 % and 70.9 % are two different facts about
   * two different kinds of work, and one number over both of them told you neither.
   */
  sumOfReportedSpansMs: 1_414_921,
  /**
   * Wall clock of the `node` run the rows below come from, `/usr/bin/time -p`'s `real`.
   *
   * The module reporter's own bracket over the same run — `performance.now()` from its
   * construction to `onTestRunEnd` — reads **162 479 ms**, and vitest printed
   * `Duration 162.44s`. The three agree to within 0.5 %, which is the check that the
   * instrument was measuring the run it was attached to.
   */
  wallClockMs: 184_650,
  /** Wall clock of the `aot` run, same instrument. Serial, so it is also that project's cost. */
  aotWallClockMs: 1_182_340,
  /**
   * How many files were cross-checked against a second instrument before their span was
   * written down, and how many of those disagreed with `--reporter=json`.
   *
   * **All 198 node files, and all 11 `aot` files, by two different second instruments.**
   * The `node` project got the module reporter in the same run as `--reporter=json`, which
   * is what step 3 requires; the `aot` project gets its second instrument for free, because
   * serial execution makes an end-to-end delta a true span. Both instruments returned a row
   * for every file and `diagnostic()` threw on none, so the populations are whole rather
   * than an intersection somebody has to trust.
   *
   * `crossCheckDisagreed` counts files where the two instruments differ by more than 10 %,
   * on unrounded readings: **164 of 198** on `node`, and **6 of 11** on `aot`
   * (`aotCrossCheckDisagreed`). The two numbers are kept apart because they were found by
   * different means and mean different things — and because merging them would hide that
   * the `aot` cross-check found six disagreements while the node one found a different
   * shape of disagreement entirely, described on
   * {@link NODE_MEASUREMENT.hookShadowCandidates}.
   *
   * **164 is large and almost all of it is harmless.** Only **45** of the 164 involve a
   * file at or above the cut on either instrument, and only **16** change which side of the
   * cut a file falls on. The rest are small files where a 20 ms import is a large fraction
   * of a 60 ms total.
   */
  /**
   * **NOT RE-ESTABLISHED 2026-09-07 (Phase 39, RUN-01), and the prose above is a layer
   * older than these two numbers — which is the first thing a reader needs to know.**
   *
   * The paragraphs above describe a 198-file `node` run and say *"164 of 198"*. The fields
   * say 206 and 177. Both are real: `2e8c13f` (2026-08-26) re-ran the whole project at 206
   * files and moved `files`, `tests`, `sumOfFileSpansMs`, `sumOfReportedSpansMs`, these two
   * fields, the two shadow counts and the two unit counts together — a genuine full retake,
   * folded into a commit whose subject is a Durable Object and whose message says nothing
   * about it, so no docblock was moved with it. **Nothing was fabricated and nothing was
   * narrated**, and the cost is that this record has read 206 against a paragraph saying 198
   * for twelve days. Recorded here rather than repaired, because repairing prose about a run
   * nobody can re-run would be inventing it.
   *
   * **What THIS pass cross-checked, which is much less than a project.** Twelve files — the
   * nine arrivals listed on {@link NODE_MEASUREMENT.files} plus three already-rowed anchors —
   * carried both instruments in the same three runs. **Eleven of the twelve differ by more
   * than 10 %**, which is a far higher rate than the project-wide 177 of 206 and is entirely
   * explained by what is in the window: nine of the twelve are small files whose whole cost
   * is their import, and the reporter cannot see an import. **The number that matters is the
   * other one: ZERO of the twelve crosses the 1 000 ms cut between the two instruments.**
   * Eleven are below it on both and `switch-observation` is above it on both, agreeing to
   * 8.5 %. So this window found no new shadow crossing, and that is a positive reading
   * rather than an absence — the same run that found none is the run that found
   * `machine-claim-guard` at 5 ms reported against 451 accounted, so the instrument was
   * demonstrably able to see one.
   *
   * **These two fields are deliberately left at the 2026-08-26 figures**, following the
   * 2026-09-04 pass, which also measured an incremental window with both instruments and
   * said of these fields that it *"did not re-establish"* them. Overwriting 206 with 12
   * would replace a project-wide reading with a twelve-file one and lose more than it
   * records; the twelve-file figures are above, where they cannot be mistaken for the
   * project's. **Step 3 was performed for every span this pass wrote and for no other file.**
   */
  crossCheckedFiles: 206,
  crossCheckDisagreed: 177,
  /**
   * **MEASURED AND DELIBERATELY NOT RETAKEN, 2026-09-04 — the `aot` project holds 13 files
   * and this field says 11.** Two arrived since the split: `tools/aot/cross-host-lift.node.test.ts`
   * and `tools/aot/cross-host-workflow.node.test.ts`. Both routes agree and the lists were
   * diffed: `npx vitest list --project aot --filesOnly` reads 13, `git ls-files` over
   * `tools/**` for `.node.test.ts` reads 13, `diff` empty. Neither carries a span.
   *
   * **Why the node half was retaken and this one was not, stated rather than skipped
   * quietly.** Nothing asserts on an `aot` file count: the drift case in
   * `slow-specs.node.test.ts` reads `NODE_PROJECT_FILES.length` alone, and the only `aot`
   * assertions in that file are membership ones — `lift.node.test.ts` is in the `aot` set and
   * nothing outside `tools/` is. So the red this pass was asked to clear is entirely in the
   * node half, and retaking this one costs a serial container lane of about 1 182 s that
   * would answer a question nobody asked.
   *
   * **That is a reason, not a defence. This half is owed a retake**, and the absence of a
   * count assertion over it is why two files could arrive unnoticed where ten in the node
   * half could not. The figures below describe eleven files measured on 2026-08-25 and
   * nothing since.
   */
  aotCrossCheckedFiles: 11,
  aotCrossCheckDisagreed: 6,
  /**
   * The shadow, sized by two numbers with a stated definition — and on 2026-08-25 it was
   * measured for the `node` project for the first time since the split.
   *
   * - **`hookShadowCandidates`** — files `--reporter=json` puts *below* `SLOW_CUTOFF_MS`,
   *   i.e. precisely the population it would leave in `test:unit`. **136** of 198.
   * - **`hookShadowDisagreed`** — of those, the ones the accounted window puts at or above
   *   the cut. **16**. These are the files `--reporter=json` alone would have kept in the
   *   fast loop forever.
   *
   * **The reverse count is zero, and that is the reason to believe the sixteen.** Not one
   * file crosses the cut in the other direction: every file the reporter reads at or above
   * 1 000 ms is at or above it on the accounted window too. A miscalibrated instrument
   * would scatter both ways; a blind spot only ever finds *more*.
   *
   * **The name is now half wrong and the docblock says so rather than the field being
   * renamed.** The shadow this project actually has is an **import** shadow, not a hook
   * shadow. The pre-first-case *hook* case is nearly absent here — one file above the cut
   * differs by more than 10 % between the reporter and a wall-clock bracket that starts
   * after collection. What the reporter misses is `collectDuration`, the module's own
   * import, and this repository's guard specs are the extreme case because they do their
   * work at module scope: `opt-in-only-sources` is 5 ms reported against **2 083** ms
   * accounted, a factor of 417 on those rounded readings, and `vocabulary` 6 against
   * **1 535**, a factor of 256.
   *
   * `aotHookShadowCandidates` / `aotHookShadowDisagreed` are the same two counts for the
   * `aot` project: **6** files below the cut on the reporter, of which **5** are above it on
   * the derived span. There the mechanism really is a hook — a container started in a
   * `beforeAll` above the first case — and the factors are larger still: 1 ms reported
   * against 183 464 derived for `elflift-wasi-port`, recorded as 134 191x against the
   * unrounded reading, and 2 against 314 234 for `elfconv-differential`, 142 426x. A
   * `test:unit` built on `--reporter=json` alone would carry roughly **14 minutes** of
   * `tools/aot` and another **23 seconds** of `packages/**` in the fast loop and print
   * nothing to say so.
   */
  hookShadowCandidates: 142,
  hookShadowDisagreed: 14,
  aotHookShadowCandidates: 6,
  aotHookShadowDisagreed: 5,
  /**
   * What `npm run test:unit` measured with the derived list below applied.
   *
   * `unitFiles` is not an independent reading — `slow-specs.node.test.ts` asserts it equals
   * `NODE_MEASUREMENT.files` minus the derived exclusion count **counted over the node
   * project only**, since the ten excluded `aot` rows are the other project's and skipping
   * them does not shorten this lane. It was **also observed directly**, which is the
   * cross-check that keeps this field from being a restatement of the assertion that
   * derives it.
   *
   * **130 -> 120 across the split, and every step is accounted for.** The node project lost
   * `tools/**` to the `aot` project, which took ten excluded files with it (130 + 10 = 140
   * would have been the count on the old project shape); the file count fell 209 -> 198;
   * and the accounted window then found sixteen more files above the cut than the reporter
   * did. 198 - 78 = 120.
   *
   * **The new exclusion set is a strict superset of the reporter's**, checked by diffing the
   * two lists rather than the two counts: no file that the reporter-derived list ran in the
   * fast loop has been added to it, sixteen have left it. So this lane can only have got
   * shorter, and no spec entered it that had not been passing there already.
   *
   * **And it did get shorter by about what the accounted window predicted.** The same lane
   * with the reporter-derived list of 136 files read `Duration 11.13s` earlier the same
   * afternoon; with these 120 it reads **6.95 s**. Those two runs started at 1-minute load
   * 5.62 and 3.72, and this field's own rule is that a wall-clock comparison turning on less
   * than half of the number is reading the weather. 11.13 to 6.95 clears that bar, but not
   * by much, so it is offered as consistent with the sixteen rather than as proof of them.
   * The proof is the eight-file run recorded in the table's docblock.
   *
   * **Two of the excluded sixteen are guards over this very file** — `vocabulary` and
   * `opt-in-only-sources`. That is uncomfortable and it is left alone, because the list is
   * derived from the rule rather than curated: they cost 1.5 s and 2.1 s, the rule excludes
   * files that cost that much, and `npm run test:node`, a bare `vitest run` and the commit
   * hooks all still run them. Curating them back in would be the "list maintained beside a
   * rule" this file exists to prevent.
   *
   * **All three figures were OBSERVED, and the run was GREEN.**
   * `O2_UNIT_ONLY=1 /usr/bin/time -p npx vitest run --project node` exited **0** and
   * reported `Test Files 120 passed (120)`, `Tests 2214 passed (2214)`, `Duration 6.95s`,
   * at `real 7.74  user 32.52  sys 5.40` — ratio **4.90** — with the 1-minute load at
   * **3.72** when it started. The derivation says 198 - 78 = 120 and the run said 120
   * independently, which is the cross-check that keeps `unitFiles` from being a restatement
   * of the assertion that derives it. `unitTests` records the collected total, as it always
   * has. `unitWallClockMs` is vitest's own `Duration`, the figure this field has always
   * carried; `real` is 0.79 s larger and is recorded in the sentence above rather than in
   * the field.
   *
   * **Durations from red runs are deliberately never recorded here.** A duration measured
   * on a suite that did not pass is not a duration for the suite this field claims to
   * describe. That rule cost the previous layer this field entirely — it could only carry
   * 2026-08-18's figure, because its own `test:unit` run was red on a planning-document
   * guard — and it is what makes the number above worth having. The recorded history is
   * also the reason this object stores a load beside a duration rather than a duration
   * alone: 5.96 s at load 5.6, 9.97 s at 8.4, 7.49 s at 6.1, 8.37 s at 11.7, 9.25 s at
   * **58**, 6.93 s at 5.3, 9.53 s at 4.9, 7.75 s at 6.9, then 25.95 s, 24.59 s, 22.39 s and
   * 22.52 s once the unlisted slow files started running inside it, then 11.82 s, 11.15 s,
   * 7.98 s, then 11.13 s at 5.6 on the reporter-derived list of 136, and this run.
   *
   * **TREAT THE WALL CLOCK AS SOFT.** Three readings of one table on this host within an
   * hour once spread 25.69 / 33.68 / 22.39 s — 1.5x end to end. Any comparison against this
   * number that turns on less than half of it is reading the host's weather.
   */
  /**
   * **158 -> 162 on 2026-09-04.** Derived from the identity the guard asserts, not counted:
   * `files - excludedInNode`, where `files` is the re-derived 242 and the subtrahend is the
   * spans at or above `SLOW_CUTOFF_MS` that the NODE project holds. That subtrahend moved
   * from 78 to **80**, because two of the ten arrivals cleared the cut and took a row —
   * `sealed-secret.test.ts` and `platform-geolocation.node.test.ts`. **The subtrahend was
   * computed rather than assumed to be unchanged**, which is the check that matters here: a
   * pass that assumed it would have written 164 and the identity would have refused it.
   *
   * **Confirmed behaviourally, not only by the identity.** `O2_UNIT_ONLY=1 npx vitest list
   * --project node --filesOnly` reads **162** — the runner applying the exclusions for real,
   * which is a different question from whether two numbers in this file subtract correctly.
   */
  /**
   * **162 -> 168 on 2026-09-06 (Phase 43)**, by the identity rather than by a second count:
   * `unitFiles === files - excludedInNode`, `files` moved 242 -> 248, and `excludedInNode` is
   * unchanged because none of the six arrivals is on `SLOW_NODE_SPECS` — see the note on
   * `files`, which records that three of them are nonetheless above the cut and why the span
   * table was deliberately not moved for them.
   */
  /**
   * **168 -> 176 on 2026-09-07 (Phase 39, RUN-01), and the subtrahend MOVED — which is the
   * whole reason this field is computed rather than stepped by the same amount as `files`.**
   * `files` moved 248 -> 257, nine arrivals; `excludedInNode` moved **80 -> 81**, because
   * one arrival cleared `SLOW_CUTOFF_MS` and took a row —
   * `packages/node/src/switch-observation.node.test.ts` at 8 957 ms, two `wrangler dev`
   * children. So the identity gives `257 - 81 = 176`, and a pass that had assumed the
   * subtrahend was unchanged would have written 177 and been refused by
   * `slow-specs.node.test.ts`, exactly as the 158 -> 162 entry says.
   *
   * **Confirmed behaviourally, not only by the identity.** `O2_UNIT_ONLY=1 npx vitest list
   * --project node --filesOnly` reads **176** — the runner applying the exclusions for real,
   * which is a different question from whether two numbers in this file subtract correctly.
   * The same list shows `switch-observation` gone from the unit lane and the other five of
   * Phase 39's six still in it, which is the intended shape: the fast loop loses the file
   * that spawns two `workerd` processes and keeps every guard.
   */
  /**
   * **`unitTests` 3068 -> 3074 on 2026-09-13 (Phase 33, plan 01), and `unitFiles` did NOT
   * move.** Same event as the `tests`/`files` note above: six cases arrived in an EXISTING
   * unit-lane file (`hosted-identity.test.ts`, not on `SLOW_NODE_SPECS`), so the identity
   * `unitFiles === files - excludedInNode` holds unchanged at `263 - 81 = 182` — confirmed by
   * `slow-specs.node.test.ts` passing after this edit, not merely asserted here. `unitTests`
   * was measured rather than stepped by six on faith: `O2_UNIT_ONLY=1 npx vitest run --project
   * node` collected `Test Files (182)` and `Tests 3073 passed | 1 failed (3074)`. The one
   * failure is the same dated `requirements-ledger/stale-promise` finding named in the `tests`
   * note above, reproduced here on a run whose own banner reported the host oversubscribed
   * (load/core 8.09) — not evidence about this plan's two files. `3074 - 3068 = 6` agrees with
   * the six cases, the same arithmetic check as above and not a substitute for the count.
   *
   * **`unitWallClockMs` is NOT moved by this pass.** The measurement above ran on a host its
   * own banner called oversubscribed, and this file's convention (see the 2026-08-25 entry
   * above) is that a duration taken under load is void and must not overwrite a quiet-host
   * reading — so `10_240` stands until re-measured on a quiet host.
   */
  /**
   * **Neither `unitFiles` nor `unitTests` moved on 2026-09-13 (Phase 33, plan 03), and that is
   * an identity holding rather than an omission.** `jurisdiction-closed.node.test.ts` (see the
   * `tests`/`files` note above) measured well above `SLOW_CUTOFF_MS` — it spawns a real `tsc`
   * five times — so it was added to `MEASURED_NODE_SPANS` and is excluded from the unit lane.
   * `files` moved 263 -> 264 and `excludedInNode` moved 81 -> 82 by the same one file, so the
   * identity `unitFiles === files - excludedInNode` gives `264 - 82 = 182`, unchanged.
   * Confirmed behaviourally, not only by the identity: `O2_UNIT_ONLY=1 npx vitest run
   * --project node` collected `Test Files (182)` — the new file genuinely absent from the
   * list, not merely absent from the count — and `Tests 3070 passed | 4 failed (3074)`.
   * **3 of the 4 failures are unrelated to this plan**: `packages/browser/src/nostr-bootstrap.test.ts`
   * (a pre-existing flake this plan's files do not touch) and the same dated
   * `requirements-ledger/stale-promise` `AOT-03` finding named above. **The other one WAS
   * this measurement's own transient state**: `slow-specs.node.test.ts` itself failed twice —
   * once on the `unitFiles` identity (stale `files: 263` not yet updated when this run was
   * taken) and once on its tracked-path check (the new spec file was not yet `git add`ed, so
   * `git ls-files` did not carry it) — both are this same commit's own edits landing in the
   * order that made the guard transiently correct about a state that was mid-edit, not a
   * finding about anything else. Re-run after `files` moved to 264 and the file was staged:
   * clean.
   */
  /**
   * **Neither `unitFiles` nor `unitTests` moved on 2026-09-13 (Phase 33, plan 04), and that
   * is an identity holding rather than an omission — the same shape as the entry above.**
   * `location-claims.node.test.ts` (see the `tests`/`files` note above) was measured by
   * comparative delta rather than by a single absolute reading — the host was extremely
   * oversubscribed for the whole of this session — and every reading cleared
   * `SLOW_CUTOFF_MS`, so it was added to `MEASURED_NODE_SPANS` and excluded from the unit
   * lane. `files` moved 264 -> 265 and `excludedInNode` moved 82 -> 83 by the same one file,
   * so the identity `unitFiles === files - excludedInNode` gives `265 - 83 = 182`, unchanged.
   * Confirmed behaviourally: `O2_UNIT_ONLY=1 npx vitest run --project node` collected `Test
   * Files 1 failed | 181 passed (182)` — the new file genuinely absent from the list — and
   * `Tests 1 failed | 3073 passed (3074)`. The one failure is the same dated
   * `requirements-ledger/stale-promise` `AOT-03` finding named above, unrelated to this plan.
   */
  /**
   * **`unitFiles` 182 -> 183, `unitTests` 3074 -> 3086 on 2026-09-14 (Phase 33, plan 05,
   * Task 3).** `region-loss-drill-schedule.node.test.ts` reads two small files and does
   * string/regex work with no subprocess — measured at 5 ms, well under `SLOW_CUTOFF_MS` —
   * so it joins the unit lane rather than `MEASURED_NODE_SPANS`. `files` moved 265 -> 266
   * with no change to `excludedInNode`, so the identity `unitFiles === files -
   * excludedInNode` gives `266 - 83 = 183`. Confirmed behaviourally:
   * `O2_UNIT_ONLY=1 npx vitest run --project node` collected `Test Files 183 passed (183)`
   * and `Tests 3086 passed (3086)` — `3086 - 3074 = 12` agrees with the twelve new cases,
   * both files clean on a host its own banner still called oversubscribed (load/core
   * 20.98-22.48), which does not affect a count.
   */
  /**
   * **183 -> 184, 3086 -> 3093 on 2026-09-14**, with `three-regions-readiness.node.test.ts`.
   * `excludedInNode` is unchanged, so the identity `unitFiles === files - excludedInNode`
   * gives `267 - 83 = 184`. **Measured rather than derived from that identity**, because the
   * identity is what the guard checks and a number that satisfies its own check is not a
   * reading: `O2_UNIT_ONLY=1 npx vitest run --project node` collected `Test Files 1 failed |
   * 183 passed (184)` and `Tests 1 failed | 3092 passed (3093)` on a quiet host (load/core
   * 0.76 before, 1.83 after). The one failure was `slow-specs.node.test.ts` itself, reading
   * the not-yet-updated figure it is now being given — the guard doing its job, not a defect.
   *
   * `3093 - 3086 = 7` agrees with the seven cases the new file carries.
   */
  /**
   * **184 -> 185, 3093 -> 3097 on 2026-09-14**, with `ledger-plan-staleness.node.test.ts`.
   * Measured rather than derived from the `files - excludedInNode` identity, because that
   * identity is what the guard checks and a number satisfying its own check is not a reading:
   * `O2_UNIT_ONLY=1 npx vitest run --project node` collected `Test Files 185 passed (185)` and
   * `Tests 3097 passed (3097)` on a quiet host (load/core 1.06 before, 2.87 after) — green
   * throughout, unlike the previous layer's run. `3097 - 3093 = 4` agrees with the four cases.
   */
  /**
   * **3097 -> 3099 on 2026-09-15**, `unitFiles` unchanged — the two new cases are in a file the
   * unit set already ran. Measured rather than derived: `O2_UNIT_ONLY=1 npx vitest run --project
   * node` collected `Tests 3099 passed (3099)`, green throughout, on a host its own banner called
   * oversubscribed (load/core 3.17 before, 4.55 after), which does not affect a count.
   */
  /**
   * **3099 -> 3101 on 2026-09-15**, `unitFiles` unchanged for the same reason as the layer
   * above: the two new cases live in a file the unit set already ran. Measured, not derived
   * from the identity — `O2_UNIT_ONLY=1 npx vitest run --project node` collected `Test Files
   * 185 passed (185)` and `Tests 3101 passed (3101)`, green throughout.
   */
  /**
   * **186 / 3102 on 2026-09-15**, both `+1`, and the pair is the move's own signature. The
   * guard left `closed-fabric-agents.node.test.ts`, which is ON the slow list and therefore
   * OUTSIDE the unit set, and landed in `until-helper-drift.node.test.ts`, which is not — so
   * a test that the unit lane never ran now runs in it. `files` moved by one for the new file
   * and `tests` did not move at all, which is why only the unit pair gains a case.
   *
   * Measured, not derived from `files - excludedInNode`: `O2_UNIT_ONLY=1 npx vitest run
   * --project node` collected `Test Files 2 failed | 184 passed (186)` and `Tests 2 failed |
   * 3100 passed (3102)` on a quiet host (load/core 1.85 before, 2.38 after). The two failures
   * are `deploy-preserves-enrolment` and `fs-blockstore`, both pre-existing, both named in the
   * `files` note above; a count is a count whether the run was green.
   *
   * **186 -> 187 and `unitTests` 3 102 -> 3 138 on 2026-09-16 (Phase 45, VER-12).** The full
   * derivation, the arriving file and the host conditions are in the `files`/`tests` note above
   * rather than repeated here. Measured directly — `O2_UNIT_ONLY=1 npx vitest run --project
   * node`, `Test Files 187 passed (187)`, `Tests 3138 passed (3138)`, exit 0 — and the identity
   * `unitFiles === files - excludedInNode` (`270 - 83`) is reported as **agreeing with** that
   * reading, never as its source.
   *
   * **187 -> 188 on 2026-09-23 (Phase 46, CAP-01, plan 03).** The same one file named in the
   * `files`/`tests` note above, `network-reach-guard.test.ts`, reads tracked source off disk
   * with no subprocess and clears `SLOW_CUTOFF_MS`, so it joins the unit set on the same
   * reasoning `attestation-claims.node.test.ts` did for the `186 -> 187` layer.
   *
   * Derivation route: `O2_UNIT_ONLY=1 npx vitest list --project node --filesOnly | wc -l` —
   * collection only, measured on its own rather than inferred from the `unitFiles === files -
   * excludedInNode` identity, per this table's own standing rule that a number satisfying its
   * own check is not a reading. Measured `188` before this file was staged into a commit.
   *
   * `unitTests` is LEFT UNCHANGED at `3138` for the identical reason the `files`/`tests` note
   * gives: deferred to `46-06-PLAN.md`'s full-lane sweep, not counted here.
   */
  /**
   * **`unitTests` 3138 -> 3152 on 2026-09-23 (Phase 46, CAP-01 — completing the derivation).**
   * The same deferred sweep the `files`/`tests` note above completes, taken for the unit pair.
   * `unitFiles` does not move here — 188 was already measured by collection in the `187 -> 188`
   * layer above, and this run's own `Test Files` line agrees with it directly.
   *
   * Measured, not derived: `O2_UNIT_ONLY=1 npx vitest run --project node` collected
   * `Test Files  187 passed | 1 skipped (188)` and `Tests  3143 passed | 9 skipped (3152)`,
   * `EXIT=$?` read immediately after the command, no pipe — `EXIT=0`. The one skipped file is
   * the same `elf-fixtures.node.test.ts` the `files`/`tests` note above names (9 skipped
   * tests); no other file or test skipped.
   *
   * **`3152 - 3138 = 14`, and 13 of it is this phase's own — checked against the same
   * `707ec0e` snapshot the `files`/`tests` note above uses.** The `187 -> 188` layer above
   * moved `unitFiles` but deliberately left `unitTests` unmoved, so `network-reach-guard.
   * test.ts`'s 6 cases were NOT yet in the `3138` figure. Of the four unit-lane files this
   * phase touches, `fabric-node.node.test.ts` is NOT in the unit set (it starts real
   * processes, confirmed absent from this run's own file list) — its `+3` belongs to `tests`
   * only. The other three: `naming.test.ts` `+3`, `protocol.test.ts` `+2`,
   * `network-reach-guard.test.ts` `+6` (new), `mutation-ledger.ts`'s NR1/NR2 moving
   * `mutation-guard.node.test.ts` `+2` — `3 + 2 + 6 + 2 = 13`. **The remaining `+1` is the
   * same intervening case the `files`/`tests` note names**: `browser-client-publish.node.
   * test.ts` 14 -> 15, added by deploy work between the `3138` baseline and this phase's
   * start, in the unit set (confirmed present in this run's own file list), never folded in
   * until this sweep. `13 + 1 = 14`, measured rather than assumed.
   *
   * **Host conditions**: banner read `HOST WAS OVERSUBSCRIBED — load/core 8.38 before, 6.64
   * after (8 cores, ceiling 4.00)`, load having spiked between the full-lane run above and
   * this one. Nothing failed, so the counts stand; no duration is recorded from this run.
   *
   * **`unitTests` 3152 -> 3153 on 2026-09-23 (Phase 46 verification gap, CAP-01 criterion 1).**
   * `unitFiles` does not move — the arrival is the same single new `it` the `tests` note
   * above describes, inside `naming.test.ts`, which is already in the unit set (reads
   * tracked bytes off disk, no subprocess). Full derivation, the plant and its RED text are
   * in that note; not repeated here.
   *
   * Measured, not derived: `O2_UNIT_ONLY=1 npx vitest run --project node` collected `Test
   * Files  187 passed | 1 skipped (188)` and `Tests  3144 passed | 9 skipped (3153)`,
   * `EXIT=$?` read immediately after, no pipe — `EXIT=0`. Host banner: `HOST WAS
   * OVERSUBSCRIBED — load/core 15.02 before, 11.82 after (8 cores, ceiling 4.00)`. Nothing
   * failed; no duration quoted.
   *
   * **`unitTests` 3153 -> 3157 on 2026-09-23, and `unitFiles` unchanged at 188.** The same
   * two arrivals the `files`/`tests` note above describes — three cases in
   * `state-frontmatter.node.test.ts`, one in `mutation-guard.node.test.ts` via
   * `mutation-ledger.ts`'s `KDF1` — and both files are confirmed in this run's own file
   * list, both already counted in `unitFiles` before this arrival, so only `unitTests`
   * moves.
   *
   * Measured, not derived: `O2_UNIT_ONLY=1 npx vitest run --project node` collected `Test
   * Files  186 passed | 1 failed | 1 skipped (188)` and `Tests  3147 passed | 1 failed | 9
   * skipped (3157)`, `EXIT=$?` read immediately after, no pipe — `EXIT=1`. Same
   * unrelated `requirements-ledger.node.test.ts` stale-promise failure the `files`/`tests`
   * note above explains — this run touches no file that finding names. `state-frontmatter.
   * node.test.ts` printed `11 tests`, `mutation-guard.node.test.ts` printed `190 tests`, both
   * confirmed present in this run's own output. Host banner: `HOST WAS OVERSUBSCRIBED AND 1
   * TEST(S) FAILED — load/core 4.07 before, 3.64 after (8 cores, ceiling 4.00)`. Per that
   * banner's own rule the wall clock (28.15 s) is void and not quoted as a reading; the
   * counts are not — they survive an oversubscribed host, durations do not.
   *
   * **`unitFiles` 188 -> 189, `unitTests` 3157 -> 3165 on 2026-09-24.** Same arrival the
   * `files`/`tests` note above describes — `readme-status.node.test.ts` reads tracked
   * bytes off disk with no subprocess, so it counts as unit.
   *
   * Measured, not derived: `O2_UNIT_ONLY=1 npx vitest run --project node` collected
   * `Test Files  188 passed | 1 skipped (189)` and `Tests  3156 passed | 9 skipped
   * (3165)`, `EXIT=$?` read immediately after, no pipe — `EXIT=0`. Host banner: `HOST
   * WAS OVERSUBSCRIBED — load/core 21.60 before, 21.94 after (8 cores, ceiling 4.00)`.
   * Nothing failed; no duration quoted.
   *
   * **`unitFiles` 194 -> 195 on 2026-11-20 (Phase 47, plan 01, CAP-04).** The same arrival the
   * `files` note above describes, `reach-fetch.node.test.ts`. It joins the unit set rather than
   * `MEASURED_NODE_SPANS` because it clears `SLOW_CUTOFF_MS` by a wide margin, measured solo
   * three times on a quiet host (load/core 0.36 before and after, 32 cores): vitest `Duration`
   * 531, 535 and 528 ms, `real` 1.33, 1.36 and 1.35 s at `(user+sys)/real` 1.26, 1.27 and
   * 1.30. Bracketed by `packages/core/src/naming.test.ts` run solo the same minute at
   * `real 1.29` — the boot floor — so the file's own cost is about 60 ms of wall clock. Its
   * hooks are two CAs and two leaves, four ECDSA P-256 key pairs, in `beforeAll`, and its one child process
   * (the R2 case, 137-144 ms) runs inside a case, so the reporter attributes it.
   *
   * Measured by collection, not derived from the identity:
   * `O2_UNIT_ONLY=1 npx vitest list --project node --filesOnly` went 194 -> 195, and the sorted
   * diff is exactly this one path. `excludedInNode` is unchanged, so the identity
   * `unitFiles === files - excludedInNode` (`278 - 83 = 195`) agrees with the reading.
   * Confirmed by a run: `O2_UNIT_ONLY=1 npx vitest run --project node` collected `Test Files
   * 5 failed | 186 passed | 4 skipped (195)` and `Tests 5 failed | 3244 passed | 40 skipped
   * (3289)`, `EXIT=1` read on the line after, host quiet (load/core 0.14 before, 0.21 after).
   * The five failures are the same five dated ledger guards the `files` note names.
   *
   * `unitTests` is left at 3280 for the reason the `files` note gives for `tests`, and the
   * arithmetic says the same thing: `3289 - 7 = 3282`, so the recorded figure was two behind
   * before this file arrived.
   *
   * **`unitFiles` does NOT move on 2026-11-20 (Phase 47, plan 03, APP-01), and that is the
   * identity holding.** `app-endpoint.node.test.ts` arrived with `files` 278 -> 279 and joined
   * `MEASURED_NODE_SPANS` above the cutoff, so `excludedInNode` moved 83 -> 84 by the same
   * file and `279 - 84 = 195`. Measured by collection as well:
   * `O2_UNIT_ONLY=1 npx vitest list --project node --filesOnly` reads 195 with this row in
   * place, the new file absent from the list.
   *
   * **`unitFiles` 195 -> 196 on 2026-11-22 (Phase 47, plan 12, CAP-04).** The same arrival the
   * `files` note above describes, `fetch-service.test.ts`. It joins the unit set: solo, three
   * runs back to back, vitest `Duration` 868, 864 and 946 ms, `real` 1.89, 1.91 and 2.09 s,
   * `(user+sys)/real` 1.30, 1.25 and 1.16, machine load averages 15 to 20 on 32 cores. Measured
   * by collection: `O2_UNIT_ONLY=1 npx vitest list --project node --filesOnly` went 197 -> 198
   * with this one path added.
   *
   * **`unitFiles` 196 -> 195 the same day (plan 12, Task 3), and `files` does not move.**
   * `reach-fetch.node.test.ts` now starts real `FabricNode`s and clears `SLOW_CUTOFF_MS`, so it
   * joins `MEASURED_NODE_SPANS` (see its row) and leaves the unit set: `excludedInNode` moves by
   * that one file. Measured by collection: `O2_UNIT_ONLY=1 npx vitest list --project node
   * --filesOnly` reads one fewer with the row in place, and the file is absent from the list.
   *
   * **`unitFiles` 195 -> 196 on 2026-11-22 (Phase 47, plan 14, APP-02).** Of the two arrivals
   * the `files` note names, `host-runtime-protocol.test.ts` joins the unit set (solo, three runs:
   * 700, 768 and 730 ms by the module-lifecycle instrument, vitest `Duration` 880, 950 and
   * 926 ms, load/core about 0.57) and `host-runtime.node.test.ts` joins `MEASURED_NODE_SPANS`
   * above the cutoff, so `excludedInNode` moves by one and `unitFiles` by the other. Measured by
   * collection: `O2_UNIT_ONLY=1 npx vitest list --project node --filesOnly` read 199 with both
   * files and before the row, and reads one fewer with the row in place. Retaken after the
   * plan's last cases landed (22 cases): 798, 783 and 781 ms by the same instrument, vitest
   * `Duration` 964, 945 and 947 ms, still under the cut.
   *
   * **`unitFiles` 196 -> 189 on 2026-11-23 (Phase 47, plan 23, the gate).** Two moves, both read
   * off collection. (1) `files` 282 -> 286 (the four arrivals in that note; all four are under
   * the cut or unlisted, so all four were unit files): 286 less the 86 listed rows at or above the
   * cut is 200, which is what `O2_UNIT_ONLY=1 npx vitest list --filesOnly` read before this
   * plan's table edit, 199 in `node` plus 1 in `agents` (`identity-at-rest.node.test.ts`).
   * (2) Eleven files cross the cut by solo measurement (see their `MEASURED_NODE_SPANS` notes):
   * eight were unlisted (`worker.test.ts`, `keychain-dek`, `hosted-seed-sealed`,
   * `git-flow-rules`, `hosted-keychain-dek`, `relayed-budget`, `hosted-enrolment`,
   * `agent-lane-census`) and three were listed below the cut (`identity-store`,
   * `fs-blockstore`, `hosted-identity`). So `excludedInNode` moves 86 -> 97 and `286 - 97 =
   * 189`; the same command reads 188 in `node` plus 1 in `agents` with the edit in place, and
   * the sorted diff against the earlier list is exactly those eleven paths.
   *
   * **`unitTests` 3280 -> 3458 on 2026-11-23 (47-GAPS A12), read off two runs after the table
   * edit above.** `O2_UNIT_ONLY=1 npx vitest run --project node`: `Test Files 184 passed | 4
   * skipped (188)`, `Tests 3407 passed | 37 skipped (3444)`, EXIT=0, `real` 10.66 s, load 19.73 to
   * 21.21. `O2_UNIT_ONLY=1 npx vitest run --project agents`: `Test Files 1 passed (1)`, `Tests 14
   * passed (14)`, EXIT=0, `real` 28.31 s. `3444 + 14 = 3458`, the same two-project population
   * `unitFiles` counts. `unitWallClockMs` below was not retaken: neither run is the `test:unit`
   * script's own shape (it runs `node` and `aot` together, then `agents`).
   *
   * **`unitFiles` 189 -> 195 on 2026-11-23 (47-GAPS B25)**, the six arrivals `files` names above,
   * none of them in the table, so `excludedInNode` stays 97 and `292 - 97 = 195`. Read by
   * collection: `O2_UNIT_ONLY=1 npx vitest list --filesOnly` over `node` and `agents`, sorted and
   * de-duplicated, reads 195, and both `relay-reask` files are in it. `unitTests` not retaken.
   */
  unitFiles: 195,
  unitTests: 3458,
  // 10.24 s against the 2026-08-25 layer's 6.95 s, on the same contended host as the
  // run above and for the same reason — a fast loop is where a foreign core shows most.
  unitWallClockMs: 10_240,
} as const

/**
 * Per-file spans from two recorded runs — one per project — and the **only**
 * hand-maintained data here.
 *
 * `SLOW_NODE_SPECS` is derived from this table by applying `SLOW_CUTOFF_MS`, so the
 * list and the measurement cannot disagree. They did before: the list held nine files
 * while twenty-three met its own stated rule, and every figure in the prose around it
 * was false — it claimed `test:unit` ran 66 files / 946 tests in 6.46 s when the real
 * numbers were 102 / 1411 / 24.03 s. A list maintained beside a rule drifts from the
 * rule; a list computed from the rule cannot.
 *
 * The derived list feeds **both** projects' `exclude`, which is why one table still
 * covers both.
 *
 * ## The measurement
 *
 * Both runs on **2026-08-25**, after `tools/**` moved to the `aot` project:
 *
 * **The last `--reporter=` line is not optional and is the one hole this repository cannot
 * close from configuration.** A CLI `--reporter=` OVERRIDES the `reporters` array at the root
 * of this file, so a run that passes any of these flags silently loses the host-conditions
 * banner — which is exactly the run most likely to have a duration quoted out of it. Naming it
 * here puts it back on the documented path; `host-conditions-wired.node.test.ts` reads this
 * block and goes red if it is dropped.
 *
 * ```
 * O2_MODULE_SPAN_OUT=$OUT/node-modulespans.json /usr/bin/time -p npx vitest run \
 *   --project node --reporter=default --reporter=json \
 *   --outputFile.json=$OUT/node2.json --reporter=./tools/measure/module-span-reporter.js \
 *   --reporter=./tools/measure/host-conditions-reporter.ts
 *   -> 198 files / 2853 tests, real 163.21  user 701.81  sys 170.87, ratio 5.35, load 5.20
 *
 * /usr/bin/time -p npx vitest run --project aot
 *   -> 11 files / 240 tests, real 1182.34  user 94.44  sys 11.99, ratio 0.090, load 18.95
 * ```
 *
 * `$OUT` was a scratch directory outside the tree, which is why `git status --porcelain
 * --untracked-files=all` stayed clean across the runs — the two instruments write ~1.2 MB
 * of JSON, and writing it into the repository would have reddened the two specs that
 * snapshot `git status` around themselves.
 *
 * ## RETAKEN 2026-08-26 — 206 files / 2 948 tests, and the run was CONTENDED
 *
 * The rows above and every scalar in `NODE_MEASUREMENT` now come from this run. The prose
 * elsewhere in this file that says 198 / 2 853 describes the superseded 2026-08-25 layer and
 * is left standing rather than rewritten, which is this repository's idiom for a retired
 * reading: the old number is what a later reader needs in order to see what moved.
 *
 * ```
 * discarded 12:54  start load 8.37  peak 80.12  real 177.96  ratio 4.925  3 failed / 12 skipped
 * USED      13:01  start load 9.03  peak 106.66 real 184.65  ratio 4.680  1 failed / 11 skipped
 * ```
 *
 * Both ran with a foreign LLVM build (another project's session, `clang++` at ~98 % of a
 * core) that could not be waited out — a gate requiring `(user+sys)/real >= 5.40` on two
 * consecutive probes 45 s apart was satisfied at 13:00 and 13:01 and the build resumed
 * inside the run. **The load figures above are NOT a contention reading**: the 10-second
 * samples ramp 9 → 23 → 34 → 48 → 60 → 68 → 79 → 89 … monotonically with the run, which is
 * the `node` lane's own eight workers on eight cores. `CLAUDE.md` states the rule this
 * violated — *"measure the process, not the machine"* — and the 2026-08-25 rows record a
 * start load and no peak precisely so that a peak cannot be read as theirs.
 *
 * ### The ratio criterion is SUPERSEDED, and the reason is that it was a proxy
 *
 * The handoff of 2026-08-26 said to discard a run whose `(user+sys)/real` fell outside
 * 5.2–5.4. This run is 4.680 and is used anyway, so the override has to carry its evidence.
 * The property that criterion stood for was named in the same handoff — *"the spans feed an
 * ABSOLUTE 1000 ms `test:unit` cutoff, so numbers taken under that load would mass-exclude
 * fast specs"* — and that property is now measured directly instead of through a proxy:
 *
 * - **the excluded population is 78, against 78 on the quiet 2026-08-25 run.** Not
 *   approximately: identically
 * - **the SET was diffed, not the count**, which is step 4's own warning. It differs by four
 *   files and every one is explained. Two arrived with this commit and are slow anywhere —
 *   `hosted-tier-deploy` at 2 823 ms spawns `wrangler`, `hosted-libp2p` at 1 263 ms
 *   constructs a libp2p node. Two left, and they left DOWNWARD: `enrollment-dos` 1 078 → 991
 *   and `requirements-ledger` 1 016 → 911. **Contention inflates; it does not deflate.** Both
 *   are oscillators this file already documents crossing the cut in both directions
 *   (*"1134 ms, then 962, then exactly 1000, then 974, then 1002"*)
 * - **`hookShadowDisagreed` is 14 against 16.** This was the stop condition — a run whose
 *   contention had corrupted the per-file relationship between the two instruments would
 *   show this number in the fifties, and it did not move
 * - the two instruments close on each other: `queuedToEndMs` sums to 1 239 329 against
 *   1 239 313 accounted, **0.001 %** apart
 *
 * What contention DID cost is stated rather than buried: `user + sys` is within 1 % of the
 * 2026-08-25 run (864 s against 873 s) while `real` is 13 % longer, which is one foreign core
 * on an eight-core host almost exactly. The accounted total rose 12.8 %, of which the eight
 * new files are a few seconds. **So the values in the table are roughly a tenth hot, and a
 * later comparative reading against them must say so.** The derived artefacts are invariant
 * under that — which is what the four bullets above establish, and it is the only claim the
 * table has to support.
 *
 * **So the criterion for the NEXT retake under load is the set-diff of the derived slow set,
 * not the ratio.** A ratio is a fact about the host; the set is a fact about what the record
 * decides. The first attempt of this repair, on 2026-08-26 at 11:35, was discarded on the
 * ratio alone and that was the right call for a different reason — it also failed
 * `late-combine` and carried three failures. This one carries one, and it is
 * `slow-specs.node.test.ts` itself, the guard this retake exists to satisfy.
 *
 * ### What the discarded run bought, which is why it is recorded and not deleted
 *
 * `vocabulary.node.test.ts` failed it on seven occurrences, in the new Cloudflare sources, of
 * the term that guard's own case is named for — the one this tree bans because it reads as
 * cryptocurrency to a reviewer who greps. It is deliberately not spelled here: a guard that
 * greps cannot tell a quotation from a claim, and writing it would redden the guard from
 * inside the note that records it. That failure was not a contention casualty and would
 * otherwise have reached the commit.
 * `enrollment.node.test.ts` also failed, and was **verified in isolation rather than
 * assumed** — it passes alone at 1-minute load 22.84, so it was the peak's casualty. The
 * eleven skips are nine `elf-fixtures` cases skipping for absent ELF binaries, which is a
 * property of the checkout and not of the weather, plus two load-sensitive ones — so the
 * handoff's "2-4 skips" criterion was counting two populations as one and is superseded
 * along with the ratio.
 *
 * **The node rows are the accounted window**: `prepareDuration + collectDuration +
 * setupDuration + duration` per file, which is what step 3 below prescribes and which
 * includes the module's own import. **The `aot` rows are serial end-to-end deltas.** Both
 * are whole-file costs, so the two halves mean the same thing. See
 * {@link NODE_MEASUREMENT.date} for the three windows this run exposed and for why the
 * middle one — `collectedToEndMs`, which starts its clock after collection — is not what
 * this table records.
 *
 * ### The `aot` half retires step 3 BY CONSTRUCTION, and this is the note to read first
 *
 * `fileParallelism: false` means one file runs at a time. So a file's true span is the
 * delta from the previous file's end to its own end — end to end, hooks and import
 * included, with nothing attributed to nothing. **No solo re-runs, no boot-floor
 * subtraction, no selecting candidates by reading hook bodies**: step 3's manual half is
 * not merely unnecessary for this project, it cannot add anything, because the delta
 * already contains everything the wall clock contains.
 *
 * It also brings a check the manual method never had. The eleven derived spans **sum to
 * 1 181 599 ms against a measured wall clock of 1 181 610 ms** — an 11 ms closure. (The
 * rows below are rounded to the millisecond and add to 1 181 598; the closure figure is the
 * unrounded one.) That says the eleven deltas account for the whole run rather than each
 * merely looking plausible on its own, which is exactly what a set of separately-taken solo
 * figures cannot say: the 2026-08-11 pass's substituted figures summed to more than the run
 * they appeared in.
 *
 * **This does NOT extend to the `node` project.** Its 198 files run in parallel across
 * eight workers, so a delta between two file-end timestamps there is a measure of the
 * scheduler and not of a file. Step 3 applies to it unchanged — and, for the first time
 * since the split, was performed.
 *
 * | `aot` file | derived | reporter | factor |
 * |---|---|---|---|
 * | `elfconv-differential.node.test.ts` | 314 234 | 2 | 142 426x |
 * | `lift.node.test.ts` | 234 458 | 233 597 | 1x |
 * | `echo-guest.node.test.ts` | 197 083 | 347 | 568x |
 * | `elflift-wasi-port.node.test.ts` | 183 464 | 1 | 134 191x |
 * | `elflift-wasi-gate.node.test.ts` | 138 741 | 16 | 8 893x |
 * | `elflift-wasm-determinism.node.test.ts` | 76 097 | 75 749 | 1x |
 * | `cross-machine.node.test.ts` | 23 678 | 23 368 | 1x |
 * | `cli.node.test.ts` | 6 385 | 6 035 | 1x |
 * | `docker-gate.node.test.ts` | 4 330 | 4 191 | 1x |
 * | `wasi-preview1-surface.node.test.ts` | 3 012 | 5 | 575x |
 * | `scan.node.test.ts` | 116 | 2 | 54x |
 *
 * The eleventh is below this table's 300 ms listing floor and is therefore the one `aot`
 * file with no row of its own below.
 *
 * ### What step 3 found for the `node` project, which is not what it was expected to find
 *
 * A previous version of this docblock recorded a gap — the node rows were taken from
 * `--reporter=json` alone, and seven files that the 209-file layer had put above the cut
 * sat below it, with no way to tell instrument from weather. **The gap is closed, and the
 * answer is that the older reading was right**: all seven are above the cut on the
 * accounted window, and eleven more join them.
 *
 * The shadow is an **import** shadow rather than the hook shadow the procedure was written
 * for. `--reporter=json` brackets from the first case; `collectedToEndMs` brackets from the
 * end of collection; both therefore miss work a file does at **module scope**, and this
 * repository's guard specs do exactly that — they read the tree in top-level constants.
 * Sixteen files cross the cut on that difference, none crosses back, and the two extremes
 * are `opt-in-only-sources` at 5 ms reported against 2 083 accounted and `vocabulary` at 6
 * against 1 535.
 *
 * **A third source that shares no code with either instrument agrees, and it is the reason
 * to believe the sixteen rather than merely to prefer one column.** Eight of them were run
 * together as their own vitest invocation: `Test Files 8 passed`, `Duration 3.00s`,
 * `real 3.65  user 7.86  sys 1.73` — against a single-file boot floor of `Duration 0.332s`
 * on the same host minutes earlier. The reporter's total for those eight is **1 703 ms**,
 * which across parallel workers predicts a run barely above the floor; their accounted total
 * is **11 646 ms**, which predicts what was observed. And vitest's own default summary line
 * for that eight-file run reads **`import 9.43s`** — the same quantity `collectDuration`
 * measures, arrived at by vitest's own reporter rather than by ours, against our
 * **9 656 ms**. Two instruments and a summary line, 2.3 % apart.
 *
 * **The pre-first-case HOOK shadow, by contrast, is nearly absent in this project**, and
 * that is worth recording because it is the thing the procedure was built to catch: of the
 * 62 files the reporter puts at or above the cut, exactly one — `closed-fabric-agents`,
 * 11 685 reported against 26 641 accounted — differs by more than 10 % from a wall-clock
 * bracket taken after collection. In `tools/aot` the hook shadow is everything; in
 * `packages/**` it is one file. **Two projects, two different blind spots, one procedure
 * that catches both only because step 3 names all four fields rather than three.**
 *
 * ## The reds, attributed by measurement rather than by plausibility
 *
 * The `aot` run was green — **exit 0, 11 files / 240 tests passed.**
 *
 * The `node` run was not: **3 cases across 2 files**, and both are foreign to this table.
 *
 * - **`late-combine.node.test.ts`**, 2 cases — its own load-sited RPC margin, recorded as
 *   foreign three times before, most recently in
 *   `.planning/phases/phase-20-*\/20-09-SUMMARY.md`.
 * - **`coverage-agents.node.test.ts`**, 1 case — it snapshots `git status --porcelain`
 *   around itself and read `M .planning/BENCHMARK-RESULTS.md`, i.e. a concurrent agent's
 *   working-tree change to a file no part of this edit touches. Attributed by its own
 *   assertion text rather than by plausibility, and reproduced solo for the same reason.
 *
 * **`slow-specs.node.test.ts` PASSED in this run**, which is the difference between it and
 * the two runs before it: the table it checks had already been repaired when the run was
 * taken. `admission-agents` and `requirements-ledger` also passed, having failed in the
 * first node-alone run of the day.
 *
 * **`admission-agents` therefore has three readings and no verdict.** The 209-file layer
 * ruled it *"a one-shot reservation race rather than a contention threshold"* — *"the load
 * was the occasion; the missing retry is the cause"*. It then failed at 1-minute load 6.68
 * and passed at 5.20. Two greens and a red across one afternoon settle nothing; this is
 * written down so the next pass does not inherit a closed question that is open.
 *
 * ## Runs of this tree, for the comparison that makes a red attributable
 *
 * | run | `real` | `(user+sys)/real` | failures other than this guard |
 * |---|---|---|---|
 * | 2026-08-11 | 387.92 s | 1.36 | none |
 * | 2026-08-15 — previous table | 388.91 s | 1.45 | none |
 * | 2026-08-18, vocabulary pass (`2d8ec73`) | 472.08 s | 1.68 | 5 vocabulary findings, since fixed |
 * | 2026-08-18 | 362.54 s | 2.19 | `admission-agents` clause 1 |
 * | 2026-08-18, verification of that edit | 363.54 s | 2.17 | none — exit 0 |
 * | 2026-08-25, morning — 209 files, superseded by the split | 868.99 s | 1.12 | `job-entry-points`, `state-frontmatter` x2 |
 * | 2026-08-25, `--project node`, reporter only | 162.47 s | 5.37 | `late-combine` x2, `admission-agents`, `requirements-ledger` |
 * | 2026-08-25, verification of the split edit | 140.61 s | 5.96 | `late-combine` x2, `coverage-agents` |
 * | 2026-08-25 — **the `node` rows below**, both instruments | **163.21 s** | **5.35** | `late-combine` x2, `coverage-agents` |
 * | 2026-08-25 — **the `aot` rows below** | **1182.34 s** | **0.090** | none — exit 0 |
 *
 * The last four rows are not one population and their wall clocks are not comparable with
 * each other or with the six above them. 163.21 + 1182.34 also does not reconstruct 868.99:
 * the same eleven files cost 506 s inside the parallel run and 1 182 s serialised, which is
 * the price of the split and is discussed under the validation set below.
 *
 * ## Retaking this table: the obvious method is measurably wrong, and that is the defect
 *
 * **`--reporter=json` does not time a file. It times the file's cases.** A file's
 * `startTime` is stamped when its **first case begins**, not when the worker picks the
 * file up, so every millisecond spent before that first case — in a hook, or importing the
 * module — is attributed to nothing at all: not to the file, not to the run, nowhere.
 *
 * **The discriminator is positional, not structural**, and the distinction is the whole
 * point: *"does this file have a `beforeAll`"* is the wrong question, and answering it is
 * how a previous reading concluded that `lift.node.test.ts`'s span could not have come
 * from this reporter. Proved 2026-08-05 in a throwaway three-file project outside this
 * repository, three arms of one fixture each spending an identical 3 000 ms:
 *
 * | where the 3 000 ms sits | reported span | Sum of case durations | pre-first-case |
 * |---|---|---|---|
 * | `beforeAll` **above** the file's first case | **1 ms** | 1 | 3 608 |
 * | `beforeAll` in a describe **after** a case has run | **3 007 ms** | 2 | 526 |
 * | inside the case | **3 030 ms** | 3 030 | 639 |
 *
 * A hook above the first case is understated **3 000-fold**; the identical hook moved
 * below one case is reported exactly. That is a falsifiable comparison rather than an
 * assertion — had the reporter charged hook time to the file, arm one would have read
 * 3 000 ms too. **And the 2026-08-25 run adds the other half of the same defect**: work at
 * module scope is understated the same way and by the same mechanism, which is why step 3
 * names four fields and not three.
 *
 * ### So this is the procedure, and it is not optional
 *
 * 1. **Wait for a quiet host and record what was waited for.** Do not kill or signal
 *    another process; poll until it exits. Record the 1-minute load at start, peak and
 *    end where they are polled, and `/usr/bin/time -p`'s `real`/`user`/`sys` with
 *    `(user+sys)/real` beside them. **Record it even when nothing had to be waited for** —
 *    "the host was checked and was quiet" is a measurement, and the run that skipped taking
 *    it is the run that was discarded at ratio 0.48. **Record what was NOT polled too**:
 *    the 2026-08-25 runs have a start load and no peak, and saying so is what stops the
 *    209-file layer's peak being read as theirs.
 * 2. **Retake a whole project in one run.** Pinning new entries onto an old table makes it
 *    a blend of two runs and destroys the only property it has, which is that one person
 *    can reproduce it. Since the split there are two projects and therefore two runs, and
 *    the boundary between them is the only place a blend is allowed — never inside one.
 * 3. **Take the spans from the module lifecycle, not from the case stamps, and add ALL
 *    FOUR fields.** Attach a second reporter implementing `onTestModuleEnd` and record, per
 *    file, `prepareDuration + collectDuration + setupDuration + duration` from
 *    `TestModule.diagnostic()`. `duration` is documented as *"accumulated duration of all
 *    tests **and hooks** in the module"* and `collectDuration` as the module's import — so
 *    together they cover both halves of the blind spot by construction. Run it in the
 *    **same** run as `--reporter=json` so the two instruments can be compared without the
 *    weather changing between them.
 *    **Do not substitute a wall-clock bracket that starts later.** The same reporter also
 *    emits `collectedToEndMs`, which looks like a whole-file span and is not: its clock
 *    starts at `onTestModuleCollected`, so it excludes the import and it read `vocabulary`
 *    at **9 ms** against 1 535 accounted on the very run that measured both. `queuedToEndMs`
 *    is the bracket that does not exclude it — it sums to 1 098 581 against the accounted
 *    1 098 805, 0.02 % apart, and it is the independent check that the accounted figure is
 *    a real span rather than an accumulation artefact.
 *    **This step does not apply to the `aot` project**, whose serial execution makes an
 *    end-to-end delta the true span and gives a wall-clock closure as its own check — see
 *    the note above.
 * 4. **Re-derive `NODE_MEASUREMENT.files` independently**, at least twice and ideally by
 *    three routes that share no code — and **diff the lists, do not compare the counts.**
 *    Three equal counts over three different sets agree numerically and are wrong.
 *    **Re-derive; do not adjust.** The 2026-08-24 pass wrote `204 -> 203` by subtracting a
 *    file it had watched leave, which is a defensible-looking move that was wrong by five,
 *    because five had arrived while it was not counting.
 * 5. **Record how many files were compared and how many disagreed** in
 *    {@link NODE_MEASUREMENT.crossCheckedFiles} / `crossCheckDisagreed`, and the shadow
 *    population and its crossings in {@link NODE_MEASUREMENT.hookShadowCandidates} /
 *    `hookShadowDisagreed`, so that a later pass that skipped step 3 has to write a smaller
 *    number rather than merely not read a paragraph. **Both directions of that rule have now
 *    been exercised**: the pass that could not perform step 3 wrote 11 and 6 where the
 *    previous one had written 209 and 144, and the pass that performed it wrote 198 and 136.
 *
 * **Step 3 replaced a hand-selection on 2026-08-15, and the old text is worth keeping in
 * view because it explains what the replacement buys.** It read: find every file whose
 * `beforeAll`/`beforeEach` runs before its first case and does real work, then *"each one is
 * run alone under `/usr/bin/time -p` and the wall clock wins over the reporter"*, bracketed
 * by a trivial spec to subtract a ~1.01 s boot floor. That procedure was correct and it had
 * three costs the new one does not: it selected by **reading hook bodies**, so a file nobody
 * thought to look at kept a false span — and `vocabulary.node.test.ts`, which has no such
 * hook at all and hides 1.5 s in its imports, is the file that would have been missed; it
 * produced figures **out of run**, which the previous table's own note admits are *"not
 * commensurable with `wallClockMs`"* — two substituted files summed to more than the whole
 * run; and it cost a solo re-run of a 314 s file and a 200 s file, twice each, so it was
 * expensive enough to be skipped.
 *
 * ### What the cross-check found this time
 *
 * **All 209 files across the two projects were cross-checked**, by two different second
 * instruments: the module reporter for `node`, in the same run as `--reporter=json`, and
 * serial derivation for `aot`. Both instruments returned a row for every file and
 * `diagnostic()` threw on none.
 *
 * - `node`: **164 of 198** differ by more than 10 %, aggregate 979 703 ms reported against
 *   1 098 805 accounted — **10.8 %** unseen. Only 45 of the 164 involve a file at or above
 *   the cut, and only **16** change a file's side of it.
 * - `aot`: **6 of 11** differ, aggregate 343 313 against 1 181 599 — **70.9 %** unseen, of
 *   which **5** change a file's side of the cut.
 *
 * Two projects, two orders of magnitude apart in how much the reporter misses. See
 * {@link NODE_MEASUREMENT.crossCheckedFiles} and
 * {@link NODE_MEASUREMENT.hookShadowCandidates} for the counts as data.
 *
 * ### The validation set, and what it says about serialising the container specs
 *
 * The seven files the 2026-08-11 pass measured by hand remain the validation set, because
 * they are the reason to believe the other 202. Four are `aot` files and now carry a
 * derived figure; three are `node` files and carry an accounted one:
 *
 * | file | 2026-08-11 solo | 2026-08-25, 209-file run | 2026-08-25, the rows below |
 * |---|---|---|---|
 * | `tools/aot/elfconv-differential.node.test.ts` | 313 820 | 867 886 | **314 234** |
 * | `tools/aot/echo-guest.node.test.ts` | 199 870 | 745 434 | **197 083** |
 * | `tools/aot/elflift-wasi-gate.node.test.ts` | 138 160 | 564 801 | **138 741** |
 * | `tools/aot/wasi-preview1-surface.node.test.ts` | 800 | 3 728 | **3 012** |
 * | `packages/node/src/closed-fabric-agents.node.test.ts` | 16 640 | 19 542 | **26 641** |
 * | `packages/node/src/aot-dispatch.node.test.ts` | 3 670 | 5 248 | **10 302** |
 * | `packages/node/src/start-reporting.node.test.ts` | 580 | 795 | **1 442** |
 *
 * **Three of the four `aot` rows reproduce the hand-measured solo figure to within 1.5 %** —
 * +0.1 %, -1.4 % and +0.4 % — across two weeks, two methods and two host conditions. That
 * is the strongest evidence in this record that serial derivation is sound, and it was not
 * arranged: the solo figures were taken by a different procedure on 2026-08-11 and nothing
 * since has touched them. The fourth, `wasi-preview1-surface`, is a 3 s file whose
 * 2026-08-11 figure had a ~1 s boot floor subtracted from it, which is the case where the
 * subtraction dominates.
 *
 * **The three `node` rows all read HIGHER than their solo figures, and that is the CPU
 * contention measured elsewhere in this file rather than an instrument fault.** A solo run
 * has eight idle cores; these ran beside 197 other files at `(user+sys)/real` 5.35. The
 * stated criterion for step 3 — *"accounted tracks the solo figure, not the reporter's"* —
 * holds for `start-reporting` (96 reported, 1 442 accounted, 580 solo) and is ambiguous for
 * `closed-fabric-agents`, where accounted overshoots the solo figure by 1.6x while the
 * reporter undershoots it by 1.4x. **Ambiguous is written as ambiguous.**
 *
 * **And the middle column is the cost of contention, measured rather than argued.** Run in
 * parallel inside the 209-file project on the same day, the four `aot` files read 2.8x,
 * 3.8x, 4.1x and 1.2x their serial spans. The container work does not get faster when eight
 * workers ask for it at once; it gets slower and it stops being attributable. That is the
 * same fact the `aot` project's docblock records as five simultaneous suite-level failures,
 * seen from the timing side.
 *
 * **`start-reporting.node.test.ts` has stopped being a boundary case, and the record of it
 * changing sides is left in.** It was the file that first proved the shadow exists — 90 ms
 * reported against a real 765 ms — and it has read 974, 795 and 580 across earlier passes,
 * all below the cut, and **1 442** here. Whether the move is contention or instrument is not
 * separated: its reporter reading on this very run is 96 ms. What is not in doubt is that
 * 96 ms is wrong about it, which was always the point of listing it.
 *
 * ### There are no substituted entries, and there is no unlisted measured file
 *
 * Every row below comes from one of the two runs named above, and each row comes from
 * exactly one of them — no row blends the two, and no row is a solo re-run. Two previous
 * defects stay closed:
 *
 * - Six rows of the 2026-08-11 table carried a solo wall clock marked `// wall clock`, and
 *   its own note admitted they were **"not commensurable with `wallClockMs`"** —
 *   `elfconv-differential` at 313 820 and `echo-guest` at 199 870 summed to more than the
 *   whole 387 630 ms run they appeared in. A reader adding that table up got a number that
 *   could not be true of any single execution. There are none here: the `aot` rows sum
 *   within 11 ms of their own run's wall clock, and the `node` rows sum to 1 098 805 ms
 *   across eight parallel workers over 163 s, which is the concurrency and is stated.
 * - Six passes before 2026-08-15 each carried at least one file that was measured, was above
 *   the floor, and still could not be listed, because this table requires every path to be
 *   git-tracked while the file count comes from the filesystem. **This pass had zero
 *   untracked test files**, so the conflict did not arise. If this paragraph ever needs a
 *   sentence added to it, that is the same gap reopening.
 *
 * ### The one honest caveat of the accounted window
 *
 * `collectDuration` charges a module's import to the file that pays it, and files in the
 * same worker share a module cache. So a dependency imported by two specs is charged in
 * full to whichever ran first, and excluding that file from `test:unit` does not
 * necessarily save its collect time — a sibling may simply pay it instead. **This is not
 * measured and it is not modelled**; what can be said is the direction. It makes the
 * accounted figure an upper bound on what excluding a file saves, never a lower one, so it
 * errs the way this table has always chosen to err. Establishing the real saving would mean
 * measuring `test:unit`'s own import phase against the full run's, which nothing here does.
 *
 * ## An absolute millisecond cut is not reproducible, and this is the evidence
 *
 * The same rule applied to different runs of the same tree on the same machine selects a
 * different set each time:
 *
 * | run | 1-min load | files at or above 1 s |
 * |---|---|---|
 * | 2026-08-01, run 1 | 53 -> 108 | 29 |
 * | 2026-08-01, run 3 | 21 -> 42 | 36 |
 * | 2026-08-02 | 50 -> 115 -> 16 | 28 |
 * | 2026-08-03, run 2 | 7.41 -> 30.71 -> 5.75 | 40 |
 * | 2026-08-03, run 4 | 13.43 -> 59.60 -> 23.67 | 35 |
 * | 2026-08-04 | 5.76 -> 38.60 -> 10.44 | 37 |
 * | 2026-08-05, run 1 | 15.46 -> 109.21 -> 43.94 | 52 |
 * | 2026-08-05, run 2 | 9.32 -> 69.02 -> 12.02 | 53 |
 * | 2026-08-11 | 7.91 -> 64.98 -> 13.55 | 59 |
 * | 2026-08-15 | 5.92 -> 135.51 -> 9.12 | 70 |
 * | 2026-08-18 | 3.53 -> 43.03 -> 16.38 | 77 |
 * | 2026-08-25, morning — 209 files, accounted | 5.10 -> 32.21 -> 7.64 | 79 |
 * | 2026-08-25 — `node` 198 files, reporter | 6.68 | 62 |
 * | 2026-08-25 — `node` 198 files, **accounted** | 5.20 | **78** |
 * | 2026-08-25 — `aot` 11 files, derived | 18.95 | **10** |
 *
 * **The last three rows change instrument as well as population, so 78 + 10 against 79 is
 * not a like-for-like comparison and is not offered as one.** What the middle two rows DO
 * compare like for like is the instrument, on one project on one afternoon: 62 against 78,
 * sixteen files, all of them crossing upward.
 *
 * **Membership near the boundary is noise, and this pass measured the noise directly.** The
 * two node runs are 45 minutes apart on the same tree, and their reporter-derived sets of 62
 * are not the same 62: `strip-comments.node.test.ts` read 1 021 in the first and **999** in
 * the second — two milliseconds under — while `enrol-agent.test.ts` went 887 to **1 159**.
 * One file in, one file out, nothing edited in between. Inside the second run the two
 * instruments agree on all 62 exactly; between the two runs the weather moved two files.
 * **That is the whole argument in one measurement: the instrument is not the unstable part,
 * the boundary is.**
 *
 * The standing examples keep making the same point by moving again.
 * `named-refusal.node.test.ts` has read 1 726, then **996**, then 1 631, 1 691, 1 117, and
 * **2 619** here. `strip-comments.node.test.ts` read 1 400, then 959, 1 079, 1 073, 1 021,
 * and **1 035**. `egress-refusal` went 2 908 -> 1 039 -> 1 953 -> 1 793 -> 1 643 ->
 * **3 079**. None of the three was edited. `churn.test.ts` remains the sharpest case in the
 * record: 1134 ms, then 962, then exactly 1000, then 974, then 1002, then below the floor,
 * then 251, below the floor again, and **395** here. **So the list cannot be made to enforce
 * itself by re-timing** — a guard that re-measured would disagree with itself between runs,
 * and the only stable thing to check is structure. That is what
 * `packages/node/src/slow-specs.node.test.ts` does, and why it explicitly does not re-time
 * anything: it counts files, which is the one property of the project a quiet host and a
 * loaded one agree on.
 *
 * What *is* stable is the shape: a handful of files dominate by more than an order of
 * magnitude, and the marginal ~1 s files barely matter because vitest runs them in
 * parallel. Erring generous is therefore both safe and cheap — over-excluding costs
 * `test:unit` some coverage it was never the last word on, while under-excluding costs
 * the inner loop the thing it exists for. A bare `vitest run` and `npm run test:node`
 * both still see every file, so nothing becomes unreachable either way.
 *
 * ## What the cut buys
 *
 * The 88 excluded files are **99.1 %** of the 2 269.5 s this table lists (2 248.5 s), and
 * 78 of them are the `node` project's. `elfconv-differential` at 314.2 s, `lift` at
 * 234.5 s, `echo-guest` at 197.1 s and `elflift-wasi-port` at 183.5 s are **41 %** of it in
 * four files, and the reporter alone calls three of those four a 2 ms, a 1 ms and a 347 ms
 * file. At the other end the sixteen files the accounted window added are 22.7 s together —
 * 1 % of the total, and the reason to add them is not the seconds but that
 * `--reporter=json` would have kept them in the fast loop while printing 7.7 s for the
 * lot.
 *
 * ## Entries below the cut are listed too, on purpose
 *
 * Everything down to roughly 300 ms is here, so the neighbourhood of the boundary is
 * visible and a file that crosses it is a one-line diff against a recorded number rather
 * than a rediscovery. Faster files are omitted.
 *
 * **All 209 files of the two projects were measured, and the 77 omitted ones were measured
 * too** — the distinction matters, because "not in the table" has to keep meaning "fast"
 * rather than "nobody looked", which is the failure this whole file was rebuilt to prevent.
 *
 * ## Mechanism, where it was actually established
 *
 * Filename is not a usable signal and neither is the obvious mechanical proxy:
 * grepping for `node:child_process` or `docker` selects a different set —
 * `disclosure-gate` and `purity` spawn real processes and are fast, while
 * `transport-bounds` and `admission` import neither and are among the slowest. **What the
 * 2026-08-25 run added is a second mechanism with a real signal**: a spec that reads the
 * tree in top-level constants pays for it in `collectDuration`, and `vocabulary`,
 * `opt-in-only-sources` and `strip-comments` are all in the table for that reason and not
 * for anything their cases do. The mechanism notes below are only on the files where a pass
 * verified one. The rest are deliberately unannotated rather than guessed at.
 */
const MEASURED_NODE_SPANS: readonly (readonly [string, number])[] = [
  ['tools/aot/elfconv-differential.node.test.ts', 314_234],
  ['tools/aot/lift.node.test.ts', 234_458],
  ['tools/aot/echo-guest.node.test.ts', 197_083],
  ['tools/aot/elflift-wasi-port.node.test.ts', 183_464],
  ['tools/aot/elflift-wasi-gate.node.test.ts', 138_741],
  ['packages/node/src/admission-agents.node.test.ts', 104_662],
  ['packages/node/src/discovery-agents.node.test.ts', 82_827],
  ['tools/aot/elflift-wasm-determinism.node.test.ts', 76_097],
  // Retaken 2026-11-24 (47-GAPS B26, B29, B30): 63 601 -> 72 993 ms. B26 added two cases and
  // changed `does not retry`, B29 added a 15 s-bounded count, B30 added one case (about 1.2 s).
  // Module-lifecycle instrument (`prepare + collect + setup + duration` off
  // `TestModule.diagnostic()`), three solo runs back to back, recorded at the median; 73 015,
  // 72 993 and 72 930 ms. 1-minute load 18 to 28 on 32 cores (other processes), `real` 74.07 to
  // 74.21 s at `(user+sys)/real` 0.57. A solo reading, not a lane one: the other rows came from
  // a whole-project run. Retaken again 2026-11-24 (47-GAPS B34, one case, about 1 s): 72 993 ->
  // 73 566 ms by the same instrument, three solo runs, 73 621, 73 566 and 73 565; 1-minute load
  // 14 to 16 on 32 cores, `real` 74.66 to 74.72 s at `(user+sys)/real` 0.57.
  // Retaken 2026-11-26 (47.2-GAPS G9, 47.2-10): 73 566 -> 73 097 ms. 47.2-06c moved its B26 case
  // from a 4.5 s TCP hop to a hold released on the gate's refusal. Same instrument, three solo runs
  // back to back at `e446daca`, recorded at the median; 73 096, 73 097 and 73 176 ms.
  // 1-minute load 12.7 to 13.4 on 32 cores (other projects' jobs), `real` 74.17, 74.40 and 74.17 s
  // at `(user+sys)/real` 0.57.
  ['packages/node/src/enrol-through-a-closed-door.node.test.ts', 73_097],
  ['packages/node/src/sovereign-arm.node.test.ts', 61_788],
  ['packages/node/src/enrollment.node.test.ts', 48_300],
  ['packages/node/src/tree-reduce-agents.node.test.ts', 43_318],
  ['packages/node/src/quorum-agents.node.test.ts', 41_792],
  ['packages/node/src/closed-fabric-agents.node.test.ts', 41_559],
  ['packages/node/src/auto-tls.node.test.ts', 40_146],
  ['packages/node/src/relay-admission.node.test.ts', 37_531],
  // Added 2026-11-20 (Phase 47, plan 03, APP-01). Module-lifecycle instrument
  // (`prepare + collect + setup + duration` off `TestModule.diagnostic()`), three solo runs on
  // a 32-core host: 12 302, 11 514 and 12 480 ms, recorded at the median. 1-minute load 14.04
  // at the start and 20.34 at the end (load/core 0.44 to 0.64; peak not polled), `real` 13.82,
  // 12.66 and 14.00 s at `(user+sys)/real` 0.77, 0.73 and 0.79. The file starts up to three
  // real `FabricNode`s per case, one of them an enrolment provider, and two cases wait out an
  // RPC timeout on purpose, so the cost is real-node wall clock rather than CPU. A second
  // reader (vitest `Duration`, three solo runs at load/core about 0.2) gave 11 210, 11 370 and
  // 11 500 ms. Either way it clears `SLOW_CUTOFF_MS` about elevenfold.
  // Retaken 2026-11-23 (Phase 47, plan 23, the gate): 12 302 -> 29 800 ms. Module-lifecycle
  // instrument (`prepare + collect + setup + duration` off `TestModule.diagnostic()`), three solo
  // runs back to back on a 32-core host, recorded at the median; 29 032, 31 722 and 29 800 ms.
  // 1-minute load 18.8 to 25.9, `real` 30.32, 33.52 and 31.20 s at `(user+sys)/real` 0.40, 0.48 and
  // 0.42, so most of it is waiting (bounded drains and timeouts), not CPU. The full node lane read
  // 35 400 ms. 47-GAPS A5, A6, B10 and B11 (47-24) added cases after the 12 302 ms row; this
  // replaces it.
  // Retaken 2026-11-26 (47.2-GAPS G9, 47.2-10): 29 800 -> 36 268 ms. 47.2-06d added `[G3]` and
  // 47.2-06e added `[G10]`. Same instrument, three solo runs back to back, recorded at the median;
  // 36 548, 36 198 and 36 268 ms. 1-minute load 12.6 to 13.2 on 32 cores, `real` 37.63, 37.28 and
  // 37.34 s at `(user+sys)/real` 0.32. 47.2-06d's six lanes read 35 611-37 539 ms.
  ['packages/node/src/app-endpoint.node.test.ts', 36_268],
  ['packages/node/src/reachability.node.test.ts', 34_678],
  ['packages/node/src/enrollment-cost.node.test.ts', 32_964],
  ['packages/node/src/enrolment-needs-no-reservation.node.test.ts', 31_776],
  ['packages/node/src/bench-attestation.node.test.ts', 31_534],
  ['packages/node/src/peer-dial.node.test.ts', 31_141],
  ['packages/node/src/coverage-agents.node.test.ts', 30_706],
  // Added 2026-11-22 (Phase 47, plan 12, CAP-04). The file was a unit file (47-01, about 530 ms)
  // until this plan added two real-node blocks: a provider and four enrolling `FabricNode`s,
  // and the production pinned port against the loopback harness. vitest `Duration`, five solo
  // runs back to back: 3 190, 6 610, 8 120, 8 270 and 9 920 ms, recorded at the median. Machine
  // load averages 18 to 19 on 32 cores throughout (another project's processes), `real` 4.23 to
  // 10.92 s at `(user+sys)/real` 1.31 down to 0.55, so the spread is the host, not the file.
  // Even the quietest reading clears `SLOW_CUTOFF_MS` threefold.
  // Retaken 2026-11-23 (Phase 47, plan 23, the gate): 8 120 -> 29 923 ms. Module-lifecycle
  // instrument (`prepare + collect + setup + duration` off `TestModule.diagnostic()`), three solo
  // runs back to back on a 32-core host, recorded at the median; 27 510, 29 923 and 32 043 ms.
  // 1-minute load 18.1 to 25.9 (load/core 0.57 to 0.81), `real` 28.78, 31.20 and 33.50 s at
  // `(user+sys)/real` 1.13, 1.12 and 1.13. The full node lane of the same day read 53 924 ms at
  // load 17.7 to 44.4. 47-13, 47-16 and 47-19 added real-node blocks (success criteria 1 and 2, the
  // one-service block) after the 8 120 ms row was taken, and each recorded it stale.
  ['packages/node/src/reach-fetch.node.test.ts', 29_923],
  // Retaken 2026-11-26 (47.2-10, 47.2-GAPS G2): 6 385 -> 38 570 ms. G2 added two cases, one of
  // which builds a static hello ELF in the elfconv image and lifts it until `docker ps` shows its
  // container. Module-lifecycle instrument, three solo runs back to back in `--project aot` at
  // `1545e90f`, recorded at the median; 47 002, 28 561 and 38 570 ms. 1-minute load 23.6 to 33.9
  // on 32 cores (other projects' jobs), `real` 50.06, 30.57 and 40.66 s at `(user+sys)/real` 0.29,
  // 0.54 and 0.43: mostly waiting on the container build. Wide, and docker-dependent.
  // Retaken 2026-11-26 (47.2-11, 47.2-GAPS G16): 38 570 -> 26 757 ms. G16 added two cases, each
  // a fixture spec in its own vitest process with a stub docker. Same instrument, three solo runs
  // back to back in `--project aot` at the G16 commit, recorded at the median; 27 565, 26 757 and
  // 26 741 ms. 1-minute load 20.7 to 23.8 on 32 cores (other projects' jobs), `real` 28.91, 28.07
  // and 28.16 s. Lower than 47.2-10's wide median with two cases more, so it reads the container
  // build's variance, not the new cases.
  ['tools/aot/cli.node.test.ts', 26_757],
  ['packages/node/src/late-combine.node.test.ts', 24_187],
  ['tools/aot/cross-machine.node.test.ts', 23_678],
  // Retaken 2026-11-23 (Phase 47, plan 23, the gate): 16 724 -> 21 363 ms. Module-lifecycle
  // instrument (`prepare + collect + setup + duration` off `TestModule.diagnostic()`), three solo
  // runs back to back on a 32-core host, recorded at the median; 20 367, 21 363 and 27 647 ms, in
  // `--project agents` (the file's lane since 47-GAPS A14). 1-minute load 19.1 to 28.0, `real`
  // 21.59, 22.82 and 28.80 s at `(user+sys)/real` 1.40, 1.39 and 1.30. 47-18 added three cases that
  // start several agents after the 16 724 ms row.
  ['packages/node/src/agent-handshake.node.test.ts', 21_363],
  ['packages/node/src/orphan-leash.node.test.ts', 20_845],
  ['packages/node/src/signed-artifact.node.test.ts', 19_818],
  ['packages/browser/src/colouring-surface.node.test.ts', 19_744],
  ['packages/node/src/two-process.node.test.ts', 18_726],
  ['packages/node/src/sovereignty-placement.node.test.ts', 17_810],
  ['packages/node/src/admission.node.test.ts', 17_045],
  ['packages/node/src/certificate-verification.node.test.ts', 16_577],
  ['packages/node/src/speculation-agents.node.test.ts', 15_972],
  // Retaken 2026-11-26 (47.2-GAPS G9, 47.2-10): 13 344 -> 14 585 ms. 47.2-06c added the forced
  // out-of-budget case. Module-lifecycle instrument (`prepare + collect + setup + duration` off
  // `TestModule.diagnostic()`), three solo runs back to back, recorded at the median; 14 585,
  // 14 610 and 14 560 ms. 1-minute load 12.9 to 13.4 on 32 cores, `real` 15.65-15.68 s at
  // `(user+sys)/real` 0.85.
  ['packages/node/src/enrolment-residual.node.test.ts', 14_585],
  ['packages/node/src/peer-gate.node.test.ts', 13_604],
  ['packages/node/src/dht-registration.node.test.ts', 13_363],
  ['packages/node/src/transport-bounds.node.test.ts', 13_231],
  ['packages/node/src/churn-agents.node.test.ts', 12_552],
  ['packages/node/src/owner-domain-agents.node.test.ts', 12_482],
  // Added 2026-11-23 (Phase 47, plan 23, the gate). Unlisted, so it was in `test:unit`, and it read
  // above the cut in the full node lane and in a shared 19-file invocation, so it was re-read
  // alone. Module-lifecycle instrument (`prepare + collect + setup + duration` off
  // `TestModule.diagnostic()`), three solo runs back to back on a 32-core host, recorded at the
  // median; 13 052, 12 459 and 11 865 ms. 1-minute load 17.5 to 26.8, `real` 13.13 to 14.60 s at
  // `(user+sys)/real` about 1.08. Not edited in Phase 47 unless a note above says so; why it is
  // slow was not looked into.
  ['packages/cloudflare/src/worker.test.ts', 12_459],
  ['packages/node/src/provider-expiry.node.test.ts', 11_750],
  ['packages/node/src/bench-process-ladder.node.test.ts', 11_708],
  // Added 2026-11-23 (Phase 47, plan 23, the gate). Unlisted, so it was in `test:unit`, and it read
  // above the cut in the full node lane and in a shared 19-file invocation, so it was re-read
  // alone. Module-lifecycle instrument (`prepare + collect + setup + duration` off
  // `TestModule.diagnostic()`), three solo runs back to back on a 32-core host, recorded at the
  // median; 13 017, 11 352 and 11 318 ms. 1-minute load 17.9 to 26.0, `real` 12.90 to 14.85 s at
  // `(user+sys)/real` about 0.55. Not edited in Phase 47 unless a note above says so; why it is
  // slow was not looked into.
  ['packages/node/src/keychain-dek.node.test.ts', 11_352],
  // Added 2026-11-23 (Phase 47, plan 23, the gate). Unlisted, so it was in `test:unit`, and it read
  // above the cut in the full node lane and in a shared 19-file invocation, so it was re-read
  // alone. Module-lifecycle instrument (`prepare + collect + setup + duration` off
  // `TestModule.diagnostic()`), three solo runs back to back on a 32-core host, recorded at the
  // median; 10 905, 11 190 and 11 640 ms. 1-minute load 17.5 to 26.8, `real` 13.02 to 14.12 s at
  // `(user+sys)/real` about 0.96. Not edited in Phase 47 unless a note above says so; why it is
  // slow was not looked into.
  ['packages/cloudflare/src/hosted-seed-sealed.node.test.ts', 11_190],
  // Added 2026-11-23 (Phase 47, plan 23, the gate). Unlisted, so it was in `test:unit`, and it read
  // above the cut in the full node lane and in a shared 19-file invocation, so it was re-read
  // alone. Module-lifecycle instrument (`prepare + collect + setup + duration` off
  // `TestModule.diagnostic()`), three solo runs back to back on a 32-core host, recorded at the
  // median; 13 854, 7 007 and 10 979 ms. 1-minute load 17.8 to 22.7, `real` 8.13 to 15.14 s at
  // `(user+sys)/real` 0.23 to 0.30, so it waits (it runs `git` and the hook in fake roots) and its
  // spread is the host's disk, not the file. Not edited in Phase 47 unless a note above says so;
  // why it is slow was not looked into.
  ['packages/node/src/git-flow-rules.node.test.ts', 10_979],
  // Retaken 2026-11-23 (Phase 47, plan 23, the gate): 8 107 -> 10 462 ms. Module-lifecycle
  // instrument (`prepare + collect + setup + duration` off `TestModule.diagnostic()`), three solo
  // runs back to back on a 32-core host, recorded at the median; 9 746, 15 321 and 10 462 ms.
  // 1-minute load 18.8 to 28.3, `real` 11.05, 17.11 and 11.74 s at `(user+sys)/real` 1.45, 1.19 and
  // 1.36. The full node lane read 24 391 ms. 47-17 added a five-node case after the 8 107 ms row.
  ['packages/node/src/fabric-node.node.test.ts', 10_462],
  // Retaken 2026-11-23 (Phase 47, plan 23, the gate): 495 -> 10 237 ms. Module-lifecycle instrument
  // (`prepare + collect + setup + duration` off `TestModule.diagnostic()`), three solo runs back to
  // back on a 32-core host, recorded at the median; 10 086, 10 387 and 10 237 ms. 1-minute load
  // 17.2 to 18.6, `real` 11.42 to 11.63 s at `(user+sys)/real` 1.10. **It crosses the cut: the row
  // read 495 ms**, so the file was in `test:unit`. Its `(user+sys)/real` near 1 says it is CPU, not
  // waiting; this file was not edited in Phase 47, and why it got slower was not looked into.
  ['packages/node/src/identity-store.node.test.ts', 10_237],
  // Retaken 2026-11-24 (47-GAPS B32, two cases on a real thread, about 3.3 s): 3 359 -> 12 409
  // ms. The old row predates 47-GAPS A23's two-server rewrite of the SCHED-06 case (its 4.5 s
  // arm and two warm-ups), which was not retaken then. Module-lifecycle instrument (`prepare +
  // collect + setup + duration` off `TestModule.diagnostic()`), three solo runs back to back,
  // median; 12 402, 12 409 and 12 435 ms. 1-minute load 16 to 18 on 32 cores, `real` 13.49 to
  // 13.51 s at `(user+sys)/real` 1.13.
  // Retaken again the same day: its cold-thread control now waits for an order, not a 3 s
  // deadline, 12 409 -> 10 050 ms; three solo runs 10 016, 10 050 and 10 050, load 18.9 to 19.3,
  // `real` 11.22 to 11.28 s at `(user+sys)/real` 1.21.
  ['packages/node/src/execution-deadline.node.test.ts', 10_050],
  ['packages/node/src/trust-anchors.node.test.ts', 9_189],
  ['packages/node/src/capability-dispatch.node.test.ts', 9_091],
  ['packages/node/src/result-signature.node.test.ts', 9_043],
  ['packages/node/src/switch-observation.node.test.ts', 8_957],
  ['packages/node/src/aot-dispatch.node.test.ts', 8_873],
  ['packages/node/src/reservation-exhaustion.node.test.ts', 7_459],
  ['packages/node/src/sovereign-aggregation.node.test.ts', 7_231],
  ['packages/node/src/duty-cycle.node.test.ts', 6_327],
  ['packages/node/src/bench-fabric.node.test.ts', 5_931],
  // Added 2026-11-22 (Phase 47, plan 14, APP-02). Module-lifecycle instrument (`prepare + collect
  // + setup + duration` off `TestModule.diagnostic()`), three solo runs on a 32-core host: 4 001,
  // 3 889 and 3 908 ms, recorded at the median. 1-minute load 17.81 to 18.51 across them (load/core
  // about 0.57), `real` 5.16, 5.13 and 5.13 s at `(user+sys)/real` 1.07 each. The file starts two
  // real `FabricNode`s per real-node case, one of them an enrolment provider, so it clears
  // `SLOW_CUTOFF_MS` about fourfold.
  // Retaken 2026-11-23 (Phase 47, plan 23, the gate): 3 908 -> 5 805 ms. Module-lifecycle
  // instrument (`prepare + collect + setup + duration` off `TestModule.diagnostic()`), three solo
  // runs back to back on a 32-core host, recorded at the median; 5 292, 6 262 and 5 805 ms.
  // 1-minute load 19.0 to 28.3, `real` 6.59, 7.47 and 7.03 s. The full node lane read 7 906 ms.
  // 47-24 made every teardown here run a stop drain after the 3 908 ms row.
  ['packages/node/src/host-runtime.node.test.ts', 5_805],
  ['packages/node/src/peer-verifier.node.test.ts', 5_446],
  ['packages/node/src/discover-arm.node.test.ts', 5_031],
  // Added 2026-11-23 (Phase 47, plan 23, the gate). Unlisted, so it was in `test:unit`, and it read
  // above the cut in the full node lane and in a shared 19-file invocation, so it was re-read
  // alone. Module-lifecycle instrument (`prepare + collect + setup + duration` off
  // `TestModule.diagnostic()`), three solo runs back to back on a 32-core host, recorded at the
  // median; 4 850, 7 656 and 4 825 ms. 1-minute load 18.2 to 23.8, `real` 6.13 to 9.00 s. Not
  // edited in Phase 47 unless a note above says so; why it is slow was not looked into.
  ['packages/cloudflare/src/hosted-keychain-dek.node.test.ts', 4_850],
  ['packages/libp2p/src/certificate-renewal-loop.test.ts', 4_766],
  ['packages/node/src/checkpoint-agents.node.test.ts', 4_633],
  // Retaken 2026-11-23 (Phase 47, plan 23, the gate): 506 -> 4 458 ms. Module-lifecycle instrument
  // (`prepare + collect + setup + duration` off `TestModule.diagnostic()`), three solo runs back to
  // back on a 32-core host, recorded at the median; 3 325, 4 693 and 4 458 ms. 1-minute load 17.1
  // to 18.5, `real` 4.65 to 5.82 s. **It crosses the cut: the row read 506 ms.** 47-GAPS A14
  // (`794ec196`) measured two Argon2id seals as 87% of a 5.6 s lane case, which is consistent with
  // this reading.
  ['packages/node/src/fs-blockstore.node.test.ts', 4_458],
  ['tools/aot/docker-gate.node.test.ts', 4_330],
  // Retaken 2026-11-23 (Phase 47, plan 23, the gate): 468 -> 4 217 ms. Module-lifecycle instrument
  // (`prepare + collect + setup + duration` off `TestModule.diagnostic()`), three solo runs back to
  // back on a 32-core host, recorded at the median; 4 385, 4 107 and 4 217 ms. 1-minute load 17.2
  // to 18.6, `real` 5.36 to 5.61 s at `(user+sys)/real` about 1.16. **It crosses the cut: the row
  // read 468 ms.** Not edited in Phase 47; the cause was not looked into.
  ['packages/cloudflare/src/hosted-identity.test.ts', 4_217],
  ['packages/node/src/node-records.node.test.ts', 3_823],
  ['packages/core/src/sealed-secret.test.ts', 3_576],
  // Added 2026-11-23 (Phase 47, plan 23, the gate). Unlisted, so it was in `test:unit`, and it read
  // above the cut in the full node lane and in a shared 19-file invocation, so it was re-read
  // alone. Module-lifecycle instrument (`prepare + collect + setup + duration` off
  // `TestModule.diagnostic()`), three solo runs back to back on a 32-core host, recorded at the
  // median; 3 952, 3 368 and 3 532 ms. 1-minute load 18.2 to 22.7, `real` 4.55 to 5.28 s. Not
  // edited in Phase 47 unless a note above says so; why it is slow was not looked into.
  ['packages/node/src/relayed-budget.node.test.ts', 3_532],
  ['packages/node/src/reachability-guard.node.test.ts', 3_483],
  // Added 2026-09-13 (Phase 33, plan 03). Measured solo, `tests` phase only, on a host its
  // own banner called OVERSUBSCRIBED (load/core 5.60-5.95 against the 4.00 ceiling) —
  // readings clustered 3 233-3 998 ms across three solo runs at different load levels, which
  // this file's own convention says to treat as void for a PRECISE figure. Recorded anyway,
  // at the LOWEST of the three readings rather than invented, because the classification
  // question — does this clear `SLOW_CUTOFF_MS` — does not turn on which reading is used:
  // every one of the three is more than 3x the cutoff. The file spawns a real `tsc` five
  // times (`jurisdiction-closed.node.test.ts`'s own `beforeAll`), so the cost is real
  // compiler process overhead and not primarily CPU contention — worth re-measuring on a
  // quiet host for precision, not for the slow/fast verdict.
  ['packages/cloudflare/src/jurisdiction-closed.node.test.ts', 3_233],
  ['packages/node/src/egress-refusal.node.test.ts', 3_146],
  ['packages/node/src/provider-answering.node.test.ts', 3_142],
  ['packages/node/src/sovereign-at-rest.node.test.ts', 3_026],
  ['tools/aot/wasi-preview1-surface.node.test.ts', 3_012],
  ['packages/node/src/relay-discovery.node.test.ts', 2_996],
  ['packages/node/src/combine-signature.node.test.ts', 2_885],
  ['packages/node/src/hosted-tier-deploy.node.test.ts', 2_823],
  ['packages/node/src/egress-manifest.node.test.ts', 2_746],
  ['packages/node/src/node-enrollment.node.test.ts', 2_705],
  ['packages/demo/src/kernel.test.ts', 2_623],
  ['packages/node/src/named-refusal.node.test.ts', 2_201],
  // Added 2026-11-23 (Phase 47, plan 23, the gate). Unlisted, so it was in `test:unit`, and it read
  // above the cut in the full node lane and in a shared 19-file invocation, so it was re-read
  // alone. Module-lifecycle instrument (`prepare + collect + setup + duration` off
  // `TestModule.diagnostic()`), three solo runs back to back on a 32-core host, recorded at the
  // median; 3 752, 1 852 and 2 100 ms. 1-minute load 17.7 to 21.5, `real` 3.14 to 5.29 s. Not
  // edited in Phase 47 unless a note above says so; why it is slow was not looked into.
  ['packages/cloudflare/src/hosted-enrolment.test.ts', 2_100],
  ['packages/node/src/relaying.node.test.ts', 2_025],
  ['packages/node/src/sovereign-block-refusal.node.test.ts', 1_981],
  ['packages/node/src/opt-in-only-sources.node.test.ts', 1_968],
  ['packages/node/src/job-entry-points.node.test.ts', 1_834],
  ['packages/node/src/issuance-rate.node.test.ts', 1_828],
  ['packages/node/src/bench-admission.node.test.ts', 1_684],
  ['packages/node/src/rendezvous-wire.node.test.ts', 1_662],
  ['packages/node/src/platform-geolocation.node.test.ts', 1_592],
  ['packages/node/src/node-identity.node.test.ts', 1_503],
  // Added 2026-09-13 (Phase 33, plan 04). NOT measured the way every entry above it was —
  // the host was extremely oversubscribed for the whole of this session (load average
  // 37-105 against an 8-core ceiling, `uptime` read directly rather than inferred), so no
  // single absolute reading here would mean anything. Measured as a COMPARATIVE DELTA
  // instead, on `CLAUDE.md`'s own "prefer a comparative reading" rule: three back-to-back
  // solo pairs of [this file] minus [`disclosure-gate.node.test.ts`, a fast file with no
  // top-level tree read, as the shared-startup baseline] gave wall-clock deltas of 1_480,
  // 1_650 and 2_090 ms, and `user`-time deltas of 1_100, 1_030 and 1_240 ms — the CPU-time
  // reading is the one this file's own convention says to trust on a contended host, and
  // all three clustered inside 1.0-1.2 s regardless of the wall-clock spread. Recorded at
  // the LOWEST wall-clock reading, same convention `jurisdiction-closed.node.test.ts`'s
  // entry used: the number is provisional, but three independent readings agree on the
  // one thing that matters here, which is that this file clears `SLOW_CUTOFF_MS` and does
  // NOT belong in the unit lane. The mechanism is the one `vocabulary.node.test.ts`'s own
  // entry names: a spec that reads the tracked tree in a top-level constant pays for it in
  // `collectDuration`, which this file's own `scanRepository()` call does. Worth
  // re-measuring on a quiet host for precision, not for the slow/fast verdict.
  ['packages/node/src/location-claims.node.test.ts', 1_480],
  ['packages/node/src/start-unwind.node.test.ts', 1_322],
  ['packages/node/src/relayed-job.node.test.ts', 1_317],
  ['packages/core/src/enrollment.test.ts', 1_288],
  ['packages/cloudflare/src/hosted-libp2p.node.test.ts', 1_263],
  ['packages/node/src/vocabulary.node.test.ts', 1_259],
  // Added 2026-11-23 (Phase 47, plan 23, the gate). Unlisted, so it was in `test:unit`, and it read
  // above the cut in the full node lane and in a shared 19-file invocation, so it was re-read
  // alone. Module-lifecycle instrument (`prepare + collect + setup + duration` off
  // `TestModule.diagnostic()`), three solo runs back to back on a 32-core host, recorded at the
  // median; 1 367, 1 201 and 1 232 ms. 1-minute load 18.3 to 22.6, `real` 2.38 to 2.70 s. It runs
  // `vitest list` for two projects (47-GAPS A14), and it clears the cut by little, so it is the
  // boundary case this table's docblock warns about. Not edited in Phase 47 unless a note above
  // says so; why it is slow was not looked into.
  ['packages/node/src/agent-lane-census.node.test.ts', 1_232],
  ['packages/node/src/start-reporting.node.test.ts', 1_213],
  ['packages/node/src/strip-comments.node.test.ts', 1_175],
  ['packages/node/src/disclosure-gate.node.test.ts', 1_156],
  ['packages/node/src/datastore-persistence.node.test.ts', 1_152],
  ['packages/net/src/enrol-agent.test.ts', 1_018],
  ['packages/node/src/enrollment-dos.node.test.ts', 991],
  ['packages/node/src/requirements-ledger.node.test.ts', 911],
  ['packages/core/src/job/submit.test.ts', 901],
  ['packages/node/src/acceptance-traceability.node.test.ts', 864],
  ['packages/net/src/provider-merge.test.ts', 802],
  ['packages/browser/src/funnel-probe.test.ts', 731],
  ['packages/net/src/discovery.test.ts', 719],
  ['packages/node/src/purity.node.test.ts', 675],
  ['packages/node/src/primes-reduce.node.test.ts', 657],
  ['packages/node/src/check-copy.node.test.ts', 656],
  ['packages/net/src/discover-candidates.test.ts', 640],
  // Retaken 2026-11-23 (Phase 47, plan 23, the gate): 316 -> 603 ms. Module-lifecycle instrument
  // (`prepare + collect + setup + duration` off `TestModule.diagnostic()`), three solo runs back to
  // back on a 32-core host, recorded at the median; 603, 619 and 582 ms. 1-minute load 17.1 to
  // 18.3, `real` 1.77 to 1.92 s. Still under the cut; it read 1 335 ms in a shared 19-file
  // invocation and 1 540 ms in the loaded full lane, so it was re-read alone.
  ['packages/node/src/one-crypto-implementation.node.test.ts', 603],
  ['packages/net/src/reduce-job.test.ts', 602],
  ['packages/node/src/seed-enrollment-provider.node.test.ts', 556],
  ['packages/node/src/mutation-guard.node.test.ts', 549],
  ['packages/node/src/pi-reduce.node.test.ts', 512],
  ['packages/core/src/ed25519-backend.test.ts', 501],
  ['packages/net/src/sovereign-execution.test.ts', 499],
  ['packages/node/src/fs-issuance.node.test.ts', 479],
  ['packages/net/src/reduce-sovereign.test.ts', 474],
  ['packages/node/src/certificate-cache.node.test.ts', 471],
  ['packages/node/src/commit-scope.node.test.ts', 469],
  ['packages/node/src/machine-claim-guard.node.test.ts', 451],
  ['packages/core/src/discovery.test.ts', 429],
  ['packages/net/src/capability-authorizer.test.ts', 415],
  ['packages/net/src/sovereign-egress.test.ts', 414],
  ['packages/net/src/capability-dispatch.test.ts', 413],
  ['packages/aot/src/wasi-executor.test.ts', 411],
  ['packages/libp2p/src/dht-record-index.test.ts', 407],
  ['packages/aot/src/elf-fixtures.node.test.ts', 406],
  ['packages/libp2p/src/dht-registration.test.ts', 401],
  ['packages/net/src/combine.test.ts', 391],
  ['packages/net/src/distributed.test.ts', 370],
  ['packages/net/src/start-report.test.ts', 360],
  ['packages/node/src/checkpoint-optout-scope.node.test.ts', 356],
  ['packages/aot/src/wasi-real.node.test.ts', 350],
  ['packages/libp2p/src/dht-record-sweep.test.ts', 342],
  ['packages/net/src/churn.test.ts', 342],
  ['packages/node/src/slow-specs.node.test.ts', 338],
  ['packages/libp2p/src/relay-service.test.ts', 335],
  ['packages/net/src/enrol-protocol.test.ts', 328],
  ['packages/node/src/constants.node.test.ts', 318],
  ['packages/aot/src/admission.test.ts', 318],
  ['packages/libp2p/src/identity.test.ts', 304],
]

/**
 * The `node` specs that dominate its wall clock, excluded by `test:unit`.
 *
 * Derived, never edited by hand. To change what is excluded, re-measure and update
 * `MEASURED_NODE_SPANS`; to change the rule, change `SLOW_CUTOFF_MS`.
 */
const SLOW_NODE_SPECS: readonly string[] = MEASURED_NODE_SPANS.filter(
  ([, ms]) => ms >= SLOW_CUTOFF_MS,
).map(([path]) => path)

/**
 * Switched here rather than on the command line because vitest 4.1.10's
 * `--exclude` flag does not do what `--help` says once `projects` are configured.
 * Measured: `--project node --exclude 'tools/aot/lift.node.test.ts'` ran all 74
 * files unchanged, and `--exclude '**\/*.node.test.ts'` *raised* the count to 75
 * and pulled the browser specs into the Node environment — it replaces a project's
 * own `exclude` instead of adding to it. A `test:unit` built on that flag would
 * silently run the full set and still print green.
 */
const UNIT_ONLY = process.env['O2_UNIT_ONLY'] === '1'

/**
 * The specs that start real agent processes, collected by the `agents` project — 47-GAPS A14,
 * owner ruling 2026-11-22 (option 2: a serial lane for them).
 *
 * **The rule, stated once:** a `packages/<pkg>/src/**` `.node.test.ts` file belongs here when
 * its source starts an agent process, which is read as either of two things:
 * - it resolves `./bin/agent.ts` with `new URL(…, import.meta.url)` **and** calls `spawn(`;
 * - it imports `processFabric` from `./bench-fabric.ts`, which spawns `bin/agent.ts` itself.
 *
 * Derived from the tree every time the config loads, never listed by hand, so a new spec
 * that spawns agents lands here without anyone remembering to add it.
 *
 * **Checked against a measurement, 2026-11-22.** Every `node` spec was run alone with a
 * preload that logged each `child_process` spawn naming a `bin/*.ts` script: 30 files
 * started `bin/agent.ts`, and this rule selects those 30 and one more,
 * `aot-dispatch.node.test.ts`, whose cases spawn two agents and were skipped on that host (no
 * elfconv image). No file the measurement saw is missed. `agent-lane-census.node.test.ts`
 * holds the rule against what vitest actually collects in both lanes.
 *
 * **Why a lane, measured** (47-GAPS-4-REPORT.md, A14). These specs are correct and slow only
 * when the disk is: an agent waits on its own datastore writes, so under another process's
 * disk writes an enrolment outran its 30 s RPC budget. At 32 disk writers, five of them run
 * together went red; with the writers removed, green. Run one file at a time they stop
 * contending with each other's writes. The cost is wall clock, the trade `aot` and `e2e`
 * already made, and for the reason `aot` gives: a larger timeout would widen what counts as
 * passing, and was measured not to be enough (a 300 s RPC budget moved the failure to the
 * 60 s announce and to the Noise handshake).
 */
function agentSpawningSpecs(): readonly string[] {
  const root = fileURLToPath(new URL('.', import.meta.url))
  const agentUrl = /URL\(\s*['"]\.\/bin\/agent\.ts['"]\s*,\s*import\.meta\.url\s*\)/
  const spawnCall = /\bspawn\(/
  const processFabricImport = /^import \{[^}]*\bprocessFabric\b[^}]*\} from '\.\/bench-fabric\.ts'/m
  const found: string[] = []
  const walk = (relative: string): void => {
    for (const entry of readdirSync(join(root, relative), { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue
      const path = `${relative}/${entry.name}`
      if (entry.isDirectory()) walk(path)
      else if (entry.name.endsWith('.node.test.ts')) {
        const text = readFileSync(join(root, path), 'utf8')
        if ((agentUrl.test(text) && spawnCall.test(text)) || processFabricImport.test(text)) found.push(path)
      }
    }
  }
  for (const pkg of readdirSync(join(root, 'packages'), { withFileTypes: true })) {
    if (!pkg.isDirectory()) continue
    try {
      walk(`packages/${pkg.name}/src`)
    } catch {
      // A package with no `src` holds no spec.
    }
  }
  return found.sort()
}

const AGENT_SPECS: readonly string[] = agentSpawningSpecs()

/**
 * The `perf` project exists only when asked for — `npm run test:perf`.
 *
 * Switched here in the config rather than by a CLI flag, because a project declared
 * unconditionally is part of a bare `vitest run` and
 * `packages/bench/src/perf-gate.perf.test.ts` must not be. It stands up three fabrics and
 * runs 303 jobs plus 303 reference passes, its numbers are only meaningful against the
 * committed baseline in `perf-baseline.ts`, and a wall-clock measurement folded into the
 * everything-run would add minutes and a load-dependent failure mode to every change.
 *
 * `*.perf.test.ts` is therefore excluded from `node` and from `browser` as well. Both
 * halves are needed: the exclusions keep the file out of the default projects, and the
 * conditional keeps the project that does run it out of the default run. Either one alone
 * leaves the gate either running everywhere or reachable nowhere.
 */
const PERF_GATE = process.env['O2_PERF'] === '1'

/**
 * 47-GAPS A4 — real `FabricNode`s a browser-lane spec can reach, as Vitest browser commands.
 *
 * A browser-lane spec runs inside one tab, and a tab cannot listen, so a case that needs a
 * remote peer sending to `BrowserNode.openAppEndpoint` had nothing to send from. A command
 * runs in this Node process, so the peers start here (`packages/node/src/browser-lane-peers.ts`)
 * and the tab dials their `/ws` address on loopback.
 *
 * **Loaded by path at call time, never imported by this file.** A static import would pull
 * `fabric-node.ts` and libp2p into every project's config load. The URL is non-literal, so the
 * config bundler leaves the `import()` alone and Node loads the `.ts` file the way it runs
 * `bin/agent.ts`. Only `app-endpoint.browser.test.ts` calls these.
 */
const lanePeers = (): Promise<typeof import('./packages/node/src/browser-lane-peers.ts')> =>
  import(/* @vite-ignore */ new URL('./packages/node/src/browser-lane-peers.ts', import.meta.url).href)

const BROWSER_LANE_COMMANDS = {
  laneStartPeer: async (_context: unknown, spec: Parameters<Awaited<ReturnType<typeof lanePeers>>['startLanePeer']>[0]) =>
    (await lanePeers()).startLanePeer(spec),
  laneAppRequest: async (_context: unknown, request: Parameters<Awaited<ReturnType<typeof lanePeers>>['laneAppRequest']>[0]) =>
    (await lanePeers()).laneAppRequest(request),
  laneConnectedTo: async (_context: unknown, id: string, to: string) => (await lanePeers()).laneConnectedTo(id, to),
  laneStopPeers: async (_context: unknown, ids: readonly string[]) => (await lanePeers()).stopLanePeers(ids),
}

/**
 * DET-07 — the identical suite runs under every target.
 *
 * The kernel has no platform imports, so the same test files run unchanged in
 * Node and in a real browser. Any test that only passes in one of them means a
 * platform assumption leaked into `@o2/core`, which is exactly what this config
 * exists to catch.
 *
 * The provider comes from `@vitest/browser-playwright` as a *function*. The
 * `provider: 'playwright'` string form is vitest 3.x and silently does nothing on
 * 4.x.
 *
 * Four projects, split by what a test needs rather than by what it covers:
 *
 *   node     everything that runs in a plain Node process
 *   browser  the same portable specs, in real Chromium
 *   e2e      specs that drive Playwright themselves — see below
 *   perf     the perf gate, present only under `O2_PERF=1` — see `PERF_GATE`
 */
export default defineConfig({
  test: {
    /**
     * Every run says what the machine was doing while it was taken.
     *
     * **`'default'` is listed first and must stay.** `reporters` REPLACES the default rather
     * than adding to it, so omitting it makes every run silent — verified by running it both
     * ways rather than read off the documentation.
     *
     * At the ROOT and not inside a project: reporters are run-level in vitest 4.1.10, so this
     * is the one place that reaches all five lanes — including `browser`, which is the lane
     * that produced the wrong conclusion and the one lane whose specs cannot read the load
     * themselves, there being no `node:os` in a browser.
     *
     * The hole this does NOT close, stated rather than discovered: a CLI `--reporter=` flag
     * overrides these, so a run that passes one loses its conditions. The repository's own
     * `--reporter=json` measurement recipe below therefore names this file alongside the
     * module-span reporter.
     *
     * `host-conditions-wired.node.test.ts` parses this file and goes red if the entry is
     * removed or if `'default'` stops leading it.
     */
    reporters: ['default', './tools/measure/host-conditions-reporter.ts'],

    /**
     * Coverage is an instrument, not a gate — see `.planning/COVERAGE-BASELINE.md`
     * for the first measurement this project has ever taken and for what a floor
     * would have to be worth before it is set.
     *
     * Deliberately no `thresholds` block. A floor picked before anyone had seen the
     * number would be arbitrary in both directions: high enough to block work that
     * is fine, or low enough to certify a regression as passing. Setting one is a
     * separate deliberate act, taken against a number that exists.
     */
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
      reportsDirectory: './coverage',
      /**
       * Named explicitly rather than left to default. The v8 provider otherwise
       * reports only files a test happened to load, so a source file with no test
       * at all is absent from the denominator and the percentage flatters itself.
       * An honest baseline has to count the untested files as zero.
       */
      include: ['packages/*/src/**/*.ts', 'tools/**/*.ts'],
      exclude: [
        // Test files measure; they are not the thing measured. Counting them
        // inflates every number, because a test file is by construction fully
        // executed by its own run.
        '**/*.test.ts',
        // Re-export barrels only. Verified by reading all eight: every statement is
        // `export ... from`, so there is no branch and no statement that a test
        // could meaningfully exercise. A barrel reads as 100% or 0% depending on
        // whether anything imported it, and neither number says anything.
        '**/index.ts',
        // Test inputs, not tested logic. A fixture's correctness is asserted by the
        // tests that consume it; covering the fixture itself measures nothing.
        '**/*fixture*.ts',
        '**/fixtures/**',
        // Type declarations emit no runtime code, so there is nothing to execute.
        '**/*.d.ts',
        // Generated byte blobs — a `Uint8Array` literal of compiled WASM produced by
        // a build script. There is no logic here to cover, and the file's size would
        // dominate any line count it appeared in.
        '**/kernel-bytes.ts',
        '**/wasi-fixture-bytes.ts',
        // The mutation-planting driver behind `npm run test:mutations`. It is
        // deliberately NOT a `*.test.ts`, because it rewrites source files and vitest
        // runs test files in parallel — a spec that edits `agent.ts` while another
        // file imports it is chaos. Being a plain script, no spec loads it, so the v8
        // provider read it as 0 of 85 statements and dragged `packages/node/src` from
        // 70.38% to 54.94% on a run where no covered code had changed. The tool that
        // measures the guards is not itself one of the guards.
        '**/*.mutate.ts',
      ],
    },
    projects: [
      {
        test: {
          name: 'node',
          environment: 'node',
          // `tools/` used to be collected here. It moved to the `aot` project on
          // 2026-08-25 — see that project for why. This one is now packages only.
          include: ['packages/*/src/**/*.test.ts'],
          // `?worker` is a browser bundling concern; that target runs in the
          // browser project only. `*.e2e.test.ts` has its own project.
          //
          // `SLOW_NODE_SPECS` is appended only under `test:unit` (O2_UNIT_ONLY=1).
          // A bare `vitest run` sees the full set, so the everything-run count is
          // unchanged and no spec becomes unreachable by default.
          exclude: [
            '**/*.browser.test.ts',
            '**/*.e2e.test.ts',
            // The perf gate has its own project — see `PERF_GATE`.
            '**/*.perf.test.ts',
            // `tools/` is the `aot` project's now, but a stale editor state or a
            // future glob change should not silently pull it back in here.
            'tools/**',
            // The `agents` project's — see `AGENT_SPECS`. Excluded here so none runs twice.
            ...AGENT_SPECS,
            ...(UNIT_ONLY ? SLOW_NODE_SPECS : []),
          ],
        },
      },
      {
        test: {
          /**
           * The specs that start real agent processes, ONE FILE AT A TIME — see `AGENT_SPECS`
           * for the rule and the measurement. Run it as its own lane, as `aot` is: vitest
           * runs projects beside each other, so `--project node --project agents` together
           * would put the agents back beside the node lane's 250 files.
           */
          name: 'agents',
          environment: 'node',
          include: [...AGENT_SPECS],
          exclude: [...(UNIT_ONLY ? SLOW_NODE_SPECS : [])],
          fileParallelism: false,
        },
      },
      {
        test: {
          /**
           * The container toolchain, ONE FILE AT A TIME.
           *
           * `tools/` holds the build-time drivers — they shell out to containers and
           * could not run in a browser even in principle. Their suffix still has to
           * say `.node.test.ts`, so the rule stays one rule; what changed is which
           * project collects them.
           *
           * **Why they are carved out, measured rather than supposed.** Run inside the
           * `node` project they competed with each other, and a full
           * `npx vitest run --project node` on 2026-08-25 lost FIVE of them at once —
           * `echo-guest` and `lift` to a 900 000 ms `beforeAll` budget, and
           * `elfconv-differential`, `elflift-wasi-gate` and `elflift-wasi-port` to a
           * harness child that came back `run.status === null`, killed by a signal
           * rather than exiting. Zero test CASES failed; all five were suite-level.
           * Re-run solo the same afternoon they passed — `lift` 133/133 at
           * `real 221.34 user 2.80 sys 0.75`, `elflift-wasi-gate` 8/8 at
           * `real 139.20 user 0.81 sys 0.20`.
           *
           * **`(user+sys)/real` is 0.016 and 0.007.** These processes are almost
           * entirely WAITING on a container rather than computing, so a wall-clock
           * budget over them measures the host's contention and never the toolchain.
           * That is why the repair is serialisation and NOT a larger timeout: raising
           * the budget would have addressed two of the five failures and widened what
           * counts as passing to do it. `21-VERIFICATION.md`'s W1 recorded the budget
           * problem and left the choice to the owner; the owner ruled "do it" on
           * 2026-08-25 and this is what was done.
           *
           * This is the same trade `e2e` and `perf` already took below, for the same
           * reason each of them writes down: contention produces a timeout in whichever
           * file lost, which reads as a defect in the thing under test and is not one.
           *
           * **The wall-clock cost is smaller than it looks, and this was measured too**
           * — vitest 4.1.10 does NOT run projects one after another. Four files of 2 s
           * across two projects finished in 2.21 s, not 4 s; and `fileParallelism:false`
           * on one project took three such files from 2.16 s to 6.41 s. So these
           * serialise among THEMSELVES while the `node` project's packages run beside
           * them.
           */
          name: 'aot',
          environment: 'node',
          include: ['tools/**/*.node.test.ts'],
          // **No suffix excludes, on this config's own stated reasoning** — the one
          // `e2e` gives for declaring none: a perf, browser or e2e suffix cannot match
          // an include that ends in `.node.test.ts`. Declaring them anyway would have
          // added a third occurrence of the perf-suffix literal and reddened
          // `opt-in-only-sources.node.test.ts`, whose pinned count of two exists to
          // catch exactly that. It did redden, on the first attempt — and then a second
          // time on this very comment, which quoted the literal it was explaining. The
          // count is over the whole file's text and does not care that it is prose.
          exclude: [...(UNIT_ONLY ? SLOW_NODE_SPECS : [])],
          fileParallelism: false,
        },
      },
      {
        test: {
          name: 'browser',
          include: ['packages/*/src/**/*.test.ts', 'packages/*/src/**/*.browser.test.ts'],
          // `@o2/node` holds the adapters that exist precisely because a browser
          // cannot do these things — real sockets, a filesystem, child processes.
          // Its specs are Node-only by definition; the symmetric counterpart of
          // the browser project's `*.browser.test.ts`.
          exclude: ['**/*.node.test.ts', '**/*.e2e.test.ts', '**/*.perf.test.ts'],
          browser: {
            enabled: true,
            provider: playwright(),
            headless: true,
            /**
             * Three engines, per STACK.md line 111 and the owner ruling recorded in
             * ROADMAP.md line 495. Chromium alone was the standing state and is what
             * the ruling calls out as blocking four deferred items.
             *
             * Three engines on one host are three independent implementations with
             * three independent storage backends. They are **not** three machines,
             * and no result obtained here may be labelled cross-machine or
             * distributed-hardware — the ruling is explicit about that.
             *
             * A spec that fails in only one engine is the finding this matrix exists
             * to produce. Narrowing the matrix back to hide such a failure would
             * destroy the only instrument that can see it.
             */
            instances: [{ browser: 'chromium' }, { browser: 'firefox' }, { browser: 'webkit' }],
            // 47-GAPS A4. See `BROWSER_LANE_COMMANDS`.
            commands: BROWSER_LANE_COMMANDS,
          },
        },
      },
      {
        test: {
          name: 'e2e',
          environment: 'node',
          include: ['packages/*/src/**/*.e2e.test.ts'],
          /**
           * One file at a time.
           *
           * Each of these launches its own Chromium, its own relay, and its own
           * Vite server. Run in parallel they contend for CPU and sockets, and the
           * symptom is a timeout in whichever one lost — a flake that looks like a
           * WebRTC or relay bug and is neither. Observed once under load from a
           * concurrent `git push`, which is exactly the kind of intermittency that
           * is expensive to chase later.
           *
           * Serialising costs wall-clock and buys determinism. For tests whose
           * whole job is to prove real network behaviour, that is the right trade.
           */
          fileParallelism: false,
        },
      },
      ...(PERF_GATE
        ? [
            {
              test: {
                name: 'perf',
                environment: 'node',
                include: ['packages/*/src/**/*.perf.test.ts'],
                /**
                 * One file at a time, for the same reason `e2e` serialises and a
                 * sharper one: this project's assertions *are* wall-clock
                 * measurements. Two perf files running concurrently would contend for
                 * the CPU they are measuring, and each would report the other's cost
                 * as its own.
                 */
                fileParallelism: false,
              },
            },
          ]
        : []),
    ],
  },
})
