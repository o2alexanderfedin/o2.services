# Project Retrospective

*A living document, updated after each milestone. Its lessons feed into future planning.*

## Milestone: v2.1 — Run Somebody Else's Lambda

**Completed:** 2026-11-27 (merged into `develop`, not released)
**Phases:** 4 (46, 47, 47.1, 47.2) | **Plans:** 46, plus six unplanned gap-closure rounds

### What Was Built
- **Network reach:** a module declares it in its signature, and a sovereign task that declares it is refused whole. The operator grants it for named hosts through one fetch service. A result that reached the network is labelled `network-attested`, never compared.
- **Admission:** the DHT and relays admit by certificate on nodes that pin an issuer. A gated door that runs out of time answers "undecided".
- **Apps:** an app endpoint and a host-runtime interface on both tiers.
- **Transport:** every fabric message is length-prefixed on `/o2/rpc/2.0.0`, and the libp2p family is at its latest release (3.5.2).

### What Worked
- **Bisecting a red before fixing it.** G13 was attributed to the B21 fix (`1f540983`), not to the libp2p bump, by running the case at five commits. That kept a correct bump from being reverted.
- **A blocking-human checkpoint on a "too-new" dependency set.** The registry was read again after the answer, and the bump landed with its gate (5 of 5) and every transport plant caught.
- **Pre-existing failures bisected to before the phase start.** G14 and G15 were recorded as measured debt instead of being "fixed" in this phase.

### What Was Inefficient
- **Gap closure did not converge.** Rounds 06c to 12 each closed their rows and surfaced about as many new one-off lane reds (G10-G19). Each full gate is about 4 h of lanes plus about 1.5 h of ledger. Closure was finally ruled by the owner, not reached.
- **A fix's own regression is only seen by the lane that runs it.** B21's fix was checked in the node lane only, and its regression (G13) showed up in the agents lane three plans later.
- **The tooling fought the repository.** `milestone.complete` rewrote STATE.md's hand-kept frontmatter. The GSD archive defaults (delete `REQUIREMENTS.md`, collapse `ROADMAP.md`) would turn seven guards red. The `audit-open` writer cannot mark the table rows its own scanner reports.

### Patterns Established
- **A fix runs every lane its changed files are caught in, not only the lane of the plan that made it.**
- **Bisect a failure to the phase start before treating it as caused by the phase.**
- **A protocol answer that reveals nothing about membership ("undecided") is preferred to finality that strands a legitimate peer.**

### Key Lessons
1. **Budget a closure rule up front:** for example, "one-off reds green 3 of 3 alone, outside the diff, are recorded, not chased." Without one, flaky-lane gap closure has no fixed point.
2. **Back up any file that a tool says it will rewrite, and diff the result** before committing it.
3. **A 184-id mutation ledger runs serially in about 1.5 h.** Sharding it by worktree is a candidate improvement, under a load ceiling.

### Cost Observations
- Model: Opus throughout (orchestrator and executors).
- Notable: the final gates dominated wall-clock time. The lanes run alone by rule, and the e2e and agents lanes take about 30 min each.

---

## Cross-Milestone Trends

### Process Evolution

| Milestone | Phases | Key Change |
|-----------|--------|------------|
| v2.1 | 4 | Owner-ruled closure of a flaky-lane gap loop; blocking-human legitimacy gate for a dependency bump |

### Cumulative Quality

| Milestone | Node tests | Browser tests | e2e tests | Ledger caught |
|-----------|-----------|---------------|-----------|---------------|
| v2.1 | 4574 | 8505 | 390 | 183 of 184 |

### Top Lessons (Verified Across Milestones)

1. Descoped is not satisfied, and unmeasured is not met. v2.0 and v2.1 both closed with their open items named, not widened away.
