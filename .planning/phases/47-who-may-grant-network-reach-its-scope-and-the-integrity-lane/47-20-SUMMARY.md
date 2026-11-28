---
phase: 47-who-may-grant-network-reach-its-scope-and-the-integrity-lane
plan: 20
subsystem: mutation ledger (CAP-03 and CAP-02 guards)
status: complete
tags: [cap-02, cap-03, mutation-ledger, success-criterion-7]
requires:
  - phase: 47-16
    provides: "the unsigned-node row in reach-fetch.node.test.ts (catches NR9)"
  - phase: 47-18
    provides: "protocol.ts as landed (NR3's find)"
  - phase: 47-19
    provides: "reach-grant.ts as landed (NR7, NR8 finds)"
  - phase: 47-25
    provides: "ordering only: the register audit was done before the first plant"
provides:
  - "ledger entries NR3-NR9, all project: 'node', each caught by npm run test:mutations"
  - "47-GAPS B17 (open): no case has an onward reach link narrow the hosts"
affects:
  - "whoever closes B17 (a capability.test.ts case plus one more ledger entry)"
actuals:
  size_chars_over_4: 2569  # measured: `git diff ce6923fc..7e16126e | wc -c` = 10277; key renamed because the vocabulary guard refuses the template's word
  tasks: 3
  commits: 5  # 1 ledger commit, 2 GAPS commits, 2 SUMMARY commits
plan_head_before: ce6923fc
plan_head_after: a290eefe
key-files:
  created: []
  modified:
    - packages/node/src/mutation-ledger.ts
    - packages/node/src/mutation-guard.node.test.ts   # outside files_modified: the unchecked-arm census names NR8, NR9
    - .planning/phases/47-who-may-grant-network-reach-its-scope-and-the-integrity-lane/47-GAPS.md
key-decisions:
  - "NR7 plants 'take the last link's hosts' (granted = link.hosts), not the plan's 'take link 0's hosts'. The plan's form survived; the widening form is the defect the [Pitfall 2] case names. The survivor is B17."
  - "NR8 plants `task.label !== 'public'` -> `task.label === 'sovereign'`. The tree's check is a refusal on not-public, so this is the plan's 'label !== sovereign grants an unlabelled task', in the tree's own form."
  - "NR8 and NR9 are `rendered-at-runtime`: each catching case is one row of a table whose title is a template literal. The literal tail would match every row. The census in mutation-guard.node.test.ts names them with a dated justification (M51 precedent)."
  - "NR9's find starts at `refuseDeclaredReach(inner, {`. The line above holds the literal the core vocabulary bans, and the ledger must not carry it."
requirements-completed: []  # CAP-02/CAP-03 success criterion 7 is met for these guards; completion is the orchestrator's call
coverage:
  - id: D1
    description: "NR3-NR9: each CAP-03/CAP-02 guard planted by the ledger script and caught with its recorded signature"
    requirement: CAP-03
    verification:
      - kind: automated
        ref: "npm run test:mutations -- --only=NR3,NR4,NR5,NR6,NR7,NR8,NR9"
        status: pass
    human_judgment: false
  - id: D2
    description: "The ledger still describes the source: every NR find occurs once, every caughtBy file exists, NR8/NR9 named in the unchecked-arm census"
    requirement: CAP-02
    verification:
      - kind: unit
        ref: "packages/node/src/mutation-guard.node.test.ts"
        status: pass
    human_judgment: false
---

# 47-20 SUMMARY: ledger NR3-NR9

## Duplicate check

Before any plant, the ledger was searched for each site's text: `wantedHosts`,
`delegation.hosts`, `intersectHostPatterns`, `label !== 'public'`, `refuseDeclaredReach`. No
match. No RA, RG, RQ, AS, SD, AR, AD, HC, FR, FS or NG entry plants any of the seven lines, so all
seven are new entries. (Nearest neighbours, different lines: NR1 is the `wantsNetworkReach`
spread in the same `protocol.ts` function; AS2 is the `wantsNetworkReach` check in
`reachSessionForRecord`; NG1 is the not-granted text in `network-reach-guard.ts`.)

## Plants

Each plant: a snapshot copy, one exact-once substitution, the named spec run by
`npx vitest run --project node`, EXIT read on the next line. Restore: the same substitution with
the arguments swapped, then `cmp` against the snapshot, then a green re-run. All on 2026-11-22.

| Id | File | Plant | Red run (EXIT=1) | Signature (source) | cmp | Green re-run |
|----|------|-------|------------------|--------------------|-----|--------------|
| NR3 | `net/src/protocol.ts` | `wantedHosts` spread `\|\| true` | `2 failed \| 39 passed (41)`; `expected undefined to deeply equal [ 'api.example.com' ]` | `carries a DECLARED HOST LIST across the wire ...` (title) | 0 | 41 passed |
| NR4 | `core/src/naming.ts` `encodeNameRecord` | `wantedHosts` spread `\|\| true` | `1 failed \| 47 passed (48)`; `expected undefined to deeply equal [ '*.cdn.example.com', …(1) ]` | `round-trips the list through the JSON line ...` (title) | 0 | 48 passed |
| NR5 | `core/src/naming.ts` payload | `wantedHosts` spread `\|\| true` | `2 failed \| 46 passed (48)`; `expected true to be false`, and A3's `expected 'bad-signature' to be 'ok'` | `refuses the signed set reordered ... as bad-signature` (title) | 0 | 48 passed |
| NR6 | `core/src/capability.ts` payload | `hosts` spread `\|\| true` | `2 failed \| 36 passed (38)`; `expected 'host altered: ok' to be 'host altered: bad-signature'` | `refuses a link whose hosts or subject were altered ...` (title) | 0 | 38 passed |
| NR7 | `core/src/executor/reach-grant.ts` | fold -> `granted = link.hosts` | `1 failed \| 53 passed (54)` over capability + network-reach-guard; only capability red; `expected [ 'a.example.com', 'b.example.com' ] to deeply equal [ 'a.example.com' ]` | `an onward link cannot widen ...` (title) | 0 | 54 passed |
| NR8 | `core/src/executor/reach-grant.ts` | `label !== 'public'` -> `label === 'sovereign'` | `1 failed \| 15 passed (16)`; only the unlabelled row; `expected 1 to be +0` | `refuses a declaring task labelled nothing as not-public, and inner never runs` (rendered) | 0 | 16 passed |
| NR9 | `node/src/fabric-node.ts` | `refuseDeclaredReach(inner, {` -> identity on `inner` | `1 failed \| 62 passed (63)`, real 27.08 s; `expected 'instantiation failed: WebAssembly.ins…' to be 'network reach refused on 12D3KooWNMUu…'` | `refuses a node that runs unsigned artifacts as reach-not-offered (unsigned-artifacts), by name` (rendered) | 0 | 63 passed |

**Surviving plant (not entered): NR7's planned form.** `granted = granted === null ? link.hosts :
granted` (keep link 0's hosts, ignore onward links) left `capability.test.ts` and
`network-reach-guard.test.ts` green, `54 passed (54)`, EXIT=0. Restored, `cmp` 0. No case has an
onward link narrow the hosts. Re-planted and read across the **whole node lane** at `c4618d82`:
EXIT=1, `Tests 2 failed | 4277 passed | 38 skipped (4317)`, both red cases in
`mutation-guard.node.test.ts` (NR7's `find` gone, expected); no behaviour spec went red.
Restored by inverse, `cmp` 0, tree clean. Agents, browser and e2e lanes not read under it. That
is **47-GAPS B17**, open: the fix is a case in `capability.test.ts`, outside this plan's files,
and no 47-21/22/23 PLAN lists that file, so it has no owner in this phase.

## Readings

- `npx vitest run --project node packages/node/src/mutation-guard.node.test.ts`: first EXIT=1,
  the unchecked-arm census `keeps the unchecked arm a minority, and names what is in it` named
  NR8 and NR9 as new. After the census edit: EXIT=0, 270 passed.
- `npm run typecheck`: EXIT=0 (after the ledger edit).
- Pre-commit hook on `7e16126e`: cheap guards passed, 511 tests.
- `npm run test:mutations -- --only=NR3,NR4,NR5,NR6,NR7,NR8,NR9` on a clean tree at `a290eefe`:
  **EXIT=0**, all seven `PASS caught ... exit 1 with the recorded signature` (NR3-NR8 1.4-1.8 s,
  NR9 28.2 s), real 38.59 s, `git status --porcelain is empty` afterwards.
- **Final node lane at `a290eefe`: EXIT=0**, 251 files passed, 4 skipped; 4279 tests passed,
  38 skipped. real 78.81 s, user 683.28, sys 174.46, (user+sys)/real 10.88.

## Deviations

1. **`mutation-guard.node.test.ts` edited, outside `files_modified`.** The plan's truth "the
   plan's commit touches only mutation-ledger.ts" does not hold: `7e16126e` also touches the
   census list and adds a dated paragraph there. The census exists so that an entry entering the
   unchecked arm is justified in that file. The alternative, a `test-title` signature on the
   template's literal tail, would match every row of each table and is the weaker key.
2. **NR7's plant differs from the plan** (see the key decisions). The plan's form survived.
3. **NR8's plant is in the tree's form**, `label !== 'public'` -> `label === 'sovereign'`.
4. Not run in its own worktree: the brief made this a sequential executor on the main tree.

## Not met

- **B17 is open.** An onward link that narrows hosts is not guarded by any case. The plant that
  would show it (keep link 0's hosts) has no entry.
- **Browser lane not read for any NR entry.** `naming.test.ts`, `capability.test.ts`,
  `protocol.test.ts` and `network-reach-guard.test.ts` may also run in the browser project; the
  plants were read in the node lane only, and each entry names `node` only, as its `caughtBy`
  reading was taken there.
- **Isolation:** every reading above was a single run on a quiet host (load/core 0.39-0.55 at
  commit). None was repeated, except that each was read twice (hand plant, then the script).

## Commits

- `7e16126e` test(47-20): ledger NR3-NR9, the CAP-03 and CAP-02 guards
- `a290eefe` docs(47-20): GAPS B17, an onward reach link narrowing hosts has no case
- `c4618d82` docs(47-20): SUMMARY
- the B17 lane reading and this SUMMARY update (the commit after `c4618d82`)
