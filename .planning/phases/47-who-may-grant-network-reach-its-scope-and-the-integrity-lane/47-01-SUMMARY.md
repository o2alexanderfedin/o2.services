---
phase: 47-who-may-grant-network-reach-its-scope-and-the-integrity-lane
plan: 01
subsystem: test-harness
status: complete
tags: [cap-04, https, tls, hermetic, wave-0, vitest-counts]
requires: []
provides:
  - "packages/node/src/reach-fetch.node.test.ts: in-process CA + leaf, loopback node:https server, R3 fetch-shaped port, R2 child-fetch case"
  - "an installed tree (node_modules, three Playwright engines) for the main checkout"
affects:
  - "every later Phase 47 real-node plan (appends describe blocks to reach-fetch.node.test.ts)"
  - "vitest.config.ts NODE_MEASUREMENT files/unitFiles"
tech-stack:
  added: []
  patterns:
    - "fetch-shaped port over node:https.request with servername + name-to-loopback lookup + ca"
    - "child node with NODE_EXTRA_CA_CERTS + NODE_USE_ENV_PROXY=1 + HTTPS_PROXY to a local CONNECT proxy"
key-files:
  created:
    - packages/node/src/reach-fetch.node.test.ts
  modified:
    - vitest.config.ts
decisions:
  - "Harness: R3 built; R2 LANDED as an extra case (child's global fetch completed a verified handshake)"
  - "Isolation: worktree base mismatch, so ISOLATION=none - Phase 47 runs one plan at a time on the main tree"
  - "workflow.test_command is the plain node lane: the node project's own exclude replaces a CLI --exclude"
  - "Keys are ECDSA P-256, generated in-process per run; nothing is written to the repository"
  - "tests/unitTests left at 4055/3280: both were already two behind on the untouched tree"
metrics:
  duration: "84 min wall clock, including the checkpoint wait (17:39 to 19:03 local, 2026-11-20)"
  completed: 2026-11-20
actuals:
  size_chars_over_4: 6393  # 25572 chars of the 8142c6c6 diff / 4; the GSD template's size key is renamed: the vocabulary guard refuses that word
  tasks: 2
  commits: 3
plan_head_before: d9a3ae9e36b3b35efcbe1c290191a546ee6340c7
plan_head_after: 8142c6c653f26584c39429a1a338e8353330bf5e
---

# Phase 47 Plan 01: Install, and the hermetic HTTPS harness for CAP-04 Summary

An installed tree, plus a hermetic HTTPS harness. The harness uses an in-process ECDSA CA, a
loopback `node:https` server for `reach.o2.test` and `*.wild.o2.test`, and two routes. R3 is a
fetch-shaped port over `node:https`. R2 is a child process whose global `fetch` goes through a
CONNECT proxy. Each negative case was seen to fail under a planted mutation.

**Commit count.** `commits: 3` is measured as `git rev-list --count d9a3ae9e..HEAD`. Only one
of those commits belongs to this plan (`8142c6c6`). The other two (`2b6f44cb`, `0e69dbf2`) are
the upstream fixes made during the checkpoint. They are in the range because the ledger was
written before the checkpoint.

## Task 1: Install, and run every lane (no commit)

| Reading | Result |
|---------|--------|
| `npm ci` | `added 377 packages, and audited 387 packages in 16s`; `real 16.06`, `user 14.88`, `sys 6.83`; `(user+sys)/real` **1.35** |
| Playwright | Chrome for Testing **151.0.7922.34** (chromium v1234) and Chrome Headless Shell 151.0.7922.34; Firefox **153.0** (firefox v1538); WebKit **26.5** (webkit v2336); FFmpeg v1011 |
| `npx tsc --noEmit -p .` | EXIT 0, `real 2.42`, `user 7.36`, `sys 1.39`. Re-read after the Task 2 commit: EXIT 0, no output |
| `npx vitest run --project node packages/core/src/naming.test.ts` | EXIT 0, 33/33, 495 ms, host quiet (load/core 0.21) |
| `npx vitest run --project browser packages/browser/src/network-reach-composition.browser.test.ts` | EXIT 0, 9/9 over **chromium, firefox, webkit** (3 each), 18.56 s, host quiet |
| `git status --porcelain package-lock.json` | empty after `npm ci` |

**The full node lane, untouched tree:** `Test Files 5 failed | 267 passed | 5 skipped (277)`,
`Tests 5 failed | 4007 passed | 45 skipped (4057)`, `EXIT=1`, `real 108.07`. The five failures
were dated ledger guards: `acceptance-traceability`, `audit-gate` (`today is 2026-11-21`),
`readme-status`, `requirements-ledger` and `state-frontmatter`. None of them reads a file in
this plan. These failures caused the checkpoint.

**The full node lane, after the upstream fixes (`2b6f44cb`, `0e69dbf2`):** `Test Files 273
passed | 5 skipped (278)`, `Tests 4019 passed | 45 skipped (4064)`, `EXIT=0`, `real 112.38`,
host quiet (load/core 0.21 before, 1.71 after). The 9 cheap guards in the hook pass.

`0e69dbf2` changed `package-lock.json` after the `npm ci` above. The install cost recorded here
is for the lockfile at `d9a3ae9e`.

## Task 2: The harness (commit `8142c6c6`)

### The route decision, by the plan's rule

- **R3, always built.** It is a `(url, init) => Promise<Response>` port over
  `node:https.request`. It sets `servername` to the URL host. Its `lookup` maps the test names
  to 127.0.0.1 and refuses all other names. It trusts only the in-process CA. It returns a
  global `Response`, rejects on any 3xx, and honours `init.signal`.
- **R2, LANDED.** A child `node` gets `NODE_EXTRA_CA_CERTS` (a PEM in a fresh OS temp
  directory, removed after the case), `NODE_USE_ENV_PROXY=1`, and `HTTPS_PROXY` pointing to a
  local `node:http` CONNECT proxy. The child's global `fetch` completed a verified handshake.
  The scratch probe printed `STATUS 200 hello-from-loopback` and the proxy saw
  `CONNECT reach.o2.test:443`. When the probe trusted an unrelated CA, it failed with
  `UNABLE_TO_VERIFY_LEAF_SIGNATURE`. The R2 case does both checks in the same child. Probe
  environment: Node 24.22.0, undici 7.29.1.
- **A scratch failure, recorded so nobody repeats it.** Certificates made with the macOS
  `openssl` CLI were refused by Node. The first error was `CA signature digest algorithm too
  weak` (there was no `-sha256` on `x509 -req`). With EC keys, the error was `Certificate
  public key has explicit ECC parameters`. `@peculiar/x509` has neither problem.

### What each tier's control proves, and what it does not (also in the spec docblock)

- **Node tier.** The success-criterion-1 control uses a real TLS socket and a real HTTP server,
  through the node's fetch-service policy path, over R3. R3 is not undici, so it proves nothing
  about how undici handles redirects, headers or bodies. The R2 case is the only place where
  undici runs. R2 runs in a child process, so it does not run the fabric's policy path. In R2
  the CONNECT proxy resolves the name, so R2 proves nothing about the child's DNS.
- **Browser tier (chromium, firefox, webkit).** The CAP-02/CAP-04 controls use an injected
  recording port. This proves the grant path, the policy path and the egress record. It does
  not prove a handshake, and it proves nothing about CORS.

### The spec: 7 cases under `CAP-04 Wave 0 - the hermetic HTTPS harness`

The verified handshake to a non-loopback name, with the request recorded by the server; the
body carried byte for byte, plus a wildcard name; refusal at the handshake when the port trusts
an unrelated CA; refusal of a name outside the test names without opening a socket; rejection
of a 302 without following it; rejection when the `AbortSignal` fires first; R2.

### Mutations watched red

The pre-plant copy was snapshotted. After the plants, the file was confirmed byte-identical to
that snapshot with `cmp`, and it is byte-identical to what was committed.

| Plant (by its effect; the plant diffs were not kept) | Case that went red | Observed text |
|-------|--------------------|---------------|
| the "untrusted" port made to accept the server | untrusted CA | `Error: expected the request to be refused, and it was answered` (only this case red, `1 failed \| 6 passed`) |
| lookup widened past the test names | outside-name refusal | `expected 'ERR_TLS_CERT_ALTNAME_INVALID' to be 'ENOTFOUND'` |
| 3xx rejection removed | 302 | `promise resolved "Response { status: 302, ...` |
| abort handling removed | AbortSignal | `Test timed out in 5000ms.` |
| R2 child trusts the wrong CA (second attempt) | R2 | received the order `UNABLE_TO_VERIFY_LEAF_SIGNATURE` then `reached /r2`, against the expected order |

**A limit on these observations.** In the lookup, redirect, abort and first R2 runs, the
untrusted-CA case was also red, in addition to the case under test. The logs do not show why.
The likely cause is that the untrusted-CA plant was still in place: those four runs started at
17:50:51 to 17:50:55, directly after the untrusted-CA run at 17:50:49. The second R2 run at
17:51:33 had the untrusted-CA case green. In each run the expected case went red, but only the
untrusted-CA and second R2 readings are known to be isolated. The first R2 plant (a CA path that does not exist) went red for the
wrong reason: `Warning: Ignoring extra certs from /nonexistent-ca.pem` on stderr. That reading
does not count. The second R2 plant was run alone, and that is the reading in the table.

### Counts in `vitest.config.ts`

- `files` 277 -> 278. Two independent routes give the same result. `npx vitest list --project
  node --filesOnly` went 277 -> 278, and the sorted diff is exactly this one path. `git
  ls-files` over spec files, minus the excluded suffixes, also gives 278.
- `unitFiles` 194 -> 195, from `O2_UNIT_ONLY=1 npx vitest list --project node --filesOnly`.
  The identity also holds: `278 - 83 = 195`. The spec is below the 1000 ms cut: solo `Duration`
  531, 535 and 528 ms; `real` 1.33, 1.36 and 1.35 s, against a boot floor of 1.29 s.
- `tests`/`unitTests` were left at 4055/3280. On the untouched tree, both were already two
  behind the collected figures (4057 and `3289 - 7 = 3282`). The after-fix lane collects 4064,
  which is `4057 + 7`.

### Verify, re-run before the commit

`npx vitest run --project node packages/node/src/reach-fetch.node.test.ts
packages/node/src/slow-specs.node.test.ts packages/node/src/reachability-guard.node.test.ts`:
`Test Files 3 passed (3)`, `Tests 57 passed (57)`, `EXIT=0` read on the next line, `real 3.08`,
host quiet. The describe title was confirmed by a `--reporter=verbose` run (EXIT 0, 7/7). The
default reporter does not print describe titles. The commit passed the hook (`cheap guards
passed`). `git show --stat` lists only the two files: 528 insertions, 2 deletions.

## Must-haves

| # | Truth | Status |
|---|-------|--------|
| 1 | Installed, and node lane, browser lane and typecheck green on an untouched tree | **NOT met on the untouched tree.** The node lane had 5 red ledger guards (`EXIT=1`). **Met now**, after the upstream fixes `2b6f44cb` and `0e69dbf2`, at the readings above (EXIT 0, 273 passed and 5 skipped of 278 files). The browser lane and typecheck were green on the untouched tree. |
| 2 | Every later plan runs in its own worktree with its own `npm ci` | **Not adopted.** The worktree base did not match, so ISOLATION=none. Phase 47 uses the plan's own fallback: one plan at a time on the main tree, as Phase 46 did. No real-node plan may read a sibling's mid-edit file. |
| 3 | Hermetic verified TLS handshake to a non-loopback name | Met (R3, and R2 through the global `fetch`) |
| 4 | The harness can fail | Met. The untrusted-CA case went red alone under its plant. |
| 5 | The decision states each tier's path and what it does not prove | Met (above, and in the spec docblock) |

## Deviations from Plan

**1. [Rule 4 - checkpoint] Untouched-tree node lane was red.** Found during Task 1. Five dated
ledger guards failed. The fix was outside this plan's files and was made upstream in `2b6f44cb`
(the 8 stale ledger promises were re-read, `Pending` became `Not started`, STATE
`total_phases` became 2, and README's open count became 19). In `0e69dbf2`, node-forge,
follow-redirects and undici were updated within range, and the dead GHSA-86w9 exemption was
retired. This plan did not edit any of those files.

**2. [Measured] `--exclude` does not work with the node project.** `d9a3ae9e` made the wave-end
gate run `npx vitest run --project node --exclude '**/reachability-guard.node.test.ts'`.
Measured by collection: `npx vitest list --project node --filesOnly` gave 277 files without the
flag and 277 files with it, and `reachability-guard.node.test.ts` is in both lists. The node
project's own `exclude` replaces the CLI flag, so the flag had no effect.
`workflow.test_command` is now the plain node lane: `npx vitest run --project node`.

**3. [Decision] ISOLATION=none instead of worktree-per-plan** (must-have 2, above).

**4. Keys are ECDSA P-256, not the RSA-2048 that `local-acme.ts` uses.** Key generation is the
main cost of the file. The import order for `reflect-metadata` is copied from `local-acme.ts`.

## Not met here

- **CAP-04 is not completed by this plan.** This plan is the Wave 0 harness for CAP-04's
  positive control. The requirement is satisfied by later Phase 47 plans and must not be marked
  complete from this SUMMARY.

## Threat model

- T-47-01: no key or certificate was committed. R2's PEM is in a fresh OS temp directory and is
  removed after the case.
- T-47-02: the port trusts only the in-process CA. The untrusted-CA case went red under its
  plant.
- T-47-SC: no package was added, and `npm ci` left `package-lock.json` unchanged.

## Self-Check: PASSED

- FOUND: packages/node/src/reach-fetch.node.test.ts (482 lines)
- FOUND: vitest.config.ts (`files: 278`, `unitFiles: 195`)
- FOUND: commit 8142c6c6 is an ancestor of HEAD
