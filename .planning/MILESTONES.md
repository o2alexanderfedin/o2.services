# Milestones

## v2.1 Run Somebody Else's Lambda (Completed: 2026-11-27)

**Phases completed:** 4 phases (46, 47, 47.1, 47.2), 46 plans, plus six unplanned gap-closure rounds in 47.2
**Requirements:** 9 of 9 satisfied (CAP-01 to CAP-05, APP-01, APP-02, NET-16, NET-17)
**Merged:** into `develop` (#68 `50e188af`). Not released to `main`, and nothing is deployed.
**Closeout:** `override_closeout`. The audit is `tech_debt`, and Phase 47.2's VERIFICATION reads `gaps_found`, closed by owner ruling.

**Key accomplishments:**
- **Network reach is declared and granted:**
  - A module declares the network reach it wants in its own signature (`wantsNetworkReach`, `wantedHosts`), and a sovereign task that declares it is refused whole, on both tiers (Phase 46).
  - The node operator grants reach for named HTTPS hosts through one grant-checked fetch service. A network-reaching task runs on one executor at a time, and its result is labelled `network-attested`, never compared (Phase 47).
- **Who enters the fabric:** membership of the DHT and relay admission is decided by certificate on nodes that pin an issuer (`FabricDhtGate`, the gated door, `RelayReask`). A door that runs out of time answers "undecided" (`RESOURCE_LIMIT_EXCEEDED`) and not "denied", by owner ruling (Phases 47, 47.2).
- **Apps:** they get an app endpoint and a versioned host-runtime interface on both tiers (APP-01, APP-02).
- **Transport:**
  - Every fabric message is length-prefixed on `/o2/rpc/2.0.0`, so a message the relay cuts is refused as truncated, by name (Phase 47.1).
  - The js-libp2p family is at its latest release (`libp2p` 3.5.2) as one owner-approved commit, with `transport-bounds` 5 of 5 and every transport plant caught (Phase 47.2).
- **Tech debt (Phase 47.2):**
  - A typed `ExecutionFailureKind` on `ExecutionOutcome`.
  - The demo's telemetry line driven by a spec.
  - A local coturn build.
  - A reply that fails to send is sent again, and stop drains the fabric endpoint before closing it.
  - Lift containers are torn down when their caller is killed.
  - Unused exports removed.

**Known gaps, carried forward:**
- G17, G18, G19: one-off first-run reds in the e2e and node lanes, each green 3 of 3 alone, not attributed.
- G14 and G15: pre-existing at the phase start.
- Stated limits: G6, G11, B31, B38, SIGKILL on G2/G16, G13 (a)-(d), and SC5 (`aot-dispatch` cannot run on the development host).
- NET-16: the hosted node still offers `/o2/rpc/1.0.0` until redeploy #66.

**Known verification overrides:** 31 newly acknowledged and 0 carried forward from a prior close. A further 82 deferred-item table rows are disclosed but not acknowledged, because the tool cannot mark table rows (see STATE.md Deferred Items).

**Archives:** `.planning/milestones/v2.1-ROADMAP.md`, `v2.1-REQUIREMENTS.md`, `v2.1-MILESTONE-AUDIT.md`. `ROADMAP.md`, `REQUIREMENTS.md` and the phase directories stay in place, because seven guards parse them.

---
