---
phase: "47"
slug: "who-may-grant-network-reach-its-scope-and-the-integrity-lane"
# status lifecycle: draft (seeded by plan-phase) → validated (set by validate-phase §6)
status: draft
nyquist_compliant: false
wave_0_complete: false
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
| CAP-03 | Host list (incl. wildcard canonical form) inside the signature. Altering or stripping it gives `bad-signature`. The `707ec0e` literal stays green, plus a new HEAD-`120550c1` literal. Malformed refuses the whole record | unit | `npx vitest run --project node packages/core/src/naming.test.ts packages/net/src/protocol.test.ts` | ✅ extend | ⬜ pending |
| CAP-02 | Reach chain: valid; expired, wrong audience, missing ability and subject mismatch refused; an onward link cannot widen; a pre-change delegation literal still verifies; wire round trip re-verifies | unit | `npx vitest run --project node packages/core/src/capability.test.ts` plus the new grant spec | ❌ W0 | ⬜ pending |
| CAP-02 | Both tiers: public + declared + granted runs (positive control). No delegation, expired, no label, sovereign, unsigned node and unenrolled node are each refused. The requestor's text lacks the policy, and the operator log has it | integration | `npx vitest run --project node packages/node/src/fabric-node.node.test.ts`; `npx vitest run --project browser <composition spec>` | ✅ extend | ⬜ pending |
| CAP-04 | Fetch service: HTTPS only; a host outside the effective set refused; redirect refused; caps; egress entry recorded; sovereign bytes in the body refused; one service serves the guest import and the APP-02 message | unit + integration | `npx vitest run --project node <fetch-service spec> packages/core/src/executor/wasm.test.ts packages/core/src/executor/worker-executor.test.ts` | ❌ W0 | ⬜ pending |
| CAP-04 | Trap-and-replay: a run with a pending fetch is discarded even when the guest catches the sentinel; a divergent replay request is refused; native and WASI guests on one namespace; replay cost measured and recorded | unit | `npx vitest run --project node packages/core/src/executor/wasm.test.ts` plus the WASI executor spec | ✅ extend | ⬜ pending |
| CAP-04 | Positive network control against a hermetic local HTTPS server (no internet) | integration | `npx vitest run --project node <reach-fetch node spec>` | ❌ W0 | ⬜ pending |
| CAP-04 | No fetch service means no `network-reach` feature advertised, and a capability-mismatch refusal | integration | `npx vitest run --project node packages/node/src/fabric-node.node.test.ts` | ✅ extend | ⬜ pending |
| CAP-05 | `network-attested`: one executor at a time; never `agreed`; no speculation, commit-reveal or checkpoint carry; attempts counted on re-placement; `complete: true` with the class named; consumers render it | unit | `npx vitest run --project node packages/core/src/job/submit.test.ts packages/core/src/job/verify.test.ts` | ✅ extend | ⬜ pending |
| APP-01 | #60 criteria: fabric `exec` still works beside the app endpoint (plant: reuse `node.rpc`); refused peer; same size bound; app frame in the manifest; `/o2/` refused; two browsers over direct WebRTC | integration + e2e | `npx vitest run --project node <app-endpoint node spec>`; `npx vitest run --project e2e <app-endpoint webrtc spec>` | ❌ W0 | ⬜ pending |
| APP-02 | #61 criteria (rule 2 replaced by CAP-04; rule 5 deferred): unknown version, unknown op and secret-key request refused by name; reference Worker round trips; runtime frame in the manifest (plant: bypass the tap); no StackBlitz import guard | unit + browser + guard | `npx vitest run --project node <host-runtime codec spec> <stackblitz guard spec>`; `npx vitest run --project browser <host-runtime spec>` | ❌ W0 | ⬜ pending |
| SC7 | Every new guard has a ledger entry with an observed signature | guard | `npx vitest run --project node packages/node/src/mutation-guard.node.test.ts` | ✅ | ⬜ pending |
| all | Vocabulary guard over code, plans and summaries | guard | `npx vitest run --project node packages/node/src/vocabulary.node.test.ts` | ✅ | ⬜ pending |

*Status: ⬜ pending · ✅ green · ❌ red · ⚠️ flaky*

---

## Wave 0 Requirements

- [ ] `npm ci` and `npx playwright install`. Nothing runs without them, because `node_modules` is absent in this checkout.
- [ ] A hermetic HTTPS fixture for the CAP-04 positive control. The harness decision is recorded in the Wave 0 plan, including which path the success-criterion-1 control exercises on each tier.
- [ ] A hand-assembled guest fixture that imports `o2.fetch` / `o2.fetch_read`, and a WASI variant.
- [ ] Skeletons for every spec marked ❌ W0 above.

---

## Manual-Only Verifications

All phase behaviors have automated verification.

---

## Validation Sign-Off

- [ ] All tasks have `<automated>` verify or Wave 0 dependencies
- [ ] Sampling continuity: no 3 consecutive tasks without automated verify
- [ ] Wave 0 covers all MISSING references
- [ ] No watch-mode flags
- [ ] Feedback latency < 180s
- [ ] `nyquist_compliant: true` set in frontmatter

**Approval:** pending
