# Phase 47: Who May Grant Network Reach, and What Its Results Can Prove - Discussion Log

> **Audit trail only.** Do not use as input to planning, research, or execution agents.
> Decisions are captured in CONTEXT.md — this log preserves the alternatives considered.

**Date:** 2026-11-20
**Phase:** 47-who-may-grant-network-reach-its-scope-and-the-integrity-lane
**Areas discussed:** Scope, Grantor, Grant scope, Grant lifetime, Result claim, #60/#61, Egress path, Guest fetch

---

## Scope

| Option | Description | Selected |
|--------|-------------|----------|
| Grant only, no fetch | Grantor, scope and decision; no host import yet | |
| Grant + real fetch | Grant plus a working, scoped host import; results single-executor and labelled unverified | ✓ |
| Grant + fetch + lane | All three, including the integrity lane | |

**User's choice:** Grant + real fetch

## Grantor

| Option | Description | Selected |
|--------|-------------|----------|
| Node operator policy | The operator's local policy decides | ✓ (as an operator-signed Delegation) |
| Requestor delegation | The requestor attaches a Delegation with a reach ability | |
| Both must agree | The requestor asks and the operator allows | |

**User's choice:** "choose the right way". Claude chose the node operator, expressed as a Delegation signed by the operator's key and checked by `verifyChain`.

## Grant scope

| Option | Description | Selected |
|--------|-------------|----------|
| Signed host list | New signed field; grant = declared ∩ grantor hosts | ✓ |
| Boolean + grantor hosts | Keep the boolean; the grantor lists the hosts | |
| Boolean, any host | Any HTTPS host | |

**User's choice:** "choose right one". Claude chose the signed host list.

## Grant lifetime

| Option | Description | Selected |
|--------|-------------|----------|
| Per task, with budget | Decided again for every task, with a per-task budget | |
| Time-bounded grant | Signed, with expiresAt, reused until it expires | ✓ |

**User's choice:** Time-bounded grant

## Result claim

| Option | Description | Selected |
|--------|-------------|----------|
| Single run, own class | One executor, new integrity class, never 'agreed' | ✓ |
| Replicate, accept 'disagreed' | Keep N-version; honest divergence shows as disagreed | |
| Refuse until the lane | Fetch wired but refused at dispatch | |

**User's choice:** Single run, own class (Recommended)

## #60 / #61

| Option | Description | Selected |
|--------|-------------|----------|
| Out, own phases | Keep Phase 47 focused | |
| In Phase 47 | Bundle the app endpoint and the host-runtime interface | ✓ |

**User's choice:** In Phase 47

## Egress path

| Option | Description | Selected |
|--------|-------------|----------|
| One path | One grant-checked fetch service for guests and runtime apps | ✓ |
| Two paths | Guests are grant-checked; runtime apps follow #61's non-sovereign rule | |

**User's choice:** One path (Recommended)

## Guest fetch

| Option | Description | Selected |
|--------|-------------|----------|
| JSPI + capability | WebAssembly.Suspending; a node without it refuses | |
| Yield and re-enter | Custom ABI; the host fetches between calls | |
| Researcher decides | Measure both; the planner picks | ✓ |

**User's choice:** Researcher decides

---

## Decided autonomously

[auto] [Placement] — Q: "Where does the grant check run?" → Selected: "A new adapter after provenance, identical in both factories" (reversible technical — decided autonomously: internal composition, two factory lines)
[auto] [Naming] — Q: "How is a not-granted refusal named?" → Selected: "A new arm of the named-refusal union with an exhaustive describe function" (reversible technical — decided autonomously: internal naming)
[auto] [Tests] — Q: "How is each criterion proved?" → Selected: "Positive control, watched plant, surgical-inverse restore with cmp" (reversible technical — decided autonomously: test shape only)
[auto] [Metering] — Q: "Are fetch calls counted?" → Selected: "As host calls, outside the compared digest" (reversible technical — decided autonomously: additive metering)

## Claude's Discretion

- Grantor (delegated by the owner) → node operator, by Delegation.
- Grant scope (delegated by the owner) → signed host list.
- The guest fetch mechanism → measured by the researcher, chosen by the planner.

## Deferred Ideas

- The integrity lane (record and replay) → next phase.
- A general byte-reproducibility declaration and a "cannot decide" outcome → their own requirement.
- The o2-webcontainer direct RTCDataChannel exception → revisit before that plugin leaves prototype status.
- #58 and #59 → not this phase.
