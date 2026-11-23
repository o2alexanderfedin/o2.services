---
phase: 47-who-may-grant-network-reach-its-scope-and-the-integrity-lane
plan: 21
subsystem: mutation ledger (CAP-04 and CAP-05 guards), plus 47-GAPS B17
status: complete
tags: [cap-04, cap-05, cap-02, mutation-ledger, success-criterion-7, b17]
requires:
  - phase: 47-20
    provides: "ordering only (plants never run in parallel); 47-GAPS B17 as found"
provides:
  - "ledger entries RF1, RF4, RF5, NA1 (the plan's NF1, NF4, NF5, NA1), all project: 'node'"
  - "ledger entry NR10: the link-0-only fold, caught by the new B17 case"
  - "O3 (the `complete:` entry) re-observed on its 47-04 find"
  - "47-GAPS B17 closed"
affects:
  - "nobody: no production code changed"
actuals:
  size_chars_over_4: 6136  # measured: `git diff 1335aadb..cf896945 | wc -c` = 24544; key renamed because the vocabulary guard refuses the template's word
  tasks: 3
  commits: 4  # ledger+test commit, GAPS commit, SUMMARY, SUMMARY readings update
plan_head_before: 1335aadb
plan_head_after: cf896945
key-files:
  created: []
  modified:
    - packages/node/src/mutation-ledger.ts
    - packages/node/src/mutation-guard.node.test.ts   # outside files_modified: the unchecked-arm census names RF1
    - packages/core/src/capability.test.ts            # outside files_modified: orchestrator-assigned B17 case
    - .planning/phases/47-who-may-grant-network-reach-its-scope-and-the-integrity-lane/47-GAPS.md
key-decisions:
  - "The plan's ids NF1-NF5 collide: NF1-NF19 already name Phase 47.1's framing entries. The new fetch entries are RF<n> with the plan's number kept (RF1, RF4, RF5). NA1 was free."
  - "NF2 (isGranted refusal) is FS2 and NF3 (admitOutbound call) is FS3: same lines, already planted. No duplicate added; both re-read today by the script."
  - "RF5's catcher is the two-fetches case, not the slow-session case the plan named: the re-arm happens after the one slow await, so that case stays green."
  - "NR10 shares NR7's find (precedent: M43/M44, M2b/M37/M59 share a find)."
  - "RF1 is `rendered-at-runtime` (template title of a table); named in the census with a dated note, as NR8/NR9."
requirements-completed: []  # CAP-04/CAP-05 success criterion 7 is met for these guards; completion is the orchestrator's call
coverage:
  - id: D1
    description: "RF1, RF4, RF5, NA1, NR10 and O3 planted by the ledger script and caught with the recorded signature; FS2, FS3 re-read"
    requirement: CAP-04
    verification:
      - kind: automated
        ref: "npm run test:mutations -- --only=RF1,RF4,RF5,NA1,NR10,O3,FS2,FS3"
        status: pass
    human_judgment: false
  - id: D2
    description: "B17: an onward link that narrows hosts has a case, and the link-0 plant goes red on it"
    requirement: CAP-02
    verification:
      - kind: unit
        ref: "packages/core/src/capability.test.ts ([47-GAPS B17] case)"
        status: pass
    human_judgment: false
  - id: D3
    description: "The ledger still describes the source: every new find occurs once, census names RF1"
    requirement: CAP-05
    verification:
      - kind: unit
        ref: "packages/node/src/mutation-guard.node.test.ts"
        status: pass
    human_judgment: false
---

# 47-21 SUMMARY: ledger RF1, RF4, RF5, NA1, NR10; O3 re-observed; B17 closed

## Duplicate check

| Plan id | Site | Fate |
|---------|------|------|
| NF1 | `fetch-service.ts` `url.protocol !== 'https:'` | no entry planted it: new, **RF1** |
| NF2 | `fetch-service.ts` `!scope.isGranted(host)` refusal | **covered by FS2** (same line, `false` plant, `fetch-service.test.ts`) |
| NF3 | `fetch-service.ts` `this.#egress.admitOutbound(...)` | **covered by FS3** (same line, `reach-fetch.node.test.ts`) |
| NF4 | `wasm.ts` `if (fetching !== undefined) {` verdict block | no entry: new, **RF4** |
| NF5 | `worker-executor.ts` re-post in `#fetchFor` | no entry on that line (M12 plants the `setTimeout` in `execute`, a different defect): new, **RF5** |
| NA1 | `submit.ts` `if (verification.status === 'network-attested') {` loop break | no entry: new, **NA1** |
| B17 | `reach-grant.ts` fold, link-0-only | NR7 plants the same line as "last link only"; different defect: new, **NR10** |

The ids `NF1`-`NF19` already exist (Phase 47.1, `/o2/rpc/2.0.0` framing), so the plan's NF ids could
not be used.

## Plants

Each: snapshot copy, one exact-once substitution, the named spec by `npx vitest run --project node`,
EXIT read on the next line; restore by the swapped substitution, `cmp` against the snapshot, green
re-run. All 2026-11-22, by hand before the commit.

| Id | Plant | Red run (EXIT=1) | Signature (source) | cmp | Green |
|----|-------|------------------|--------------------|-----|-------|
| NR10 | fold -> `granted === null ? link.hosts : granted` | `1 failed \| 54 passed (55)` (capability + network-reach-guard), only B17 case; `expected [ 'a.example.com', 'b.example.com' ] to deeply equal [ 'a.example.com' ]` | `an onward link narrows: ... and b is refused` (title) | 0 | 55 |
| RF1 | `false as boolean && url.protocol !== 'https:'` | `2 failed \| 30 passed (32)`, http and ftp rows; `Error: expected a refusal, got {"kind":"response",...}` (stub port; nothing left the host) | `refuses an http URL: the port is never called and the manifest gains nothing` (rendered) | 0 | 32 |
| RF4 | `fetching !== undefined && failed !== null` | `2 failed \| 62 passed (64)`; `expected 7 not to be 7`, and the session-refusal case `expected true to be false` | `returns the logged response to a guest that swallows the sentinel, never its catch value` (title) | 0 | 64 |
| RF5 | re-arm (`clearTimeout` + new `setTimeout`) before the re-post | `1 failed \| 23 passed (24)`; `expected { ok: true, ... } to strictly equal { ok: false, …(1) }` | `keeps the one deadline across re-posts, so two fetches that each fit cannot outlive it together` (title) | 0 | 24 |
| NA1 | `false as boolean && verification.status === 'network-attested'` | `6 failed \| 118 passed (124)`, real 3.86 s; this case `expected 6 to be 2`, plus five more CAP-05 cases | `runs a declaring module on one executor per shard and returns network-attested, complete, beside a control that agrees at 3` (title) | 0 | 124 |
| O3 | the entry's own `replace` on its 47-04 `find` | `10 failed \| 114 passed (124)`; the recorded case among them, `expected true to be false` — **signature holds**. Tenth red is CAP-05's `ends insufficient with every attempt counted ...` | unchanged | 0 | 124 |

O3's comment now records this run in place of "NOT been re-observed".

## B17

New case in `capability.test.ts`: `[47-GAPS B17] an onward link narrows: operator -> fleet grants a
and b, fleet -> node lists a, and b is refused`. Expects `effective` = `['a.example.com']`,
`isGranted('b.example.com')` false, `isDeclared('b.example.com')` true. Green alone (39 passed); red
under the link-0 plant (NR10 above). B17 row closed in 47-GAPS at `cf896945`.

## Readings

- `npx vitest run --project node packages/node/src/mutation-guard.node.test.ts`: EXIT=0, 275 passed.
- `npm run typecheck`: EXIT=0 (before the code commit).
- Pre-commit hook on `1ea12432` and on `cf896945`: cheap guards, `Test Files  9 passed (9)`, `Tests  516 passed (516)` each.
- Browser lane, `npx vitest run --project browser packages/core/src/capability.test.ts`: EXIT=0, 117 passed (39 x chromium, firefox, webkit), real 5.27 s. Under the NR10 plant: EXIT=1, `Tests  3 failed | 114 passed (117)`, the B17 case on each engine and nothing else; restored by inverse, `cmp` 0.
- `npm run test:mutations -- --only=RF1,RF4,RF5,NA1,NR10,O3,FS2,FS3` on the clean tree at
  `1ea12432`: **EXIT=0**, all eight `PASS caught ... exit 1 with the recorded signature` (1.8-3.3 s,
  FS3 32.3 s), real 49.09 s, `git status --porcelain is empty` afterwards.
- **Full node lane at `cf896945`, first run: EXIT=1**, `Tests 1 failed | 4284 passed | 38 skipped
  (4323)`: `three-regions-readiness.node.test.ts` > `names all three configurations ...`,
  `Test timed out in 5000ms` (a spawn spec; load/core 0.46 before, 0.97 after). Re-run alone: EXIT=0,
  7 passed, real 1.39 s. Not touched by this plan.
- **Full node lane at `cf896945`, second run: EXIT=0**, 251 files passed, 4 skipped; 4285 tests
  passed, 38 skipped. real 68.66, user 699.45, sys 174.45, (user+sys)/real 12.73; load/core 0.75
  before, 1.34 after.

## Deviations

1. **Ids.** NF1/NF4/NF5 are RF1/RF4/RF5 (collision with Phase 47.1's NF1-NF19). NF2/NF3 not added
   (FS2/FS3).
2. **Files outside `files_modified`:** `mutation-guard.node.test.ts` (census names RF1, dated note),
   `capability.test.ts` (orchestrator-assigned B17 case), `47-GAPS.md` (B17 closed). The plan's
   truth "the commit touches only mutation-ledger.ts" does not hold.
3. **RF5's catcher** differs from the plan's named case (see key decisions).
4. Not run in its own worktree: sequential executor on the main tree, per the brief.

## Not met

- **Browser lane not read for RF1, RF4, RF5, NA1 or O3.** The B17 case and the NR10 plant were read
  there (see Readings), but every entry, NR10 included, names `node` only, because the script reading was taken there.
- **The first full node lane run was red** on a load-sensitive timeout outside this plan; green alone
  and green on the second full run. That attribution rests on those two readings, not on a cause.
- **Isolation:** each plant was read twice (hand, then script), single runs each, not repeated.

## Commits

- `1ea12432` test(47-21): ledger RF1, RF4, RF5, NA1, NR10; B17 narrowing case; O3 re-observed
- `cf896945` docs(47-21): GAPS B17 closed, narrowing case and NR10
- `bade1aed` docs(47-21): SUMMARY
- the browser and hook readings added to this SUMMARY (the commit after `bade1aed`)
