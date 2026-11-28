---
audit_acknowledged:
  milestone: v2.1
  at: 2026-11-27
  status: unknown
---

# The js-libp2p family bump makes an oversized message arrive TRUNCATED and unrefused

**Status: CLOSED 2026-11-21 (Phase 47.1).** The readings are in the last section.

*Earlier status, kept as history:* OPEN. The dependency bump is reverted on `develop`; the
grouping and the diagnosis that produced it are kept.

## The symptom, stated as a security property rather than a red test

`packages/node/src/transport-bounds.node.test.ts` — *NET-08 — a peer cannot make this
node allocate an unbounded buffer* — case *"enforces the shipped default with no
override anywhere"*.

A peer sends `MAX_INBOUND_MESSAGE_BYTES + 1` = **8 388 609** bytes. The receiver is
required to refuse it. Instrumented on the bumped tree:

```
[probe] sent bytes    : 8388609
[probe] received n    : 1
[probe] received len  : [ 851968 ]
[probe] refusedInbound: 0
```

**A truncated fragment was delivered to the application as a complete message, and
nothing was counted as refused.** That is worse than the bound failing to fire: the
size guard is also what makes a delivered message whole, so a peer can make this node
act on 832 KiB of an 8 MiB message and believe it received all of it.

## Why this is the bump and not the host

Same source, same quiet host, same command; only `node_modules` differs.

| tree | `@libp2p/interface` / `@libp2p/utils` | result |
|---|---|---|
| `8294e1f` (pre-bump) | 3.2.5 / 7.3.0 | **15 passed**, exit 0 |
| `82edd1c` (bumped) | 3.3.0 / 7.4.1 | **1 failed**, exit 1 |

`[host conditions] host was quiet — load/core 2.23 before, 2.25 after` on the failing
run, and the case fails in **69 ms** rather than timing out. Load would push this
assertion toward passing, not failing: it asserts that a message does **not** arrive.
The banner's warning does not apply to a failure of this shape, and saying so is the
point — see `scatter-is-a-shared-cause` and CLAUDE.md § Measurement.

## What has been ruled out

- **Our send loop is not wrong against the contract.** `send(data): boolean` carries a
  byte-identical docblock in 3.2.5 and 3.3.0 — Node's semantics, where `false` means
  the buffer is now full and not that the chunk was rejected. So
  `libp2p-transport.ts:347`'s `if (!stream.send(chunk)) await stream.onDrain(…)` reads
  the contract correctly in both versions.
- **`abstract-message-stream.js` alone is additive between 7.3.0 and 7.4.1** —
  everything that moved in *that file* is the new `end` event and `readableEnded`: a
  `maybeDispatchEnd()` added at five call sites, plus one `log` → `log.error`. Nothing
  in it touches flushing. **Read this as narrowly as it is written**: the rest of
  `@libp2p/utils@7.4.1` was not diffed, and neither was `libp2p@3.3.10` or
  `@libp2p/tcp@11.0.28`. `close()` was looked for in both versions and found in
  neither by the search used, so no claim is made about it either way.

## The live suspicion, recorded as a suspicion

`maybeDispatchEnd()` fires `end` when **either** `remoteWriteStatus === 'closed'`
**or** `readStatus === 'closed'` — and `onTransportClosed` now calls it with the
comment *"this may be the end even if the readable end was not closed above"*. The
reader in `readMessage` (`packages/libp2p/src/libp2p-transport.ts:188`) is a
`for await (const chunk of stream)`, so if that iterator terminates on `end`, a
premature `end` ends the loop with a partial accumulation — which is exactly the
observed shape, since `total > max` is then never reached and no refusal is counted.

**Not measured.** The next step is to establish what terminates that async iterator
and whether an `end` can precede the remote's write close. `851968` = 13 × 64 KiB is
worth carrying into that: it is a whole number of yamux windows, not an arbitrary cut.
Then bisect the culprit — family-minus-`tcp`, family-minus-`libp2p` — at roughly three
minutes an arm.

## The deeper lead, which is a migration and not a patch

**This protocol's message boundary IS "the stream ended".** There is no length prefix:
`send` writes chunks and calls `stream.close()`, and `readMessage` accumulates until
the iterator stops. Under that framing *any* premature clean end is indistinguishable
from a complete message — so a change in when `end` fires cannot be caught by the
reader, only by a bound that the truncated message no longer trips. CLAUDE.md's own
stack table says to use `@libp2p/utils`' `lpStream()`/`pbStream()` *"instead of
hand-rolling framing"*, and this framing is hand-rolled.

Length-prefixing would make truncation impossible to mistake for completion. It is
also a **wire-format change on both ends**: the deployed hosted node speaks the
current protocol, so this is a migration with a compatibility window, not a patch to
slip in beside a dependency bump.

## What must hold before the family is bumped again

`transport-bounds.node.test.ts` green on a quiet host — the whole file, not the case —
and the probe above reading `received n: 0, refusedInbound: 1`. The bump is otherwise
ready and reproducible: `.github/dependabot.yml` now groups the family, and the
version set that typechecks with zero duplicated members is recorded in the reverted
commit.

**This spec is excluded from CI** by `O2_UNIT_ONLY=1` — it is one of the ~800 cases
`ci.yml` assigns to the developer machine — so CI being green on the bump is not
evidence against any of this, and was not.

---

## AMENDED 2026-09-02 — half of this document's finding is not about the bump

Closing `NET-13` required driving a **relayed** path to the Circuit Relay v2 data cut on a
real `circuitRelayServer()`. That arrangement uses the **unbumped** family, no relay bump, no
8 MiB message, and it reproduced this document's most alarming symptom exactly:

| request each way | what the application received |
|---|---|
| 62 KiB | completes, byte-identical |
| 63 KiB | **0 bytes, delivered as a complete message** |
| 64 KiB | **49 152 bytes, delivered as a complete message** |

`refusedInbound` was `0` in both truncated cases, as it was here.

**What this changes.** This document reads the bumped family's behaviour as *"an integrity
failure, not a bound that merely failed to fire."* That sentence bundles two claims, and the
measurement separates them:

- **"Delivered as complete" is not the bump's doing.** This protocol's message boundary IS
  *the stream ended* — there is no length prefix — so **any** transport-level cut is
  indistinguishable from a complete message, on either family, relayed or direct. The
  unbumped family does it too. This half is a pre-existing framing weakness and belongs with
  `NET-08`/framing, not with a dependency version.
- **"A bound that stopped firing" is still the bump's doing, and still blocks it.** On the old
  family the 8 MiB + 1 message was *refused*, `refusedInbound: 1`. On the bumped family it was
  *cut and passed on*. That difference is the regression, and nothing here touches it.

**So the hold stands, on a narrower and better-stated reason**: the bump is held because
`MAX_INBOUND_MESSAGE_BYTES` stopped being enforced, not because the transport delivers a cut
as a completion — the transport has always done that, and it is a defect this repository owns
rather than one the bump introduced.

**And it raises the framing question's priority rather than lowering it.** A length prefix
would turn every one of the five readings above into a detectable truncation, on both
families, and would make the bump's regression *loud* instead of silent. That is a change to
this project's own wire protocol, not to a dependency, and it is the reason the boundary
assertions in `packages/node/src/relayed-budget.node.test.ts` are written on **bytes** and
never on arrival.

Measured by the `NET-13` work, `packages/node/src/relayed-budget.node.test.ts`; the same
49 152-byte echo was returned by the hosted relay on 2026-08-24
(`.planning/consults/2026-08-24-cloudflare-as-a-fabric-node-measured.md` §15), so two
unrelated relays in different processes over different transports agree on the accounting.

---

## CLOSED 2026-11-21 — the readings

Phase 47.1 closed both halves of this note. Every reading below is taken from that phase's
plan summaries (`.planning/phases/47.1-length-prefixed-framing-with-our-own-size-bound-then-the-lib/`,
`47.1-01-SUMMARY.md` to `47.1-04-SUMMARY.md`, and `47.1-GAPS.md`). Each one states the family
it was taken on.

**The framing half (the 2026-09-02 amendment).** The fabric rpc now runs on `/o2/rpc/2.0.0`:
one length-prefixed frame per stream, and the declared length is checked against
`MAX_INBOUND_MESSAGE_BYTES` before the body is read (`7ca48eb7`). A stream that ends before
the declared length is counted in `refusedTruncated` and nothing is delivered.

**The bump half.** The js-libp2p family moved to its latest set in one commit (`40e349ca`):
`libp2p` 3.5.1, one `@libp2p/interface` (3.4.0), one `@libp2p/crypto` (5.2.0), one
`@libp2p/utils` (7.4.5).

**The 8 MiB + 1 probe on the latest family, `/o2/rpc/2.0.0`.** The case `enforces the shipped
default with no override anywhere` passed in each of the gate's 5 counted runs. It asserts an
`InboundTooLarge` refusal whose message contains `declares 8388609 bytes`. The probe printout
at the top of this note was not re-taken; the case asserts the refusal by name, and the
inbound-refusal and nothing-delivered readings are the case's own assertions.

**The `/o2/rpc/1.0.0` probe on the latest family (D-18).** The case `refuses 8 MiB + 1 on the
old id at the shipped default, delivering nothing` passed in each of the same 5 runs. So the
2026-08-31 symptom did not reproduce on the old id either.

**The relayed readings.** Taken by 47.1-01 on the **earlier** family (`@libp2p/utils` 7.3.0,
before the bump), 3 runs each, on a real `circuitRelayServer`:
- 62 KiB each way survives, byte-identical.
- 63 KiB and 64 KiB each way on the new id: the circuit is cut, the receiver gets the request
  byte-identical, nothing is delivered to the sender as an echo, `refusedTruncated` 1,
  `refusedInbound` 0. A named truncation, not a short delivery.
- 64 KiB on two `v1-only` peers: still delivered short and uncounted. That is the old id's
  stated limit (D-07), kept until it retires: o2alexanderfedin/o2.services#66.
- On the latest family, these cases were not re-run 3 times. They passed inside the node
  lanes after the bump, and mutation entry NF1 (the truncation count) was caught on the bumped
  family (22 of 22 entries caught).

**Did "What must hold before the family is bumped again" hold?** Yes, on these readings.
`transport-bounds.node.test.ts` was run as the whole file on a quiet host (each run started at
a one-minute load average below 12 on 32 cores; `(user+sys)/real` 0.40 to 0.41): 5 runs, each
`EXIT=0`, 39 passed and 0 skipped. The heap case ran in every run.

**The cause of the 2026-08-31 regression was never bisected.** It reproduced at `82edd1c` and
does not reproduce on the latest set. That is a comparative reading, not a causal claim.
