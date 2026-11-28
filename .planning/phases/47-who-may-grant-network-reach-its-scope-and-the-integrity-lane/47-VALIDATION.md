---
phase: "47"
slug: "who-may-grant-network-reach-its-scope-and-the-integrity-lane"
# status lifecycle: draft (seeded by plan-phase) → validated (set by validate-phase §6)
status: validated  # 2026-11-23, by the closure pass: every row green, evidence named per row
nyquist_compliant: true
wave_0_complete: true
created: "2026-11-20"
---

# Phase 47 — Validation Strategy

> Per-phase validation contract for feedback sampling during execution. The requirement → test map
> is `47-RESEARCH.md` § "Validation Architecture"; this file is its contract form.

---

## Test Infrastructure

| Property | Value |
|----------|-------|
| **Framework** | vitest 4.1.x, projects `node`, `aot`, `browser` (chromium/firefox/webkit), `e2e`, `perf` |
| **Config file** | `vitest.config.ts` |
| **Quick run command** | `npx vitest run --project node <touched spec>` (or `--project browser`) |
| **Full suite command** | `npx vitest run --project node`, then separately `npx vitest run --project browser`, then `npx vitest run --project e2e` — never `node` and `aot` together |
| **Estimated runtime** | node lane ~170 s; browser and e2e lanes measured at Wave 0 |

**Exit codes** are read with `EXIT=$?` on the line immediately after the command, never through a pipe.

---

## Sampling Rate

- **After every task commit:** the touched spec(s) in their project
- **After every plan wave:** the full node lane, then the browser lane, as separate runs
- **Before `/gsd-verify-work`:** node, browser and e2e green, run separately; `mutation-guard`, `vocabulary` and `purity` green
- **Max feedback latency:** 180 s for the per-wave node lane

---

## Per-Task Verification Map

Task IDs are filled in by the planner. The rows below are the requirement-level contract that every task must map onto.

| Requirement | Secure behavior | Test type | Automated command | File exists | Status |
|-------------|-----------------|-----------|-------------------|-------------|--------|
| CAP-03 | Host list (incl. wildcard canonical form) inside the signature. Altering or stripping it gives `bad-signature`. The `707ec0e` literal stays green, plus a new HEAD-`120550c1` literal. Malformed refuses the whole record | unit | `npx vitest run --project node packages/core/src/naming.test.ts packages/net/src/protocol.test.ts` | ✅ extend | ✅ green 2026-11-23: `naming.test.ts`, `protocol.test.ts` (node lane EXIT=0 at e19e9f77) |
| CAP-02 | Reach chain: valid; expired, wrong audience, missing ability and subject mismatch refused; an onward link cannot widen; a pre-change delegation literal still verifies; wire round trip re-verifies | unit | `npx vitest run --project node packages/core/src/capability.test.ts` plus the new grant spec | ✅ (created) | ✅ green 2026-11-23: `capability.test.ts` (NR6, NR7, NR10 caught), `naming.test.ts` (NR4, NR5), `network-reach-guard.test.ts` (NR8), `protocol.test.ts` (NR3) |
| CAP-02 | Both tiers: public + declared + granted runs (positive control). No delegation, expired, no label, sovereign, unsigned node and unenrolled node are each refused. The requestor's text lacks the policy, and the operator log has it | integration | `npx vitest run --project node packages/node/src/fabric-node.node.test.ts`; `npx vitest run --project browser <composition spec>` | ✅ extend | ✅ green 2026-11-23: `reach-fetch.node.test.ts` (SC2 matrix), `fabric-node.node.test.ts`, `network-reach-composition.browser.test.ts` (browser lane EXIT=0, three engines) |
| CAP-04 | Fetch service: HTTPS only; a host outside the effective set refused; redirect refused; caps; egress entry recorded; sovereign bytes in the body refused; one service serves the guest import and the APP-02 message | unit + integration | `npx vitest run --project node <fetch-service spec> packages/core/src/executor/wasm.test.ts packages/core/src/executor/worker-executor.test.ts` | ✅ (created) | ✅ green 2026-11-23: `fetch-service.test.ts`, `reach-fetch.node.test.ts` ("one FetchService" case), `wasm.test.ts`, `worker-executor.test.ts` |
| CAP-04 | Trap-and-replay: a run with a pending fetch is discarded even when the guest catches the sentinel; a divergent replay request is refused; native and WASI guests on one namespace; replay cost measured and recorded | unit | `npx vitest run --project node packages/core/src/executor/wasm.test.ts` plus the WASI executor spec | ✅ extend | ✅ green 2026-11-23: `wasm.test.ts`, `wasi-executor.test.ts`; replay cost in `guest-fetch.perf.test.ts` (47-10) |
| CAP-04 | Positive network control against a hermetic local HTTPS server (no internet) | integration | `npx vitest run --project node <reach-fetch node spec>` | ✅ (created) | ✅ green 2026-11-23: `reach-fetch.node.test.ts` "success criterion 1" (hermetic HTTPS) |
| CAP-04 | No fetch service means no `network-reach` feature advertised, and a capability-mismatch refusal | integration | `npx vitest run --project node packages/node/src/fabric-node.node.test.ts` | ✅ extend | ✅ green 2026-11-23: `fabric-node.node.test.ts`, `reach-fetch.node.test.ts` "a node offers network reach only when it can" |
| CAP-05 | `network-attested`: one executor at a time; never `agreed`; no speculation, commit-reveal or checkpoint carry; attempts counted on re-placement; `complete: true` with the class named; consumers render it | unit | `npx vitest run --project node packages/core/src/job/submit.test.ts packages/core/src/job/verify.test.ts` | ✅ extend | ✅ green 2026-11-23: `submit.test.ts`, `verify.test.ts` (B18a, WR04a caught) |
| APP-01 | #60 criteria: fabric `exec` still works beside the app endpoint (plant: reuse `node.rpc`); refused peer; same size bound; app frame in the manifest; `/o2/` refused; two browsers over direct WebRTC | integration + e2e | `npx vitest run --project node <app-endpoint node spec>`; `npx vitest run --project e2e <app-endpoint webrtc spec>` | ✅ (created) | ✅ green 2026-11-23: `app-endpoint.node.test.ts`; `app-endpoint-webrtc.e2e.test.ts` (e2e lane EXIT=0, chromium only) |
| APP-02 | #61 criteria (rule 2 replaced by CAP-04; rule 5 deferred): unknown version, unknown op and secret-key request refused by name; reference Worker round trips; runtime frame in the manifest (plant: bypass the tap); no StackBlitz import guard | unit + browser + guard | `npx vitest run --project node <host-runtime codec spec> <stackblitz guard spec>`; `npx vitest run --project browser <host-runtime spec>` | ✅ (created) | ✅ green 2026-11-23: `host-runtime-protocol.test.ts`, `host-runtime.node.test.ts`, `host-runtime.browser.test.ts`, `host-runtime.e2e.test.ts`, `purity.node.test.ts` (AE5 caught) |
| SC7 | Every new guard has a ledger entry with an observed signature | guard | `npx vitest run --project node packages/node/src/mutation-guard.node.test.ts` | ✅ | ✅ green 2026-11-23: `mutation-guard.node.test.ts`; `test:mutations` over the 147 phase ids, 147 caught |
| all | Vocabulary guard over code, plans and summaries | guard | `npx vitest run --project node packages/node/src/vocabulary.node.test.ts` | ✅ | ✅ green 2026-11-23: `vocabulary.node.test.ts` (node lane EXIT=0) |

*Status: ⬜ pending · ✅ green · ❌ red · ⚠️ flaky*

---

## Wave 0 Requirements

- [x] `npm ci` and `npx playwright install`. Nothing runs without them, because `node_modules` is absent in this checkout.
- [x] A hermetic HTTPS fixture for the CAP-04 positive control. The harness decision is recorded in the Wave 0 plan, including which path the success-criterion-1 control exercises on each tier.
- [x] A hand-assembled guest fixture that imports `o2.fetch` / `o2.fetch_read`, and a WASI variant.
- [x] Skeletons for every spec marked ❌ W0 above.

---

## Manual-Only Verifications

All phase behaviors have automated verification.

---

## Validation Sign-Off

- [ ] All tasks have `<automated>` verify or Wave 0 dependencies
- [ ] Sampling continuity: no 3 consecutive tasks without automated verify
- [x] Wave 0 covers all MISSING references
- [x] No watch-mode flags
- [x] Feedback latency < 180s
- [x] `nyquist_compliant: true` set in frontmatter

**Not audited (2026-11-23):** the first two boxes are statements about the 25 plans' task-level `<automated>` tags and their ordering. The closure pass did not grep the plans for them, so they stay unticked. `nyquist_compliant: true` rests on the requirement-level map above: each row has an automated spec, it is green, and its plants were caught.

**Approval:** validated 2026-11-23 by the Phase 47 closure pass. The node, agents, browser and e2e lanes were each green at `e19e9f77`, and the 147 phase ledger ids were each caught. The feedback latency held for the node lane (68.55 s). The agents and e2e lanes are slower by design (501 s and 1521 s) and are not per-task feedback lanes. B2 and B23 are still open owner questions; neither is a validation row.
