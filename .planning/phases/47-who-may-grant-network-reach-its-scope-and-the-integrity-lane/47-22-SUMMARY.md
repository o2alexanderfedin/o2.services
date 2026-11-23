---
phase: 47-who-may-grant-network-reach-its-scope-and-the-integrity-lane
plan: 22
subsystem: mutation ledger (APP-01 and APP-02 guards), plus 47-GAPS B9(b) and B14
status: complete
tags: [app-01, app-02, mutation-ledger, success-criterion-6, success-criterion-7, b9b, b14]
requires:
  - phase: 47-21
    provides: "ordering only (plants never run in parallel on shared source)"
provides:
  - "ledger AE1 (e2e), AE2-AE5 (node), AE3b, AE4b (browser), AE5b (e2e), HR1, STB1 (node)"
  - "ledger R1 reliably caught: a deterministic rpc.test.ts case, and late-combine MR-04 reading rejections before its timing skips"
  - "ledger RQ4e (e2e) and the 47-GAPS B14 case in demo-byo.e2e.test.ts"
  - "47-GAPS B9(b) and B14 closed"
affects:
  - "nobody: no production code changed"
actuals:
  size_chars_over_4: 17399  # measured: `git diff 6c79e9d1..d3acd735 | wc -c` = 69595; key renamed because the vocabulary guard refuses the template's word
  tasks: 3
  commits: 5  # 3 test commits, 1 GAPS commit, this SUMMARY
plan_head_before: 6c79e9d1
plan_head_after: d3acd735
key-files:
  created: []
  modified:
    - packages/node/src/mutation-ledger.ts
    - packages/node/src/mutation-guard.node.test.ts   # outside files_modified: the unchecked-arm census names AE1, AE5b
    - packages/node/src/late-combine.node.test.ts     # orchestrator-assigned B9(b)
    - packages/net/src/rpc.test.ts                    # orchestrator-assigned B9(b)
    - packages/node/src/demo-byo.e2e.test.ts          # orchestrator-assigned B14
    - .planning/phases/47-who-may-grant-network-reach-its-scope-and-the-integrity-lane/47-GAPS.md
key-decisions:
  - "No duplicates. No existing entry plants openAppEndpoint's rpc construction, the /o2/ refusal, the admission callback, the egress tap, the host-runtime version check or a StackBlitz-family import (searched the ledger for each; AR*, SD*, HC1 plant release, stop and close of the same feature)."
  - "AE2/AE5 share a find in fabric-node.ts, and AE1/AE5b share one in browser-node.ts (NR7/NR10 precedent)."
  - "Browser twins added where a browser-lane spec catches them (AE3b, AE4b). AE5b survived the browser lane (45 of 45 green) and is caught in e2e by app-endpoint-webrtc's manifest reading, so it is project e2e."
  - "AE1 and AE5b key on rendered text (one `it` in that e2e file, so a title accepts any red); both named in the census with a dated note."
  - "STB1's planted specifier is assembled from parts in the ledger, so the purity guard stays green over mutation-ledger.ts (read: purity 56/56 with the entry in place)."
  - "R1: the survivor was a skip, not a timing miss (old log: `2 skipped`, exit 0, MR-04 printed `late replies 1` before its starved-host skip). Fixed by reading rejections before the skips and by a deterministic rpc.test.ts case; R1's project is now node + agents."
  - "B14 needs an enrolled submitter and one shared issuer, so the case opens its own tab E rather than re-starting tab D (the B7/A21 cases need D unenrolled)."
requirements-completed: []  # APP-01/APP-02 success criteria 6 and 7 are met for these guards; completion is the orchestrator's call
coverage:
  - id: D1
    description: "AE1-AE5, AE3b-AE5b, HR1, STB1 planted by the ledger script and caught with the recorded signature"
    requirement: APP-01
    verification:
      - kind: automated
        ref: "npm run test:mutations -- --only=AE1,AE2,AE3,AE4,AE5,AE3b,AE4b,AE5b,HR1,STB1"
        status: pass
    human_judgment: false
  - id: D2
    description: "#61's named plant (bypass the tap) reddens the runtime-frame-in-the-manifest case"
    requirement: APP-02
    verification:
      - kind: automated
        ref: "npm run test:mutations -- --only=AE5"
        status: pass
    human_judgment: false
  - id: D3
    description: "R1 caught on every run, quiet and loaded (MR-04/MR-07, 47-GAPS B9(b))"
    requirement: MR-04
    verification:
      - kind: automated
        ref: "npm run test:mutations -- --only=R1 (x5 at load ~20, x2 at load 26-41)"
        status: pass
    human_judgment: false
  - id: D4
    description: "B14: a declaring record drops a tab without network-reach from the demo's discovered pool"
    requirement: CAP-04
    verification:
      - kind: e2e
        ref: "packages/node/src/demo-byo.e2e.test.ts ([47-GAPS B14]); npm run test:mutations -- --only=RQ4e"
        status: pass
    human_judgment: false
---

# 47-22 SUMMARY: ledger AE1-AE5, HR1, STB1; R1 made reliable (B9(b)); B14 closed

## Duplicate check

The ledger was searched for `openAppEndpoint`, `AppProtocolRefusedError`, `admitsInbound`,
`egress.tap`, `'/o2/'`, `HOST_RUNTIME_PROTOCOL_VERSION`, `stackblitz` and `webcontainer`: no
match. AR1-AR5(b), SD1-SD4 and HC1 plant the release, stop and close paths of the same feature,
AS* the reach session; none plants these lines. So every entry below is new. Ids AE, HR, STB
and RQ4e were free (NF1-NF19 untouched).

## Plants

Each by hand first, 2026-11-22: snapshot copy, one exact-once substitution, the named spec, EXIT
read on the next line, then the substitution swapped back and `cmp` against the snapshot.

| Id | File | Plant | Red run (EXIT=1) | Signature | cmp |
|----|------|-------|------------------|-----------|-----|
| AE1 | browser-node.ts | app `rpc` = `this.rpc` | e2e `1 failed (1)`; soft `expected true to be false`, then `expected { kind: null, ok: false, …(1) } to deeply equal ...` (B's exec answered by the app's echo) | `expected { kind: null, ok: false` (rendered) | 0 |
| AE2 | fabric-node.ts | same | `8 failed \| 7 passed (15)`; `expected RpcEndpoint{} not to be RpcEndpoint{}` | fabric-exec case title | 0 |
| AE3 | fabric-node.ts | `false as boolean && protocol.startsWith('/o2/')` | case alone (`-t`): `expected DuplicateProtocolHandlerError ... to be an instance of AppProtocolRefusedError` | `/o2/` case title | 0 |
| AE4 | fabric-node.ts | admission -> `Promise.resolve(true)` | `3 failed \| 12 passed (15)`: refused-peer case, A5, A6 | refused-peer case title | 0 |
| AE5 | fabric-node.ts | `new RpcEndpoint(admitted, options)` | `3 failed \| 19 passed (22)` over app-endpoint + host-runtime; #61 case `expected [] to deep equally contain { …(2) }` | #61 runtime-frame case title | 0 |
| AE3b | browser-node.ts | as AE3 | browser `3 failed \| 42 passed (45)`, one per engine | browser `/o2/` case title | 0 |
| AE4b | browser-node.ts | as AE4 | browser `3 failed \| 42 passed (45)`; `expected { Object (answered, reply) } to deeply equal { answered: false, kind: 'timeout' }` | A4 case title | 0 |
| AE5b | browser-node.ts | as AE5 | browser lane **green, 45 of 45** (no browser spec reads app frames in the manifest); e2e `1 failed (1)`, `expected 7 to be greater than 7` | `expected 7 to be greater than 7` (rendered) | 0 / 0 |
| HR1 | host-runtime-protocol.ts | `false as boolean && v !== ...` | `2 failed \| 22 passed (24)`; `expected 'accepted' to be 'unsupported-version'` | v-exactly-1 case title | 0 |
| STB1 | net/src/host-runtime.ts | one family import after `import type { RpcEndpoint }` | `1 failed \| 55 passed (56)`, naming `packages/net/src/host-runtime.ts:28` | tree-scan case title | 0 |
| R1 (new catcher) | net/src/rpc.ts | `return` -> `throw new Error('late reply')` | rpc.test node `1 failed \| 9 passed (10)`; browser `3 failed \| 27 passed (30)`; both `expected [ 'Error: late reply' ] to deeply equal []` | unchanged prefix | 0 |
| RQ4e | demo/main.ts | RQ4's plant | e2e `-t B14`: `1 failed \| 21 skipped (22)`, both tabs qualified, `excluded: []` | B14 case title | 0 |

`git status --porcelain packages/` was empty after every restore.

## B9(b): R1

Cause, read off the old `R1.log`s: the survivor was `Tests  2 skipped`, exit 0. MR-04 had already
printed `late replies 1` and then skipped (`[MR-04 / starved host]`), because its
no-unhandled-rejection assertion was the case's last line; MR-07 skipped on a contaminated control
before its pause. MR-04 skipped on all four logged runs, so R1 rested on MR-07 alone.

What changed, exactly:
1. `late-combine.node.test.ts` MR-04: `rejections.stop()` and
   `expect(rejections.seen.map(String)).toEqual([])` moved from the end of the case to right after
   step (iv), before the budget and map-budget skips. Same assertion, now evaluated on every run
   that reaches the pause. Dated comment in place.
2. `rpc.test.ts`: new case `drops a reply that arrives after its request timed out, and raises
   nothing` (request times out at 25 ms, then its genuine reply is delivered; listener is
   `process` in Node, `unhandledrejection` in a browser engine; then a further round trip still
   correlates).
3. R1's `caughtBy` = late-combine + rpc.test, `project: ['node', 'agents']`.

Readings (`npm run test:mutations -- --only=R1`, clean tree, 32 cores):

| When | Load (1-min) | Result | late-combine |
|------|--------------|--------|--------------|
| before the change | 20.6-22.2 | caught | `1 failed \| 1 skipped`, MR-04 skipped (starved host) |
| after, run 1-5 | 19.7-21.2 | 5 of 5 caught | runs 1, 2, 4: both cases red; runs 3, 5: MR-04 skipped (`no baseline`), MR-07 red; the rpc case red in all 5 |
| after, 28 `yes` burners, run 1-2 | 25.9-41.5 | 2 of 2 caught | run 1: MR-07 skipped (contaminated control, the old survivor's shape), MR-04 red; run 2: both red |
| unplanted late-combine under the burners | 41.5 | EXIT=0 | both skipped: the moved assertion adds no false red |

Residue, stated in 47-GAPS: late-combine alone can still skip both cases before any pause (MR-04
`no baseline`, MR-07 contaminated control). The rpc case carries R1 on every run.

## B14

`demo-byo.e2e.test.ts` `[47-GAPS B14] drops a tab that does not advertise network reach from the
discovered pool, and keeps a granting one`. Tab E (demo page) enrols at a shared provider; a
granting harness tab and a plain harness tab enrol at the same provider, both `putBytes` the
kernel and dial E; E enters the declaring kernel record through the form and dispatches. Reading:
`asked: true`, `declined: null`, `providers: 2`, `qualified` = granting tab only, `excluded` =
`<plain nodeKey> lacks required engine features: network-reach`. The harness helpers
(`openGrantingTab`, `enterDeclaringRecord`) gained an optional shared provider and page; the
other 21 cases are unchanged and stayed green.

## Readings

- `npx vitest run --project node packages/node/src/mutation-guard.node.test.ts purity vocabulary`
  after the first ledger edit: EXIT=0, 368 passed. mutation-guard alone after the R1 and RQ4e
  edits: EXIT=0, 285 and 286 passed.
- `npm run typecheck`: EXIT=0 before each of the three code commits.
- Pre-commit hook: cheap guards passed on all four commits (526, 526, 527, and the GAPS commit).
- `npm run test:mutations -- --only=AE1,AE2,AE3,AE4,AE5,AE3b,AE4b,AE5b,HR1,STB1` at `be82f9c8`:
  **EXIT=0** (echoed on the line after the script, read from the background task's output),
  all ten `PASS caught ... with the recorded signature`, tree clean after.
- `npm run test:mutations -- --only=AE5b` three more times at `4e78e15b`: EXIT=0 each, caught with
  `expected 7 to be greater than 7` each (6.6-6.9 s). So the count held on five readings.
- `npm run test:mutations -- --only=RQ4e,RQ4,R1` at `d83c7dc9`: **EXIT=0**, all three caught
  (R1 20.1 s, RQ4 1.2 s, RQ4e 43.4 s), tree clean after.
- `demo-byo.e2e.test.ts` whole file before the commit: EXIT=0, 22 passed, real 58.37 s.
- **Final node lane at `d3acd735`: EXIT=0**, 251 files passed, 4 skipped; 4297 tests passed,
  38 skipped. real 69.56, user 708.16, sys 173.64, (user+sys)/real 12.68; load 16.9 before,
  43.1 after.
- **e2e** (`demo-byo` + `app-endpoint-webrtc`) at `d3acd735`: EXIT=0, 23 passed, real 60.13 s.
- **browser** (`rpc.test.ts` + `app-endpoint.browser.test.ts`) at `d3acd735`: EXIT=0, 57 passed
  (3 engines), real 26.32 s.
- **agents**: late-combine unplanted, EXIT=0 twice (load ~20 and ~41), each `Tests  2 skipped (2)`.

## Barrel exports

None. No production module changed.

## Deviations

1. **Files outside `files_modified`:** `mutation-guard.node.test.ts` (census), and the
   orchestrator-assigned `late-combine.node.test.ts`, `rpc.test.ts`, `demo-byo.e2e.test.ts`,
   `47-GAPS.md`. The plan's truth "the commit touches only mutation-ledger.ts" does not hold.
2. **Extra entries** beyond the plan's seven: AE3b, AE4b, AE5b (browser twins), RQ4e (B14).
3. **AE3's hand reading was the one case (`-t`)**; the whole file was read through the script.
4. Not run in its own worktree: sequential executor on the main tree, per the brief.

## Not met

- **AE5b's signature is a count** (`expected 7 to be greater than 7`): 7 is the number of frames
  tab A sent before the app exchange. It held on five runs (hand, then four through the script); a
  change in what A sends first will move it and the entry will read `wrong-signature`, not survive.
- **AE2 does not read the exec half on the Node tier.** Its red is the case's hard identity
  assertion (`expected RpcEndpoint{} not to be RpcEndpoint{}`), so the fabric-exec assertion after
  it is never reached under the plant. The exec half of #60's plant is read only in e2e (AE1, whose
  identity check is soft).
- **late-combine has not been seen passing since the MR-04 edit.** Both unplanted runs read
  `Tests  2 skipped (2)` (load ~20: MR-04 `no baseline`, MR-07 contaminated control; load ~41:
  MR-04 `starved host` after its late reply, so the moved assertion ran and held, then MR-07
  contaminated control). The moved assertion is read green once, in that loaded run; neither
  case has run to its end unplanted on this host since the edit.
- **AE1, AE5b and RQ4e are read on chromium only** (the e2e rig launches chromium).
- **B14 is held through the BYO surface only.** `runPi`, primes and colouring reach the same
  `discoveredPool` call, which RQ4/RQ4e plant, but no e2e case dispatches a declaring record
  through them (their records do not declare reach).
- **late-combine can still skip both cases before any pause** on a loaded host; R1's reliable
  catcher is the rpc case. Stated in the B9(b) row.
- **Isolation:** each AE/HR/STB plant read twice (hand, script), single runs each.

## Commits

- `be82f9c8` test(47-22): ledger AE1-AE5, AE3b-AE5b, HR1, STB1: the APP-01 and APP-02 guards
- `48b15bdd` test(47-22): make ledger R1 reliably caught (47-GAPS B9(b))
- `d83c7dc9` test(47-22): demo discovery drops a tab without network-reach (47-GAPS B14); ledger RQ4e
- `d3acd735` docs(47-22): GAPS B9(b) and B14 closed
- this SUMMARY (the commit after `d3acd735`)
