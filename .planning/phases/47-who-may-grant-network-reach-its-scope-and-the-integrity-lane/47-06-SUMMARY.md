---
phase: 47-who-may-grant-network-reach-its-scope-and-the-integrity-lane
plan: 06
subsystem: cheap guards (purity)
status: complete
tags: [app-02, licence-boundary, purity-guard, stackblitz]
requires:
  - "47-01: the installed tree. The precondition read true on the main tree (the realpath check printed true). This is not a linked worktree, so this plan ran under 47-01's main-tree fallback as the only writer"
provides:
  - "packages/node/src/purity.node.test.ts: describe('APP-02 - no StackBlitz code under packages/ (o2 #61)') with a source scan, a manifest scan, and positive and negative controls for each"
affects:
  - "47-22 (the ledger plant: add a fake import and watch it go red. This plan's own planted reds are recorded below but are not the ledger entry)"
actuals:
  size_chars_over_4: 3077  # 12308 chars of added lines in packages/node/src/purity.node.test.ts over e5292eda..af29f8dd, /4
  tasks: 2
  commits: 3  # git rev-list --count e5292eda..af29f8dd; this SUMMARY's docs commit is not counted
plan_head_before: e5292eda020d2168b74278956a63b2b3db053384
plan_head_after: af29f8dd742f63bdd60605dfb9400f795bf3a24c
tech-stack:
  added: []
  patterns:
    - "a guard that is scanned by itself builds its forbidden names from parts at runtime, and its variable names avoid the forbidden word too, because a template puts the variable name into the scanned text"
    - "a family is matched by name and also by an npm alias value, because an alias installs the package under an innocent key"
key-files:
  created: []
  modified:
    - packages/node/src/purity.node.test.ts
decisions:
  - "Family = a specifier or dependency name that starts with @webcontainer/ or @stackblitz/, or contains the family word in any case. A bare 'webcontainer-...' without the scope is not in the family"
  - "A local extractor, not specifiersOf. specifiersOf has no require form and an existing case pins its output. The new extractor matches over the whole text, so a specifier that a formatter moved to the next line is still reached"
  - "Comments are blanked only for a line that begins as a comment. Code after a closing */ on such a line is kept. A comment that does not begin its line is scanned as code, so that case can give a visible false red. Blanking a line that begins with * can give a silent pass (see Not met)"
  - "A tracked file that is deleted in the working tree is skipped, so another writer's in-flight delete does not make this guard red"
  - "Findings go through blocking() with the file's SCOPE, attributed to the one path that holds the import or the dependency"
---

# Phase 47 Plan 06: APP-02 guard against StackBlitz code under packages/ Summary

**`purity.node.test.ts` now refuses any StackBlitz-family module reference in the 607 tracked source files under `packages/` and any family dependency in the 10 tracked manifests. Each scan has a positive control, and each scan went red when a planted reference was added to a real tracked file.**

## What was built

One `describe('APP-02 - no StackBlitz code under packages/ (o2 #61)')` block with 10 cases:

| Case | What it proves |
|------|----------------|
| static, dynamic, require, wrapped require, template-literal import, `export *` | each form is flagged with its `<path>:<line>` |
| `require.resolve`, `import.meta.resolve`, `/// <reference types=…>` | the resolve forms and the type reference are reached |
| `inFamily` | both scopes and the word in any case are matched, and `@o2/core` is not |
| comment and plain string | prose and non-specifier strings give nothing |
| `/* lead */ import …` and `*/ import …` | code after a closed comment on the same line is still read |
| tree scan | population > 500 (607 at HEAD), this file and a tracked `.d.mts` are in the population, > 1000 references are extracted, and there are no findings |
| one family name in each of the four maps | rendered `<manifest> <map> <name>` |
| an `npm:` alias | flagged by its value |
| clean manifest | gives nothing |
| manifest scan | the count of a `trackedPaths` filter equals the count of `git ls-files -- package.json ':(glob)packages/*/package.json'`, root `package.json` is included, and there are no findings |

## Proof the guard can fail (observed, not assumed)

- **Task 1 RED (working tree only):** with `inFamily`/`familyReferencesIn` stubbed to return nothing, 3 positive controls failed and the 2 negative cases passed (`Tests 3 failed | 2 passed`). After the implementation: GREEN.
- **Task 1 plant on the real tree walk:** I added `import '@webcontainer/api'` to `packages/core/src/index.ts` and the tree case went red with `"packages/core/src/index.ts:621 imports @webcontainer/api"`. I removed the line by surgical inverse (`sed '$d'`). `cmp` against the snapshot taken just before the plant returned 0.
- **Task 2 RED (working tree only):** with `familyDependenciesIn` stubbed, the per-map control and the alias control failed (`Tests 2 failed | 8 passed`). After the implementation: GREEN.
- **Task 2 plant on the real manifest walk:** I added `"@stackblitz/sdk": "1.0.0"` to the `dependencies` of `packages/demo/package.json` and the manifest case went red with `"packages/demo/package.json dependencies @stackblitz/sdk"`. I removed it by surgical inverse. `cmp` returned 0.
- **Extension plant:** I added the same import to `packages/demo/scripts/compile-kernel.d.mts` and the tree case went red with `"packages/demo/scripts/compile-kernel.d.mts:8 imports @webcontainer/api"`. Before `af29f8dd` that file was outside the extension set. I removed it by surgical inverse, and `cmp` returned 0.
- `grep -nE "@webcontainer/|@stackblitz/" packages/node/src/purity.node.test.ts` prints nothing (exit 1).
- After the Task 1 commit, the tracer gate re-ran `<verify>` and it exited 0 before Task 2 started.

## Verification readings

- `npx vitest run --project node packages/node/src/purity.node.test.ts packages/node/src/vocabulary.node.test.ts`: EXIT=0, 74 passed.
- `--reporter=verbose` prints the title `APP-02 - no StackBlitz code under packages/ (o2 #61)` on each case.
- `npx tsc --noEmit -p .`: exit 0, read at `af29f8dd`.
- All three commits went through `.githooks/pre-commit`. The cheap guards passed (418, 422, 422 tests). `git show --stat` listed only `packages/node/src/purity.node.test.ts` each time.

## Full node lane readings

**Not green. All three runs gave EXIT=1 with one red each. Both red specs pass when run alone.** Runs 1 and 2 were taken after `37fd5b9a`. Run 3 was taken after the final code commit `af29f8dd` and is the reading of record.

| Run | After | EXIT | Result | real / user / sys | Red spec | Alone |
|-----|-------|------|--------|-------------------|----------|-------|
| 1 | 37fd5b9a | 1 | 1 failed, 4090 passed, 45 skipped | 117.71 / 1816.74 / 530.01 s | `speculation-agents.node.test.ts` CHURN-02 criterion 3: "no duplicate was dispatched", the frozen public dispatch ran 429 ms against a 280 ms threshold | EXIT=0, 6/6 passed (real 8.74 s) |
| 2 | 37fd5b9a | 1 | 1 failed, 4090 passed, 45 skipped | 117.53 / 1817.29 / 518.65 s | `fs-blockstore.node.test.ts` AUTH-01 "does not count the identity, provider or certificate files as blocks": test timed out at 5000 ms | EXIT=0, 6/6 passed |
| **3 (final)** | **af29f8dd** | **1** | **1 failed, 4089 passed, 46 skipped (273 passed, 5 skipped of 279 files)** | **121.59 / 1828.39 / 527.33 s** | `speculation-agents.node.test.ts` CHURN-02 criterion 3 again: "no duplicate was dispatched", completed-before-judgement 11 against MIN_SAMPLES 3 | re-run alone at `af29f8dd`: EXIT=0, 6/6 passed |

Run 3 also has one more skipped case and one fewer passed case than run 1. The per-file diff of the two logs shows one file only: `late-combine.node.test.ts` went from `2 tests | 1 skipped` to `2 tests | 2 skipped`. That file has a skip gated on measured load (`ctx.skip()` at `:1262`), so the change is a load reading, not a lost case.

`(user+sys)/real` is about 19.4 to 19.9 in every run. The changes in this plan are to one test file that no other file imports. The reds are in two different specs and have timing signatures (a straggler threshold and a 5 s test timeout). 47-05's SUMMARY records the same `speculation-agents` red in the lane and a pass when run alone, and `.planning/debug/three-tracked-defects-78-79-59.resolved.md` records #79, "straggler bound is absolute wall-clock, no load gate". Thus I attribute the reds to load. That is an inference: I did not run the lane at `e5292eda` in the same conditions, so "not caused by this plan" is not proved.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 2 - Missing coverage] npm alias values are also scanned**
- **Found during:** Task 2
- **Issue:** The plan matches dependency keys only. `"sandbox": "npm:@webcontainer/api@1"` installs the family under an innocent key, so the key scan passes it.
- **Fix:** When the key is clean, the value is matched after any `npm:` prefix is removed. The finding is rendered `<manifest> <map> <name> (resolves to <value>)`.
- **Commit:** 37fd5b9a

**2. [Rule 2 - Missing coverage] More reference forms than the plan names**
- **Found during:** Task 1
- **Issue:** The plan names static, dynamic and `require`. The forms `require.resolve('…')`, `import.meta.resolve('…')` and `/// <reference types|path=…>` also bring in a package, and a specifier on the line after `require(` would be missed by a per-line scan.
- **Fix:** All of these forms are in `MODULE_REFERENCE`. The match runs over the whole text, and triple-slash reference lines are kept when comment lines are blanked.
- **Commit:** f6803910

**3. [Rule 2 - Missing coverage] The extension set missed `.mts`, `.cts` and `.jsx`**
- **Found during:** SUMMARY self-check, after the Task 2 commit
- **Issue:** The plan's set (`.ts`, `.tsx`, `.js`, `.mjs`, `.cjs`) left two tracked `.d.mts` files out of the scan. The truth is "no tracked file under packages/", and a declaration file can import a package's types.
- **Fix:** `SOURCE_EXTENSION = /\.[cm]?[jt]sx?$/`. The population went from 605 to 607, and the tree case now asserts that `compile-kernel.d.mts` is in it.
- **Commit:** af29f8dd

**4. [Process] No separate RED commit**
- `purity` is one of the hook's guards, so a commit that holds a red `purity.node.test.ts` is refused by design. RED was observed in the working tree only (the readings are above), and each task has one commit.

## TDD Gate Compliance

There is no `test(47-06)` RED commit followed by a `feat(47-06)` GREEN commit. The plan's only file is a test file, and the hook refuses a red purity spec. All three commits are `test(47-06)`. The RED readings were observed and are recorded above.

## Not met / not reached

- **Not reached by the source scan:** a module specifier built at runtime (`import(name)` with a variable), `new URL('…', import.meta.url)`, a `new Worker('…')` path, and files that are not JS or TS source. The tracked unscanned files under `packages/` at HEAD are 15 `.wat`, 15 `.wasm`, 10 `.json` (the manifests, which the manifest scan reads), 4 `.html`, 3 `.jsonc`, 1 `.css` and 1 `.gitignore`. An `.html` file could hold a `<script type="module">` import, and that is not reached.
- **Silent passes caused by comment blanking.** `codeOf` blanks every line that begins with `*`. So `export` or `import` on one line followed by `* from '…'` or `* as ns from '…'` on the next line is not flagged. This is a silent pass, not only a false red. A JSDoc type import such as `/** @type {import('…').X} */` in a `.js` or `.mjs` file is not reached either, because it is in a comment. A comment that does not begin its line is scanned as code, which can give a false red.
- **Not reached by the manifest scan:** nested `package.json` files deeper than `packages/<pkg>/` (there are none at HEAD), `overrides`, `bundleDependencies`, and `package-lock.json`.
- **The planted reds here are this plan's own working-tree checks.** The mutation-ledger plant for APP-02 belongs to 47-22 and is not done.
- APP-02 is not marked complete in REQUIREMENTS.md by this plan (the brief does not allow it).
- The full node lane is not green (see above).

## Barrel exports

None. This plan adds no production module and no barrel export.

## Self-Check: PASSED

- FOUND: packages/node/src/purity.node.test.ts (with "APP-02 - no StackBlitz code": 1 or more)
- FOUND: f6803910 (ancestor of HEAD)
- FOUND: 37fd5b9a (ancestor of HEAD)
- FOUND: af29f8dd (ancestor of HEAD)
