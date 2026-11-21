# Phase 47 — gap register

Owner instruction, 2026-11-21: **"ensure all gaps are fixed."** Every item below was recorded by
a plan as not met, untested, silently passing or wrong. Each one is either closed with evidence,
or ruled out of scope by the owner with the reason written down. It is never descoped silently.

Work that a later plan in this phase is scheduled to do is **not** a gap. For example: CAP-02's
grant rules (47-13), the mutation-ledger plants (47-20..22), the Javy figure (47-15) and the
requirement completions. A gap whose closing plan is already named is listed under that plan,
and it is re-checked at 47-23.

Status: `open` · `closed <sha>` · `owner-ruled <date>`

## A. Closed by the gap-closure pass (after 47-10, before 47-11)

| # | From | Gap | Fix | Status |
|---|------|-----|-----|--------|
| A1 | 47-02 | `hostMatchesPattern` does not validate `host`, so `..example.com` matches `*.example.com`. It relies on every caller passing a canonical host. | Make the function refuse a host that `canonicalHostPatterns([host])` rejects, or that is a wildcard. Fail closed in the function itself, not in each caller. Add a case and a plant. | open |
| A2 | 47-02 | An A-label (`xn--…`) is accepted without punycode validation. | Validate A-labels: decode, re-encode and compare, using `node:url` `domainToUnicode`/`domainToASCII` or `URL`, and refuse an invalid one by name. Add a case and a plant. | open |
| A3 | 47-02 | `SignedNameResolver.accept` does not check canonical form. A reordered or duplicated in-memory list verifies because it names the same set. | `accept` refuses a non-canonical `wantedHosts`, and a host list without `wantsNetworkReach: true`, the same as the decoders. Add a case and a plant. | open |
| A4 | 47-03 / 47-08 | `BrowserNode.openAppEndpoint`: "same admission" and "same bounds" are tested only on `FabricNode`. | Browser-lane cases on all three engines: a refused peer and the shared size bound, against `BrowserNode`. | open |
| A5 | 47-03 | The per-peer byte bound on messages waiting for a verdict is not tested. | A node-lane case that fills the pending buffer past the bound and expects a refusal by name. Add a plant. | open |
| A6 | 47-03 | Demotion of a lapsed certificate at the inbound gate is not tested. | A node-lane case: a peer admitted, then its certificate lapses, and the next inbound app stream is refused. Add a plant. | open |
| A7 | 47-04 | The commit-reveal test does not isolate the new branch: placement asks for one node, below the ceremony's minimum. | Use a fixture with enough nodes that commit-reveal would run without the branch, so the test goes red when the branch is removed. Add a plant. | open |
| A8 | 47-06 | Silent passes in the StackBlitz guard: (a) a line starting with `*` is skipped, so `export\n* from '…'` escapes; (b) JSDoc `import('…')` types; (c) `.html` script tags under `packages/`; (d) nested manifests below `packages/<pkg>/`; (e) `overrides`; (f) the lockfile. | Close (a) to (f). Blank only true comment ranges, not lines that start with `*`. Scan `.html`, every tracked `package.json`, `overrides`/`resolutions`, and `package-lock.json` package names. Add a plant per form. A variable specifier stays undecidable: record that as a named limit. | open |
| A9 | 47-07 | `verifyChain` throws `TypeError` on a link whose `subject` is not an object (a chain cast from JSON) instead of refusing it. | `verifyChain` refuses a malformed `subject` or `hosts` with a named reason and never throws. Add a case and a plant. | open |
| A10 | 47-09 | `TabNameRecord` drops `wantsNetworkReach` and `wantedHosts`, so a tab cannot pass on a module's reach declaration. The fail-safe behaviour was read from the code but never run. | Carry both fields through `tab-api.ts`, signed and verified. Add a browser-lane case showing a declaring module is treated as declaring. | open |
| A11 | 47-09 | The `insufficient` case in `reduce-job` is a pin, not a proof: it passes with or without the branch. | Rewrite it so removing the branch turns it red, or delete it if it proves nothing. Add a plant. | open |
| A12 | 47-01 | `vitest.config.ts`'s `tests`/`unitTests` counts are stale: two behind before this phase, and further behind since. | Re-measure at phase end and update them with the reading. Done by 47-23, the phase gate; listed here so it is not lost. | open → 47-23 |
| A13 | 47-01 / 47-08 | Mutation readings that were not isolated (47-01 lookup, redirect and abort; 47-08 P2b; 47-05 P3–P6 were re-run isolated). | Re-run each one isolated: one plant at a time, `cmp` before and after, and record the observed text. | open |
| A14 | lane | Load-sensitive reds that pass alone: `fs-blockstore` (5 s timeout, 4 times), `sovereign-at-rest` (ENOTEMPTY teardown race), `enrollment-cost`, `speculation-agents`, `closed-fabric-agents`, `quorum-agents` (muxer closed during enrollment). | Debug each to its cause. Fix the teardown race and any timeout that does not depend on load. Never just raise a timeout without a measured reason (CLAUDE.md "Measurement"). | open |
| A15 | #63 | The enterprise egress lane checks names, not resolved addresses. | Folded into 47-12: connect-time pinning to operator-configured addresses. | open → 47-12 |
| A17 | 47-10 | No spec runs a real `node:worker_threads` thread with a fetch session. The Node side rests on an in-process stand-in, and only the browser lane runs a real Worker. | A node-lane case that drives a real `worker_threads` Worker through `needs-fetch` → answer → re-post. Add a plant. | open |
| A18 | 47-10 | Each re-post sends the whole module bytes again to a thread that already holds the compiled Module. This is not measured, and it matters for 47-15's 1.43 MB Javy guests. | Send the bytes once per task and refer to the cached module on re-posts, or measure the cost and record it. Prefer the fix. | open |
| A16 | #65 | The pre-commit hook passes silently when `node_modules` is absent. | Refuse, and name the fix. Assert this in `git-flow-rules.node.test.ts`. | open |

## B. Needs an owner ruling (not fixable by an agent alone)

| # | Gap | Why a ruling is needed |
|---|-----|------------------------|
| B1 | #64: GHSA-rvfr-cqwq-rc4j in `@libp2p/crypto` | The fix is a libp2p family bump, which a measured truncation regression has blocked since 2026-08-31. Recommended: a separate branch that re-runs the NET-08 truncation protocol. |
| B2 | 47-02: no public-suffix list, so `*.co.uk` is accepted | Under the virtual-host model (#62) and operator-configured egress (#63), the grant names the hosts, so a PSL may be unnecessary. This needs the owner's confirmation. |
