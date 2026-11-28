import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { blocking, commitScope, pathFormProblems, trackedPaths } from './commit-scope.ts'
import { stripComments } from './strip-comments.ts'

/**
 * The ledger's *reasons*, made checkable.
 *
 * `acceptance-traceability.node.test.ts` already asks whether a satisfied row is named
 * by a test. This file asks the other question, the one that went wrong on 2026-08-01:
 * **when a row says a mechanism has no production caller, does it in fact have none?**
 *
 * On that date five of twenty-two rows marked *Built, not wired* were measured against
 * source and every one was false, all in the same direction — the milestone's headline
 * metric under-reported shipped work. `requestEnrollment` and `EnrollmentAuthority` were
 * called by both node factories while two rows said they had no production caller;
 * `verifyCertificate` was reached through `PeerVerifier` while a row said
 * `discoverExecutors` was its only path; and both `serveAgent` hooks the ledger called
 * unsupplied were supplied by both factories, with `serve-agent-hooks.node.test.ts` and
 * four mutation-ledger entries already asserting so. The requirements ledger contradicted
 * the guards, and nothing noticed, because nothing reads prose.
 *
 * The project's own rule names the class: *a comment asserting a fact about every call
 * site is a claim with an expiry date.* A ledger row is that comment, kept in a document
 * a planner reads first.
 *
 * ## What is checked, and what each check is worth
 *
 * Three claim shapes are extracted from the rows themselves — nothing here holds a
 * hand-written list of symbols, because a hand-written list is the failure mode being
 * fixed. A row's own sentence is the specification:
 *
 * | Sentence in the row | Asserted here |
 * |---|---|
 * | `X has no caller` / `has no production caller` / `is never called` | no production file calls `X` |
 * | `X is reachable only through Y` | every production call of `X` is inside `Y`'s own file |
 * | ``no node supplies serveAgent's `H` hook`` | no production `serveAgent(…)` passes a real `H` |
 *
 * **The candidate must be a symbol this repository actually exports.** Rows are English,
 * and a bare `(\w+)` capture harvests `which`, `itself` and `ts` out of them. Filtering
 * against the exported-declaration set makes the extraction self-limiting: a claim about
 * a symbol that does not exist is silently not a claim, and a claim about one that does
 * is always checked.
 *
 * **Which rows are read, and which are owed a reason.** Every row is read. A row whose
 * verdict says a mechanism is *not fully reached* — `Built, not wired` or `Partial` — is
 * additionally *owed*: it must yield at least one of the three shapes, or be named in
 * `WITHOUT_A_CHECKABLE_CLAIM` below. Until 2026-08-02 the reading was scoped to the
 * *Built, not wired* rows alone, which meant correcting a row to *Partial* removed it
 * from the guard. `NET-06` was corrected that way and its replacement sentence was
 * itself false for a day. **The marker decides what a row owes; it never decides what
 * gets read.**
 *
 * **What this cannot say.** It reads call syntax, not reachability. A symbol called only
 * from dead code counts as called, and a symbol reached through a dynamic dispatch this
 * regex cannot see counts as uncalled. Both errors are in the safe direction for the
 * defect being guarded — the failure being prevented is a row claiming *no* caller while
 * an obvious one exists, and an obvious one is exactly what a regex finds.
 *
 * **That sentence was read as covering more than it does, and the gap was a live
 * fail-open.** It is a claim about *reachability*, and it says nothing about the step that
 * runs before any of it: comment stripping. Until 2026-08-04 the stripper was a regex that
 * treated a comment opener inside a string literal as opening a comment, deleting
 * everything to the next closer anywhere in the file — under which an obvious caller reads
 * as absent and a false "no caller" row PASSES. See {@link CODE} for the measurement and
 * what replaced it.
 *
 * It also cannot tell an asserted claim from a **quoted and refuted** one. A row that
 * reproduces the false sentence it is correcting has that sentence read back as its own,
 * and goes red for saying the right thing. Found while writing this file's own
 * correction to `NET-06`; the rule for row authors is to paraphrase what a row disowns,
 * which those rows now say in line.
 *
 * ## The working tree, not the index — deliberately
 *
 * `vocabulary.node.test.ts` and `acceptance-traceability.node.test.ts` read `git
 * ls-files` on purpose: a traceability claim is about what somebody sees when they clone.
 * This file walks the filesystem instead, because its subject is different. It answers
 * "is the sentence I am about to commit true of the code I am about to commit", and an
 * index read cannot answer that before `git add`. That ordering hazard has already
 * produced a defect in this repository once — a verification pass reported its guards
 * green from a run that could not have read the file it was about to write.
 *
 * ## Instrument liveness
 *
 * Every assertion below is of the shape "this list is empty", which a parse that stopped
 * matching satisfies perfectly. So the parse is proved alive from the other side: known
 * *wired* symbols must be found to have callers, known-supplied hooks must be found
 * supplied, and floors catch a collapse. This repository has shipped a guard whose
 * pattern matched nothing and read green.
 *
 * Requirement ids are kept out of every `describe`/`it` title in this file on purpose:
 * a title naming an id is what `acceptance-traceability.node.test.ts` counts as strong
 * traceability, and manufacturing that from a guard which asserts nothing about the
 * requirement's behaviour would corrupt its measurement.
 */

const ROOT = fileURLToPath(new URL('../../..', import.meta.url))

/** The ledger, at the path the project keeps it at. */
const LEDGER = '.planning/REQUIREMENTS.md'

const LEDGER_SOURCE = readFileSync(join(ROOT, LEDGER), 'utf8')

/** The roadmap, which is where a requirement is given somewhere to be done. */
const ROADMAP = '.planning/ROADMAP.md'

const ROADMAP_SOURCE = readFileSync(join(ROOT, ROADMAP), 'utf8')

/**
 * The commit these findings are judged against, or `NO_COMMIT_SCOPE` outside a commit.
 *
 * ## This file is where defect #39 was recorded, so this is where the fix is proved
 *
 * `7717ade`: a row here said nothing calls `translationCid`, and a concurrently running
 * plan had just given it a caller. Both halves of the contradiction are real code, and
 * exactly two people can resolve it — the one editing the row and the one adding the
 * caller. Before 2026-08-04 this guard held **neither of them specifically and everybody
 * generally**: it refused the next commit to arrive, whoever that was, and the recorded
 * outcome is a planner staging only plan documents reaching for `O2_SKIP_GUARDS=1`.
 *
 * So the finding is attributed to the ledger **and** to every caller — the union rule.
 * Naming only the ledger would let the author of the caller through, which is the naive
 * narrowing and is a worse defect than the one being fixed, because it is silent.
 *
 * Absence is strict. Under `npm test`, under a verifier, or under a hook whose
 * environment did not reach the worker, every row is checked against every caller exactly
 * as before.
 *
 * ## What is NOT narrowed — rewritten 2026-08-05, defect #66
 *
 * This section used to read:
 *
 * > *"The header arithmetic below, and the 'every unreached row is checkable or recorded'
 * > set equality, are claims about `.planning/REQUIREMENTS.md` and this file alone. They
 * > cannot fire for anybody who did not edit one of those two, so they are already scoped
 * > to their own author."*
 *
 * **The second half of that was false**, and Plan 20-10 measured it on 2026-08-05. It
 * edited neither `.planning/REQUIREMENTS.md` nor this file, and was refused three times —
 * on *"collected the exported symbols the claims are matched against"* (`expected
 * undefined to be '…/packages/core/src/coordinator.ts'`), on *"extracted claims from the
 * rows rather than matching nothing"* (`expected 5 to be greater than 10`), and on the set
 * equality itself (seven `CHURN-0…`/`SCHED-03` ids appearing). The cause was Plan 20-12's
 * staged deletion of a module 20-10 does not touch. The cost was three `O2_SKIP_GUARDS=1`
 * commits — the exact outcome defect #39 exists to remove, reproduced by an exemption
 * carved out of #39's own design test.
 *
 * **The sentence was written from a belief about who could *trigger* those cases rather
 * than from a reading of what they *consume*.** {@link EXPORTED} is built by walking
 * `packages/` and `tools/`, so all three are claims about the ledger **crossed with the
 * production corpus**, and any agent who moves a production symbol can fire them. That is
 * the third instance of one shape in this repository — #38, a pre-commit trigger narrower
 * than the guard's own corpus; #39, a repo-wide corpus against a narrow commit; #66, an
 * exemption asserted rather than measured. **The population a guard acts on is not the
 * population that pays for it.**
 *
 * All three are partitioned now, and by the union rule alone rather than by a narrower
 * carve-out: a finding names the ledger, this file, and the production file the symbol
 * lives in — or *lived in at HEAD*, when the symbol's disappearance is the cause, which is
 * what {@link headExports} exists for. They still block the agent who caused them; what
 * changed is only who else they block.
 *
 * **What stays unnarrowed, and this half is verified rather than believed.** The header
 * arithmetic below reads {@link LEDGER_SOURCE} and nothing else — {@link numbers},
 * {@link V1_BOXES} and {@link VERDICTS} are each a scan of that one string, and no
 * expression under *"the header states counts that the ledger below it bears out"* reaches
 * {@link CODE}, {@link EXPORTED}, {@link PRODUCTION} or {@link headExports}. It is
 * therefore already scoped to its own author, and wrapping it would add a layer that can
 * only fail open.
 */
const SCOPE = commitScope()

/**
 * This file, in the form a commit scope prints it.
 *
 * Derived rather than written out. A literal would go stale the moment the file moved,
 * and a stale attribution path is the residual fail-open of the whole narrowing: it stays
 * well-formed, matches no commit, and silently makes every finding carrying it foreign.
 *
 * It is in the union of all three newly-partitioned findings because this file holds the
 * other half of each — the probe's expected path, the anti-vacuity floors, and
 * {@link WITHOUT_A_CHECKABLE_CLAIM}. An agent who edits one of those is answerable for
 * what it then says.
 */
const SPEC = fileURLToPath(import.meta.url).slice(ROOT.length)

// ---------------------------------------------------------------------------
// The production corpus
// ---------------------------------------------------------------------------

/**
 * Directories that hold no source, skipped rather than read and discarded.
 *
 * `node_modules` in particular is fatal to walk: in a git worktree it is a tree of
 * symlinks into another checkout, and following it would make this file report on code
 * that is not the code under test.
 */
const SKIP_DIRS: readonly string[] = ['node_modules', '.git', 'dist', 'coverage', '.vite']

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.includes(entry)) continue
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) walk(path, out)
    else if (entry.endsWith('.ts') && !entry.endsWith('.d.ts')) out.push(path)
  }
  return out
}

/**
 * Whether a repo-relative path is production TypeScript: not a spec, not a re-export
 * barrel, not a declaration file.
 *
 * Barrels are excluded for `vitest.config.ts`'s stated reason — every statement in all
 * eight is `export … from`, so a symbol's appearance in one says only that the package
 * publishes it, never that anything calls it. Counting a barrel as a caller would make
 * every exported symbol look wired and this whole file vacuous.
 *
 * **One predicate, used twice on purpose.** {@link PRODUCTION} walks the filesystem and
 * {@link headExports} scans the HEAD tree, and the two must agree about what counts as
 * production or the second cannot answer questions about the first. This repository has
 * already paid for the alternative: defect #38 was a guard whose trigger was written in a
 * different place from its corpus, and they drifted.
 */
function isProductionPath(relative: string): boolean {
  if (!relative.endsWith('.ts') || relative.endsWith('.d.ts')) return false
  if (relative.endsWith('.test.ts')) return false
  if (relative.endsWith(`${'/'}index.ts`)) return false
  return relative.startsWith('packages/') || relative.startsWith('tools/')
}

/**
 * Every TypeScript file under the two source roots, absolute, sorted.
 *
 * Walked once and filtered twice. {@link PRODUCTION} and {@link SPECS} are complements
 * over this one list rather than two independent walks, for the reason
 * {@link isProductionPath} already gives about being used from two readers: two walks can
 * disagree about what the tree contains, and a guard whose two halves disagree about its
 * own corpus is defect #38 in miniature.
 */
const TREE_TS: readonly string[] = [
  ...walk(join(ROOT, 'packages')),
  ...walk(join(ROOT, 'tools')),
].sort()

/** Production TypeScript on disk, absolute, sorted. */
const PRODUCTION: readonly string[] = TREE_TS.filter((path) =>
  isProductionPath(path.slice(ROOT.length)),
)

/**
 * The spec corpus — the population that *measures* requirements, which is exactly the
 * population {@link PRODUCTION} excludes.
 *
 * This file's older half reads production code, because its subject is *"does this symbol
 * have a caller"*. {@link REREAD_REGISTER} reads specs, because its subject is the other
 * one: *"has anything in this tree already measured what this row says is unmeasured"*.
 */
const SPECS: readonly string[] = TREE_TS.filter((path) => path.endsWith('.test.ts'))

/**
 * The production corpus with comments removed, which is what every call-site search reads.
 *
 * Not cosmetic — it is the difference between a measurement and a false negative in the
 * direction that matters. This codebase documents heavily, and the symbols named in these
 * rows are discussed by name in dozens of docblocks: `runResilient` appears in comments in
 * `churn.ts`, `combine.ts`, `worker-executor.ts` and `mutation-ledger.ts` and is called by
 * none of them. Without this step every claim would read as violated and the file would be
 * permanently red, which is how a guard gets deleted.
 *
 * ## This file's own stripper produced this file's own defect
 *
 * Until 2026-08-04 the strip was a regex pair, plus a `[^:]` special case bolted on so that
 * a `https://` inside a string literal would not truncate the rest of its line. That
 * special case is the argument against the whole approach rather than a fix for it: it
 * rescued the one input somebody noticed and did nothing for `'a // b'`, which is the same
 * bug one character over. Both are deleted now, because {@link stripComments} preserves
 * string literals outright.
 *
 * The docblock here used to say both of this scan's errors were "in the safe direction".
 * **That was false, and false about this file specifically.** A comment opener inside a
 * string literal made the old regex open a comment the source never opened and delete
 * everything to the next closer anywhere in the file — so an obvious caller read as
 * absent, and a row claiming *"X has no production caller"* PASSED while being false.
 * That is precisely the defect this file exists to prevent, produced by this file's own
 * instrument. Measured 2026-08-04: 70 such openers across 18 tracked source files, four of
 * them inside this corpus.
 *
 * What remains true is the narrower claim the sentence was reaching for: this scan reads
 * call *syntax*, not reachability, so a symbol called only from dead code counts as called
 * and one reached by dynamic dispatch counts as uncalled. Those two errors are in the safe
 * direction, because the failure being prevented is a row claiming *no* caller while an
 * obvious one exists, and an obvious one is exactly what a regex finds. The stripper was
 * never covered by that argument.
 */
const CODE: ReadonlyMap<string, string> = new Map(
  PRODUCTION.map((path) => [path, stripComments(readFileSync(path, 'utf8'))]),
)

/**
 * What an exported value declaration looks like, as one string used from two readers.
 *
 * Kept as source rather than as a `RegExp` because {@link EXPORTED} needs `gm` and
 * {@link headExports} matches one line at a time; a shared `g` instance carries
 * `lastIndex` between calls and would skip declarations non-deterministically.
 */
const DECLARATION = String.raw`^export\s+(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function|class|const)\s+([A-Za-z_$][\w$]*)`

/**
 * Every exported value symbol, mapped to the file that declares it.
 *
 * Values only. A row naming a type would not be making a claim about calls, and
 * `export type` has no call sites by construction.
 */
const EXPORTED: ReadonlyMap<string, string> = (() => {
  const declaration = new RegExp(DECLARATION, 'gm')
  const found = new Map<string, string>()
  for (const [path, source] of CODE) {
    for (const match of source.matchAll(declaration)) {
      const name = match[1]
      if (name !== undefined && !found.has(name)) found.set(name, path)
    }
  }
  return found
})()

/**
 * The same map, taken at HEAD — which is the only place a symbol this commit **deletes**
 * can still be found.
 *
 * ## Why a second corpus exists at all
 *
 * This is the mechanism defect #66 turned on. {@link EXPORTED} is the working tree, so a
 * symbol a commit removes is simply absent from it, and a finding caused by that removal
 * has no production path to name. Attributing it to the ledger and this file alone would
 * let the author of the removal through with no red anywhere — the silent fail-open, and
 * strictly worse than the over-blocking it replaced. Attributing it to nothing at all
 * leaves it blocking everybody, which is the defect being fixed.
 *
 * HEAD is the right pre-image and not an approximation: `.githooks/pre-commit` computes
 * the scope as `git diff-index --cached … "$BASE"` with `$BASE` = HEAD, so the paths a
 * scope can contain are exactly the paths that differ between HEAD and the index. A file
 * this commit deletes is in the scope **and** in this map, and in nothing else.
 *
 * ## `null` means attribution refused, not attribution empty
 *
 * Every failure to read HEAD returns `null`, and every caller turns `null` into an empty
 * `paths` array — which {@link Scoped} defines as "could not attribute" and
 * {@link partition} treats as own. So a broken git, a detached or empty HEAD, or a
 * `maxBuffer` overrun all block on everything. There is no path through here that widens
 * what this guard tolerates.
 *
 * ## Two stated limits, because a false claim of totality here is the defect this fixes
 *
 * The scan is `git grep '^export' HEAD`, matched line by line against
 * {@link DECLARATION}, so it reads the file **unstripped** — a line beginning `export` at
 * column zero inside a block comment counts. {@link EXPORTED} strips comments first and
 * would not. The disagreement can only *add* a candidate declaring file, i.e. widen who
 * is blocked, never narrow it. And it reads only `packages` and `tools`, which is what
 * {@link isProductionPath} admits anyway.
 */
const headExports: () => ReadonlyMap<string, string> | null = (() => {
  let cached: ReadonlyMap<string, string> | null | undefined
  return () => {
    if (cached !== undefined) return cached
    let output: string
    try {
      // `-z` so the name is NUL-separated from the matched line: a path holding a colon
      // would otherwise be indistinguishable from the `HEAD:` tree-ish prefix git adds.
      output = execFileSync('git', ['grep', '-z', '^export', 'HEAD', '--', 'packages', 'tools'], {
        cwd: ROOT,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      })
    } catch {
      cached = null
      return cached
    }
    const declaration = new RegExp(DECLARATION)
    const matched: (readonly [string, string])[] = []
    for (const record of output.split('\n')) {
      const nul = record.indexOf('\0')
      if (nul < 0) continue
      const named = record.slice(0, nul)
      // The prefix is why this map is checked for path form below rather than trusted:
      // left on, `HEAD:packages/…` is well-formed to `isLsFilesForm`, matches no commit
      // scope, and every vanished-symbol finding reads as somebody else's.
      const path = named.startsWith('HEAD:') ? named.slice('HEAD:'.length) : named
      if (!isProductionPath(path)) continue
      matched.push([path, record.slice(nul + 1)])
    }
    // Sorted before first-wins, so the tie-break rule is byte-identical to the one
    // `EXPORTED` gets from iterating the sorted `PRODUCTION`.
    matched.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    const found = new Map<string, string>()
    for (const [path, line] of matched) {
      const name = declaration.exec(line)?.[1]
      if (name !== undefined && !found.has(name)) found.set(name, path)
    }
    cached = found
    return cached
  }
})()

/**
 * Production files that call `symbol`, excluding the file that declares it.
 *
 * A declaring file's own internal use is not what a "no production caller" row is about
 * — `verifyCertificate` calls itself from `resolveReplicaSets` two functions down, and
 * counting that would make the row unsatisfiable while nothing outside `@o2/core` had
 * changed. `(?<![.\w$])` stops `LocalCapacity` matching inside `this.#localCapacity(`
 * and stops a longer identifier ending in the same characters from counting.
 */
function callSites(symbol: string): string[] {
  const declaredIn = EXPORTED.get(symbol)
  const call = new RegExp(String.raw`(?<![.\w$])(?:new\s+)?${symbol}\s*\(`)
  return PRODUCTION.filter((path) => path !== declaredIn)
    .filter((path) => call.test(CODE.get(path) ?? ''))
    .map((path) => path.slice(ROOT.length))
}

// ---------------------------------------------------------------------------
// Extracting the claims from the rows
// ---------------------------------------------------------------------------

/** A backticked-or-bare identifier, as the rows write them — both forms occur. */
const SYMBOL = String.raw`\`?([A-Za-z_$][\w$]*)\`?`

/**
 * The "nothing calls it" family.
 *
 * `(?:itself\s+)?` is not decoration: one row reads *"`runResilient` itself has no
 * caller"*, and without it the capture is the word `itself`, which is not an exported
 * symbol, so the row's only claim would be dropped and the row silently unchecked.
 */
const NO_CALLER: readonly RegExp[] = [
  new RegExp(String.raw`${SYMBOL}\s+(?:and|/)\s+${SYMBOL}\s+have no (?:production )?caller`, 'g'),
  new RegExp(
    String.raw`${SYMBOL}\s+(?:itself\s+)?(?:has no (?:production )?caller|is never called|is called only by itself)`,
    'g',
  ),
]

/** The "reachable only through" family — a claim about a path, not about a count. */
const ONLY_THROUGH = new RegExp(String.raw`${SYMBOL}\s+is reachable only through\s+${SYMBOL}`, 'g')

/**
 * The "hook is unsupplied" family.
 *
 * Scanned across *every* traceability row rather than only the *Built, not wired* ones,
 * because the two rows that carried this claim wrongly are now marked `Partial`, and a
 * guard that stopped reading them at the moment they were corrected would be a guard
 * that only ever holds claims nobody has looked at.
 */
const UNSUPPLIED_HOOK = new RegExp(String.raw`no node supplies serveAgent.s \`(\w+)\` hook`, 'g')

interface Row {
  readonly id: string
  /** The leading verdict of the status cell — `Done`, `Partial`, `Built, not wired`, … */
  readonly verdict: string
  readonly builtNotWired: boolean
  readonly noCaller: readonly string[]
  readonly onlyThrough: readonly (readonly [string, string])[]
  readonly unsuppliedHooks: readonly string[]
  /**
   * Every identifier the claim patterns captured out of this row, **before** the
   * `EXPORTED` filter — so `which`, `itself` and `ts` are in here beside `submitJob`.
   *
   * Kept because the filter throws away exactly the information attribution needs. A row
   * stops being checkable when a symbol it names leaves {@link EXPORTED}, and the filtered
   * lists cannot say which symbol that was, so they cannot name the file it left. The
   * English words cost nothing: {@link declaringPathsAtHead} resolves a candidate against
   * a map of real export declarations, which is the same self-limiting rule the filter
   * applies, one step later.
   */
  readonly candidates: readonly string[]
}

function parseRows(markdown: string): Row[] {
  const rows: Row[] = []
  for (const line of markdown.split('\n')) {
    const match = /^\| ([A-Z][A-Z0-9-]*-\d+) \| ([^|]*) \| (.*) \|$/.exec(line)
    if (match === null) continue
    const [, id, , cell] = match
    if (id === undefined || cell === undefined) continue

    const candidates = new Set<string>()
    const noCaller = new Set<string>()
    for (const pattern of NO_CALLER) {
      pattern.lastIndex = 0
      for (const hit of cell.matchAll(pattern)) {
        for (const candidate of hit.slice(1)) {
          if (candidate === undefined) continue
          candidates.add(candidate)
          if (EXPORTED.has(candidate)) noCaller.add(candidate)
        }
      }
    }

    const onlyThrough: (readonly [string, string])[] = []
    ONLY_THROUGH.lastIndex = 0
    for (const hit of cell.matchAll(ONLY_THROUGH)) {
      const [, subject, gate] = hit
      if (subject !== undefined) candidates.add(subject)
      if (gate !== undefined) candidates.add(gate)
      if (subject !== undefined && gate !== undefined && EXPORTED.has(subject) && EXPORTED.has(gate)) {
        onlyThrough.push([subject, gate])
      }
    }

    const hooks = new Set<string>()
    UNSUPPLIED_HOOK.lastIndex = 0
    for (const hit of cell.matchAll(UNSUPPLIED_HOOK)) if (hit[1] !== undefined) hooks.add(hit[1])

    rows.push({
      id,
      verdict: verdict(cell),
      builtNotWired: cell.includes('Built, not wired'),
      noCaller: [...noCaller],
      onlyThrough,
      unsuppliedHooks: [...hooks],
      candidates: [...candidates],
    })
  }
  return rows
}

/**
 * The production files that declare the symbols these rows name, **here, now**.
 *
 * This is the half of the union that answers *"a row became checkable"*: a symbol that
 * was not exported and now is has a file on disk, and the agent who exported it is one of
 * the two people who can resolve the contradiction.
 */
function declaringPathsHere(rows: readonly Row[]): string[] {
  const paths = new Set<string>()
  for (const row of rows) {
    for (const candidate of row.candidates) {
      const declaredIn = EXPORTED.get(candidate)
      if (declaredIn !== undefined) paths.add(declaredIn.slice(ROOT.length))
    }
  }
  return [...paths]
}

/**
 * The production files that declared these rows' symbols **at HEAD** and no longer do.
 *
 * The other half of the union, and the one defect #66 was actually about: it answers
 * *"a row stopped being checkable"*. Deliberately restricted to candidates that are
 * **not** in {@link EXPORTED} — a symbol that is still exported did not cause the row to
 * stop parsing, and naming its file would hold an agent who changed nothing relevant.
 *
 * `null` is attribution refused, not attribution empty: it propagates from
 * {@link headExports} and every caller turns it into an empty `paths`, which blocks on
 * everything. Returning `[]` here instead would be a fail-open with no symptom.
 */
function declaringPathsAtHead(rows: readonly Row[]): string[] | null {
  const head = headExports()
  if (head === null) return null
  const paths = new Set<string>()
  for (const row of rows) {
    for (const candidate of row.candidates) {
      if (EXPORTED.has(candidate)) continue
      const declaredIn = head.get(candidate)
      if (declaredIn !== undefined) paths.add(declaredIn)
    }
  }
  return [...paths]
}

/**
 * The union rule applied to the two halves: this file, the ledger, and every production
 * path that participates — or an empty array, which means "could not attribute" and
 * therefore blocks everybody.
 */
function attribute(participants: readonly string[] | null): string[] {
  if (participants === null) return []
  return [SPEC, LEDGER, ...participants]
}

const ROWS = parseRows(LEDGER_SOURCE)
const BUILT_NOT_WIRED = ROWS.filter((row) => row.builtNotWired)

/**
 * The verdicts that assert something is *not* fully reached.
 *
 * A row carrying one of these owes the reader a reason, and the reason is what this file
 * checks. A `Done` row asserts no absence and is therefore owed nothing — it is still read
 * by the claim checks below, because a `Done` row that happens to name an uncalled symbol
 * is a contradiction worth catching, but it is not required to name one.
 */
const UNREACHED_VERDICTS: readonly string[] = ['Built, not wired', 'Partial']

/** Every row whose verdict says a mechanism is not fully reached. */
const UNREACHED = ROWS.filter((row) => UNREACHED_VERDICTS.includes(row.verdict))

// ---------------------------------------------------------------------------
// What membership costs — the re-read register
// ---------------------------------------------------------------------------

/**
 * A test title, in the form `acceptance-traceability.node.test.ts` reads them.
 *
 * Copied in shape rather than imported because that file exports nothing; the two must
 * agree about what "a spec names this requirement in a title" means, and the shared
 * definition is stated here rather than left to two regexes that look alike.
 */
const TITLE = /\b(?:describe|it|test)(?:\.\w+)*\s*(?:\([^()]*\)\s*)?\(\s*(['"`])((?:\\.|(?!\1)[\s\S])*?)\1/g

/**
 * Every `describe`/`it`/`test` title in each spec, joined — read once, scanned many times.
 *
 * **Comment-stripped, and this file's first run is why.** The `NET-03` entry below carries
 * a comment quoting its witness's own title, ``describe('NET-03 — …')``, as evidence of
 * what that spec asserts. Unstripped, {@link TITLE} read the quotation as a title *of this
 * file*, and the drift case reddened naming `requirements-ledger.node.test.ts` as a new
 * witness to `NET-03`. That is the same defect {@link CODE} documents one screen up — a
 * comment discussing a thing by name is not the thing — arriving in a new scanner within
 * an hour of it being written, which is the argument for stripping being the default here
 * rather than a special case bolted on later.
 *
 * The direction of the error is worth naming: unstripped, this scan **invents** witnesses,
 * so it reddens loudly rather than passing quietly. It was still wrong.
 */
const SPEC_TITLES: ReadonlyMap<string, string> = new Map(
  SPECS.map((path) => {
    TITLE.lastIndex = 0
    const source = stripComments(readFileSync(path, 'utf8'))
    const titles = [...source.matchAll(TITLE)].map((hit) => hit[2] ?? '')
    return [path, titles.join('\n')]
  }),
)

/**
 * The specs that name a requirement id **in a test title** — its witnesses.
 *
 * Titles rather than whole files, and the difference was measured rather than assumed.
 * `AUTH-03` is mentioned *somewhere* in 27 specs and title-named in 9; `NET-06` in 4 and
 * 1 respectively. A docblock that mentions an id in passing is not a spec claiming to
 * measure it, and a register whose witness lists were mention-shaped would move under
 * every unrelated comment edit — which is how a list gets satisfied mechanically. A title
 * naming an id is what `acceptance-traceability.node.test.ts` already counts as *strong*
 * traceability, and it is the same claim read from the other side.
 *
 * The boundary is not decoration: a bare `includes` would read `MR-04` out of `MR-041`.
 */
function titleWitnesses(id: string): string[] {
  const named = new RegExp(String.raw`(?<![A-Za-z0-9-])${id}(?![0-9])`)
  return SPECS.filter((path) => named.test(SPEC_TITLES.get(path) ?? '')).map((path) =>
    path.slice(ROOT.length),
  )
}

/**
 * Why a row's reason cannot be read — the three buckets the docblock above sets out, as
 * **data rather than prose**.
 *
 * Required per entry, so that *"nothing at all"* cannot be a membership reason. `SCHED-04`
 * sat here for nine days with exactly that, and its own entry said so: *"for `SCHED-04` —
 * nothing at all, the row stating in words that its marker is conservative rather than
 * descriptive"*. A row with no reason is a row waiting on a re-measurement, and it should
 * have been unable to enter this register in that state.
 */
type Because = 'experiment-not-run' | 'entry-point-not-driven' | 'tier-or-configuration'

/** One outstanding promise to re-read a row by hand. */
interface UnreadRow {
  readonly id: string
  /** Which bucket. The type is the constraint: there is no `'none'`. */
  readonly because: Because
  /** `YYYY-MM-DD`, the day this row was last read by hand against the tree. */
  readonly reread: string
  /**
   * The specs that title-named this id at that re-read, **measured, not typed**.
   *
   * This is the field that makes membership cost something. Writing it requires running
   * the scan and looking at what comes back, and what comes back is the material a hand
   * re-read consumes. `BROW-02` is the proof that this is not ceremony: on the day it was
   * added to this list its witness set was already exactly
   * `packages/node/src/peer-ledger.e2e.test.ts` — **the spec that refuted it** — and an
   * author made to write that path down would have had the refutation in hand. Nobody was
   * made to, and the row stood wrong for six days.
   */
  readonly witnesses: readonly string[]
}

/**
 * How long a promise to re-read a row by hand may stay outstanding.
 *
 * ## Sited against the four lapses this register was built from, not against a feeling
 *
 * The residue sweep of 2026-08-11 closed four rows that were stale in the **pessimistic**
 * direction — `SCHED-03`, `SCHED-04`, `SCHED-05`, `BROW-02` — and every one of them had
 * been sitting in this list unexamined: 6, 9, 9 and 6 days respectively. Fourteen is
 * longer than all four, deliberately. **A bound tighter than the observed lapse fires on
 * entries nobody has yet had a chance to re-read**, and a guard that reddens weekly across
 * fifteen rows is one that gets satisfied by editing dates, which is the theatre this is
 * supposed to avoid. Read honestly: at fourteen days this guard is *slower than a diligent
 * human and faster than nine days of silence*. It would have caught `SCHED-04` and
 * `SCHED-05` on 2026-08-16 — five days after a hand sweep found them — and the other two
 * on 2026-08-19. That is what it buys, and it is not more than that.
 *
 * ## Why this is a countdown at all, when a drift check would be cheaper to justify
 *
 * Because drift does not catch it, and that was **measured before this was written**. The
 * witness sets of all four were recomputed at the revision each was listed at and again at
 * the pre-sweep tree: `SCHED-03` 3 → 3, `SCHED-04` 1 → 1, `BROW-02` 1 → 1, and only
 * `SCHED-05` moved (1 → 2, `sovereignty-placement.node.test.ts` arriving). **One in four.**
 * Three of them were stale against evidence that was *already in the tree when the entry
 * was written*. So the defect is not that the evidence changed; it is that membership never
 * required reconciling against the evidence that already existed, and nothing counted how
 * long that had gone unreconciled. {@link witnessDrift} is kept as the cheap secondary that
 * catches the fourth case; the countdown is what covers the other three.
 *
 * ## The satisfying action, and why it is not "edit the date"
 *
 * When this fires, the finding hands over the row's verdict and its current witness specs
 * — the whole of what a hand re-read reads. Clearing it means reading those and then
 * either **ticking the row** (it leaves the population, and the set equality below makes
 * the removal compulsory) or **re-recording the re-read**, which also means re-recording
 * {@link UnreadRow.witnesses} from a fresh scan. It remains true, and is stated rather than
 * hidden, that nothing here can force a reader to actually read. What it can do is refuse
 * to let the promise be silently indefinite, which is the property that was missing.
 */
const REREAD_INTERVAL_DAYS = 14

/** Midnight UTC of a `YYYY-MM-DD` date, or `NaN` for anything this parser does not accept. */
function utcMidnight(date: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return Number.NaN
  const at = Date.parse(`${date}T00:00:00Z`)
  return at
}

/** Whole days between a recorded re-read and the day this run happens on. */
function daysOutstanding(reread: string, now: number): number {
  const at = utcMidnight(reread)
  if (Number.isNaN(at)) return Number.NaN
  const today = Math.floor(now / 86_400_000) * 86_400_000
  return Math.round((today - at) / 86_400_000)
}

/** The specs that title-name an id now but did not at its last re-read, and the reverse. */
function witnessDrift(entry: UnreadRow): { arrived: string[]; departed: string[] } {
  const now = titleWitnesses(entry.id)
  return {
    arrived: now.filter((path) => !entry.witnesses.includes(path)),
    departed: entry.witnesses.filter((path) => !now.includes(path)),
  }
}

/**
 * How large this register may grow before something reddens.
 *
 * Sited at the register's own size with **no slack**, the same way
 * `reachability-dispositions.ts` sites {@link DISPOSITION_CEILING} and for the same reason:
 * the set equality below already forces a *required* addition to arrive with a red naming
 * the id, so slack could only let a discretionary one land quietly. Raising it needs a
 * reason written next to it; lowering it is the work.
 *
 * **Lowered 15 → 14 on 2026-08-11, in the same commit that sited it.** `AOT-05` left the
 * register on the first run of the countdown that this ceiling was written beside, so the
 * ceiling follows the measurement down rather than keeping the slack the departure opened.
 * That is `OPEN_FINDING_CEILING`'s stated rule — *a ceiling with slack in it stops binding*
 * — applied on day one rather than the next time somebody notices.
 *
 * **Raised 14 → 15 on 2026-08-14 for `MR-02`, and the reason is the uncomfortable one.** A
 * raise here is supposed to be rare and is supposed to be justified, so: MR-02 left this
 * register on 2026-08-11 because its row had acquired the checkable claim *"`reduceSovereignJob`
 * has no production caller"*. Wiring the arm made that claim **false**, so the row lost its
 * checkability *by having its claim satisfied* — a direction this register had no prior
 * instance of, and one that a rule reading "rows only ever become more checkable" does not
 * anticipate.
 *
 * The residual gap is genuinely unphraseable as a symbol claim: MR-02 says *each **owner***,
 * every entry point runs one owner, and no exported symbol names "two owners". So the
 * exemption is the correct device rather than a way of dodging the check — and the honest
 * cost of using it is this +1, taken visibly instead of by finding some symbol to point at.
 *
 * **Lowered 15 → 14 the same day, once MR-02's gap was closed rather than exempted.** The
 * driver now runs two owners, so the row is `Done` and its entry is gone. The ceiling follows
 * the measurement straight back down rather than keeping the slack the departure opened —
 * `OPEN_FINDING_CEILING`'s rule that *a ceiling with slack in it stops binding*, applied within
 * the hour instead of the next time somebody notices.
 *
 * **Lowered 14 → 10 on 2026-08-18, and the size of that drop is itself a finding.** `AOT-04`
 * left the register that day by being ticked, taking it 11 → 10 — but the ceiling had been
 * standing at 14 against a register of **eleven** for four days, three of slack, while this
 * docblock's first sentence claimed it was *"sited at the register's own size with no slack"*.
 * The comment and the constant disagreed and the comment was the one being believed. Three
 * ids had left between 2026-08-14 and 2026-08-17 — the sweep that removed each of them
 * lowered nothing — so the rule was stated, then not applied, three times running. Re-sited
 * here at the measurement, and the drop is written as one number rather than smuggled in as
 * part of the tick, because the tick is worth 1 of it and the unenforced rule is worth 3.
 *
 * **Lowered 10 → 9 the same day, when `MR-06` was ticked.** Same rule, applied in the same
 * hour rather than the next time somebody notices — which is the habit the 14 → 10 note
 * above exists to record the absence of.
 *
 * **RAISED 9 → 11 later the same day, and a raise here needs its reason written next to it,
 * so here it is.** Two ids were added — `SCHED-01` and `MR-02` — under the owner's flag ruling
 * of 2026-08-15 (`.planning/consults/2026-08-15-owner-ruling-off-by-default-flag.md`), which
 * answered *"It must work with no flag"* and thereby put work back on the board rather than
 * taking any off. Three rows were unticked; two of them carry no claim this file can read and
 * are therefore **required** additions, which is the only kind of raise this ceiling permits.
 *
 * **It was measured before it was written**: the entries were added first with the ceiling
 * still at 9 and the register's own set equality was the thing that named them — *"SCHED-01 is
 * Partial and carries no claim this file can read, and is not recorded as such"*, and the same
 * for `MR-02`. So the raise follows a red the guard produced, not an intention. `VER-09` was
 * unticked in the same sweep and is deliberately **not** here: it carries `describeAttestation`
 * has no production caller, which another case in this file already reads, and recording a
 * readable row as unreadable is the failure this list's set equality exists to catch.
 *
 * **The rule that this is still sited at the register's own size with no slack is unchanged**,
 * and it is what makes the raise legible as a cost: the number is the measurement, not a
 * headroom grant, and the next departure lowers it within the hour rather than the next time
 * somebody notices. A ceiling raised "in case" would be the 14-against-11 defect above,
 * repeated by an agent who had just finished reading the note about it.
 *
 * **Lowered 11 → 10 on 2026-08-18, in the same commit that removed `SCHED-01`.** That row
 * acquired the thing its entry promised — a caller of `discoverCandidates` with no flag in
 * front of it, `packages/browser/demo/main.ts`'s `discoveredPool` — so it left by
 * being satisfied rather than by being re-recorded, which is the departure the paragraph
 * above says the ceiling must follow. It is written here within the hour, as that paragraph
 * requires.
 *
 * **Lowered 9 → 8 on 2026-08-18, in the same commit that removed `MR-04`.** That row left by
 * the reword its own entry had twice recorded as drafted and unapplied, and the departure is
 * the uncomfortable kind — a requirement's subject narrowed rather than a mechanism finished.
 * The ceiling still follows, because the rule is about *unreached* rows and not about how a
 * row stopped being one; what carries the honesty of that particular departure is the parsed
 * `only through` claim the row acquired in the same commit, not this number.
 *
 * **Lowered 10 → 9 on 2026-08-18, in the same commit that removed `AUTH-04`.** That row left
 * by the rarest of the departures this list records: nothing in the repository moved, and the
 * **owner's ruling** moved instead — an aggregate cap was ruled to be the cost AUTH-04 asks
 * for. The entry's own last sentence had said the row *"cannot become a measurement: the thing
 * to measure is not implemented"*, which is exactly the state a decision resolves and a commit
 * cannot. The rule is indifferent to which of the two moved: an id that is no longer
 * *unreached* leaves, and the ceiling follows it down in the same commit.
 *
 * **Lowered 8 → 7 on 2026-08-18, in the same commit that removed `NET-06`.** That row left by
 * the ordinary exit and the one this list exists to encourage: its entry promised *"to build
 * the reader rather than to look for one"*, and the reader was built — `demo/main.ts`'s
 * `discoveredPool` puts peers a routing query qualified, and no caller named, into the pool a
 * job dispatches over. See the removal note above the entries for what did **not** move with
 * it, which is stated there rather than here because a ceiling is a count and the argument is
 * not.
 *
 * **Lowered 7 → 6 on 2026-08-18, in the same commit that removed `CHURN-04`.** The ordinary
 * exit, and the only one of the recent departures where the entry's own promise is what was
 * kept: it named the arm that was missing — an expiry driven across real processes rather than
 * on a virtual clock — and the arm was built. Both of the reasons that entry gave for not
 * building it, a 30 s wall clock and a disturbed `slow-specs` table, were removed rather than
 * accepted: `--lease-ms` makes the arm cost a second, and an `.e2e.test.ts` is outside the
 * `node` project the table describes.
 *
 * **Lowered 6 → 5 on 2026-08-18, in the same commit that removed `AUTH-02`.** The ordinary
 * exit again, and the cleanest instance of it this list has recorded: the entry had already
 * written down what was missing — a spec observing a tab that enrolled THROUGH THE UI
 * excluding a connected-but-unverified peer off the wire — and had priced it at *"~60-90
 * lines, no production change needed"*. The spec was written, at that size, with no
 * production file touched, and the row is `Done`. Nothing was descoped and no definition of
 * passing was widened; see the removal note at the entry's old position for what the close
 * does **not** establish, which is stated there rather than here because a ceiling is a count
 * and the argument is not.
 *
 * **Lowered 5 → 4 on 2026-08-19, in the same commit that removed `AUTH-03`.** The ordinary
 * exit once more, and it is the second consecutive instance of the cleanest form: the entry
 * had already written down what was missing, *"no no-flag dispatch hands a real
 * `CapabilitySupplier` to a `RemoteExecutor`"*, and named the two files whose executors were
 * the sentinel. A third entry point now hands one. Nothing was descoped and no definition of
 * passing was widened; see the removal note at the entry's old position for what the close
 * does and does not establish.
 *
 * **Lowered 4 → 3 on 2026-08-19, in the same commit that removed `MR-02`.** Third consecutive
 * ordinary exit, and the second in one day: the entry named the thing that was missing — a
 * surface able to hand *a tab or an agent* a real owner identity — and the agent got one. The
 * half it did not get is recorded in the row rather than absorbed here, which is the
 * distinction a ceiling cannot make and a removal note must.
 *
 * **Raised 3 → 4 on 2026-08-28, in the same commit that added `HOST-01`** — the first raise
 * after three consecutive lowerings, and it is raised by exactly the one entry that arrived,
 * so a second cannot slip in under a bound sized for one.
 *
 * The entry is not a row going quiet. `HOST-01` moved *Not started* → **Partial** because
 * Phase 29's deploy happened: the hosted node is live, an outside peer dialled it and identify
 * completed. What keeps it off `Done` is a single leg — the identity observed surviving an
 * **eviction** — and that leg has no shape this file can read, because there is no symbol and
 * no caller in it. It is an observation of a deployed edge object, which no in-process spec can
 * force. So this raise records a requirement that got closer while becoming *less* machine-
 * checkable, which is the one direction the register exists to keep visible rather than let
 * pass as progress.
 *
 * **Lowered 4 → 3 on 2026-08-28, in the same commit that removed `HOST-01`** — the ordinary
 * exit, and it happened within hours of the raise above rather than after the fourteen days the
 * bound allows. The raise named the missing thing as an experiment; the experiment was run and
 * the row is `Done`. Nothing was descoped and no definition of passing was widened: the row's
 * two remaining limits — the eviction was observed rather than forced, and the ledger-side
 * witness carries only the mechanism — are written into the row itself, which is where a limit
 * survives and a ceiling is not able to record one.
 *
 * **Raised 3 → 4 again on 2026-08-30, in the same commit that moved `HOST-13` to `Partial`**,
 * and it is the same shape as the `HOST-01` raise above rather than a coincidence. `HOST-13`'s
 * port is done — `EXPIRY_SWEEP_INTERVAL_MS` derives from `providerRecordPolicy()`,
 * `BootstrapObject.alarm()` is the driver, and arming, not-pushing-a-pending-alarm-forward and
 * re-arming-after-a-throw are all read. What is missing has no shape this file can read,
 * because it contains no symbol and no caller: **the platform firing the alarm on a fresh
 * instance after an eviction.** Every entry point on this tier is invoked by the Workers
 * runtime and by nothing in this repository, so a call-site search cannot express the open leg
 * — which is exactly `entry-point-not-driven`. Raised by the one entry that arrived.
 *
 * **Lowered 4 → 3 on 2026-08-31, in the same commit that moved `HOST-13` to `Done`** — the
 * ordinary exit again, one day after the raise. The raise said the open leg was *"the platform
 * firing the alarm on a fresh instance after an eviction"*, and that is what the deployed
 * reading took: a provider record published at T was gone at T + 76 min while a record
 * published seconds before the read was found by a different fresh peer through the same
 * relay, and kad-dht applies no date filter on the provider read path — so the record was
 * DELETED, and deletion on this tier is the alarm. **The raise's own wording is what made the
 * reading checkable**, and that is the argument for this register rather than for a count:
 * a ceiling could have absorbed the entry and no sentence would have said what would close it.
 *
 * **Raised 3 → 4 on 2026-09-02, in the same commit that moved `BROW-09` to `Partial`**, and it
 * is the `HOST-13` shape once more with one difference worth naming. `HOST-13`'s open leg had no
 * shape this file could read because the driver is the Workers runtime; `BROW-09`'s has no shape
 * this file could read because **the act that closes it is a ruling rather than a run**. The
 * disclosure states its four things and each is asserted with a plant; what is absent is the
 * legal basis of the telemetry sentence, which § Open questions item 3 records as contested
 * across sources and settled by legal review. No symbol has no caller, no entry point is
 * undriven, and no tier is unconfigured — so a call-site search cannot express it, which is
 * exactly what this register is for. Raised by the one entry that arrived.
 *
 * **Raised 4 → 5 on 2026-09-02, in the commit that moved `RUN-05` to `Partial`**, and it is
 * `BROW-09`'s shape exactly — the same open question, one row over. `RUN-05`'s schema half is
 * fully read by machine: `packages/net/src/funnel-schema.test.ts` compares a hand-written digest
 * against the field set in both lanes and was watched red under three plants, and
 * `packages/cloudflare/src/funnel-collector.e2e.test.ts` dumps the Durable Object's persisted
 * store and finds no address and no cross-session identifier, with a positive control and two
 * watched-red plants. What keeps the row `Partial` is **one sentence that no run can settle**:
 * whether the telemetry's legal basis is consent or legitimate interest, which § Open questions
 * item 3 records as contested across sources and settled by legal review. Its witnesses are the
 * disclosure guard that today asserts the basis is stated NOWHERE and that would have to be
 * inverted in the same commit as whichever sentence lands. Raised by the one entry that arrived.
 *
 * **Lowered 6 → 4 on 2026-09-04, in the commit that landed the telemetry ruling** — the
 * ordinary exit, and both departures at once because both entries were the same open question
 * one row apart. The owner ruled CONSENT, the sentence landed in `DISCLOSURE`, and `BROW-09`
 * and `RUN-05` both became `Done`, so neither is *unreached* any longer and the ceiling follows
 * them down in the same commit rather than keeping the slack their departure opened. That is
 * `OPEN_FINDING_CEILING`'s stated rule applied here — *a ceiling with slack in it stops
 * binding*.
 *
 * **One thing both entries promised turned out not to be needed, and it is recorded rather than
 * quietly dropped.** Each said the disclosure guard *"has to be inverted in the same commit as
 * the ruling and cannot be left half-turned"*. It did not: the guard forbids the phrases
 * `legitimate interest`, `legal basis` and `gdpr`, and the sentence that landed contains none of
 * them, so the guard stayed green through the ruling. What the commit did instead was
 * deliberate rather than forced — the guard's rationale was rewritten from *take the ruling
 * first* to *the ruling was permission*, a positive case was added beside it with two plants
 * watched red, and its `GDPR` leg was fixed to lower case, having been compared against a
 * lower-cased string and therefore unable to fail at all. **The promise was written from a
 * plausible reading of the guard rather than from the guard**, which is the same class as this
 * file's other recorded corrections.
 *
 * **Raised 5 → 6 on 2026-09-02, in the commit that moved `NET-12` to `Partial`** (Phase 34,
 * plan 34-01), and it is this register's shape rather than a ceiling raised to make a red go
 * away. Every mechanism `NET-12` names is wired AND driven — `iceConfiguration` at the one
 * `webRTC()` site, `mintTurnCredential` as the body of `POST /turn-credential`, `turnUrlsFor`
 * deciding that route's URLs, and the credential holder consulted by `rtcConfiguration`'s
 * function form once per connection — so there is no *"nothing calls X"* sentence for this file
 * to read, and typing one would be false. What holds the row open is criterion 2's
 * **observation**, which needs three *sited* objects (Phase 33, gated on the owner) and clients
 * on **two continents** (the cohort): an experiment nobody can run here, not code nobody wired.
 * Thirteen witnesses, every one of them measured by running the scan rather than typed. Raised
 * by the one entry that arrived.
 *
 * **Raised 4 -> 5 on 2026-09-06, in the commit that moved `RUN-06` to `Partial`** (Phase 38,
 * plans 38-01 and 38-02). The row entered this register because moving it was the honest edit and
 * `Partial` is what pulls a row into this file's population at all: `Not started` sits outside
 * {@link UNREACHED_VERDICTS} entirely, so the row was unread AND unlisted while it said the
 * detection did not exist. It says that no longer -- `detectEmbeddedWebView` fires on a
 * host-injected object with a stock desktop user-agent, `demo/main.ts` calls it before the gate
 * is painted, and `hidden-gap.ts` is driven from the same page -- so there is no *"nothing calls
 * X"* sentence for this file to read, and typing one would be false. What holds the row open is
 * its own verification clause: opening the REAL recruitment link from a REAL Telegram message on
 * BOTH iOS and Android. That is an experiment nobody has run, not code nobody wired, and it is
 * `38-04` -- an owner act. **One witness, measured by running the scan**: exactly one case in the
 * tree title-names `RUN-06`, and that is deliberate rather than thin. The string-only arm is
 * titled without it, so a green obtainable by setting a header can never be read as this row's
 * evidence.
 *
 * **Raised 5 -> 6 on 2026-09-07, in the commit that moved `RUN-01` to `Partial`** (Phase 39,
 * plan 39-01). The row's mechanism is a DOCUMENT and a guard over it, so it names files rather
 * than exported symbols and there is no *"nothing calls X"* sentence for this file to read. What
 * holds it open is the other half of its own conjunction — *no recruitment invite is sent until*
 * the seven conditions hold — a clause that can be violated but not completed in advance, and
 * which becomes demonstrable only when an invite goes out. An experiment nobody has run.
 *
 * **One witness, and it was written down empty first — this file caught that and was right.**
 * The entry originally carried `witnesses: []` with a paragraph calling it *a measured zero*.
 * The scan had not been run; it was inferred from the shape of the requirement, which is exactly
 * what the `witnesses` field exists to make impossible. The guard answered by name:
 * *"RUN-01 was last re-read on 2026-09-07, and packages/node/src/go-no-go-checklist.node.test.ts
 * now names it in a test title"*. Four titles in that file name `RUN-01`.
 *
 * **What the witness does and does not attest is the part to carry into the re-read.** That spec
 * guards the DOCUMENT's form — that every row reads GO or NO-GO, that a GO row names evidence,
 * that a citation still resolves, that a row naming an unticked ledger box reddens. It does not
 * and cannot attest the gate's observance, which is the half of `RUN-01`'s sentence still open.
 *
 * **Raised 6 -> 7 on 2026-09-07, in the commit that moved `RUN-07` to `Partial`** (Phase 39,
 * plans 39-05 and 39-06). Same shape as `RUN-01` in the entry above, and **the repetition is the
 * finding rather than a coincidence**: this is the THIRD raise in one session, and all three are
 * requirements whose remaining half is an ACT only the owner can perform — opening a link on two
 * real phones, sending the first invite, sending it in stages. A phase that builds records and
 * instruments for irreversible acts produces `Partial` rows by construction, and each one lands
 * here because a row whose reason is *"the experiment has not been run"* names no exported symbol
 * for this file to read.
 *
 * That is not a reason to relax the register. It is a reason to expect it to shrink in one step
 * rather than gradually: the acts happen, or they do not. **If this ceiling reaches a fourth
 * raise of the same shape, the question to ask is whether `experiment-not-run` should carry its
 * own count separate from the other two buckets** — not whether the ceiling should move again.
 *
 * Two witnesses, measured by running the scan. What holds the row open is `39-09`, the run's own
 * staging, plus a precondition newly in doubt: an object whose region is `null` refuses every
 * halt, so the kill switch criterion 5 exercises may not be throwable at all.
 *
 * **Raised 7 -> 8 on 2026-09-14, in the commit that moved `NET-15` to `Partial`** (Phase 33,
 * plan 33-05). This IS the fourth raise of the `experiment-not-run` shape the paragraph above
 * named in advance, and the question it posed is answered here rather than deferred again:
 * `experiment-not-run` is not split into its own count in this commit. The reason is scope, not
 * disagreement — `requirements-ledger.node.test.ts` is not among plan 33-05's own
 * `files_modified`, and this entry exists to unblock that plan's ledger edit, not to redesign
 * the register that catches it. What is true and worth carrying forward: all four
 * `experiment-not-run` raises (`NET-12`, `RUN-06`, `RUN-01`/`RUN-07`, now `NET-15`) name an act
 * only an owner can perform against a real account, a real phone or a real deployed object —
 * never a symbol nobody calls. A future plan touching this file should read the split proposed
 * above before raising this ceiling a fifth time. `NET-15`'s own open leg is exactly that shape:
 * criterion 3's live reading against three SITED objects and criterion 4's cross-region
 * dialability on the real fabric, both gated on `HOST-06`'s own owner act (creation), which this
 * phase's plans 33-01 through 33-04 built and configured without performing.
 *
 * Two witnesses, measured by running the scan.
 */
const REREAD_REGISTER_CEILING = 8

/**
 * ## The rule this list encodes
 *
 * **A row that says a mechanism is not fully reached is either read by this file or
 * named here.** Nothing in between. The three shapes above are the whole of what can be
 * read; a row whose reason is written in concepts, pronouns, dates or file paths names
 * no exported symbol, and no call-site search can hold it. Such a row is not forbidden —
 * several of them are saying something a call-site search could not express — but it
 * must appear here, because **an id in this list is a promise to re-read that row by
 * hand.** A row that is neither parsed nor listed is a claim nobody checks and nobody
 * knows nobody checks, which is the failure this file exists to prevent.
 *
 * Held as a pinned set rather than waived by a wildcard, so that quietly rephrasing a
 * row until its claim stops parsing fails here instead of passing everywhere.
 *
 * ## Why the list grew from two to seventeen on 2026-08-02
 *
 * It did not grow. It was **two-thirds hidden**, and the hiding had a mechanism: the
 * claim checks below used to iterate the *Built, not wired* rows only, so a row moved to
 * *Partial* left the guard's population entirely. Correcting a row was therefore the act
 * that exempted it — silently, and in the direction of looking more checked.
 *
 * That is not hypothetical. `NET-06` was moved to *Partial* on 2026-08-01 and its
 * replacement sentence called `discoverCandidates` callerless; `bin/bench.ts:680` calls
 * it, and this file read green over that for a day because the row was no longer
 * *Built, not wired*. `SCHED-03` and `SCHED-04` went stale the same way. Widening the
 * population to every row is what found them, and the seventeen below are what the old
 * scope was concealing.
 *
 * ## The entries, by the reason each cannot be read
 *
 * - **A statement about what an experiment covered.** `MR-02` — the aggregation was
 *   measured over public shards, so nothing distinguished a map that moved data from one
 *   that did not. `AOT-03` and `BENCH-06` — a cross-machine half descoped and unmeasured.
 *   No call-site search can hold "this was never tried".
 * - **A statement about which entry point, not which caller.** `NET-06`, `AOT-05`,
 *   `MR-03`…`MR-07`. The symbol has callers and the row says so; what is open is that the
 *   caller is behind a flag, or is a test rather than a page, or is one of two merge paths.
 *
 *   **`SCHED-05` was the clearest example of this bucket and is no longer in it, which is
 *   worth keeping rather than deleting.** It read: *`eligibleNodes` is called by both
 *   placers, and the open leg is that no entry point ever labels a shard `sovereign` — a
 *   claim about an argument value, which this file does not read.* Every clause of that is
 *   still true of the mechanism and the middle one stopped being true of the tree in Phase
 *   23, when `bin/bench.ts` began submitting `label: 'sovereign'`. So the entry sat here,
 *   correctly exempt from a call-site check, while the row it exempted went stale in the
 *   one way a call-site check could never have caught — **which is what this list is for
 *   and also its whole cost**: an id here is a promise to re-read the row by hand, and that
 *   promise went unkept for five days. The row is `Done` as of 2026-08-11 and the id is
 *   gone from the list below.
 *
 *   **`VER-08` and `AUTH-05` were here for one day and are not any more, which is the
 *   whole lifecycle this list is supposed to have.** Both carried a checkable claim —
 *   *`attestResults` has no production caller* — until Plan 19-15 composed that wrapper
 *   at both node factories and made it false; correcting each row on 2026-08-03 left it
 *   saying only the argument-value claim it had always also said, so both were added
 *   here in the same commit. Plan 19-09 then satisfied that claim too — a sovereign
 *   shard pinned to a real owner's user key, placed on a discovered replica set of two
 *   `bin/agent.ts` processes — so both rows are now `Done`, are no longer *unreached*,
 *   and dropping out of this list is the assertion below noticing. **A row losing its
 *   checkable claim by being *satisfied* must be added here in the same commit, and
 *   removed in the same commit as the tick.** Neither direction can pass silently: the
 *   check is a set equality.
 *
 *   `VER-09` and `VER-10` went the other way in the same 19-15 commit and are
 *   deliberately *not* here: their remaining absence is the display half, and it is
 *   expressible as a call-site fact — `describeAttestation` renders the three labels for
 *   a human and nothing calls it.
 * - **A statement about a tier or a configuration.** `AUTH-02`, `AUTH-03`, `AUTH-04`,
 *   `NET-03`, `AOT-04`. Both tiers construct the mechanism; what differs is a host
 *   requirement or a measurement not yet taken. A row that reports no absence has no
 *   absence to name.
 *
 *   **`SCHED-04` was the degenerate member of this bucket and closed on 2026-08-11.** Its
 *   entry read *"for `SCHED-04` — nothing at all, the row stating in words that its marker
 *   is conservative rather than descriptive"*, and that is the one case where membership
 *   here was a **countdown rather than a category**: a row with no absence to name is a row
 *   waiting on a re-measurement, and this list has no field for how long one has waited. It
 *   waited nine days. Re-measured and ticked; the id is gone from the list below.
 *
 *   **`AUTH-03`'s membership here was true by accident until 2026-08-06, and the audit is
 *   worth keeping.** Its row *did* name an absence — *"`delegate`, `CapabilitySupplier`
 *   and `RemoteExecutor.execute`'s supplier branch have a production adapter and zero
 *   production callers"* — and that absence had become false when Phase 23 gave the leg a
 *   caller. Nothing failed. `23-VERIFICATION.md` ran the two {@link NO_CALLER} patterns
 *   against the literal row and both returned **zero matches**: three subjects in one
 *   clause, and *"zero production callers"* rather than *"has no production caller"*, are
 *   outside the shapes `parseRows` reads. So the row sat exempt under a stated reason that
 *   was not its real one, which is this repository's most-repeated defect wearing a
 *   different coat — the population a guard acts on was not the population that paid for
 *   it. The row's prose was corrected in the same commit as this note and **no longer
 *   claims a call-site absence at all**, which is what makes its membership here honest
 *   rather than lucky. What remains unproven for `AUTH-03` is a measurement (the browser
 *   factory's authorizer) and a pending ruling (Phase 22 on entry-point reachability) —
 *   genuinely this bucket. **If a future edit reintroduces a call-site claim to that row,
 *   phrase it as ``` `X` has no production caller ``` so the parser can read it, and
 *   delete `AUTH-03` from this list in the same commit.**
 *
 * `BROW-02` **was** deliberately not here, on the stated ground that its reason was the
 * hook shape: no node supplied `serveAgent`'s `ledger` hook, and the third shape read
 * that. Plan 20-02 satisfied it — both node factories now build a real
 * `StartOutcomeLedger` and record their own start row into it — so the row lost its only
 * checkable claim **by being satisfied**, which is the direction this list's own rule
 * says must be recorded in the same commit. Its remaining absence was then a measurement
 * not yet taken (a tab showing counts it could only have obtained from a peer, Plan
 * 20-06), which put it in the tier-or-configuration bucket rather than in any of the
 * three call-site shapes. Left visible rather than rewritten, because a reader who finds
 * only the new sentence cannot tell a row that never had a claim from one that closed the
 * claim it had.
 *
 * **And the measurement had been taken.** `packages/node/src/peer-ledger.e2e.test.ts`
 * quotes Phase 20 criterion 5 in its own header and reads two foreign browser families
 * off a live page in each of two engines. The row went on citing 20-06's absence, and
 * this entry went on citing the row — **an id here is a promise to re-read the row by
 * hand, and the promise was the only thing holding it.** That is the third such lapse
 * recorded on this list in one sweep (`SCHED-04`, `SCHED-05`, `BROW-02`), which is a fact
 * about the device rather than about the three rows: this list has no expiry and nothing
 * counts how long an entry has sat. `BROW-02` is `Done` as of 2026-08-11 and is removed
 * below.
 *
 * ## What membership costs, from 2026-08-11 — the sentence above is now enforced
 *
 * *"An id in this list is a promise to re-read that row by hand"* was, until this date,
 * **prose with no mechanism under it**, and the paragraph immediately above says what that
 * cost: four rows stale in the same sweep, all four in the **pessimistic** direction — a
 * `[ ]` too modest, which no other guard in this repository can see, because nothing fails
 * when a row under-claims. This is no longer a list of ids. Every entry is an
 * {@link UnreadRow}: a bucket ({@link Because}, so *"nothing at all"* cannot be a reason),
 * a dated re-read, and a **measured** witness list. Three cases below hold it —
 * {@link REREAD_INTERVAL_DAYS} bounds how long a promise may stay outstanding,
 * {@link witnessDrift} reddens when the evidence under a row moves, and the register is
 * well-formed and capped at {@link REREAD_REGISTER_CEILING}.
 *
 * ## Why this defect landed here and in no sibling register — checked, not assumed
 *
 * The four registers that behave alike were read on 2026-08-11 against **what their guards
 * consume**, not against what their docblocks claim, and none of them has this property:
 *
 * | Register | What re-derives its members every run |
 * |---|---|
 * | `reachability-dispositions.ts` `DISPOSITIONS` | `reachability-guard.node.test.ts` re-derives the whole `global-object-hop` class and reddens in **both** directions; a disposed symbol that becomes reachable is `stale`, one that stops being a callable barrel export is `orphaned`; ceiling with no slack |
 * | `ACCEPTED_SIGNATURE_COMPARISONS` | exact set equality against a live scan, each entry anchored on **source text** rather than a line, plus a stale-entry case and a ceiling sited at size + 1 |
 * | `CHECKBOXES_WITHOUT_A_ROW` | holds **no members at all**, kept as an empty set under an equality so that one appearing fails |
 * | `EXPECTED_ABSENT` | not hand-maintained — derived from `FINDINGS`, so membership is not a choice |
 *
 * `acceptance-traceability.node.test.ts`'s `FINDINGS` is the near miss and is worth naming
 * rather than quietly passing over. Its entries carry a `found` date that **nothing reads**,
 * and its docblock states a hand obligation — *"label the test, or clear the box"* — with no
 * bound on it, which is this defect's shape. But its substantive claim, *"no tracked test
 * file names this id"*, is re-derived every run by an exact set equality, so the claim
 * cannot go quietly false; only the remediation is unbounded. **That is a different and
 * smaller thing, and it was left alone deliberately** — a countdown there would redden on
 * work rather than on a lapse, which is the theatre this file is trying not to build.
 *
 * **The structural reason, which is why no sibling needed fixing.** Every one of those
 * registers holds entries carrying a claim a machine re-derives, so staleness reddens by
 * construction. This register is the one whose **membership criterion is literally that the
 * entry's claim cannot be machine-checked**. It could not inherit the others' defence, and
 * the defect landed in the only place with no defence available. That is not a coincidence
 * to guard against everywhere; it is the definition of this set, and the countdown is the
 * substitute for a re-derivation that cannot exist.
 *
 * ## The seed dates are derived, not invented
 *
 * No entry here recorded when it was last examined, because until 2026-08-11 there was no
 * field to record it in. Inventing one would be the worst available option — a fresh date
 * on every row would reset all fifteen countdowns to zero and make the first sweep vacuous,
 * which is exactly the shape of guard this file exists to refuse. So each `reread` is
 * seeded with **the day that row's traceability line was last edited in
 * `.planning/REQUIREMENTS.md`**, derived by scanning `git log -p` over that file for the
 * last commit to add a line matching `| <id> |`. That is the last date somebody
 * demonstrably had the row in front of them, it is a fact about the history rather than a
 * guess, and it is the conservative choice in the direction that matters: a row edited
 * without a re-read reads here as *more* recently examined than it was, so this register
 * understates its own backlog rather than overstating it.
 */
const REREAD_REGISTER: readonly UnreadRow[] = [
  // ── Added 2026-08-05 by Plan 20-12 and RESOLVED the same day by Plan 20-13 ──────────
  //
  // Seven ids stood here for a few hours: `CHURN-01`…`CHURN-06` and `SCHED-03`. They did
  // not lose their claim by being satisfied and did not lose it by being rephrased — they
  // lost it because **the symbol they named was deleted.** Every one read *"`runResilient`
  // has no caller"* or similar, 20-12 removed `runResilient` and its module under WIRE-04,
  // `EXPORTED` stopped holding the name, and `parseRows` stopped extracting the claim. That
  // was this list doing its job loudly rather than seven rows going quietly unread, and
  // 20-12 recorded it as a hand-over with the standing rule attached: **delete them in the
  // same commit that gives them a claim again.**
  //
  // Five are gone, in the two different ways the rule allows:
  //
  // - `CHURN-01`, `CHURN-02`, `CHURN-05` and `CHURN-06` are no longer *unreached* at all.
  //   Their verdicts are `Done`, so they leave this list by leaving the population — the
  //   set equality below is what makes that removal compulsory rather than optional.
  // - `CHURN-03` is still *Partial* and now carries a claim a search can read: its row says
  //   `checkpointChain` and `remainingWork` have no production caller, which is true and is
  //   the shape of what is genuinely still unwired about it — a checkpoint mechanism whose
  //   history nothing walks, because no production submitter supplies `SubmitOptions.
  //   checkpoints` at all.
  //
  // Two stay, with the reason each stays rewritten rather than inherited:
  //
  // - `CHURN-04` — its open leg is an **argument value**: renewal is conditional on
  //   `JobSpec.admit`, which is optional, and only `bin/bench.ts --discover` — off by
  //   default — supplies it in production. Every symbol the row names has a caller. That is
  //   the `SCHED-05` bucket exactly, one requirement over.
  // - `SCHED-03` stood here on the same reasoning — its open leg was a **tier**, the browser
  //   factory's refusal never having been driven — and it is **REMOVED on 2026-08-11**,
  //   because the row is `Done` and has left the *unreached* population. The sentence that
  //   kept it here was quoted, as the thing it came to refute, in the header of the very
  //   spec that closed it (`tab-refusals.e2e.test.ts`), and neither this list nor the row
  //   noticed for five days. Fourth instance in one sweep. **An id here is a promise to
  //   re-read a row by hand, and nothing in this file counts how long the promise has been
  //   outstanding** — which is the one thing that would have caught all four.
  // **Re-read 2026-08-16, and the leg this row was kept for is CLOSED — the entry stays for
  // a narrower reason.** The sentence above says the open leg is an *argument value*: renewal
  // is conditional on `JobSpec.admit`, and *"only `bin/bench.ts --discover` — off by default —
  // supplies it in production"*. That stopped being true on 2026-08-16.
  // `browser/demo/main.ts#runColouring` now passes `admit: rpcAdmission(node.rpc)` with no flag
  // in front of it, so an ordinary visitor's cube ladder probes lease holders and renews on
  // evidence. The owner's 2026-08-15 ruling — a capability reachable only behind an
  // off-by-default flag is not shipped — is what makes that a change of state rather than a
  // second instance of the same one.
  //
  // **What is still not driven, stated so the row is not read as closed.** The *renewal* the
  // probe grants is proven by `packages/core/src/lease.test.ts` and by `submit.test.ts`'s
  // renewal pair, both against fixtures. Nothing measures a renewal happening on a live tab
  // fabric — that needs a peer tab held past a lease deadline while still executing, which no
  // spec in this repository stages. So `because` reads true on its second word only, exactly
  // as the AUTH-02 row below does, and the promise this id carries is now to drive *that*.
  //
  // The new witness is the weaker of the two on purpose and says so in its own docblock: it is
  // a source-text reading of the shipped call, not a measurement of a renewal. It is here
  // because it is the only instrument that sees whether a production caller still exists, and
  // that is the fact the previous sentence got wrong for eleven days.
  //
  // **RE-READ 2026-08-18, and the promise this entry carries is now a DIFFERENT one — the
  // row was being held open on the wrong leg.** Everything above, and the row itself, holds
  // CHURN-04 open on *renewal*. CHURN-04's own sentence is *"Task ownership is leased and
  // **re-dispatched on lease expiry**"*, and renewal is the mechanism that PREVENTS an
  // expiry. The substitution has stood since Phase 20.
  //
  // What the requirement asks is genuinely unread across real processes, and the reason is
  // exact: `churn-agents.node.test.ts` filters losses on `expired || surrendered` and
  // records at `:802` that **every loss it measures is a surrender** — a SIGKILLed socket
  // closes well inside `RPC_TIMEOUT_MS`, so `submitJob` surrenders and the deadline never
  // bites. The only spec that drives an `expired` through `submitJob` at all is
  // `job/submit.test.ts:1460`, on a **virtual** clock. And the knob is already named by the
  // file that cannot use it (`churn-agents.node.test.ts:805-807`): an `rpcTimeoutMs` above
  // the lease, or a relay reservation outliving the process.
  //
  // So `because` still reads true on its second word — nothing an entry point drives ever
  // reaches either leg — but the promise this id now carries is to drive an **expiry**, not
  // a renewal, and that is MEASURING rather than a workload decision. Not taken in this pass
  // because the arm costs 30 s of wall clock by construction and moves `slow-specs`' table.
  //
  // **REMOVED 2026-08-18, later the same day, because the promise above was kept.** This is
  // the ordinary exit and the one this list exists to encourage: the entry named the arm that
  // was missing, and the arm was built. `packages/node/src/lease-expiry.e2e.test.ts` drives an
  // `expired` lease across six spawned `bin/agent.ts` processes and reads the re-dispatch that
  // follows it, and `bin/agent.ts --lease-ms` — with `JobSpec.leaseMs` behind it — is what made
  // that affordable: at `DEFAULT_LEASE_MS` the arm costs 30 s by construction, at
  // `--lease-ms 2000` it costs two, and the *comparison between two lease values* is a stronger
  // reading than either arm alone. **Neither of the two objections in the paragraph above
  // survived contact.** The whole file runs in 24 s rather than the 30 s per arm the constant
  // would have forced, and `slow-specs`' table did not move at all — the file is an
  // `.e2e.test.ts` and the `node` project excludes that suffix, which a full sweep confirmed
  // at 197 files unchanged. The row is `Done` in `REQUIREMENTS.md` and has
  // therefore left the *unreached* population, which is what makes this removal compulsory
  // rather than optional. {@link REREAD_REGISTER_CEILING} follows it down in the same commit.
  //
  // **What did NOT move with it**, stated here because a removal note that only lists wins is
  // how the next substitution gets made: nothing drives a lease **renewal** on a live fabric,
  // and nothing can with this instrument — a holder silenced hard enough for its lease to
  // expire cannot answer the renewal probe. Renewal stays proven by `lease.test.ts` and
  // `submit.test.ts`'s renewal pair on a virtual clock. That is a different sentence from
  // CHURN-04's, which names expiry, and the four paragraphs above are kept precisely because
  // they are the record of this row being held open on the wrong one for a whole phase.
  // ── The pre-existing entries ───────────────────────────────────────────────────────
  // ── `AUTH-02` was here until 2026-08-18 and is **REMOVED**, by the ordinary exit ────
  //
  // Its row is `Done`, so it is out of the *unreached* population and the set equality below
  // makes the removal compulsory. {@link REREAD_REGISTER_CEILING} follows it down in the same
  // commit.
  //
  // **It left by the exit this list exists to encourage: the entry's own promise names the
  // thing that was built.** The last re-read, on 2026-08-18, recorded *"what is left is a
  // configuration fact and a missing behavioural reading — no spec observes a tab that enrolled
  // THROUGH THE UI excluding a connected-but-unverified peer off the wire"*, and priced it at
  // *"~60-90 lines to join them, no production change needed"*. Both halves held.
  // `visitor-enrolment.e2e.test.ts` gained a second case per engine that clicks `#allow`,
  // signs in, and clicks `#enrol` — it clicked `#join` too until `42-06`, and stopped
  // because since `42-04` unlocking starts the node and `#enrol` restarts it so that it
  // enrols, so the third press was on a control the page had already spent — restarts on
  // the SAME ORIGIN through
  // `/packages/browser/harness/capability.html` — which the seed's own Vite server serves on
  // the same port as the demo page — and reads `fetchBlock` through the composed
  // `FetchingBlockstore`. No production file changed.
  //
  // **`because: 'tier-or-configuration'` is worth a sentence on its way out, because both of
  // its words were true at different times and neither is now.** It named a package boundary
  // first — `PeerVerifier` sat in `@o2/node`, which `@o2/browser` does not depend on — and
  // that ended when the module moved to `@o2/libp2p` on 2026-08-14. It then named a
  // configuration fact: no production call site passed `trustedIssuers`, so a tab pinned
  // nobody and `verifiedPeers`' empty-set fail-open handed it every connected peer. That
  // ended on 2026-08-17, when the demo grew the enrolment control a visitor clicks. What
  // outlived both was neither a tier nor a configuration but a **missing instrument**, and
  // this register has no `because` for that — which is itself the observation, and the reason
  // the entry sat here for two moves after the thing it named had been fixed.
  //
  // The fourteen witnesses go with it. Two are worth naming because they are the pair the
  // close turns on and a later reader tracing this will want them:
  // `packages/node/src/tab-pinning.e2e.test.ts`, which makes the same off-the-wire reading
  // with key material a driver generated, and `packages/node/src/visitor-enrolment.e2e.test.ts`,
  // which makes it on a tab a visitor enrolled with the mouse. The difference between those
  // two sentences is the whole of what this row was waiting for.
  //
  // **RE-READ 2026-08-18, and the promise stops being a promise to wait.** The row said
  // *"exactly one thing keeps this row open"* — whether a capability travelling only behind
  // `--discover --sovereign` counts as entry-point reachable — and *"Owner's call"*. **The
  // call was made on 2026-08-15** and is recorded at
  // `.planning/consults/2026-08-15-owner-ruling-off-by-default-flag.md`: *"It must work with
  // no flag."* This file was already applying that ruling in CHURN-04's entry above while
  // `REQUIREMENTS.md` cited it nowhere — one document acting on a ruling the other had not
  // heard of, and no guard can catch that, because a consult is not a row.
  //
  // So the open item is build work owed, and it is checkable by symbol: no no-flag dispatch
  // hands a real `CapabilitySupplier` to a `RemoteExecutor`. Every demo executor is
  // `'dispatches-unauthenticated'` and so is `bin/agent.ts:1602`. The nearest edge is
  // `demo/main.ts:1900`, which emits `label: 'sovereign'` with no flag and carries no chain
  // because `attestedNodes` declares `ownerId: 'public'` on every descriptor, making the
  // shard structurally unplaceable — the source says so at `:1855-1868` and names the
  // escape hatch.
  //
  // ── `AUTH-03` was here until 2026-08-19 and is **REMOVED**, by the exit this list exists
  // to encourage: the entry's own promise named the thing that was built ────────────────
  //
  // Its row is `Done`, so it is out of the *unreached* population and the set equality below
  // makes the removal compulsory. {@link REREAD_REGISTER_CEILING} follows it down in the same
  // commit.
  //
  // **The promise above is discharged literally, symbol for symbol.** It read: *"no no-flag
  // dispatch hands a real `CapabilitySupplier` to a `RemoteExecutor`. Every demo executor is
  // `'dispatches-unauthenticated'` and so is `bin/agent.ts:1602`."* `bin/agent.ts`'s sovereign
  // coordinator leg hands `discoverCandidates` a `(nodeId) => CapabilitySupplier` that signs
  // with the seed of the task's own owner, and every `RemoteExecutor` that helper builds
  // inherits it. `sovereign-agent.e2e.test.ts` reads the consequence off four spawned
  // processes: each owner-pinned shard agreed on its own owner's process, and the descriptors
  // it was placed against carry `certificate.userKey` as `ownerId` — a fact about a signed
  // statement the requestor verified, not a value it chose.
  //
  // **And the flag question the entry was waiting on is answered rather than dodged.** The
  // ruling of 2026-08-15 says a capability behind an off-by-default flag is not shipped; the
  // refinement of 2026-08-18 says a flag for which **no** default would be correct, because it
  // names which role the process takes, is a role selector and is exempt. `--sovereign-owner`
  // names *whose data this process acts for*: a shipped binary can default to no owner, for
  // the same reason `--owner-key` has no default on the serving side. The argument is written
  // at the flag itself, which is the burden that refinement places on any flag claiming it.
  //
  // The nine witnesses go with it. The one worth naming is the pair the close turns on:
  // `packages/node/src/browser-capability.e2e.test.ts`, which shows a live tab *judging* a
  // chain, and `packages/node/src/sovereign-agent.e2e.test.ts`, which shows a runnable binary
  // *minting and carrying* one. The difference between those two sentences is the whole of
  // what this row was waiting for.
  //
  // ── `AUTH-04` was here until 2026-08-18 and is **REMOVED**, by the exit this register
  // has the fewest instances of: the decision it was waiting on was taken ────────────────
  //
  // Its entry read that `because` was the weakest word in it, that what held the row open
  // was neither a tier nor a configuration but *no graduated per-identity cost exists
  // anywhere in this repository*, and — the sentence that matters — that **this is an
  // OWNER DECISION and cannot become a measurement: the thing to measure is not
  // implemented.** Every clause of that is still true of the tree. Nothing was built, no
  // search result changed, and `core/enrollment.ts` still says against its own interest
  // that no mitigation machinery exists.
  //
  // **What changed is the ruling, not the repository**, and that is the departure shape
  // worth naming, because it is the one an agent is most likely to mistake for a descope.
  // The owner ruled on 2026-08-18 that an aggregate cap **is** the cost AUTH-04 asks for.
  // The row was then rewritten to state the property that is measured — issuance bounded
  // per provider per window, on a quantity no request field can rotate around, surviving a
  // restart — and it is measured, by `core/enrollment.test.ts`'s twenty-fresh-keys case
  // and window slide and by `node/enrollment-cost.node.test.ts` across real spawned
  // `bin/agent.ts` processes. The superseded sentence is quoted in the row rather than
  // deleted, and the row states in its own words what it does *not* claim.
  //
  // So the id leaves by the same rule every other departure obeys — its row is `Done`, so
  // it is out of the *unreached* population and the set equality below makes the removal
  // compulsory — and {@link REREAD_REGISTER_CEILING} follows it down within the hour.
  //
  // **Flagged by the first run of this register at 16 days outstanding, re-read
  // 2026-08-11, and it STANDS.** The row says the relay is browser-dialable and that
  // AutoTLS needs a public host. Its one witness carries the first half by name —
  // `describe('NET-03 — a listening node presents a browser-dialable address')` in
  // `relaying.node.test.ts`, which asserts a WebSockets listen address and no `/certhash/`
  // literal. The second half was checked in the direction that matters, the pessimistic
  // one: `git grep -il 'autoTLS|libp2p.direct|letsencrypt|acme'` over `packages` and
  // `tools` returns three files and **none of them is an implementation** — two generated
  // base64 fixtures and one protocol spec whose match is incidental. No `@ipshipyard/
  // libp2p-auto-tls` dependency exists in any `package.json`. The row is not stale; the
  // open leg is a hosting decision, which is what `tier-or-configuration` means.
  //
  // **Second witness arrived 2026-08-16, and the `reread` date deliberately did not move**
  // — the rule this register set for `BENCH-06` on 2026-08-14, applied to the row it fits
  // just as well. `seed-binary-join.e2e.test.ts` began title-naming this row because the
  // *reservations* clause acquired something it did not have: the real `bin/seed.ts`
  // binary, spawned as its own process on real sockets, joined by two real Chromium
  // contexts that fetch `/bootstrap.json`, reserve, and find each other — with the
  // reservation read back **over HTTP from the seed process**, so the reading cannot come
  // from an in-process object the harness already held. The previous witness,
  // `relaying.node.test.ts`, asserts a browser-dialable listen address; it does not put a
  // browser on it.
  //
  // **The acquisition clause was measured on 2026-08-17, and the sentence that held it open
  // was wrong in a way worth recording.** For weeks this entry read: *"no spec written on
  // this host can acquire it: AutoTLS proves control of a publicly reachable address to
  // `registration.libp2p.direct`, which a private host behind NAT with no public DNS name
  // cannot do."* The first half is a fact about **Let's Encrypt** — a public authority will
  // not name a domain you cannot show control of — and it was restated as a fact about the
  // *mechanism*, which is this project's most-repeated failure mode.
  //
  // The mechanism needs a certificate authority. `packages/node/src/local-acme.ts` is one:
  // RFC 8555 over loopback with every JWS verified against the account's own key, a UDP DNS
  // zone the authority really queries, and a p2p-forge stand-in that authenticates the caller
  // through libp2p's own PeerID-auth handshake. `@ipshipyard/libp2p-auto-tls` — now a real
  // dependency of `@o2/node`, which the previous entry correctly noted it was not — runs
  // against it unmodified and `auto-tls.node.test.ts` reads seven cases off it, including a
  // TLS handshake that validates the acquired chain and a restart that places no second order.
  //
  // **What is still hosting and still open**: the authority is not Let's Encrypt, and the
  // node's dialable address is *declared* through `appendAnnounce` rather than bound, because
  // every interface on this host is RFC 1918 or a ULA. So the row keeps its
  // `tier-or-configuration` cause — but for the deployment decision it always was, not for a
  // measurement nobody could take.
  //
  // **Flagged at 15 days outstanding and RE-READ 2026-08-31. The row STANDS and is
  // re-recorded, not ticked — and the reason it is not ticked is the one thing about this
  // requirement that has not moved in a fortnight.** All three witnesses were run against the
  // tree rather than read: `auto-tls.node.test.ts` and `relaying.node.test.ts` 22 of 22 in the
  // `node` project, `seed-binary-join.e2e.test.ts` 2 of 2 in `e2e`. Every claim the row makes
  // about them still holds.
  //
  // **What moved since 2026-08-17, stated first because it is the half that tempts a tick.**
  // The Cloudflare route stopped being source and became a deployment: the hosted node has
  // answered at `o2-bootstrap.af-4a0.workers.dev` since 2026-08-27 across eight tagged
  // releases through `v2.0.0-rc.8`, holding one PeerId across every eviction and redeploy; its
  // relay carries real reservations (`relayService.inboundHopStreams` 13 read live today); and
  // as of today it answers the fabric's rendezvous, so it can introduce the peers it holds
  // rather than merely hold them. Phase 30's criteria 1 and 3 closed against it in the same
  // pass. On that route TLS is a commercial certificate terminated at Cloudflare's edge with
  // nobody managing one, which reads like both of NET-03's clauses at once.
  //
  // **It is not, and the row already says why in its own words**: on the Cloudflare route the
  // certificate requirement *does not arise* rather than being met, and a requirement that
  // does not arise has not been satisfied. Nothing in this re-read disturbs that reading; the
  // deployment made the sentence more tempting, not less true.
  //
  // **What did NOT move, which is the whole of what holds the row open.** The AutoTLS leg is
  // untouched: the authority `auto-tls.node.test.ts` orders from is still `local-acme.ts`, a
  // loopback RFC 8555 authority this repository runs, and not a public one; and this host
  // still has no interface that is not RFC 1918 or a ULA, so the dialable address is still
  // *declared* through `appendAnnounce` rather than bound. Both are hosting decisions, which
  // is exactly what `tier-or-configuration` names. No spec acquired or lost a title-naming of
  // this row — `witness-drift` was green in the same run — so the witness list is unchanged.
  {
    id: 'NET-03',
    because: 'tier-or-configuration',
    // **RE-READ 2026-09-14 at 15 days outstanding — the verdict is unmoved, and nothing about
    // the row moved either.** All three witnesses were RUN rather than read: `auto-tls` and
    // `relaying` 22 of 22, `seed-binary-join` 2 of 2. Both gates stand exactly as the row
    // states them. The AutoTLS route still wants a public certificate authority and a publicly
    // reachable interface, and this host still has no interface that is not RFC 1918 or a ULA.
    // On the Cloudflare route the certificate requirement **does not arise** — TLS is a
    // commercial certificate terminated at the edge with nobody managing one — and a
    // requirement that does not arise has not been met. What moved in the fortnight since the
    // last re-read is elsewhere: the hosted tier gained three placement configurations and a
    // browser pair now upgrades away from it under a committed spec (`HOST-02`). Neither
    // touches a certificate, which is why the date moves and the verdict does not.
    //
    // **RE-READ 2026-09-29 at 15 days outstanding, bound 14 — the verdict is unmoved again.**
    // All three witnesses were run rather than read: `auto-tls` and `relaying` together with
    // NET-15's node-lane witness 34 of 34, `EXIT=0`; `seed-binary-join` 2 of 2 on the e2e
    // project, `EXIT=0`. The host was oversubscribed for the first run, which voids its
    // durations and not its verdicts. Neither gate moved: `auto-tls.node.test.ts` still orders
    // from `local-acme.ts`, and this host still has no interface outside RFC 1918, a ULA or
    // link-local. No commit since 2026-09-14 touches any of the three witnesses or
    // `local-acme.ts`.
    //
    // **RE-READ 2026-11-21 at 53 days outstanding, bound 14 — the verdict does not move.**
    // All three witnesses were run rather than read: `auto-tls` 7 of 7 and `relaying` 15 of
    // 15 in one node-lane run with the other rows' node witnesses, `EXIT=0`, host quiet
    // (load/core 0.17 before, 0.19 after); `seed-binary-join` 2 of 2 in the e2e lane,
    // `EXIT=0`. `git log --since=2026-09-29` returns no commit touching any of the three
    // witnesses or `local-acme.ts`, and the only commits since 2026-10-07 are Phase 47
    // planning documents that do not name this row. Both gates stand: the authority is still
    // `local-acme.ts`, not a public one, and the address is still declared through
    // `appendAnnounce`, not bound. The interface inventory of this host was not re-taken.
    reread: '2026-11-21',
    witnesses: [
      'packages/node/src/auto-tls.node.test.ts',
      'packages/node/src/relaying.node.test.ts',
      'packages/node/src/seed-binary-join.e2e.test.ts',
    ],
  },
  //
  // ── `NET-06` was here until 2026-08-18 and is **REMOVED**, by the first exit the rule
  // allows: its row is `Done`, so it leaves the population and the set equality below makes
  // the removal compulsory. {@link REREAD_REGISTER_CEILING} follows it down in the same
  // commit ─────────────────────────────────────────────────────────────────────────────
  //
  // **It left because the thing it promised was built, which is the exit an entry here is
  // supposed to have and the one it least often gets.** Its promise, written the same
  // morning, was *"to build the reader rather than to look for one"* — the reader of a
  // routing answer that decides **who is dispatched to**, as opposed to the one already
  // shipping that decides what a descriptor says about a peer somebody else chose. That
  // reader is `demo/main.ts`'s `discoveredPool`: it keeps the `RemoteExecutor`s
  // `discoverCandidates` built for the peers it qualified and the caller never named, and
  // each of the four job surfaces appends them to its pool. Read across real processes by
  // `attestation-ui.e2e.test.ts`'s NET-06 case at `peerIds: []`, and planted — the append
  // replaced by a zero-length slice — where the run collapses to the submitter alone.
  //
  // **What did NOT move, recorded because it is the claim this entry spent thirteen days
  // on and because a reader meeting a smaller register needs to know it was not waved
  // through.** `BrowserNode.recordIndex` — `DhtRecordIndex` over
  // `RpcRecordIndex(rpc, () => verifier.verifiedPeers)`, composed at `browser-node.ts:1543`
  // and exposed at `:917` — still has no reader, and `discoverCandidates` still builds its
  // own bare `RpcRecordIndex` internally with no field to hand it one. That was this
  // entry's stated seam and it is *unchanged*. What changed is the reading of whose seam it
  // is: `.recordIndex` occurs exactly twice repo-wide, both assignments
  // (`browser-node.ts:1108`, `fabric-node.ts:1621`), so the **Node tier has no reader
  // either**. A port neither tier consumes is not a browser being a lesser peer, and
  // NET-06's sentence is *"a browser peer differs from a backbone peer only in that it
  // cannot bind a listening socket"*. The asymmetry that did exist — `bin/bench.ts
  // --discover` selecting executors from an index answer while no tab could — is the one
  // that closed. Wiring the DHT index into the page's 5 s per-dispatch budget was declined
  // rather than forgotten: `DHT_QUERY_TIMEOUT_MS` is 5 000, `discoverExecutors` calls
  // `recordsFor` in sequence, `CANDIDATES_DEADLINE_MS` is also 5 000, and no spec in this
  // repository has ever measured a kad query across processes.
  // ── Added 2026-08-18 under the owner's flag ruling of 2026-08-15 ───────────────────
  //
  // `.planning/consults/2026-08-15-owner-ruling-off-by-default-flag.md`: *"It must work with
  // no flag."* Three rows were unticked under it — `SCHED-01`, `MR-02` and `VER-09` — and
  // only two arrived here, which is the register working rather than the sweep being
  // incomplete. `VER-09` carries `describeAttestation` **has no production caller**, a claim
  // this file reads for itself, so adding it would be recording as unreadable a row another
  // case in this same file already reads.
  //
  // **`SCHED-01`'s entry stood here and was removed on 2026-08-18, the same day it was
  // added, because the row was satisfied rather than re-recorded.** Its promise was *"to
  // build a no-flag caller, not to look for one"*, and `packages/browser/demo/main.ts`'s
  // `discoveredPool` is that caller. The removal is recorded rather than silent
  // because the set equality below is a two-way check and a reader meeting a smaller
  // register needs to find which direction moved it. `MR-02` did not move with it: what
  // that row needs is a sovereign shard that **executes**, and the same day's measurement
  // off `demo-byo.e2e.test.ts` shows the page cannot yet reach one — `authorizeCapability`
  // answers *"no pinned owner key"* on every peer tab and `guardSovereignty` answers
  // *"not cleared to execute sovereign data"* on the submitting one.
  //
  // The entry below is `entry-point-not-driven` in the most literal sense the bucket has:
  // the mechanism is measured, and the only thing that reaches it is a command-line flag that
  // is off unless somebody types it. It cannot be phrased as one of the three checkable
  // shapes — the symbol it turns on **does** have a production caller, so `NO_CALLER` is
  // false of it, and `ONLY_THROUGH` cannot express *"reachable only when `DISCOVER` is
  // true"* because `DISCOVER` is a module-scope `const` in `bin/bench.ts` and not an export,
  // so the extraction filters it out and the sentence silently stops being a claim. That is
  // the gap this register exists for.
  //
  // ── `MR-02` was here until 2026-08-19 and is **REMOVED**, by the ordinary exit: its row is
  // `Done`, so it leaves the *unreached* population and the set equality below makes the
  // removal compulsory. {@link REREAD_REGISTER_CEILING} follows it down in the same commit ──
  //
  // **The promise is discharged on the half of the row's own sentence it named.** The entry
  // read that the cause is `entry-point-not-driven` and that *"the promise is to hand [a tab or
  // an agent] one"* — a real owner identity. `bin/agent.ts`'s sovereign coordinator leg hands an
  // agent one: `--sovereign-owner` names the owner, discovery builds descriptors whose `ownerId`
  // is `certificate.userKey`, and `reduceSovereignJob` gains its second production call site and
  // its first with no flag in front of it. `sovereign-agent.e2e.test.ts` reads one combine at two
  // replicas, coverage 2/2 complete, and an aggregate of 655 that decomposes into two quoted π
  // differences — off four spawned processes, with each owner's store holding only its own row
  // when read back after both were stopped.
  //
  // **The tab half did not arrive and the row says so in its own words rather than in this
  // list.** That is worth stating here because this register's failure mode is the opposite:
  // an entry that leaves while the thing it named is still open. It did not. The row's subject
  // is *an owner computing a local partial over its own data*, two owners now do that from a
  // command line, and the page's separate refusal is recorded in `VER-09`'s row where the
  // mechanism actually sits.
  // ── `MR-04` was here until 2026-08-18 and is **REMOVED**, by the reword its own entry
  // had been asking for since 2026-08-14 ──────────────────────────────────────────────
  //
  // Its entry said the open clause — *every participant computes an identical tree with no
  // consensus* — described an experiment nobody has run **and nobody can run as the row is
  // written**, because `deriveReduceTree` has one production call site inside the requestor
  // and the projection closure never crosses a wire. It also recorded, twice and four days
  // apart, that the reword *"is still drafted and still not applied"*. The owner applied it
  // on 2026-08-18.
  //
  // **The exit is the one this register is least comfortable with and the entry is therefore
  // worth keeping in view: the requirement's subject was narrowed.** The clause was
  // *withdrawn*, not satisfied. What guards against that being a descope is not this list —
  // it is that the narrowing's premise stopped being prose in the same commit: the row now
  // says `deriveReduceTree` is reachable only through `reduceJob`, which is the
  // {@link ONLY_THROUGH} shape, so the `only-through` case below re-derives the premise from
  // the tree on every run and reddens the day a second production derivation site appears.
  // An entry here is a promise to re-read by hand; a parsed claim is better than a promise,
  // and swapping one for the other is the direction this list exists to encourage.
  //
  // The id leaves because its row is `Done` and the set equality below makes that compulsory;
  // {@link REREAD_REGISTER_CEILING} follows it down in the same commit.
  // `MR-06` was here until 2026-08-18 and is **REMOVED**, by the second exit the rule allows:
  // its row is `Done`, so it leaves the population and the set equality below makes the
  // removal compulsory.
  //
  // **It left because its row was re-read against its own witness list, which is the exact
  // thing an entry here promises and the exact thing that had not happened.** The entry sat
  // at `because: 'entry-point-not-driven'` while `tree-reduce-agents.node.test.ts` — the
  // fourth name in its own witnesses — was already carrying
  // `describe('MR-05 / MR-06 — a combine node SIGKILLed mid-reduce is repaired elsewhere')`
  // over eight real spawned `bin/agent.ts` processes, with the no-state-migration half read
  // from both ends and the reduce re-run through the production `reduceJob` entry point.
  // Re-run on the day it left: EXIT=0, 5 passed, real 12.56 / user 56.30, no `skipIf` in
  // the file.
  //
  // **What had kept the row open was a clause the requirement does not contain** — that
  // nothing on the demo page loses a combine to churn. That clause is true, is re-measured,
  // and is retained in the row; it is simply not what MR-06 asks. This is the fifth instance
  // of the failure this register was built for: the refuting evidence was in the tree, was
  // named in the entry itself, and nothing put the two in front of the same reader.
  // **Re-read 2026-08-11 at 15 days outstanding, and it stays.** The row was read against
  // its witness. `harness.test.ts:17` does exercise `isSameMachine`, `machineLabel` and
  // `hostCount`, so the row's *same-machine* claim — the label stays derived from the
  // inventory rather than declared — is genuinely measured. That is the half that is met.
  //
  // **It does not discharge the promise, and the reason is worth stating because it is the
  // tempting error.** What holds this row open is the *distinct-machine* half, and the row
  // itself says why that is structural rather than pending: a same-host run has one CPU,
  // one V8 and one libc, so the variables a cross-machine benchmark exists to expose are
  // held constant by construction. No spec can acquire that claim by being written. Citing
  // the same-machine witness to retire this entry would be escaping the register on the
  // strength of the half that was never in question — the overclaim this file exists to
  // catch. So: re-recorded, not removed, and not ticked.
  //
  // **Second witness arrived 2026-08-14, and the `reread` date deliberately did not move.**
  // `bench-fabric.node.test.ts` began title-naming this row because the same-machine half
  // acquired something it did not have on 2026-08-11. The re-read above found that half
  // "genuinely measured" on the strength of `harness.test.ts`, which exercises
  // `machineLabel` over *synthetic* inventories — and that was true of the renderer and
  // false of the run. `bin/bench.ts` built the published `Inventory` from a **one-element
  // array** over its own `hostname()`, with no code path able to add a second host, so
  // `hostCount` was `1` by construction and the published SAME-MACHINE label could not have
  // come out any other way. Replacing `machineLabel(report.inventory)` with the literal
  // string it always produced would have left every published byte identical and no spec
  // red. What is now measured is the missing half of the same-machine claim: agents
  // announce their own host, the driver folds the announcements, and the new witness
  // watches the label follow them.
  //
  // **The date stays at 2026-08-11 on purpose.** Bumping it would buy fourteen days of
  // silence on the strength of work that changed nothing about what holds this row open —
  // the distinct-machine half is still structural, still unmeasured, and still the only
  // reason the row is here. A register whose countdown can be reset by improving the half
  // that was never in question is a register that rewards the overclaim it exists to catch.
  // So: witness added, clock untouched.
  //
  // **Third witness arrived 2026-08-16, clock untouched for the third time, same reason.**
  // `bench-process-ladder.node.test.ts` title-names this row because the same-machine half
  // gained a *ladder*: three rungs of 1, 2 and 4 real `bin/agent.ts` processes, each
  // binding its own listening socket on its own port, with a real job dispatched across
  // them and the derived label asserted at every rung. The second witness proved the label
  // follows one rung's announcements; this one proves it follows them as the process count
  // moves, and that the rungs run at all.
  //
  // **It measures the half that was never in question, and it is explicit about it.** The
  // ladder's own docblock records three runs whose between-run variation exceeds their
  // between-rung variation — including one taken under an unrelated LLVM build where every
  // absolute figure tripled — so it asserts no trend, and it states in its printed output
  // that separate processes give separate address spaces and real loopback sockets but not
  // separate kernels, clocks, hardware or OS builds. That is the `vitest.config.ts:716`
  // ruling carried into the process tier rather than quietly left behind at the engine one.
  //
  // The distinct-machine half is untouched, still structural, and still the only reason
  // this row is here. Witness added, clock untouched.
  //
  // **CLOCK MOVED 2026-08-25, and this time it is the re-read the clock is for.** The
  // promise came due at 15 days against a bound of 14 and the guard said so; the three
  // witnesses were re-run together (EXIT=0, 3 files, 51 tests, none skipped) and read
  // clause by clause against the row. The distinction the two earlier layers drew is kept:
  // 2026-08-14 and 2026-08-16 ADDED WITNESSES to the half that was never in question and
  // deliberately left the clock alone, whereas this was a hand re-read of the kind that set
  // the clock on 2026-08-11 — so the clock moves and `because` does not. The same-machine
  // half re-measured green and the distinct-machine half is where it was: an experiment on
  // a calendar, Phase 39 criterion 4, not a spec anybody can write. The row's own layer
  // records the reading; one stale word (`unscheduled`) was corrected there, and the
  // retired hardware premise still standing in two sibling documents is named.
  //
  // **RE-READ BY HAND 2026-09-09 AT 15 DAYS OUTSTANDING, BOUND 14 — THE ROW STANDS UNCHANGED.**
  // The promise came due a second time and this is the reading rather than a renewal. All three
  // witnesses re-run together on a quiet host: `EXIT=0` read on the line immediately after the
  // command, **3 files, 51 tests, none skipped**, `real 6.72 / user 20.96 / sys 4.18`, load/core
  // 1.80 before and 1.84 after against a ceiling of 4.00. Compared with the 2026-08-25 reading
  // — 3 files, 51 tests, `real 6.42 / user 17.96 / sys 3.75` — the same corpus is intact and no
  // witness has drifted.
  //
  // **Ticking it is still the overclaim this entry exists to prevent.** The same-machine half
  // was never the question; the distinct-machine half needs devices somebody else owns, on more
  // than one continent, and its named closer is Phase 39 criterion 4 — the public run, which has
  // not been made. Nothing in the fortnight since changed that: TURN moved (`NET-12`, this file,
  // 2026-09-09), which is one of the run's blockers rather than the run.
  //
  // **One thing about this row's own history is worth carrying forward.** Its retired premise
  // was *no second machine*, and that was false for a year — the gate was never hardware, it was
  // having something to give a few hundred willing testers. The current blockers are of the same
  // kind: they are about access and about a credential, not about a machine. So the clock moves
  // and `because` does not.
  //
  // **RE-READ BY HAND 2026-09-24 AT 15 DAYS OUTSTANDING, BOUND 14 — THE ROW STANDS, AND THIS
  // TIME THE PHASE-39 GATE ITSELF SAYS SO IN WRITING.** All three witnesses re-run together:
  // `EXIT=0` read on the line immediately after the command, 3 files, 51 tests, none skipped,
  // host quiet (load/core 0.84 before, 1.06 after, ceiling 4.00). The same-machine half is
  // still carried — the ladder's own printed labels still read `SAME-MACHINE … a node count,
  // not a machine count` and `ONE KERNEL, ONE HOST … NOT separate machines`. Nothing new there.
  //
  // What is new is that this row now has an explicit reading beyond the register itself:
  // `39-GO-NO-GO.md` line 58 carries its own dated row — `BENCH-06 | NO-GO | The
  // distinct-machine reading path does not exist yet. Blocker: the privacy ruling in plan
  // 39-03 task 1, and then the run itself — the reading is of the cohort, so it cannot precede
  // the cohort.` That is not a renewal of this entry; it is a second, independent instrument
  // reading the identical open half. And the run it names has not happened: no
  // `39-PRE-INVITE-READING.md` exists, and `GET .../funnel` was read live just now —
  // `entered.page-load: 23` — the same count `RUN-06`'s own 2026-09-22 reading recorded,
  // unchanged. An unchanged funnel is the positive control that no invite has been sent since
  // the last reading, not merely an absence of new information.
  //
  // The verdict does not move. Ticking it would still be the overclaim this entry exists to
  // prevent — the distinct-machine half needs the cohort Phase 39 has not yet been sent to.
  //
  // **RE-READ 2026-11-21 AT 58 DAYS OUTSTANDING, BOUND 14 — THE ROW STANDS.** All three
  // witnesses were run in one node-lane run, `EXIT=0`: `harness` 39, `bench-fabric` 8,
  // `bench-process-ladder` 4 — 51 tests, the same count as the last three readings, none
  // skipped, host quiet (load/core 0.17 before, 0.19 after). `git log --since=2026-09-24`
  // returns no commit touching any witness. The gate has not moved: no
  // `39-PRE-INVITE-READING.md` exists anywhere in the tree, the last commit to
  // `OWNER-ACTIONS.md` or the phase-39 directory is 2026-09-28, and rows 12, 13 and 14 of
  // the run sequence are still open. So no cohort exists and no distinct-machine reading can
  // exist. The live funnel was NOT read this time: no request was sent to the hosted node.
  {
    id: 'BENCH-06',
    because: 'experiment-not-run',
    reread: '2026-11-21',
    witnesses: [
      'packages/bench/src/harness.test.ts',
      'packages/node/src/bench-fabric.node.test.ts',
      'packages/node/src/bench-process-ladder.node.test.ts',
    ],
  },
  // **The one entry with no witness at all**, and it is the honest reading rather than a
  // gap in the scan: no spec in this repository title-names `AOT-03`. Every other entry
  // here has at least one spec claiming to measure its requirement, so its promise is a
  // promise to reconcile against something. `AOT-03`'s is a promise to reconcile against
  // nothing, which is what *"a cross-machine half descoped and unmeasured"* means when it
  // is read off the tree instead of off the row.
  //
  // **Re-read 2026-08-11 at 15 days outstanding, and it stays — for BENCH-06's reason.**
  // The scan above is by *title*, and it is right that no spec title-names `AOT-03`. But
  // the row's substantive claim is not unmeasured: `CROSS_MACHINE_BLIND_SPOT` stays on
  // every artifact, and `tools/aot/lift.node.test.ts` asserts exactly that — `:2678`
  // `expect(artifact.blindSpots).toContainEqual(CROSS_MACHINE_BLIND_SPOT)`, with `:977`
  // pinning it as the *only* spot and `:907` checking the note's own words.
  //
  // **That is the blind spot being declared, not the cross-machine half being measured**,
  // and the two are opposites: the assertion's whole content is that this artifact has
  // never been compared against a second machine. A row cannot leave this register by
  // pointing at a test which certifies that the thing it promises remains unmeasured.
  // Re-recorded. The witness list stays empty deliberately — writing `lift.node.test.ts`
  // into it would record a measurement of the open half that does not exist.
  //
  // **2026-08-17: the experiment WAS run, and it produced a negative worth keeping.** This
  // host can supply a second machine architecture — elfconv publishes `:arm64` and `:amd64`,
  // both are present, and `uname -m` inside them reports `aarch64` and `x86_64`. Swapping
  // the image was the obvious way to obtain a second machine without a second host, and it
  // does not work: it swaps the *translator*. `backend/remill/lib/Arch/Arch.cpp` gates each
  // front end behind its own `#if`, no build defines both, and the x86_64 image handed this
  // repository's AArch64 fixture reaches the `default:` arm and calls `LOG(FATAL)` —
  // `Arch.cpp:211] OS: 2 ArchName: 8`, exit 134, in 18.5 s, against the arm64 image's clean
  // lift to `sha256:8dcf62e1…` in 368 s.
  //
  // So `because` stays `experiment-not-run` for the row's own claim — no two artifacts have
  // been compared and none can be here — while the **shortcut** is now measured closed by
  // `cross-machine.node.test.ts`. It is listed as a witness on those terms and no others: it
  // measures why the local route is not a second machine, which is a different sentence from
  // measuring the row. What AOT-03 needs is a second *aarch64 Linux* host running the same
  // elfconv build.
  // `HOST-13` was here from 2026-08-30 to 2026-08-31 and is **REMOVED** by the ordinary exit:
  // its row is `Done`, so it leaves the population and the set equality below makes the
  // removal compulsory. Its entry named the closing condition exactly — *"that reading taken
  // on a deployed object"* — and that is the reading that was taken, one day later.
  // Re-read 2026-08-30 (Phase 41). The row's verdict did not move and its BLOCKER did: the
  // second `aarch64` Linux host is obtainable (this repository is public and GitHub offers
  // hosted Linux arm64 runners), so the retired clause described effort rather than a
  // physical wall. The bucket is unchanged — `experiment-not-run` is exactly right, and now
  // for a checkable reason: the arrangement exists, the dispatch has not happened, and the
  // dispatch is an owner act because it is a push to a public repository.
  //
  // Re-read 2026-09-13 (Phase 33, plan 04), because this ledger's own stale-promise guard
  // holds whoever edits this file answerable for it, and this plan's own commit edits
  // `.planning/REQUIREMENTS.md` (to mark `HOST-07` Done). Read against the row and the three
  // witnesses: nothing has moved since the 2026-08-30 reading. `.github/workflows/aot-cross-host.yml`
  // is still `workflow_dispatch`-only and has not been dispatched, the row's verdict is still
  // `Partial` for the reason the row itself states, and the dispatch is still an owner act
  // because it is a push to a public repository — unrelated to and untouched by this plan,
  // which does not deploy, dispatch a workflow, or read a Cloudflare account. Bucket unchanged.
  //
  // **Re-read 2026-09-27, on the countdown rather than beside other work — this is the first
  // time this guard has actually gone red.** The bound was crossed at `2026-09-28T00:00Z`:
  // `daysOutstanding` floors both dates to UTC midnight, so the last CI run on `develop`
  // (`2026-09-27T23:30:58Z`) still read 14 days and passed, and thirty minutes later the same
  // tree read 15 and failed. The row is dated by this session's local date while the register's
  // clock is UTC, which is why it reads one day outstanding here and not zero.
  //
  // Read against the row and the three witnesses: **nothing material has moved.** All three
  // witness specs are present; `.github/workflows/aot-cross-host.yml` is unchanged since
  // `c1d0339`; and `gh run list --workflow=aot-cross-host.yml` returns **no runs at all**, so
  // the experiment has still never been attempted. The row is still unticked in
  // `REQUIREMENTS.md` and the bucket is still `experiment-not-run`, correctly.
  //
  // **One thing the re-read found, and it is a reason rather than a fact: "because it is a push
  // to a public repository" is false, and the two readings above both carried it forward.** The
  // workflow's `on:` stanza is `workflow_dispatch` and nothing else, the file is present on the
  // default branch as well as on `develop`, and GitHub lists it as `active` with id
  // `346311015`. So no push is required — the dispatch is a single `gh workflow run` call
  // against a workflow that is already registered and waiting. It stays an owner act on the
  // grounds `OWNER-ACTIONS.md` §7 actually gives: it is an outward-facing act on a public
  // repository, publishing a run under the owner's account. **The arrangement is complete and
  // the cost is zero** — that row records arm64 runners as free for public repositories — so
  // what holds `AOT-03` open is one deliberate owner act, not an obstacle. Stating the blocker
  // as a push described effort that does not exist, which is the failure this register's own
  // head warns about: name what is genuinely unobtainable, or the row is not blocked by it.
  //
  // **RE-READ 2026-11-21 at 55 days outstanding, bound 14 — the verdict does not move.**
  // `gh run list --workflow=aot-cross-host.yml` again returns **no runs at all**, so the
  // owner act in `OWNER-ACTIONS.md` §7 is still untaken and the experiment has never been
  // attempted. `git log --since=2026-09-27` returns no commit touching the workflow or any of
  // the three witnesses. Two witnesses were run in the `aot` lane on their own, `EXIT=0`:
  // `cross-host-workflow` 4 of 4 and `cross-host-lift` 2 of 2. `cross-machine.node.test.ts`
  // was NOT run: it needs the elfconv images, and none is present on this host. The row is
  // still `Partial` and the bucket is still `experiment-not-run`.
  {
    // ── Added 2026-09-02 by Phase 34 (34-01), and the promise it carries is precise ──────
    //
    // `NET-12` is `Partial`, and the leg holding it open is **not** a symbol without a caller.
    // Every mechanism the row names is wired and driven: `iceConfiguration` is constructed at
    // `browser-node.ts`'s one `webRTC()` site, `mintTurnCredential` is the body of
    // `POST /turn-credential`, `turnUrlsFor` decides that route's URLs, and the credential
    // holder is consulted by `rtcConfiguration`'s function form once per connection. So there
    // is no *"nothing calls X"* sentence for this file to read, and typing one would be false.
    //
    // What is open is criterion 2's **observation**, and it is an experiment nobody can run
    // here rather than code nobody wired. It needs TWO things this milestone has neither of:
    //
    // 1. three **sited** objects — Phase 33's subject, gated on the owner and on money;
    // 2. clients on **two continents** — without them there is no cross-continent *pair* to
    //    observe even if the three objects existed. Phase 39's cohort, or the tester cohort
    //    the owner already has access to.
    //
    // A second leg is open for the same class of reason: nothing has been observed against the
    // **provider's own TURN service**, because no key exists. The Cloudflare credential adapter
    // is deliberately unwritten behind a named seam (`TurnMinter`) rather than written against
    // documentation, and the runbook's first step is a spending alert rather than an
    // engineering one — the `HOST-10` ordering this milestone has already lost once.
    //
    // **RE-READ 2026-09-09, AND THE SECOND LEG ABOVE IS HALF DISCHARGED.** Kept rather than
    // rewritten, because what it says about the *discipline* is the reason the adapter is now
    // trustworthy. The owner created a Cloudflare TURN application, and the probe that paragraph
    // demanded was taken before a line was written: `POST …/credentials/generate-ice-servers`
    // answered **201** with `iceServers` as an ARRAY whose first entry is STUN with no
    // credentials and whose second carries a 64-character opaque `username` and `credential`.
    //
    // **The probe changed the design rather than confirming it**, which is the whole argument
    // for taking it. The username has no `expiry:` prefix, so Cloudflare is NOT running RFC
    // 5766's long-term credential mechanism: there is no shared secret to HMAC over, and the API
    // credential placed in `O2_TURN_SECRET` would have minted a well-formed credential that
    // every Cloudflare TURN server answers `401` to — reaching a tab as a **network fault** and
    // walking past the `turn-not-configured` refusal written to prevent exactly that. So
    // `cloudflareTurnMinter` asks rather than mints, the two schemes have two names in the
    // environment, and the join is measured through a real workerd against a loopback stub.
    //
    // **A third thing was found by asking what a real visitor's tab does, and it was the one
    // that mattered.** The rung was reachable only through `?turn=`, which is not in the
    // circulated link — so no visitor had ever asked for a credential, and the entire built
    // half was inert in production. `demo/main.ts` now derives the endpoint from the relay the
    // tab already dials, the way the kill switch's is derived.
    //
    // **What is still NOT carried, and neither half is substitutable.** (1) No real
    // `RTCPeerConnection` has ever carried a pair over a Cloudflare-issued credential — every
    // `typ relay` observation in the witnesses below is against a local `coturn`, and the
    // lifetime is enforced by that server's clock and not by Cloudflare's. (2) The
    // cross-continent observation still needs three sited objects AND clients on two continents.
    //
    // **RE-READ AGAIN THE SAME DAY, and the row moved for a reason no earlier reading had.**
    // The blocker above was named as the certificate gate meeting an unenrolled cohort; the
    // owner ruled to make enrolment real rather than loosen the gate. The hosted tier now issues
    // certificates over AUTH-01's two frames, bounded by a **global** rate limit whose history
    // is written to Durable Object storage — because a limit that forgets on eviction is the
    // Phase 17 defeat, not a limit. `hosted-enrolment.e2e.test.ts` measures the whole chain in
    // one run against a real workerd: enrol over libp2p, the certificate names that workerd as
    // its issuer, the same object mints TURN against it, and the next enrolment is refused.
    //
    // **The promise, restated:** re-read when a live Cloudflare-issued credential has carried a
    // real pair, and again when Phase 33 has sited the three objects AND a cohort exists on two
    // continents. A same-region substitute discharges neither. Neither is touched by the
    // enrolment work — what changed is that a visitor can now hold the certificate the rung
    // asks for, once the owner sets the budget (`OWNER-ACTIONS.md` row 3b).
    //
    // **RE-READ BY HAND 2026-09-24 AT 15 DAYS OUTSTANDING, BOUND 14 — ONE NAMED CONDITION
    // CLOSED, NEITHER RE-READ CONDITION DID.** The 16 witnesses were read against the row
    // rather than assumed: 9 in the node/browser lane were re-run together — `EXIT=0` read on
    // the line immediately after the command, 9 files, 106 tests, none skipped, host quiet
    // (load/core 1.01 before, 0.98 after, ceiling 4.00) — and the 7 `.e2e.` files were read by
    // hand rather than executed, because `vitest.config.ts` puts `*.e2e.test.ts` in its own
    // lane and this register does not run it to tick a box. Each of the seven still exists,
    // still title-names `NET-12`, and each still says of itself what it said on 2026-09-09:
    // `turn-end-to-end.e2e.test.ts` runs against "a local `coturn`", `turn-provider-join.e2e.test.ts`
    // against "a stub on loopback", `hosted-enrolment.e2e.test.ts` against "the loopback stub
    // `turn-provider-join.e2e.test.ts` established" — none against the deployed object.
    //
    // **What moved:** `OWNER-ACTIONS.md` row 3b is `DONE 2026-09-17` — the owner set
    // `O2_MAX_ISSUED_PER_WINDOW`, and `GET /self` read live just now confirms it:
    // `enrolment:{"maxIssuedPerWindow":600,"issues":true}`. That was the second-named clause
    // of the 2026-09-09 reading and it closed.
    //
    // **What did not move, checked rather than assumed:** the promise's two re-read conditions
    // are unchanged. (1) No live Cloudflare-issued credential has carried a real pair — but
    // `traffic.relayed` off `/self` is NOT the reading that shows it, and citing it would be
    // exactly the number-that-agrees-with-the-theory this register warns against.
    // `relay-counters.e2e.test.ts` measured this same counter reading `{0, 0}` on the deployed
    // object on 2026-09-04 while `relayService.inboundHopStreams` stood at 6 715 — it is known
    // to under-report this object's own circuit-relay role and says nothing about TURN, which
    // never touches this Durable Object at all (`rtc.live.cloudflare.com` does). The funnel's
    // `connectionClass` vocabulary cannot stand in for it either: `demo/main.ts`'s own comment
    // says `relayed` is "produced by the hosted tier and not by this one" and a browser-tier
    // WebRTC pair that carries work is classified `direct` whether or not TURN relayed it — so
    // the instrument this register has cannot see the property this clause is about. What
    // stands instead: `git log --since=2026-09-09 --oneline -- 'packages/cloudflare/*turn*'
    // 'packages/node/*turn*'` returns one commit (`d116672`, dropping `operatorId` from the
    // enrolment wire), which touches enrolment plumbing and names nothing about a credential
    // being carried by a real pair; and no session has run since the last reading at all (the
    // unchanged funnel count below), so nothing could have carried one. (2) Phase 33's three objects and a two-continent
    // cohort are both still absent — `39-GO-NO-GO.md` line 55 reads `Phase 33 — three regions |
    // NO-GO … there is no phase directory and no plan`, and no invite has been sent: no
    // `39-PRE-INVITE-READING.md` exists, and the live funnel read just now shows
    // `entered.page-load: 23`, the same count `RUN-06`'s sibling 2026-09-22 reading recorded —
    // an unchanged count is the positive control that nothing shipped since.
    //
    // The row stays `Partial`, for one clause fewer than before. Ticking it would still claim
    // an experiment nobody has run.
    //
    // **RE-READ 2026-11-21 AT 58 DAYS OUTSTANDING, BOUND 14 — NEITHER RE-READ CONDITION
    // MOVED.** The 9 node-lane witnesses were run in one node-lane run, `EXIT=0`, 106 tests —
    // the same count as 2026-09-24 — none skipped, host quiet (load/core 0.17 before, 0.19
    // after). The 7 `.e2e.` witnesses were NOT run: they need a local `coturn`, a real
    // workerd or public ICE servers, and this re-read sent nothing off the host. `git log
    // --since=2026-09-24` returns no commit touching any TURN, ICE or enrolment witness or
    // source. Condition (1): nothing could have carried a real pair over a Cloudflare-issued
    // credential, because no session has been run — no invite exists (no
    // `39-PRE-INVITE-READING.md`, `OWNER-ACTIONS.md` unchanged since 2026-09-28). Condition
    // (2): Phase 33's three objects are still absent — `HOST-06` is still unticked and owner
    // act 2 is untaken. `GET /self` and the funnel were NOT read this time.
    id: 'NET-12',
    because: 'experiment-not-run',
    reread: '2026-11-21',
    witnesses: [
      'packages/browser/src/ice-configuration-library.node.test.ts',
      'packages/browser/src/ice-configuration.test.ts',
      'packages/browser/src/turn-credentials.test.ts',
      'packages/cloudflare/src/turn-credential.e2e.test.ts',
      'packages/cloudflare/src/hosted-enrolment.e2e.test.ts',
      'packages/cloudflare/src/turn-credential.test.ts',
      'packages/cloudflare/src/turn-minter-selection.test.ts',
      'packages/cloudflare/src/turn-provider-join.e2e.test.ts',
      'packages/cloudflare/src/turn-regions-source.node.test.ts',
      'packages/cloudflare/src/turn-regions.test.ts',
      'packages/cloudflare/src/turn-sharding.e2e.test.ts',
      'packages/cloudflare/src/worker.test.ts',
      'packages/node/src/ice-servers-alive.e2e.test.ts',
      'packages/node/src/turn-end-to-end.e2e.test.ts',
      'packages/node/src/turn-fallback.e2e.test.ts',
      'packages/node/src/turn-mint-payload.node.test.ts',
    ],
  },
  {
    id: 'AOT-03',
    because: 'experiment-not-run',
    reread: '2026-11-21',
    witnesses: [
      'tools/aot/cross-host-lift.node.test.ts',
      'tools/aot/cross-host-workflow.node.test.ts',
      'tools/aot/cross-machine.node.test.ts',
    ],
  },
  {
    // **RE-READ 2026-09-22, and the verdict does not move.** The promise fell due at 17 days
    // against a bound of 14. What the row waits on is a reading only two real phones can
    // produce — one iOS, one Android, opening the link from a real Telegram message — and no
    // device has been asked since this entry was written: no invitation has been sent at all.
    // The witness below still exists and still measures the mechanism rather than the reading.
    // Re-recorded rather than ticked, because ticking would claim an experiment nobody ran.
    // **RE-READ 2026-10-07 at 15 days outstanding, bound 14 — the verdict does not move.**
    // No invitation has been sent: `39-PRE-INVITE-READING.md` still does not exist anywhere
    // in the tree, and the only `OWNER-ACTIONS.md` commits since 2026-09-22 close rows 3b and
    // 11 and rule on publishing peer counts — rows 13 and 14 are untouched. The live funnel
    // was not read this time (no request was sent to the hosted node).
    // The witness passes on a quiet host (e2e lane with `funnel-probe`, 9 of 9). No phone
    // has opened the real link, so the row still lacks its own reading.
    // **RE-READ 2026-11-21 at 45 days outstanding, bound 14 — the verdict does not move.**
    // `39-PRE-INVITE-READING.md` still does not exist anywhere in the tree, and no commit
    // has touched `OWNER-ACTIONS.md` since 2026-09-28; rows 12 (the Telegram remainder), 13
    // and 14 are still open. No commit since 2026-10-07 touches the witness or
    // `embedded-webview.ts`. The witness passes (e2e lane with `funnel-probe` and
    // `seed-binary-join`, 7 of 7 of its own, `EXIT=0`). No real phone has opened the real
    // link. The live funnel was not read (no request was sent to the hosted node).
    id: 'RUN-06',
    because: 'experiment-not-run',
    reread: '2026-11-21',
    witnesses: ['packages/node/src/embedded-webview.e2e.test.ts'],
  },
  {
    // **RE-READ 2026-09-22, and the verdict does not move.** Due at 16 days against a bound of
    // 14. This row is a conjunction and its other half is every owner act below it; the
    // checklist half exists and its witness passes (54 cases green across this file's two
    // node-lane witnesses on a quiet host, 2026-09-22). What is missing is unchanged: nothing
    // has been sent to anybody.
    // **RE-READ 2026-10-07 at 15 days outstanding, bound 14 — the verdict does not move.**
    // No invitation has been sent: `39-PRE-INVITE-READING.md` still does not exist anywhere
    // in the tree, and the only `OWNER-ACTIONS.md` commits since 2026-09-22 close rows 3b and
    // 11 and rule on publishing peer counts — rows 13 and 14 are untouched. The live funnel
    // was not read this time (no request was sent to the hosted node).
    // The checklist witness passes on a quiet host (with `switch-observation`, 54 of 54).
    // **RE-READ 2026-11-21 at 45 days outstanding, bound 14 — the verdict does not move.**
    // No invitation has been sent: `39-PRE-INVITE-READING.md` still does not exist, and no
    // commit has touched `OWNER-ACTIONS.md` or the phase-39 directory since 2026-09-28. The
    // checklist witness passes (node lane, 29 of 29 of its own, `EXIT=0`, host quiet). The
    // invite half of the conjunction can only be shown when an invite goes out, and none has.
    id: 'RUN-01',
    because: 'experiment-not-run',
    reread: '2026-11-21',
    witnesses: ['packages/node/src/go-no-go-checklist.node.test.ts'],
  },
  {
    // **RE-READ 2026-09-22, and the verdict does not move.** Due at 16 days against a bound of
    // 14. The staging procedure and its arithmetic exist and are witnessed; the staging itself
    // has not happened, and cannot until row 14 of OWNER-ACTIONS is acted on. Checked against
    // the live funnel the same day: 23 page-loads, which are development traces rather than a
    // cohort.
    // **RE-READ 2026-10-07 at 15 days outstanding, bound 14 — the verdict does not move.**
    // No invitation has been sent: `39-PRE-INVITE-READING.md` still does not exist anywhere
    // in the tree, and the only `OWNER-ACTIONS.md` commits since 2026-09-22 close rows 3b and
    // 11 and rule on publishing peer counts — rows 13 and 14 are untouched. The live funnel
    // was not read this time (no request was sent to the hosted node).
    // Both witnesses pass on a quiet host (node lane 54 of 54 with the checklist; e2e lane
    // 9 of 9 with `embedded-webview`). No stage has been sent.
    // **RE-READ 2026-11-21 at 45 days outstanding, bound 14 — the verdict does not move.**
    // Row 14 of the run sequence in `OWNER-ACTIONS.md` is still open, no commit has touched
    // that file since 2026-09-28, and `39-PRE-INVITE-READING.md` still does not exist. No
    // commit since 2026-10-07 touches either witness. Both pass: `switch-observation` 25 of
    // 25 in the node lane, `funnel-probe` 2 of 2 in the e2e lane, each `EXIT=0`. No stage has
    // been sent. The live funnel was not read (no request was sent to the hosted node).
    id: 'RUN-07',
    because: 'experiment-not-run',
    reread: '2026-11-21',
    witnesses: [
      'packages/node/src/funnel-probe.e2e.test.ts',
      'packages/node/src/switch-observation.node.test.ts',
    ],
  },
  {
    // **RE-READ 2026-09-29 at 15 days outstanding, bound 14 — the verdict does not move, and
    // the scheduled drill has not produced a reading since the last one.** The schedule witness
    // passes (run with NET-03's node-lane pair, 34 of 34, `EXIT=0`). The drill itself failed on
    // both Monday runs of `region-loss-drill.yml` on `main` since then — 2026-09-21 run
    // 35567943605 and 2026-09-28 run 36385978584 — each with `port 8832 was still answering
    // after 60000 ms — the kill did not take`. So the region was never taken out, and neither
    // run is a degradation reading. That is a defect in the drill's local stand-in and not a
    // fact about the fabric; it is recorded here so nobody reads the green schedule witness as
    // a drill that ran. What the row waits on is unchanged: owner act 2 is still not taken,
    // and `HOST-06` still reads *Not started*. Re-recorded rather than ticked.
    //
    // **2026-09-29, same day: the stand-in defect is found and fixed; the verdict still does
    // not move.** The drill sent `SIGTERM` to the `npx` process only. On Linux that ends
    // `npm exec` and leaves wrangler and `workerd` re-parented to init, still serving 8832; on
    // macOS the signal reached the whole chain, which is why it passed locally. A dispatch on
    // `develop` (run 36620165716) and a `node:22` container reproduced the red. The drill now
    // signals the child's whole process group (`packages/cloudflare/src/process-group.ts`),
    // and the same workflow dispatched on the fix branch passed (run 36621655477) and uploaded
    // its two-arm table. That is a drill that ran against three LOCAL stand-ins on a branch,
    // not a scheduled reading: the schedule runs on `main`, which gets the fix only with the
    // next release. And none of it is the live reading the row waits on — owner act 2 and
    // `HOST-06` are exactly where they were above.
    // **RE-READ 2026-09-30 — the drill has produced its first reading, and the sentence
    // directly above about "the next release" is now false.** `main` took the fix without a
    // release, by `0a1db736`, a `develop` into `main` merge. Carrying only the one fix was
    // tried first and measured: CI on that branch failed `typecheck`, `node` and `audit`, none
    // of it the fix — two re-read promises in this very file had come due since 2.1.0-rc.2 was
    // cut, and an `undici` advisory was published after it. So the narrow push would have
    // reddened the release branch, and the whole integrated branch came over instead. Nothing
    // was released: `deploy.yml` answers only a published release, `package.json` read
    // 2.1.0-rc.2 on both sides, and v2.1.0-rc.2 still points at `6da6e735`.
    //
    // **The reading itself**, from the table the run uploaded (dispatch on `main`, run
    // 36682608701, 37 s, arms A and B of one run): at the `wss-bootstrap` stage arm A shows
    // all three regions `entered: 4` with `stalledAt: 0`, and arm B — `bootstrap-eu`
    // terminated between the arms and reported `unreachable` — shows the two survivors
    // `entered: 8` each with `stalledAt: 4` on `bootstrap-us` and `0` on `bootstrap-sam`. The
    // moving stage is named by the table rather than inferred: `wss-bootstrap`. Every other
    // stage is `0` in both arms, which is what a funnel counter reads when no visitor got that
    // far in either arm.
    //
    // **And the drift that produced the two-month gap is closed at the schedule rather than by
    // hand.** The weekly firing checked out the default branch, so it measured a release
    // snapshot and went stale the moment the drill's own harness was improved — which is
    // exactly how it failed from the day it landed. The checkout now names `develop`, with a
    // step that prints the sha it got, and the schedule witness gained three cases reading
    // that ref out of the file. Watched: `ref: main` reddens the branch case, an expression
    // form reddens that case and the no-expression case together, deleting the printing line
    // reddens the record case; all three restored, `cmp` clean.
    //
    // **What does NOT move.** Both readings so far are dispatches, and a dispatch is not the
    // repeated scheduled series the requirement asks for — the first scheduled firing under
    // the named ref is 2026-10-05 06:00 UTC, and that arm is unproven until it lands. The
    // bucket therefore stays `experiment-not-run`: what has not run is the schedule. The live
    // reading the row waits on is where it was — owner act 2 is still not taken and `HOST-06`
    // still reads *Not started*, so all of the above is three LOCAL stand-ins on one runner.
    //
    // **RE-READ 2026-11-21 at 52 days outstanding, bound 14 — the schedule arm is now proven;
    // the verdict still does not move.** `gh run list --workflow=region-loss-drill.yml` shows
    // seven `schedule` firings since the last re-read, every Monday from 2026-10-05 to
    // 2026-11-16, all `success`. The log of the latest (run 43815372949) prints
    // `head: 2dcbe6dd…`, the current tip of `develop`, so the named-ref fix holds. That is the
    // repeated scheduled series the 2026-09-30 reading said was unproven. It is still a series
    // against three LOCAL stand-ins: owner act 2 is untaken and `HOST-06` is still unticked,
    // so no hosted relay has been taken out. The schedule witness passes (node lane, 16 of 16,
    // `EXIT=0`). `region-loss-drill.e2e.test.ts` was NOT run locally; its evidence here is the
    // CI runs above. The bucket stays `experiment-not-run`, because the live drill has not run.
    id: 'NET-15',
    because: 'experiment-not-run',
    reread: '2026-11-21',
    witnesses: [
      'packages/cloudflare/src/region-loss-drill.e2e.test.ts',
      'packages/node/src/region-loss-drill-schedule.node.test.ts',
    ],
  },
  // `AOT-04` was here until 2026-08-18 and is **REMOVED**, by the second of the two exits
  // the rule allows: its row is `Done`, so it leaves the population and the set equality
  // below makes the removal compulsory rather than optional.
  //
  // **The entry's own last re-read had already narrowed it to a decision.** On 2026-08-16
  // it recorded that the stated gap — *"no tab has ever executed a translated artifact"* —
  // was closed by `packages/node/src/aot-tab.e2e.test.ts`, and that what kept the id here
  // afterwards was **a condition on the evidence rather than on the mechanism**: both
  // readings are `describe.skipIf` on a gitignored lifted artifact, and the browser one is
  // one engine rather than the three the `browser` project runs. It said the promise was
  // now to *decide*, not to measure, and that the decision belonged to the row.
  //
  // **The decision was taken on 2026-08-18, against the row, after re-running both tiers
  // rather than citing them** — `aot-dispatch.node.test.ts` EXIT=0 3 passed, and
  // `aot-tab.e2e.test.ts` EXIT=0 2 passed, neither skipping a case. Both conditions are
  // written into the row permanently, in the past tense, so that ticking cannot be read as
  // retiring them; a reader who holds that one engine is not "the fabric" is told to clear
  // the box rather than left to guess the condition was overlooked.
  // `AOT-05` was here until 2026-08-11 and is **REMOVED**, and it is the first id this
  // register itself closed rather than a hand sweep. Flagged at 15 days outstanding; the
  // re-read found its open leg was a call-site fact all along and had merely never been
  // phrased as one — the demo loads its kernel from `primes-bytes.ts`/`pi-bytes.ts` and
  // `loadArtifact` has no production caller at all, its only two occurrences outside the
  // barrel being inside `streaming-load.ts`, which declares it. The row says so now, in
  // the shape `parseRows` reads, so `AOT-05` leaves by the first of the two exits the rule
  // allows — a row acquiring a checkable claim. **This is the whole point of the device:
  // nothing about the tree changed, and the row had been exempt from a check it could
  // always have passed.**
  //
  // `HOST-01` was here for part of one day — added and **REMOVED on 2026-08-28** — and it is
  // recorded rather than silently skipped, because the shortest membership this register has
  // held is also the one that best shows what it is for.
  //
  // It entered at `because: 'experiment-not-run'`, `witnesses: []`, when the row went *Not
  // started* → *Partial*. The reason it carried no claim this file can read was structural: the
  // open leg was not a symbol with no caller, it was **a reading nobody had taken** — an
  // observation of the identity surviving an eviction on a deployed edge object, which no
  // in-process spec can force. The register said so, which is what made the missing thing a
  // named experiment instead of an unexplained `Partial`.
  //
  // It leaves by the second of the two exits the rule allows: **its row is `Done`**. The
  // experiment was run — the object went quiet for ≈8 h 50 m, came back with the same PeerId
  // under a different construction marker with no deploy in the interval, and an outside peer
  // dialled the post-boundary instance and completed identify. The owner discharged the one
  // assumption the run list cannot show, that no manual deploy happened in the window.
  // {@link REREAD_REGISTER_CEILING} follows it down in the same commit.
  //
  // **The row acquired a title witness in the same commit**, which is the first exit rather
  // than this one and would have removed it either way: `packages/cloudflare/src/hosted-identity.test.ts`
  // now names `HOST-01` in a describe title. That witness carries the MECHANISM only — identity
  // from storage, unchanged across a fresh construction — and deliberately not the deployed or
  // dialable halves, which are owner evidence. Recorded here so nobody reads the witness as
  // covering the whole row.
]

/**
 * The ids alone, which is what the set equality against the ledger reads.
 *
 * Derived rather than kept beside {@link REREAD_REGISTER}, so the two cannot disagree —
 * a second hand-maintained list of the same ids is the defect this whole file is about,
 * one level up.
 */
const WITHOUT_A_CHECKABLE_CLAIM: readonly string[] = REREAD_REGISTER.map((entry) => entry.id)

// ---------------------------------------------------------------------------
// serveAgent hooks
// ---------------------------------------------------------------------------

/**
 * Production files that call `serveAgent`, and what they pass for each hook.
 *
 * A hook is *supplied* when its value is anything but a bare string literal. That rule
 * is the repository's own convention and not an invention here: WIRE-01 requires every
 * hook to be `T | '<named-absence>'`, so a quoted string is by construction the opt-out
 * and anything else is a real implementation. It reads `capacity: admission` and
 * `index: records ?? 'serves-no-records'` as supplied, and `ledger: 'keeps-no-ledger'`
 * as not — which is exactly the distinction the rows are making.
 */
function hookSuppliers(hook: string): string[] {
  const serveAgentCall = /(?<![.\w$])serveAgent\s*\(/
  const assignment = new RegExp(String.raw`\n\s*${hook}:\s*([^\n]*)`, 'g')
  const sentinelOnly = /^'[^']*',?$/

  const suppliers: string[] = []
  for (const path of PRODUCTION) {
    const source = CODE.get(path) ?? ''
    if (!serveAgentCall.test(source)) continue
    assignment.lastIndex = 0
    for (const hit of source.matchAll(assignment)) {
      const value = (hit[1] ?? '').trim()
      if (value.length > 0 && !sentinelOnly.test(value)) {
        suppliers.push(path.slice(ROOT.length))
        break
      }
    }
  }
  return suppliers
}

// ---------------------------------------------------------------------------
// The prose in "How to read the checkboxes", parsed
// ---------------------------------------------------------------------------

/**
 * The header states five numbers as fact. Each is parsed back out of the sentence that
 * states it, so the sentence is the assertion rather than a copy of it.
 *
 * The regexes are narrow on purpose. A rewrite that drops one of these phrasings fails
 * the "the header still states its counts" case below rather than silently exempting
 * itself — which is what happened to the arithmetic these replace: the prose said 35
 * checked, down from 68, with 37 moved, and 68 − 35 is 33.
 */
const CHECKED_OF_TOTAL = /\*\*(\d+) of (\d+) are `\[x\]`\.\*\*/
const MOVED_AND_NEVER =
  /Of the (\d+) now unchecked, \*\*(\d+) moved\*\*, \*\*(\d+) were never checked\*\* and \*\*(\d+) were opened after the audit\*\*/
const UNCHECKED_SPLIT = /\*\*The (\d+) unchecked boxes are (\d+) \+ (\d+) \+ (\d+)\*\*/
const MARKER_SPLIT = /(\d+) are \*Built, not wired\*, (\d+) are \*Partial\*/

/** The count of `[x]` before the v1.0 audit, which the header quotes as its baseline. */
const CHECKED_BEFORE_AUDIT = 68

/**
 * The v1 rows that were **already `[ ]` before the v1.0 audit** — the header's "never checked".
 *
 * ## Why this exists, and it is a defect this file was carrying
 *
 * The split below read `moved === CHECKED_BEFORE_AUDIT - V1_CHECKED` until 2026-08-19. That
 * identity is not a definition; it is a **consequence** that holds only while every box now
 * `[x]` was also `[x]` before the audit. `AOT-05` broke it — it is one of the four rows that
 * were never checked before the audit and it has since been ticked — so the subtraction
 * counts one row that did not move, and the header has been quoting `2 moved` / `4 never`
 * where the tree says **3 and 3**. Nothing caught it because nothing here read membership.
 *
 * Two further consequences, both of which decided the rewrite rather than merely arguing for
 * it. The subtraction goes **negative** the moment `V1_CHECKED` passes 68 — which the next
 * three closes do — and a negative cannot be written into a sentence the regex parses as
 * `(\d+)`. And a count derived from a count can only ever disagree with the prose; a count
 * derived from *membership* can disagree with the tree, which is the thing worth catching.
 *
 * ## How this set was derived, so it can be checked rather than believed
 *
 * From this file's own git history, not from a summary. `9d8c1adefcc8b960bf12595ddc4443014bccbd36`
 * is the last revision of `.planning/REQUIREMENTS.md` whose `## v1 Requirements` section holds
 * 68 `[x]` — the baseline {@link CHECKED_BEFORE_AUDIT} quotes — and its four `[ ]` rows are
 * exactly these. Re-derivable in one line:
 *
 *   git show 9d8c1ad:.planning/REQUIREMENTS.md | awk '/^## v1 Requirements/{f=1;next} \
 *     /^## v1.1 Requirements/{f=0} f' | grep '^- \[ \]'
 *
 * The two figures are tied to each other below rather than both stated, so a future edit
 * cannot move one without the other.
 */
const NEVER_CHECKED_BEFORE_AUDIT: readonly string[] = ['AOT-03', 'AOT-05', 'BENCH-06', 'NET-03']

/**
 * Rows OPENED AFTER the v1.0 audit, which is a third population the identity below could not
 * express until 2026-09-15.
 *
 * `CHECKED_BEFORE_AUDIT === V1_BOXES.size - NEVER_CHECKED_BEFORE_AUDIT.length` was written when
 * this ledger could only ever LOSE rows, and it silently assumes every row present today either
 * was `[x]` before the audit or is in the list above. Adding `VER-11` and `VER-12` made that
 * false — `74 - 4` is `70`, not `68` — and the guard reddened, correctly.
 *
 * **The tempting repair is to put the two new ids in the list above, and it is wrong.** That
 * list has a stated derivation — the header names the four and says they were "read out of the
 * last revision of this file whose v1 section holds 68 `[x]`" — and a row that did not exist in
 * that revision cannot be read out of it. Merging them would leave the list's name true by
 * accident and its derivation false, which is the shape of defect this file exists to catch.
 *
 * So the population is named separately and the identity gains its third term. This NARROWS the
 * guard rather than widening it: a row opened after the audit must now be recorded in one more
 * place before the counts close.
 */
const OPENED_AFTER_AUDIT: readonly string[] = ['VER-11', 'VER-12']

function numbers(pattern: RegExp): number[] {
  const match = pattern.exec(LEDGER_SOURCE)
  if (match === null) return []
  return match.slice(1).map(Number)
}

/**
 * Checkbox rows of the v1 section only — the section the header's counts are about.
 *
 * The section boundary is load-bearing. `v1.1 Requirements` adds ten more boxes and six
 * more traceability rows, and folding them in is how "82" and "72" get quoted for the
 * same population in the same document.
 */
const V1_BOXES = (() => {
  const boxes = new Map<string, boolean>()
  let inV1 = false
  for (const line of LEDGER_SOURCE.split('\n')) {
    const heading = /^## (.+)$/.exec(line)
    if (heading !== null) inV1 = heading[1] === 'v1 Requirements'
    if (!inV1) continue
    const box = /^- \[([x ])\] \*\*([A-Z][A-Z0-9-]*-\d+)\*\*/.exec(line)
    if (box !== null && box[2] !== undefined) boxes.set(box[2], box[1] === 'x')
  }
  return boxes
})()

const V1_CHECKED = [...V1_BOXES.values()].filter(Boolean).length
const V1_UNCHECKED = V1_BOXES.size - V1_CHECKED

/** Leading verdict of a status cell, `**` stripped and the argument after the em dash cut. */
function verdict(cell: string): string {
  return (cell.replaceAll('**', '').split('—')[0] ?? '').trim()
}

/**
 * Traceability verdicts, counted over the v1 ids only.
 *
 * Restricted to the same population the boxes are counted over, or the split cannot
 * close: `WIRE-02`, `WIRE-03` and `WIRE-04` are `Not started` too, and counting them
 * makes the ledger's own three-way split add up to more than the boxes it describes.
 * That is the merge-two-populations error in miniature, found by this file against
 * itself on first run.
 */
const VERDICTS = (() => {
  // **Seeded at zero, and that is not a convenience.** A bucket can legitimately empty —
  // *Not started* did on 2026-08-11, when VER-02 became *Partial* — and an unseeded map
  // answers `undefined` there, which `toBe(0)` fails on. Reading `?? 0` at each call site
  // would have been the other repair and is the wrong one: it makes a **typo'd verdict
  // string** indistinguishable from an empty bucket, so a row whose marker was misspelled
  // would take its whole bucket to zero and the prose would be "corrected" to match. The
  // three keys are the three markers the header defines, written once, so an unseeded key
  // appearing in the table is still a count of its own and still has to be accounted for.
  const counts = new Map<string, number>([
    ['Built, not wired', 0],
    ['Partial', 0],
    ['Not started', 0],
  ])
  for (const line of LEDGER_SOURCE.split('\n')) {
    const match = /^\| ([A-Z][A-Z0-9-]*-\d+) \| ([^|]*) \| (.*) \|$/.exec(line)
    if (match === null || match[1] === undefined || match[3] === undefined) continue
    if (!V1_BOXES.has(match[1])) continue
    const key = verdict(match[3])
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return counts
})()

// ---------------------------------------------------------------------------
// The instrument is alive
// ---------------------------------------------------------------------------

/**
 * Symbols whose declaring file is pinned, so an `EXPORTED` that stopped collecting is a
 * failure here rather than a silent pass everywhere.
 *
 * Repo-relative, because that is the form a commit scope is in and these paths are
 * attributed with. `runResilient` → `packages/core/src/coordinator.ts` stood in the first
 * slot until 2026-08-05, when Plan 20-12 deleted that module under WIRE-04 and the
 * reading became `undefined`. Re-sited on `submitJob`, which is the symbol that replaced
 * it and the one every claim about the job path now has to be read against — a probe
 * naming a deleted module measures nothing.
 */
const EXPORT_PROBES: readonly (readonly [string, string])[] = [
  ['submitJob', 'packages/core/src/job/submit.ts'],
  ['LocalCapacity', 'packages/core/src/placement.ts'],
]

describe('the corpus and the ledger were really read', () => {
  it('reads the ledger from the path the project keeps it at', () => {
    expect(LEDGER_SOURCE).toContain('# Requirements — o2.services P2P Native Cloud')
  })

  it('walked the production tree without following the worktree symlink farm', () => {
    // A floor, not an equality: production files legitimately grow. 112 on 2026-08-01.
    expect(PRODUCTION.length).toBeGreaterThan(80)
    expect(PRODUCTION).toContain(join(ROOT, 'packages/node/src/fabric-node.ts'))
    expect(PRODUCTION).toContain(join(ROOT, 'packages/browser/src/browser-node.ts'))
    // No spec and no barrel may enter the corpus, or a symbol's own test would count
    // as its caller and every claim below would read as violated.
    expect(PRODUCTION.filter((path) => path.endsWith('.test.ts'))).toEqual([])
    expect(PRODUCTION.filter((path) => path.endsWith('/index.ts'))).toEqual([])
    // node_modules is a symlink farm into another checkout inside a git worktree.
    expect(PRODUCTION.filter((path) => path.includes('node_modules'))).toEqual([])
  })

  it('collected the exported symbols the claims are matched against', () => {
    const findings: { paths: string[]; line: string }[] = []
    // A corpus collapse names no path and *cannot*: nothing here can say whose absence
    // took the count under the floor. An empty `paths` is `Scoped`'s "could not
    // attribute", which `partition` treats as own — so this one blocks everybody, which
    // is the right answer when the instrument is dead rather than merely disagreeing.
    if (EXPORTED.size <= 200) {
      // 378 on 2026-08-01, 458 on 2026-08-05.
      findings.push({
        paths: [],
        line: `EXPORTED holds ${EXPORTED.size} symbols, under the floor of 200 — the corpus collapsed`,
      })
    }
    for (const [symbol, expected] of EXPORT_PROBES) {
      const declaredIn = EXPORTED.get(symbol)
      const actual = declaredIn === undefined ? undefined : declaredIn.slice(ROOT.length)
      if (actual === expected) continue
      findings.push({
        // The union. `expected` is where the symbol was when the probe was written, so
        // the agent deleting or renaming that file holds one half; this file holds the
        // other, because the expected path is a literal here. `actual` joins when the
        // symbol merely moved rather than vanished.
        //
        // **This is the exact shape of the 2026-08-05 refusal.** The probe then read
        // `runResilient` → `packages/core/src/coordinator.ts`; that path was in Plan
        // 20-12's commit, which deleted it, and in nobody else's — yet the case was
        // unnarrowed and refused 20-10 instead.
        paths: [SPEC, expected, ...(actual === undefined ? [] : [actual])],
        line: `${symbol} is declared in ${actual ?? 'no production file at all'}, not in ${expected}`,
      })
    }
    expect(blocking('requirements-ledger/export-probe', findings, SCOPE)).toEqual([])
  })

  it('reads HEAD too, so a symbol this commit deletes can still be attributed', () => {
    // The instrument the #66 fix rests on, proved alive from the other side. A HEAD scan
    // that stopped matching returns an empty map, every "the symbol vanished" finding
    // then names the ledger and this file only, and the agent who deleted the symbol goes
    // through with no red anywhere. That failure has no symptom of its own, so it is held
    // here rather than left to the cases that consume it.
    const head = headExports()
    expect(head).not.toBeNull()
    expect(head?.size ?? 0).toBeGreaterThan(200) // 458 on 2026-08-05
    // A comparative reading inside one run, not an absolute pin on one symbol. Pinning
    // `submitJob` to its HEAD path would go red for whoever legitimately moves it — this
    // file's own defect reproduced one layer down — while a bare size floor would be
    // satisfied by a map of the wrong thing entirely. Agreement with the working tree
    // over most of the corpus is the reading that distinguishes those.
    const agreeing = [...EXPORTED].filter(([name, path]) => head?.get(name) === path.slice(ROOT.length))
    expect(agreeing.length).toBeGreaterThan(200)
    // Self-limiting in the same way `EXPORTED.has` is one step earlier: the rows are
    // English and the claim patterns harvest words out of them, so it is this map that
    // decides a word is not a symbol and therefore not an attribution.
    expect(head?.has('itself')).toBe(false)
    expect(head?.has('which')).toBe(false)
  })

  it('strips comments, without which every claim would read as violated', () => {
    // Unchanged input, and it now passes for a different reason. The `'https://x'` arm
    // used to be carried by a `[^:]` special case written for this one string; strings
    // are preserved outright now, so the arm measures the property rather than the patch.
    // The comparative reading — this input under the regex that was here before — is in
    // `strip-comments.node.test.ts`, which requires the two to disagree.
    const stripped = stripComments("const a = 1 // runResilient(x)\n/* runResilient(y) */\nconst b = 'https://x'")
    expect(stripped).not.toContain('runResilient')
    expect(stripped).toContain("'https://x'")
    // The case the special case never covered, and the reason it was the wrong shape of fix.
    expect(stripComments("const divider = 'a // b'")).toContain("'a // b'")
  })

  it('finds callers of symbols that are wired, so an empty result means something', () => {
    // The positive control. Every symbol here is one this file's own subject matter
    // proved wired on 2026-08-01; if the call-site search breaks, these go to zero and
    // the "no caller" assertions below would pass while checking nothing.
    for (const wired of [
      'requestEnrollment',
      'EnrollmentAuthority',
      'verifyCertificate',
      'LocalCapacity',
      'EgressGuard',
      'submitJob',
    ]) {
      expect(callSites(wired), `${wired} should have production callers`).not.toEqual([])
    }
  })

  it('reads serveAgent hook supply, and tells a real value from a named absence', () => {
    // Also a positive control: these were the two hooks the ledger wrongly called
    // unsupplied, and both are supplied by both node factories.
    expect(hookSuppliers('capacity')).toContain('packages/node/src/fabric-node.ts')
    expect(hookSuppliers('capacity')).toContain('packages/browser/src/browser-node.ts')
    expect(hookSuppliers('index')).toContain('packages/node/src/fabric-node.ts')
    // The negative control, and Plan 20-02 made it **sharper** rather than deleting it.
    //
    // It used to read `hookSuppliers('ledger')).toEqual([])` — a named absence at every
    // production call site. Both node factories now supply a real `StartOutcomeLedger`,
    // so that reading is gone, and an empty-result control taken over some *other* hook
    // would be a different reader on a different string.
    //
    // What replaces it is a **comparative reading of the same hook inside one run**: the
    // two node factories supply it, the two benchmark rigs state the named opt-out, and
    // the reader has to tell them apart. A reader that stopped discriminating breaks both
    // halves at once — reporting the rigs as suppliers, or the factories as not — which
    // an equality against `[]` on some unrelated hook could not have caught.
    expect(hookSuppliers('ledger')).toContain('packages/node/src/fabric-node.ts')
    expect(hookSuppliers('ledger')).toContain('packages/browser/src/browser-node.ts')
    expect(hookSuppliers('ledger')).not.toContain('packages/node/src/bin/bench.ts')
    expect(hookSuppliers('ledger')).not.toContain('packages/bench/src/perf-workload.ts')
  })

  it('extracted claims from the rows rather than matching nothing', () => {
    const findings: { paths: string[]; line: string }[] = []
    /**
     * A floor whose only participants are the ledger it counts and the file the number is
     * written in. Nothing in the production corpus can move these three: they are counts
     * of rows and of verdicts, both read out of `LEDGER_SOURCE`.
     */
    const ledgerFloor = (actual: number, min: number, what: string): void => {
      if (actual > min) return
      findings.push({ paths: [SPEC, LEDGER], line: `${what}: ${actual}, floor ${min}` })
    }
    ledgerFloor(ROWS.length, 60, 'rows parsed out of the ledger') // 76 on 2026-08-01
    ledgerFloor(BUILT_NOT_WIRED.length, 5, 'rows marked Built, not wired')
    // Counted over every row, because that is the population the checks below read.
    // Counting it over `BUILT_NOT_WIRED` while checking `ROWS` would leave the widening
    // itself unguarded — a floor that cannot see the rows it was widened to reach.
    const claims = ROWS.reduce((total, row) => total + row.noCaller.length + row.onlyThrough.length, 0)
    // **Re-sited 2026-08-05 from `> 10`, and the reason is not that it became
    // inconvenient.** It was sited against 14 on 2026-08-02. Plan 20-12 deleted
    // `runResilient` under WIRE-04, and nine of those fourteen claims were sentences
    // naming it across seven rows — `CHURN-01`…`CHURN-06` and `SCHED-03` — so `EXPORTED`
    // stopped holding the name and `parseRows` stopped extracting them. **Measured
    // immediately after the deletion: 5.** Keeping `> 10` would assert a fact about the
    // ledger that stopped being true, and would stay red until 20-13 rewrote those rows.
    //
    // **Lowering it costs nothing this file was relying on**, and that is the part worth
    // checking rather than asserting. This is an anti-vacuity floor — its case title is
    // *"rather than matching nothing"* — and the failure mode of a row silently ceasing
    // to be parsed is held by the **set equality** in *"leaves every unreached row either
    // checkable or recorded as not"*, which is strictly stronger: it names which rows have
    // no claim rather than counting how many do. So what moved was the weaker of two
    // overlapping guards, and the stronger one caught the same event in the same run.
    //
    // ── Re-sited AGAIN to `> 5` on 2026-08-05 by Plan 20-13, which owns those rows ─────
    //
    // 20-12 named `> 3` as its weakest change and named this line as the one to revert.
    // **A revert to `> 10` is not available, and that is a finding rather than an excuse.**
    // Nine of the fourteen claims the old floor was sited against were the sentence
    // *"`runResilient` has no caller"* repeated across seven rows, and WIRE-04's entire
    // content is that `runResilient` must stop existing. The population did not drift; it
    // was deliberately reduced, by a requirement, and a floor of 10 would now assert that
    // the ledger still contains nine sentences the milestone was written to delete.
    //
    // **Measured after the rewrite: 7.** `CHURN-03` contributes two — `checkpointChain`
    // and `remainingWork` have no production caller, which is the honest shape of what is
    // still unwired about checkpointing — and the other five are `VER-03`, `VER-04`,
    // `VER-09`, `VER-10` and `AOT-02`, unchanged. Sited at `> 5`: below the measurement by
    // two, above 20-12's emergency floor by two, and it recovers two thirds of the drop
    // without asserting a fact about a symbol this milestone removed on purpose.
    if (claims <= 5) {
      // 7 on 2026-08-05 after 20-13; 5 immediately after 20-12; 14 on 2026-08-02 before it.
      //
      // **This is the floor that refused Plan 20-10** — `expected 5 to be greater than
      // 10`, on a commit that touched neither the ledger nor this file. The count falls
      // when a symbol a row names leaves `EXPORTED`, and the symbol that left had been
      // deleted by somebody else in the same working tree. So the union is the ledger
      // (its sentences are what is counted), this file (the floor is written here) and
      // the file each vanished symbol was declared in **at HEAD** — which is the only
      // place a deleted declaration can still be read, and is a path the deleting commit
      // carries.
      //
      // Only the vanished candidates, never the ones still exported: a symbol that is
      // still there did not lower the count, and naming its file would hold an agent who
      // changed nothing relevant. `null` from `attribute` means HEAD was unreadable, and
      // is an empty `paths` — unattributed, therefore own, therefore blocking.
      findings.push({
        paths: attribute(declaringPathsAtHead(ROWS)),
        line: `checkable claims parsed out of the rows: ${claims}, floor 5`,
      })
    }
    // ── Re-sited 2026-08-18 from `> BUILT_NOT_WIRED.length` to `> 5`, and the reason is
    // that the comparison was never between the populations its own comment named ────────
    //
    // It read `ledgerFloor(UNREACHED.length, BUILT_NOT_WIRED.length, …) // 32 vs 14`, which
    // reads as *"more rows are unreached than are unreached-and-unwired"* — a nesting, and a
    // safe one. It is not that. {@link BUILT_NOT_WIRED} is `cell.includes('Built, not
    // wired')`, a **substring test over the whole status cell**, so it counts every row whose
    // prose so much as mentions the marker — including the rows this ledger's convention
    // keeps their history in after they close. Measured on 2026-08-18, the two sets are
    // nearly disjoint: `UNREACHED` is `VER-09, AUTH-02, AUTH-03, NET-03, MR-02, CHURN-04,
    // BENCH-06, AOT-03`; the mentions are `VER-03, NET-06, SCHED-05, MR-02, MR-03, CHURN-01,
    // CHURN-03, CHURN-04`, of which **six are `Done`**. The intersection is two rows.
    //
    // **So the floor decayed as the project succeeded, which is the one direction a guard
    // must never fail in.** Closing a row takes it out of the left-hand count and leaves it
    // in the right-hand one, because closing a row here means *adding* prose that quotes what
    // the row used to say. It fired for the first time on the commit that closed `NET-06` —
    // 8 against 8 — and it would have fired on the next close whichever row that was. A
    // guard that reddens on progress and can only be satisfied by leaving a row open is the
    // shape this file exists to catch, not to be.
    //
    // **What is NOT given up, checked rather than asserted.** This is an anti-vacuity floor —
    // the case is titled *"rather than matching nothing"* — and the failure it exists for is
    // `parseRows` losing the verdict while still returning rows. That failure still reddens
    // here: `verdict` comes off the em-dash split and `builtNotWired` off a substring test,
    // so a broken split takes `UNREACHED` to 0 while the mentions stay at 8 — under any
    // floor. The stronger guard over the same event is the set equality in *"leaves every
    // unreached row either checkable or recorded as not"*, which names rows rather than
    // counting them, and it is untouched.
    //
    // Sited at `> 5`: two below the 2026-08-18 measurement of 8, which is the same rule the
    // `claims` floor above sites itself by and is written down there.
    //
    // ── **RE-SITED 2026-08-19 from `> 5` to `> 0`, and this is the second time in two days
    // that closing rows has walked into this floor** ──────────────────────────────────────
    //
    // `AUTH-03`, `MR-02` and `VER-09` close in this pass, which takes `UNREACHED` from 6 to
    // **3** — `NET-03`, `BENCH-06`, `AOT-03`, the three rows that were never `[x]` before the
    // v1.0 audit. The floor fires on the *first* of the three, at 5, so it had to move.
    //
    // Sited by the same rule as before — two below the measurement — which at 3 is 1, so the
    // assertion is `> 0`. That is a weak floor and saying so is better than dressing it up:
    // with three rows left there is no number above zero that does not redden on the next
    // close, and *"a guard that reddens on progress and can only be satisfied by leaving a row
    // open is the shape this file exists to catch, not to be"* is written four paragraphs up.
    //
    // **What it still catches is exactly what the case is titled for.** The failure this floor
    // exists for is `parseRows` losing the verdict while still returning rows: `verdict` comes
    // off the em-dash split, so a broken split takes `UNREACHED` to **0** and reddens here
    // under any floor including this one. What it no longer does is bound the population, and
    // nothing here ever claimed to — the population is bounded by the rows themselves, and the
    // stronger guard over the same event is the set equality in *"leaves every unreached row
    // either checkable or recorded as not"*, which names rows rather than counting them and is
    // untouched.
    ledgerFloor(UNREACHED.length, 0, 'rows whose verdict says not fully reached') // 3 on 2026-08-19, after AUTH-03, MR-02 and VER-09 closed
    expect(blocking('requirements-ledger/claim-floor', findings, SCOPE)).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// The claims themselves
// ---------------------------------------------------------------------------

describe('a row claiming nothing calls a mechanism is right about it', () => {
  // Every row, not the *Built, not wired* ones only. Scoping these two to that marker
  // meant that correcting a row to *Partial* dropped it out of the guard — so the act of
  // fixing a row was the act of exempting it, and `NET-06` sat wrong for a day inside a
  // file written to catch exactly that. A row asserts what it asserts whatever its
  // marker; the marker decides what is *owed*, never what is *read*.
  it('has no row naming a symbol that has since acquired a production caller', () => {
    const broken: { paths: string[]; line: string }[] = []
    for (const row of ROWS) {
      for (const symbol of row.noCaller) {
        const callers = callSites(symbol)
        if (callers.length > 0) {
          broken.push({
            // The union, and the whole of the `translationCid` fix: the row is one half
            // of the contradiction and each caller is the other. Whichever of them this
            // commit contains, it is held. A `paths: [LEDGER]` here would let the author
            // of the caller through with no red anywhere — the silent fail-open.
            paths: [LEDGER, ...callers],
            line: `${row.id}: ${symbol} is called by ${callers.join(', ')}`,
          })
        }
      }
    }
    expect(blocking('requirements-ledger/no-caller', broken, SCOPE)).toEqual([])
  })

  it('has no row claiming a path is the only one when another path exists', () => {
    const broken: { paths: string[]; line: string }[] = []
    for (const row of ROWS) {
      for (const [subject, gate] of row.onlyThrough) {
        const elsewhere = callSites(subject).filter((path) => join(ROOT, path) !== EXPORTED.get(gate))
        if (elsewhere.length > 0) {
          broken.push({
            paths: [LEDGER, ...elsewhere],
            line: `${row.id}: ${subject} is reached outside ${gate} by ${elsewhere.join(', ')}`,
          })
        }
      }
    }
    expect(blocking('requirements-ledger/only-through', broken, SCOPE)).toEqual([])
  })

  it('leaves every unreached row either checkable or recorded as not', () => {
    // `unsuppliedHooks` counts as checkable: `BROW-02` names no symbol but does name a
    // hook, and the hook shape below reads it. Omitting it here would list a row as
    // unread while another case in this same file reads it.
    const unchecked = UNREACHED.filter(
      (row) =>
        row.noCaller.length === 0 && row.onlyThrough.length === 0 && row.unsuppliedHooks.length === 0,
    )
    const uncheckedIds = new Set(unchecked.map((row) => row.id))
    const recorded = new Set(WITHOUT_A_CHECKABLE_CLAIM)
    const byId = new Map(ROWS.map((row) => [row.id, row]))

    // Still a set equality, held in both directions — the direction that catches a row
    // quietly losing its claim, and the direction that catches a list entry outliving the
    // reason it was added. What changed on 2026-08-05 is only that each half is a
    // separately attributed finding rather than an array diff, because an array diff can
    // name no paths and therefore blocks whoever arrives next.
    const findings: { paths: string[]; line: string }[] = []

    for (const row of unchecked) {
      if (recorded.has(row.id)) continue
      // **The refusal Plan 20-10 recorded**: seven ids appeared here because Plan 20-12
      // had staged the deletion of the module declaring the symbol they name. The union
      // is the ledger (the row's sentence is one half of the contradiction), this file
      // (`WITHOUT_A_CHECKABLE_CLAIM` is the other), and the file each of the row's
      // now-unresolvable symbols was declared in at HEAD — the deleting commit's own path.
      findings.push({
        paths: attribute(declaringPathsAtHead([row])),
        line: `${row.id} is ${row.verdict} and carries no claim this file can read, and is not recorded as such`,
      })
    }

    for (const id of WITHOUT_A_CHECKABLE_CLAIM) {
      if (uncheckedIds.has(id)) continue
      const row = byId.get(id)
      const stillUnreached = row !== undefined && UNREACHED_VERDICTS.includes(row.verdict)
      // Two different causes, so two different unions rather than one loose one. A row
      // that stopped being *unreached*, or left the ledger, moved because somebody edited
      // the ledger — no production file participates. A row that is still unreached and
      // has become checkable moved because a symbol it names **appeared** in `EXPORTED`,
      // and the agent who exported it is answerable along with the two document authors.
      findings.push({
        paths: stillUnreached ? attribute(declaringPathsHere([row])) : [SPEC, LEDGER],
        line:
          row === undefined
            ? `${id} is recorded as carrying no checkable claim, but is not a row in the ledger`
            : stillUnreached
              ? `${id} is recorded as carrying no checkable claim, but now carries one`
              : `${id} is recorded as carrying no checkable claim, but its verdict is now ${row.verdict}`,
      })
    }

    expect(blocking('requirements-ledger/unread-row', findings, SCOPE)).toEqual([])
  })
})

/**
 * ## Proved by mutation, and two of the four reds were not planted
 *
 * A guard about unexamined promises that could not itself fail would be the joke this
 * repository keeps writing about itself, so each case below was watched red and the
 * observed text recorded here rather than described.
 *
 * **Unplanted, first run, 2026-08-11** — the countdown, against the real register:
 *
 * > `NET-03 (tier-or-configuration) has been an unexamined promise for 16 days, bound 14`
 * > `AOT-05 (entry-point-not-driven) has been an unexamined promise for 15 days, bound 14`
 *
 * Both were then re-read against the tree. `NET-03` stands and is re-recorded; `AOT-05`'s
 * open leg turned out to be a call-site fact that had never been phrased as one, so it
 * left this register entirely. **The device's first act was to close a row.**
 *
 * **Unplanted, same day** — the drift case, which caught a defect in its own author's
 * work: the `NET-03` entry's comment quotes its witness's ``describe('NET-03 — …')`` title
 * as evidence, and an unstripped scan read that quotation as a title of *this* file:
 *
 * > `NET-03 was last re-read on 2026-08-11, and packages/node/src/`
 * > `requirements-ledger.node.test.ts now names it in a test title`
 *
 * {@link SPEC_TITLES} strips comments now, and says why.
 *
 * **Planted, watched, restored by surgical inverse, `cmp` clean against a snapshot taken
 * immediately before each plant:**
 *
 * 1. `NET-03`'s `reread` → `'2026-07-01'`:
 *    `NET-03 (tier-or-configuration) has been an unexamined promise for 41 days, bound 14`
 * 2. `packages/node/src/peer-verifier.node.test.ts` deleted from `AUTH-02`'s witnesses:
 *    `AUTH-02 was last re-read on 2026-08-06, and packages/node/src/peer-verifier.node.`
 *    `test.ts now names it in a test title — read the row against it, then re-record`
 * 3. `BENCH-06`'s `reread` → `'2026-7-28'`, the one-character typo that would otherwise
 *    make `daysOutstanding` return `NaN` and skip the countdown *silently*, because
 *    `NaN > bound` and `NaN <= bound` are both false:
 *    `BENCH-06 reread 2026-7-28: expected true to be false`
 */
describe('a promise to re-read a row by hand is visible, witnessed and finite', () => {
  it('records a witness list that is what the spec corpus says now, not what it said once', () => {
    // The cheap secondary, and its yield is stated rather than implied: measured against
    // the four rows this register was built from, drift catches exactly one — `SCHED-05`,
    // when `sovereignty-placement.node.test.ts` began title-naming it. The other three
    // were stale against specs that already existed. So this case is not the guard; it is
    // the half of the guard that fires *without waiting for the countdown*, and it is
    // worth its 84 ms for that.
    const findings: { paths: string[]; line: string }[] = []
    for (const entry of REREAD_REGISTER) {
      const { arrived, departed } = witnessDrift(entry)
      // The union rule, exactly as the `translationCid` case applies it one describe up:
      // a spec that began measuring this requirement is the other half of the
      // contradiction, and its author is answerable with the two document authors.
      if (arrived.length > 0) {
        findings.push({
          paths: [SPEC, LEDGER, ...arrived],
          line:
            `${entry.id} was last re-read on ${entry.reread}, and ${arrived.join(', ')} ` +
            `now names it in a test title — read the row against it, then re-record`,
        })
      }
      if (departed.length > 0) {
        findings.push({
          paths: [SPEC, LEDGER, ...departed],
          line:
            `${entry.id} records ${departed.join(', ')} as a witness, and it no longer ` +
            `names the requirement in a test title`,
        })
      }
    }
    expect(blocking('requirements-ledger/witness-drift', findings, SCOPE)).toEqual([])
  })

  it('holds no promise outstanding longer than the bound', () => {
    const now = Date.now()
    const byId = new Map(ROWS.map((row) => [row.id, row]))
    const findings: { paths: string[]; line: string }[] = []
    for (const entry of REREAD_REGISTER) {
      const days = daysOutstanding(entry.reread, now)
      if (Number.isNaN(days) || days <= REREAD_INTERVAL_DAYS) continue
      // The finding IS the re-read brief. It hands over the row's current verdict and
      // every spec that claims to measure the requirement, because that is what a hand
      // re-read reads — and because `BROW-02` proves the material is the whole point: its
      // one witness was the spec that refuted it, and nothing ever put that path in front
      // of anybody. Attributed to the two documents rather than to the witnesses: an
      // outstanding promise is nobody's new defect, it is this register's own backlog, and
      // the agent editing the ledger or this file is the one who can discharge it.
      const row = byId.get(entry.id)
      const witnesses = entry.witnesses.length === 0 ? 'no spec at all' : entry.witnesses.join(', ')
      findings.push({
        paths: [SPEC, LEDGER],
        line:
          `${entry.id} (${entry.because}) has been an unexamined promise for ${days} days, ` +
          `bound ${REREAD_INTERVAL_DAYS} — its row is ${row?.verdict ?? 'absent from the ledger'} ` +
          `and it is measured by ${witnesses}; read those against the row, then tick it or re-record`,
      })
    }
    expect(blocking('requirements-ledger/stale-promise', findings, SCOPE)).toEqual([])
  })

  it('keeps the register well-formed, unduplicated and under its ceiling', () => {
    // Not partitioned, and for the reason the header arithmetic is not: every expression
    // here reads `REREAD_REGISTER` and nothing else, so it is already scoped to its own
    // author and a partition layer could only fail open.
    expect(REREAD_REGISTER.length).toBeLessThanOrEqual(REREAD_REGISTER_CEILING)
    expect(new Set(WITHOUT_A_CHECKABLE_CLAIM).size).toBe(REREAD_REGISTER.length)
    const today = Date.now()
    for (const entry of REREAD_REGISTER) {
      // A malformed date reads `NaN` from `daysOutstanding`, and `NaN <= bound` is false
      // *and* `NaN > bound` is false — so a typo would skip the countdown silently in the
      // one direction that matters. Caught here instead.
      expect(Number.isNaN(utcMidnight(entry.reread)), `${entry.id} reread ${entry.reread}`).toBe(
        false,
      )
      // A date in the future is a promise that can never come due.
      expect(daysOutstanding(entry.reread, today), `${entry.id} reread ${entry.reread}`,
      ).toBeGreaterThanOrEqual(0)
      expect(pathFormProblems([...entry.witnesses])).toEqual([])
    }
  })

  it('read titles out of the spec corpus, so an empty witness list means empty', () => {
    // Every assertion above is of the shape "this list agrees with a scan", which a scan
    // that stopped matching satisfies for fourteen of fifteen entries — every pinned
    // witness would read as `departed`, which is loud, but a *new* register written
    // against a dead scan would pin `[]` everywhere and be permanently, silently green.
    // Floors and a pinned probe, the same defence the export scan gets above.
    expect(SPECS.length).toBeGreaterThan(150)
    expect(SPECS.filter((path) => (SPEC_TITLES.get(path) ?? '').length > 0).length).toBeGreaterThan(
      150,
    )
    // `BROW-02` rather than a current member, on purpose: it is the historical case this
    // whole register exists for, and it is independent of the register's own data. On the
    // day `BROW-02` was listed as carrying no checkable claim, this one path was already
    // its entire witness set — the spec that refuted it. A probe that goes red here means
    // the scan can no longer see what an author should have been made to write down.
    expect(titleWitnesses('BROW-02')).toEqual(['packages/node/src/peer-ledger.e2e.test.ts'])
    // The boundary, checked rather than asserted: `MR-0` is a prefix of five ids in this
    // register and must resolve to none of them.
    expect(titleWitnesses('MR-0')).toEqual([])
  })
})

describe('a row claiming a serveAgent hook is unsupplied is right about it', () => {
  it('has no row calling a hook unsupplied that a production node supplies', () => {
    const broken: { paths: string[]; line: string }[] = []
    for (const row of ROWS) {
      for (const hook of row.unsuppliedHooks) {
        const suppliers = hookSuppliers(hook)
        if (suppliers.length > 0) {
          broken.push({
            paths: [LEDGER, ...suppliers],
            line: `${row.id}: ${hook} is supplied by ${suppliers.join(', ')}`,
          })
        }
      }
    }
    expect(blocking('requirements-ledger/unsupplied-hook', broken, SCOPE)).toEqual([])
  })
})

describe('the paths this guard attributes findings to are paths a commit can match', () => {
  /**
   * The residual fail-open of narrowing, checked from this guard's end.
   *
   * Every path here is built by `path.slice(ROOT.length)` in {@link callSites} and
   * {@link hookSuppliers}. That expression is one character away from emitting
   * `/packages/…`, which is well-formed as a string, matches no commit scope, and would
   * make **every** row-versus-caller finding foreign — this guard would then pass on a
   * false ledger row with no output at all. Nothing else in this file would notice.
   *
   * Membership is a floor rather than an equality because {@link PRODUCTION} walks the
   * filesystem rather than the index, so a concurrently-running agent's untracked source
   * file legitimately appears here. Holding an equality would redden this guard for
   * somebody else's scratch file, which is the very defect being fixed.
   */
  const TRACKED = trackedPaths(ROOT)
  const ATTRIBUTABLE = [
    LEDGER,
    SPEC,
    ...EXPORT_PROBES.map(([, expected]) => expected),
    ...PRODUCTION.map((path) => path.slice(ROOT.length)),
    // The witness lists are attributed with too — `witness-drift` names an arriving or
    // departing spec in its `paths`, so a witness path in the wrong form is the same
    // residual fail-open as a caller path in the wrong form: well-formed, matching no
    // commit, and making every drift finding read as somebody else's.
    ...REREAD_REGISTER.flatMap((entry) => [...entry.witnesses]),
  ]

  it('emits repo-relative POSIX paths that git also prints', () => {
    expect(pathFormProblems(ATTRIBUTABLE)).toEqual([])
    expect(ATTRIBUTABLE.filter((path) => TRACKED.has(path)).length).toBeGreaterThan(80)
    // Named markers, so "most of them are tracked" is not the whole reading: these are
    // the two files the positive controls above are stated against.
    expect(TRACKED.has(LEDGER)).toBe(true)
    // Added 2026-08-05 with defect #66. This file is now in the union of three findings,
    // and `SPEC` is derived from `import.meta.url` — a resolution that lands one
    // directory out is still well-formed, still matches no commit, and would silently
    // drop this file from every one of those unions.
    expect(TRACKED.has(SPEC)).toBe(true)
    // The probes' expected paths are attributed with, so a typo in one is not merely a
    // wrong expectation — it is a finding that names a path no commit can hold.
    for (const [symbol, expected] of EXPORT_PROBES) {
      expect(TRACKED.has(expected), `${symbol} expected at ${expected}`).toBe(true)
    }
    expect(ATTRIBUTABLE).toContain('packages/node/src/fabric-node.ts')
    expect(ATTRIBUTABLE).toContain('packages/browser/src/browser-node.ts')
  })

  it('builds the same form from a real call-site search, not merely from the corpus', () => {
    // The round trip that matters is the one the findings actually use. `submitJob` is
    // one of the positive controls above and is called from several production files.
    const callers = callSites('submitJob')
    expect(callers.length).toBeGreaterThan(0)
    expect(pathFormProblems(callers)).toEqual([])
    expect(callers.filter((path) => TRACKED.has(path))).toEqual(callers)
  })

  it('strips the tree-ish off the HEAD scan, which git prints and a commit never does', () => {
    // The #66 attribution path, checked from the same end as the others. `git grep
    // <pattern> HEAD` names every hit `HEAD:packages/…`, and `isLsFilesForm` has no
    // opinion about a colon — so a prefix left on would produce a path that passes every
    // form check, matches no commit scope, and makes every vanished-symbol finding read
    // as somebody else's.
    //
    // **Which assertion carries that, measured rather than assumed.** The strip was
    // deleted (`const path = named`) and this case went red — on
    // `expected 0 to be greater than 80`, **not** on either colon filter below. The
    // filters cannot fire, because `isProductionPath` requires a `packages/` or `tools/`
    // prefix and `HEAD:packages/…` has neither, so the whole map empties one step
    // earlier. They are kept as a statement of the form this map must be in, and the
    // claim is actually carried by the two floors — here and in *"reads HEAD too"*, which
    // failed in the same run on `expected 0 to be greater than 200`. Saying otherwise
    // would be a comment that reads like evidence and is not.
    const head = headExports()
    expect(head).not.toBeNull()
    const paths = [...new Set((head === null ? [] : [...head.values()]))]
    expect(paths.length).toBeGreaterThan(80)
    expect(pathFormProblems(paths)).toEqual([])
    expect(paths.filter((path) => path.startsWith('HEAD:'))).toEqual([])
    expect(paths.filter((path) => path.includes(':'))).toEqual([])
    // A floor, and it cannot be an equality in either direction: this map's whole purpose
    // is to hold files that are at HEAD and **not** in the index, which is exactly what a
    // staged deletion looks like. Requiring every entry to be tracked would make the
    // instrument red in precisely the case it exists for.
    expect(paths.filter((path) => TRACKED.has(path)).length).toBeGreaterThan(80)
  })
})

// ---------------------------------------------------------------------------
// The header's arithmetic
// ---------------------------------------------------------------------------

/**
 * ## Every requirement still open is claimed by a phase, or it is nobody's work
 *
 * A row that is unchecked and that no phase names is not "later" — it is a requirement with
 * no place in the plan, and the way that goes wrong is silent: the ledger keeps saying the
 * thing is required, the roadmap never schedules it, and a milestone audit counts phases
 * rather than rows and reports done. Nothing in this repository read the two documents
 * against each other until now.
 *
 * **It was true when this was written**, which is the point of writing it: 25 rows open,
 * every one of them claimed, zero orphans — measured 2026-09-02, the day the question was
 * first asked out loud. A check whose first run is green is worth having only if it can go
 * red, so both directions are planted below.
 *
 * The two ways it goes red are different faults with different owners:
 *
 *   * **a row nobody scheduled** — minting a requirement without giving it a phase, which is
 *     the one this exists for;
 *   * **a phase naming a row that is not in the ledger** — a typo in an id, or a row renamed
 *     on one side only, which reads as coverage and is not.
 *
 * `Refuted` rows are still required to be claimed, and `HOST-10` is why the rule is written
 * that way rather than exempting them. Its verdict is permanent — the ordering it asserts
 * cannot be made true by any later work — but Phase 29 still names it, and that is correct:
 * a phase is where a row is ACCOUNTED FOR, not only where it is satisfied. Dropping it from
 * the roadmap would erase the record of a decision rather than close it.
 */
describe('every open requirement is claimed by a phase', () => {
  // **`[A-Z][A-Z0-9-]*-\\d+`, the same id shape {@link parseRows} uses, and the narrower
  // `[A-Z]+-[0-9]+` was written here first and was wrong by seven rows.** It cannot match
  // `X509-01`: the family name carries digits. Seven checked rows vanished from the universe
  // silently — the count still looked plausible, and a phantom-claim check run against a
  // universe with holes in it reports coverage that was never verified.
  const ID = String.raw`[A-Z][A-Z0-9-]*-\d+`

  /** `- [ ] **A-01**: …` → id, and whether the box is ticked. The ledger's own universe. */
  function checkboxes(markdown: string): Map<string, boolean> {
    const boxes = new Map<string, boolean>()
    for (const line of markdown.split('\n')) {
      const match = new RegExp(String.raw`^- \[([ x])\] \*\*(${ID})\*\*`).exec(line)
      if (match?.[2] === undefined) continue
      boxes.set(match[2], match[1] === 'x')
    }
    return boxes
  }

  /** `**Requirements**: A-01, B-02 (carried from Phase 3)` → the ids on that line. */
  function claimedByPhase(markdown: string): Map<string, string[]> {
    const claims = new Map<string, string[]>()
    let phase: string | undefined
    for (const line of markdown.split('\n')) {
      const heading = /^### (Phase [0-9.]+)/.exec(line)
      if (heading?.[1] !== undefined) phase = heading[1]
      if (!line.startsWith('**Requirements**') || phase === undefined) continue
      for (const id of line.match(new RegExp(String.raw`\b${ID}\b`, 'g')) ?? []) {
        claims.set(id, [...(claims.get(id) ?? []), phase])
      }
    }
    return claims
  }

  const BOXES = checkboxes(LEDGER_SOURCE)
  const CLAIMS = claimedByPhase(ROADMAP_SOURCE)
  const OPEN = [...BOXES].filter(([, ticked]) => !ticked).map(([id]) => id)

  it('read both documents, so an empty finding means agreement and not an empty scan', () => {
    // The anti-vacuity arm, and it is here because this whole case is an ABSENCE — the
    // finding list being empty is the pass. An absence proves nothing until the same run
    // shows the instrument returning something.
    expect(BOXES.size, 'no requirement checkboxes were parsed at all').toBeGreaterThan(100)
    expect(OPEN.length, 'no open rows were parsed out of the ledger at all').toBeGreaterThan(10)
    expect(CLAIMS.size, 'no phase in the roadmap declares any requirement').toBeGreaterThan(20)
    // The universe must hold the id shape that broke the first draft, or the two checks
    // below are exact about a set that quietly excludes a family.
    expect(BOXES.has('X509-01'), 'the id parse drops families whose name carries digits').toBe(true)
  })

  it('leaves no open row without a phase to be done in', () => {
    const findings = OPEN.filter((id) => !CLAIMS.has(id)).map((id) => ({
      paths: [LEDGER, ROADMAP],
      line:
        `${id} is open in the ledger and no phase in the roadmap names it — it is not ` +
        `scheduled work, it is work nobody has anywhere to do`,
    }))
    expect(blocking('requirements-ledger/unscheduled-row', findings, SCOPE)).toEqual([])
  })

  it('leaves no phase claiming a requirement the ledger does not carry', () => {
    const findings = [...CLAIMS.entries()]
      .filter(([id]) => !BOXES.has(id))
      .map(([id, phases]) => ({
        paths: [LEDGER, ROADMAP],
        line:
          `${phases.join(', ')} claims ${id}, which is not a row in the ledger — a phase ` +
          `cannot cover a requirement that does not exist, and this reads as coverage`,
      }))
    expect(blocking('requirements-ledger/phantom-claim', findings, SCOPE)).toEqual([])
  })
})

describe('the header states counts that the ledger below it bears out', () => {
  it('still states them in the shapes this file parses', () => {
    // If a rewrite drops a phrasing, that is a failure here rather than a silent
    // exemption — the whole defect class is a number nothing reads.
    expect(numbers(CHECKED_OF_TOTAL)).toHaveLength(2)
    // Four since 2026-09-15: unchecked, moved, never-checked, opened-after-the-audit.
    // See {@link OPENED_AFTER_AUDIT} for why a three-number split could not be honest.
    expect(numbers(MOVED_AND_NEVER)).toHaveLength(4)
    expect(numbers(UNCHECKED_SPLIT)).toHaveLength(4)
    expect(numbers(MARKER_SPLIT)).toHaveLength(2)
  })

  it('counts the checked and total v1 boxes correctly', () => {
    const [checked, total] = numbers(CHECKED_OF_TOTAL)
    expect(checked).toBe(V1_CHECKED)
    expect(total).toBe(V1_BOXES.size)
  })

  it('splits the unchecked boxes into moved and never-checked, and the split closes', () => {
    const [unchecked, moved, never, opened] = numbers(MOVED_AND_NEVER)
    expect(unchecked).toBe(V1_UNCHECKED)

    // The baseline and the set are tied to each other rather than both asserted, so an edit
    // cannot move one and leave the other. 72 boxes, 4 of which were `[ ]` before the audit,
    // is what "down from the 68 that were checked" means as a statement about rows.
    expect(CHECKED_BEFORE_AUDIT).toBe(
      V1_BOXES.size - NEVER_CHECKED_BEFORE_AUDIT.length - OPENED_AFTER_AUDIT.length,
    )
    // Both populations must really be in the ledger, and they must not overlap — a row counted
    // in each would balance the identity above while meaning nothing.
    for (const id of OPENED_AFTER_AUDIT) expect(V1_BOXES.has(id)).toBe(true)
    for (const id of OPENED_AFTER_AUDIT) expect(NEVER_CHECKED_BEFORE_AUDIT).not.toContain(id)
    // And every id in it is a real v1 row — otherwise a typo would silently shrink the
    // never-checked count and inflate `moved`, which is the direction that flatters.
    for (const id of NEVER_CHECKED_BEFORE_AUDIT) expect(V1_BOXES.has(id)).toBe(true)

    // **Membership, not subtraction** — see {@link NEVER_CHECKED_BEFORE_AUDIT} for the defect
    // the subtraction was carrying. "Never checked" is how many of the rows that were already
    // `[ ]` before the audit are still `[ ]`; "moved" is the rest of the unchecked boxes, all
    // of which were therefore `[x]` before it.
    const stillNeverChecked = NEVER_CHECKED_BEFORE_AUDIT.filter(
      (id) => V1_BOXES.get(id) === false,
    ).length
    const stillOpenedAfter = OPENED_AFTER_AUDIT.filter((id) => V1_BOXES.get(id) === false).length
    expect(never).toBe(stillNeverChecked)
    expect(opened).toBe(stillOpenedAfter)
    expect(moved).toBe(V1_UNCHECKED - stillNeverChecked - stillOpenedAfter)
    // The arithmetic this replaces did not close: it read 35 checked, down from 68,
    // with 37 moved. 68 − 35 is 33, and the missing 4 are the boxes never checked.
    //
    // **THIRD TERM ADDED 2026-09-15** — see {@link OPENED_AFTER_AUDIT}. A two-way split cannot
    // describe a ledger that GAINS rows: `VER-11` and `VER-12` are neither "moved" (they were
    // never `[x]`) nor "never checked before the audit" (they did not exist then), and folding
    // them into either population would make one of the two words false while the sum still
    // closed. A sum that closes over the wrong populations is the failure this case is for.
    expect((moved ?? 0) + (never ?? 0) + (opened ?? 0)).toBe(V1_UNCHECKED)
  })

  it('splits the unchecked boxes across the three markers, and that split closes too', () => {
    const [unchecked, builtNotWired, partial, notStarted] = numbers(UNCHECKED_SPLIT)
    expect(unchecked).toBe(V1_UNCHECKED)
    expect((builtNotWired ?? 0) + (partial ?? 0) + (notStarted ?? 0)).toBe(V1_UNCHECKED)
    expect(builtNotWired).toBe(VERDICTS.get('Built, not wired'))
    expect(partial).toBe(VERDICTS.get('Partial'))
    expect(notStarted).toBe(VERDICTS.get('Not started'))
  })

  it('repeats the two marker counts consistently rather than merging them', () => {
    const [builtNotWired, partial] = numbers(MARKER_SPLIT)
    expect(builtNotWired).toBe(VERDICTS.get('Built, not wired'))
    expect(partial).toBe(VERDICTS.get('Partial'))
    // The merge is the specific error being prevented: 22 + 14 was quoted as one
    // figure of 36, which described neither state and let both drift unnoticed.
    expect(builtNotWired).not.toBe((builtNotWired ?? 0) + (partial ?? 0))
  })
})
