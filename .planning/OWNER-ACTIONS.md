# What only the owner can do — v2.0 "Open the Doors"

**Written 2026-09-02.** Every row here is blocked on the owner, not on engineering. Each says
what the act is, why an agent must not do it, what it costs, and what it unblocks. Nothing on
this list is waiting on more work first unless the row says so.

The rule this list exists to keep: **autonomous execution stops at the Cloudflare boundary,
and publication is a separately-triggered gate rather than an automatic consequence of a phase
completing.** Both were rulings, not preferences.

---

## 1. The spending alert — the one that must come FIRST

| | |
|---|---|
| **Act** | Configure a billing alert on the Cloudflare account, and record the date it was configured |
| **Cost** | None |
| **Why not an agent** | It is an account-level setting on the owner's billing profile |
| **Unblocks** | Everything in rows 2 and 3. Nothing that spends may precede it |

Cloudflare has **no hard spending ceiling** — its own wording for budget alerts is that they
are *"informational only. It does not cap your usage."* So the alert is a smoke detector, not
a fuse.

**This is the ordering `HOST-10` names, and this milestone has already lost it once.** Phase
29's criterion 1 asked that the alert's configuration timestamp precede the deploy log that
created the first Durable Object; it did not, the requirement is the ledger's first
**`Refuted`** row, and no later alert makes it true. The same ordering now applies to three
more objects and to TURN. It can only be lost once per resource.

**What to say back:** the threshold, and that it is set.

---

## 2. Three Durable Objects — Phase 33

| | |
|---|---|
| **Act** | Approve the budget, then run the deploy (or authorise an agent to run it) |
| **Cost** | ≈ **$5/month per always-on object**, so ≈ **$15/month for three** — measured, not guessed: 128 MB ⇒ 331 776 GB-s/month against 400 000 included |
| **Why not an agent** | An object's location is **fixed by its very first `get()`** and never moves. A wrong placement is not repairable, only replaceable |
| **Unblocks** | Phase 34 criterion 2 (TURN sharded to three regions), Phase 33 criteria 3 and 4 (the relay-kill drill) |

$15/month is the whole of the stated budget. **Two regions also work** and cost two thirds;
the drill needs only that one region can be taken out while others answer.

Agent-side work that does **not** wait on this: all three objects' code and configuration,
`wrangler deploy --dry-run --outdir=<scratch>` verification, the drill schedule, and the guard
that refuses any document claiming **where** an object physically runs. `bootstrap-eu` goes in
the binding **`eu` jurisdiction**; `bootstrap-sam` carries a **`locationHint` only**, because
no South-American jurisdiction value exists — and a plan passing `sam` as a jurisdiction is
watched failing at creation, which is itself a criterion.

**AGENT-SIDE HALF COMPLETE, 2026-09-13 — Phase 33 plan 02.** All three configurations exist
and build under `--dry-run` with no credential:

| Region | Configuration | Entry module |
|---|---|---|
| `us` (already live) | `packages/cloudflare/wrangler.jsonc` | `src/worker.ts` |
| `eu` | `packages/cloudflare/wrangler.eu.jsonc` | `src/worker-eu.ts` |
| `sam` | `packages/cloudflare/wrangler.sam.jsonc` | `src/worker-sam.ts` |

`scripts/deploy-hosted.sh` now takes exactly one `--config <path>` per invocation from that
closed list (a second `--config` on one run is refused, so one approval cannot become three
bills) and derives the region label from the SELECTED configuration's own entry module — never
from a flag. The exact command per region, once the alert below is configured:

```
scripts/deploy-hosted.sh --live --config packages/cloudflare/wrangler.eu.jsonc  --alert-configured <n>
scripts/deploy-hosted.sh --live --config packages/cloudflare/wrangler.sam.jsonc --alert-configured <n>
```

`--alert-configured <n>` is required only the FIRST time a given configuration is deployed live
— `HOST-10`'s ordering, read back off the account before that call, refusing rather than
guessing when it cannot be read. It is not required for `us`, which already has a live
deployment, or for any `--dry-run`.

**The first `get()` — whoever runs the `--live` command above — is the irreversible act.** It
is what creates the object, fixes its placement forever, and starts the ≈$5/month meter. Reading
this table does not create anything; running the command does.

### The read to take first — `scripts/three-regions-readiness.sh`, added 2026-09-14

    scripts/three-regions-readiness.sh              # local files only: no credential, no network
    scripts/three-regions-readiness.sh --account    # also: has each configuration ever deployed?

**It creates nothing and spends nothing.** One `wrangler deployments list` per region with
`--account`, and that lists rather than deploys; without the flag it touches the network not at
all. Guarded by `packages/node/src/three-regions-readiness.node.test.ts`, which also holds it to
naming only configurations `deploy-hosted.sh` would accept — so a read cannot bless a placement
the deploy would refuse.

It prints the three configurations with **each one's placement mechanism beside it** (`eu` is a
binding jurisdiction; `sam` is a hint and nothing more), the cost, that two regions also work,
and that the first `get()` is final.

**What it deliberately does NOT do is tell you the alert is configured.** Nothing in this
repository reads alert policies from Cloudflare — `deploy-hosted.sh`'s `--alert-configured <n>`
is *your declaration of what number means stop*, not a check against the account. The script
says so in those words rather than printing a reassurance nothing measured. Confirming the
alert in the dashboard is the one step here that is yours alone, and by `HOST-10`'s verdict it
is the step that can only be taken once per object.

**What to say back:** the budget is approved for N regions, and who runs the deploy.

---

## 3. A Cloudflare TURN key — Phase 34

| | |
|---|---|
| **Act** | Create a TURN key in the Cloudflare dashboard (Realtime → TURN); hand over the **Key ID**, and set its **secret** with `wrangler secret` |
| **Cost** | Creating the key: none. Traffic through TURN: billed per GB — **and the free tier does not reach us**, see below |
| **Why not an agent** | It is a credential on the owner's account, and switching it on starts a meter |
| **Unblocks** | Phase 34 criterion 1 |

**The free tier was raised and checked.** Cloudflare's TURN is free *when used natively
alongside their Realtime SFU*. An SFU forwards **media tracks**; this fabric's peer path is a
WebRTC **data channel**. No media, no SFU, so our use is the billed standalone kind.

**The exposure is small and the bound is measured.** One run of the representative task moves
**11 387 bytes** of egress (`packages/browser/src/data-cost.ts`, three runs). Doubling to bound
the unmeasured inbound leg gives ≈ 22.2 KiB per relayed run — roughly **47 000 relayed runs
per GB**. And the design already caps it structurally: bulk data never crosses the browser
mesh at all, because artifacts fetch over an IPFS gateway.

That secret never enters the repository. Everything else — minting short-lived
credentials on the hosted node behind the certificate check that already exists, rotation,
refusing a request from outside the fabric, and both ports **3478 and 53** — is built and
proved against a local `workerd` with a stand-in key before the real one is needed.

**What to say back:** the Key ID, and confirmation the secret is set.

### AMENDED 2026-09-09 — the key exists, and the remaining act is smaller and different

The application was created (**`round-band-959b`**) and both halves are banked in `.secrets/`
and in the login keychain. The engineering behind the seam is written and measured, so what is
left of this row is three acts, in order:

1. ~~**Rotate the API credential before anything else.** The value was pasted into a session
   transcript, and a transcript is storage. Delete the application in the dashboard, create a
   fresh one, and write the new value straight into `.secrets/O2_TURN_API_SECRET` — not through
   a chat window. The key id is not a secret and does not need this treatment.~~
   **OWNER RULING 2026-09-14 — not now, and the ordering word "first" is withdrawn with it.**
   The transcript is local and the machine is a development machine, so the owner accepts the
   exposure and will replace the key when there is a reason to. This is a decision taken with
   the fact in front of him, not an oversight, and it is recorded here so it stops resurfacing
   as an open item on every progress read. **What it changes about acts 2 and 3: nothing.** They
   never depended on a fresh value — they set whatever `.secrets/` holds and read the verdict
   back. The only thing lost is that the credential the deployed object will carry is one that
   has been through a transcript; if that is ever to be undone, it is a dashboard delete plus a
   re-run of act 2, which costs the same then as now.

2. **Set both on the deployed object.** From `packages/cloudflare/`:

       npx wrangler secret put O2_TURN_API_SECRET --name o2-bootstrap
       npx wrangler secret put O2_TURN_KEY_ID --name o2-bootstrap

   Both, or neither engages — half a pair is treated as no provider at all, deliberately, and
   the mint then refuses by name rather than guessing at the missing half.

3. **Read the verdict back**, from any machine:

       curl -s -X POST https://o2-bootstrap.af-4a0.workers.dev/turn-credential \
         -H 'Content-Type: application/json' --data '{"bad":true}'

   A deployment with the pair set answers **400 `malformed-request`** — the gate refusing a
   body, which means it got as far as the gate. **503 `turn-not-configured`** means neither
   scheme is configured and the secrets did not take. **502 `provider-refused`** means the pair
   is set and Cloudflare rejected it, which is the wrong-credential case and reads its status
   back in the body.

**The naming trap, because it is the expensive mistake this row now affords.** `O2_TURN_SECRET`
is a *different value in a different scheme* — the shared secret a `coturn` we run would hold.
Cloudflare issues its own credentials and verifies only those, measured on 2026-09-09. Setting
the API credential under the old name mints a well-formed credential every Cloudflare TURN
server answers `401` to, and a tab reads that as a network fault rather than as a deployment
that is not configured.

**Still not carried after all three:** no real `RTCPeerConnection` has yet carried a pair over
a Cloudflare-issued credential. Every `typ relay` observation in this repository is against a
local `coturn`. The reading that closes it is two devices that cannot reach each other
directly — the office guest wi-fi pair is exactly the case — connecting once the secrets are
live.

---

## 3c. How many providers — the decision that decides what `independent` means

> **RULED 2026-09-16 — ONE PROVIDER, and the ceiling is accepted along with it.** The owner's
> words were *"пока будет один"* — one, for now. That is the second option below, taken
> deliberately: **`independent` is not reachable in this fabric**, and the strongest label a
> result can carry becomes `single-issuer`, until a second provider exists.
>
> **Nothing about the rule is provisional, only the number of providers is.** Phase 45
> implements issuer diversity at full strength with `requireDistinctIssuers` defaulting true —
> a rule relaxed while waiting for a second provider would be the same overstated claim this
> row exists to stop. The day a second provider runs, `independent` becomes reachable with no
> code change; that is the property the phase is built for, and it is why the decision costs
> nothing to revisit.
>
> **This row is Done.** It no longer gates 3b, and Phase 45 may be planned in detail.


| | |
|---|---|
| **Act** | Rule: does this fabric run ONE certificate provider, or more than one? |
| **Cost** | A second provider is a second deployed object. Saying "one" costs nothing to run and costs the `independent` claim |
| **Why not an agent** | It is a statement about what the fabric IS, not about how any code behaves |
| **Unblocks** | Phase 45, and therefore what the strongest integrity label is allowed to say |

**The mechanism, in one paragraph.** A result is called `independent` when two or more nodes run
by different operators agreed. The unit of that claim is `operatorId`, and the issuing provider
copies it verbatim out of the applicant's own request — `packages/core/src/enrollment.ts:1356`.
Nothing checks it, and there is nothing in the provider's configuration it could be checked
against. So one party that can reach one provider mints as many "operators" as it likes, fills a
quorum with all of them, and receives a receipt saying independent operators concurred. The full
reading, with every file:line, is
`docs/architecture/RFC-0003-RESPONSE-05-operator-identity-and-quorum-diversity.md`.

**Why this is a decision and not a bug report.** The repair that works is to require a quorum's
members to carry certificates from **more than one provider** (Phase 45, `VER-12`). **With one
provider running, that makes `independent` unreachable** — the fabric would stop claiming an
independence it does not have. That is the correct outcome and it is a real loss, so the choice
is the owner's:

- **Run a second provider.** `independent` becomes meaningful and bounded: an attacker must
  subvert two parties rather than one. Costs a second object.
- **Accept the lower ceiling for now.** The strongest label the fabric reports becomes
  `single-issuer` until a second provider exists. Nothing is claimed that is not true.

**Why it sits before 3b.** Row 3b turns on public, unauthenticated issuance in front of
strangers. Phase 44 — which makes the field stop lying and puts the issuers on the receipt — must
land before that, and Phase 44 is worth doing whichever way this rules. What this decision
changes is whether Phase 45 follows immediately or waits. **Deciding after 3b is not fatal**,
unlike row 10; it just means the window between opening the doors and telling the truth about
independence is as long as the decision takes.

**What neither phase fixes, so the decision is made on what it really buys**: an attacker who
reaches two providers; providers colluding or one party running several — issuer diversity is a
**proxy** for party diversity and must be read as one; and the cost of an identity itself, which
only proof-of-work or invitation touches and which is deferred. Sovereign data is unaffected
throughout: an owner-pinned shard is `owner-attested` by construction and has no quorum to
subvert.

## 3b. The issuance throttle — a number only the owner can choose

> **DONE 2026-09-17 — the number is 600 per hour, and the live node reports it.**
> `GET /self` answers `enrolment: {issues: true, maxIssuedPerWindow: 600}` on
> `2.0.0-rc.14`. The value came from this section's own example rather than from a fresh
> judgement, and it is far below the tier's ceiling of 2048: a few hundred testers each
> re-enrolling hourly cannot consume it.
>
> **Set as a repository variable, not by a standalone deploy, and that is the part worth
> keeping.** `wrangler deploy` replaces a Worker's vars with what the invocation declares, so a
> budget set by hand survives exactly until the next release and then vanishes — silently, with
> the symptom landing two jobs away as "TURN is broken". The release workflow now carries
> `O2_MAX_ISSUED_PER_WINDOW` into the node deploy, `deploy-hosted.sh` REFUSES a release that
> would drop it, and `browser-client-publish.node.test.ts` asserts the wiring. Turning issuance
> off deliberately is `0`, which reads as a decision.
>
> **This row no longer gates 11.** The procedure below is kept as the record of what was done
> and as the way to change the number.

| | |
|---|---|
| **Act** | Set `O2_MAX_ISSUED_PER_WINDOW` on the deployed object |
| **Cost** | None directly. It is the dial between refusing honest volunteers and letting an attacker mint identities |
| **Why not an agent** | It trades two harms against each other and both land on the owner |
| **Unblocks** | Every visitor's certificate, and therefore the TURN rung above |

**Set it and enrolment turns on; leave it and this object signs nothing.** There is deliberately
no separate switch: a provider that cannot state what bounds it does not sign, so the one state
that cannot be reached by forgetting a variable is *issuing, unbounded*.

    cd packages/cloudflare
    npx wrangler deploy --var O2_MAX_ISSUED_PER_WINDOW:600

Read it back with `curl -s https://o2-bootstrap.af-4a0.workers.dev/self` — `enrolment.issues`
must be `true` and `enrolment.maxIssuedPerWindow` must be the number set. `deploy-pages.sh`
**probes that field** before it writes `enrollmentProvider` into the document every visitor
fetches, so a page never offers an enrolment the node would refuse.

**The arithmetic to choose by, because the intuition is wrong.** A certificate lives **one hour**
(`DEFAULT_CERTIFICATE_LIFETIME_MS`), so every enrolled node re-enrols every window: steady state
is roughly *the active cohort per hour*, not the size of the invite burst. A few hundred testers,
plus a person's device and tab fan-out, sits in the high hundreds. Below that, honest volunteers
are refused; the ceiling this tier accepts is **2048**, and above it the deploy is refused by
name rather than clamped.

**And the cost that is not about money, stated at full size.** Enrolment is unauthenticated by
design — `enrollment.ts` records that as an owner decision of 2026-08-02 — so **anyone who can
dial this node can consume the whole window**, at one `ed25519.keygen()` per attempt, and thereby
deny honest enrolment for the rest of that hour. That acceptance assumed *"several independent
providers coexist by construction"*. **Today there is one.** So the throttle bounds an attacker's
identities and simultaneously hands them a way to lock the cohort out for an hour. A bigger number
buys more identities for them and fewer refusals for volunteers; a smaller one, the reverse. There
is no value that avoids both, and picking one is this row.

**What makes the bound real rather than decorative:** the issuance history is written to Durable
Object storage, so a window survives the object being evicted. An in-process one would reset on
every eviction — Phase 17 measured exactly that defeat — and
`hosted-enrolment.test.ts` throws the provider away and rebuilds it over the same store to prove
this one does not.

**What to say back:** the number, and confirmation `/self` reports it.

### The operator does not queue behind the cohort

The throttle above is global, which means whoever drains the window this hour also stops **you**
enrolling a new device. `O2_RESERVED_USER_KEYS` is the exemption: a comma-separated list of hex
user keys that neither read nor consume the shared window.

    npx wrangler deploy --var O2_RESERVED_USER_KEYS:<your user key>[,<another>]

**One key per device, not one per person.** A user key is generated inside the browser, per
origin, and cannot be extracted — so a laptop and a phone hold different ones and each is listed
separately. The page knows its own; read it from the running tab.

**Listing a public key gives nothing away, and that is a reading rather than a hope.**
`EnrollmentAuthority` verifies both possession proofs **before** it consults either budget, so a
request naming a reserved key without its private half is refused `bad-owner-proof` and never
reaches the lane. The exemption rests on the private half, which never leaves the device.

**What it does NOT lift:** the per-user limit, 64 an hour. So a reserved key that leaked mints at
most that, and rotating it is one edit to this variable. And the exemption is not paid for by
anybody — a reserved enrolment does not spend the shared window either, so listing yourself does
not make the cohort wait longer.

---

## 4. The telemetry's legal basis — Phases 35 and 37

| | |
|---|---|
| **Act** | Choose which sentence the disclosure states |
| **Cost** | None |
| **Why not an agent** | The sources are **contested across each other**, not merely unresolved; the requirement says this is settled by legal review, not engineering judgement |
| **Unblocks** | `BROW-09` (currently **Partial** — the only thing holding it), and Phase 37's whole funnel design |

**Reading A — consent.** *This page sends a report only if you turn it on above; with it off,
nothing about you or your visit is sent anywhere.*

**Reading B — legitimate interest.** *This page records that a visit happened and whether the
node started, with no identifier that names you; you can turn off the fuller report above, and
this minimal record is kept either way because it is the only way blocking becomes visible
instead of looking like a quiet absence of volunteers.*

**The engineering consequence, which is not a legal argument but is a fact the choice
carries:** under Reading A the **page-load denominator cannot be counted at all**, because a
page load happens before consent can be given. `BENCH-08` names that stage as its denominator,
so the milestone's headline number — what fraction of a general audience cannot participate —
becomes unmeasurable by construction. Under Reading B the funnel measures the whole
population, the minimal record's contents must be stated exactly, and a documented balancing
test is owed before recruitment.

**One design constraint either way:** if the minimal record writes anything to the visitor's
device, the storage rule applies whatever the GDPR basis. A server-side aggregate count that
touches no device storage does not engage it.

**What to say back:** `reading-a`, `reading-b`, or a sentence to use verbatim.

---

## 5. Telegram on two real devices — Phase 38

| | |
|---|---|
| **Act** | Open the real link from a real Telegram message on **one iOS and one Android device**, and record four answers per device |
| **Cost** | None. **This is not a disclosure event** — the link is already public |
| **Why not an agent** | Criterion 1 rejects a green obtained from a spoofed user-agent by name: the check is the **engine**, not the string. There is no emulator answer |
| **Waits on** | The interstitial, which does not exist yet. Build first, then this takes about ten minutes |
| **Unblocks** | `RUN-06`, and through it `RUN-01`'s gate on Phase 39 |

Send the link to your own Saved Messages and tap it so it opens in Telegram's in-app browser.
Per device, record: (1) did the "open in your own browser" screen appear; (2) does the node
start at all; (3) **background Telegram for a minute and come back** — is the node still
alive, or was JS suspended; (4) did WebRTC connect, and did IndexedDB survive the
backgrounding. Yes/no per line is enough.

---

## 6. The public run — Phase 39

| | |
|---|---|
| **Act** | Send the first invite |
| **Cost** | **Irreversible: a Telegram-recruited cohort of a few hundred is spendable exactly once.** |
| **Why not an agent** | The disclosure gate is the owner's by ruling, and a Telegram-recruited cohort of a few hundred is spendable exactly once |
| **Waits on** | Its own criterion 1 — a dated checklist with named evidence for all seven of `BROW-06`…`BROW-10`, `RUN-02`, `RUN-03`. A row with no named evidence is a no-go, not a judgement call. **And rows 10 to 13 below, in that order** |

Phase 40's two published figures are physically downstream of this and of nothing else.

**AMENDED — the gate and the procedure live elsewhere and are not restated here.** The gate is
`39-GO-NO-GO.md`: **no invite until all seven conditions read `GO`**, and until every row in its
preconditions section is either `GO` or consciously accepted *with the acceptance written into the
row*. A precondition quietly left unread is the thing that section exists to make impossible.

The stages, the sizes and the stop rule are `39-RUNBOOK.md` § 2 and § 5. This is not one act but a
repeating one: **send a stage, read, decide, send the next.** Between every pair of stages, read
all four of `39-RUNBOOK.md` § 4, in order —

1. **the funnel**, and confirm `schemaDigest` has not moved from the pre-invite reading;
2. **the coarse arrival signal**, cross-referenced against it;
3. **the Durable Object request count**, which is the meter that actually binds — Workers requests
   are not the constraint, DO requests are, and every WebSocket message is one;
4. **the verdict**, which is a decision to send the next stage or to stop.

A stage whose expected request cost was not stated **before** it was sent is a stage that must not
be sent; the comparison afterwards is what makes the number a measurement rather than a hope.

---

## 7. The cross-host lift — Phase 41

| | |
|---|---|
| **Act** | Dispatch `.github/workflows/aot-cross-host.yml` |
| **Cost** | None — GitHub-hosted arm64 runners are free for public repositories |
| **Why not an agent** | Recorded as an owner act by a prior ruling, because it runs against a public repository |
| **Unblocks** | `AOT-03` criterion 1, and removes `CROSS_MACHINE_BLIND_SPOT` from every artifact |

The arrangement is built and guarded: dispatch-only, every job on an `-arm` runner, a refusal
to lift where `uname -m` is not `aarch64`, and each host reporting its **own** platform rather
than the driver's. Whether `ubuntu-24.04-arm` is schedulable for this repository was read off
documentation and **not run** — the workflow's cheap `report-host` job is that experiment, and
it is the cheapest row on this page.

`AOTW-06` stays gated regardless: `26-GATE.md`'s **NO-GO** stands until a `wasm32-wasi` LLVM is
built from source and glog carries a `__wasi__` branch. That is a compiler, not a feature.

---

## 8. The hosted node's identity secret — Phase 43, criterion 4

| | |
|---|---|
| **Act** | `wrangler secret put O2_IDENTITY_SECRET` on the Worker, **before its next deploy**, and keep the value in a password manager |
| **Cost** | None. A Worker secret is free and creates no resource |
| **Why not an agent** | It is a credential on the owner's account, and it is the only thing that will ever open this object's identity. An agent that generated it would be the one place it had existed in plaintext |
| **Unblocks** | Nothing waits on it, and **the priority is LOW** — see *what losing the secret actually costs*. What it prevents is the deployed bootstrap node going dark on the next deploy |

The seed at `/identity/seed` is no longer written in the clear. It is an Argon2id +
XChaCha20-Poly1305 envelope at `/identity/sealed-seed`, and this secret is what opens it. The
object at `o2-bootstrap.af-4a0.workers.dev` still holds the old plaintext row; the first boot
of the new build **migrates it in place — same 32 bytes, same PeerId** — and deletes the
plaintext only after re-reading the envelope and opening it.

**Say plainly what this buys, because it is smaller than it sounds.** A Durable Object cannot
keep a secret from its own operator. This does not hide the seed from the Cloudflare account
holder and nothing claims it does. What moves is *who has to be compromised*: before, anyone
who could read the object's storage; after, whoever holds the account. Two different
compromise domains, and moving between them is the whole gain.

### The commands, in the order they must be run

**Step 1 — capture the PeerId the deployed node answers with today.** Everything below is
checked against this string, so it has to be taken before anything changes.

```
curl -s https://o2-bootstrap.af-4a0.workers.dev/self | jq -r .peerId
```

**Step 2 — generate the secret and set it. Save the printed value in a password manager before
going any further.**

```
cd packages/cloudflare
openssl rand -hex 32 | tee /dev/tty | npx wrangler secret put O2_IDENTITY_SECRET
```

`openssl rand -hex 32` gives 64 characters, comfortably over the twenty-character floor the
code enforces. `tee /dev/tty` prints it once so it can be saved — and this is the only moment
it will ever be printed.

**Step 3 — confirm the binding exists before deploying.**

```
npx wrangler secret list
```

`O2_IDENTITY_SECRET` must appear, with type `secret_text`. If it does not, stop — see *"what
happens if it is not set"* below, which depends on **how** the deploy is run.

**Step 4 — deploy, then read the identity back.**

```
curl -s https://o2-bootstrap.af-4a0.workers.dev/self | jq -r .peerId
```

This must print **the same string as step 1**.

### What means stop

- **`/self` answers `500` with a body containing `HostedIdentitySecretMissingError`** — the
  secret is not bound to the deployed Worker. Nothing is lost and nothing was created: set it
  and the node comes back on its own identity. This is the designed failure.
- **`/self` answers `500` with `SealedHostedIdentityUnlockError`** — a secret is bound and it
  is not the one this envelope was sealed under. **Do not redeploy and do not rotate.** Put the
  original value back; the identity is intact behind it.
- **`/self` answers `200` with a `peerId` that is NOT the one captured in step 1** — stop and
  report it. That is the one outcome the whole design exists to prevent, and it means something
  is wrong that no further deploy will fix. `deploy-hosted.sh` already refuses this case and
  rolls back on it; a deploy run any other way does not.

### What happens if the secret is not set — and it depends on how you deploy

**Read from `scripts/deploy-hosted.sh` on 2026-09-06 rather than assumed**, because an earlier
draft of this row said "the node goes dark" for both paths and that is only true of one:

- **Through `scripts/deploy-hosted.sh` — the deploy rolls itself back.** Its read-back is
  `curl -sS --fail … /self`, and `--fail` makes a `500` produce no body, so the version it
  injected never appears in the answer. After six attempts over about thirty seconds it calls
  `roll_back "THE DEPLOYED NODE DOES NOT REPORT THE VERSION THAT WAS DEPLOYED"` and runs
  `wrangler rollback` to the version captured before the deploy. **The old build comes back,
  the plaintext seed is untouched, and the node keeps answering on its published PeerId.** The
  script then exits non-zero, so this is loud. It is a failed deploy, not a lost node.
- **Through a bare `wrangler deploy` — the node goes dark** until the secret is set. It answers
  `500` on `/self` and nothing else works. Its stored identity is still intact and setting the
  binding brings it back unchanged.

Either way nothing is lost. That is the point of refusing: the alternative is a node that
quietly comes up as somebody else. Setting the secret afterwards does not undo that — the new
identity is already the one the object holds — whereas going dark is undone by setting it. The
cost of the bad outcome is one `deploy-pages.sh`, not a dead fabric; refusing is still right,
because a silent identity change is the kind of thing nobody notices for a week.

### What losing the secret actually costs — CORRECTED 2026-09-06, and it is much less than this row first said

The earlier wording read *"losing this secret loses the identity permanently … there is no
recovery path, by construction"*. **Every word of that is true about the key and it gave a
false impression of the consequence**, which is what a row like this is for. The owner asked
the obvious question — *why do we care about this node's identity when we have its URL and can
redeploy it?* — and the answer, measured rather than defended, is: **we barely do.**

**The PeerId is nowhere in shipped code.** `scripts/deploy-pages.sh:159` asks the live relay
for it at build time and writes the finished multiaddr into `bootstrap.json` beside the
published page. The page reads that file on load. So a changed PeerId does not brick anything
— it makes the *already published* page point at an identity that no longer answers, and
**redeploying the CLIENT fixes it**:

```
scripts/deploy-pages.sh          # re-asks the relay, rewrites bootstrap.json
```

Note *client*, not relay. The relay is fine; the stale address is on GitHub Pages.

**Why it fails at all, since the host name has not changed.** libp2p dials a multiaddr, not a
URL: `/dns4/<host>/tcp/443/tls/ws/p2p/<PeerId>`. The tail is a checked claim about who is
there — in the Noise handshake the node presents its public key and the dialler compares the
hash. So the page reaches the right host, TLS and WebSocket come up, and the handshake is
refused because the peer proved a different identity. Not *knocked at the wrong door*: right
door, different person. That check is also why nobody can put themselves in the middle.

**So the honest priority for this row is LOW.** This is a public relay. Its key signs nothing
of value and the node is replaceable by one command. The two exposures that mattered —
a visitor's own key, which is a person's identity on the fabric, and the libp2p keychain's
Let's Encrypt private key encrypted under an empty password — are closed already. This tier
came along because the rule the owner stated says *nowhere*, not *wherever it is expensive*.

**Still store the secret in a password manager before deploying.** Losing it costs one
`deploy-pages.sh` and a stale window, which is cheap and avoidable rather than free.

### What to say back

That the secret is set, and the `peerId` from `/self` — which must match the one captured
before the deploy.

---

## 9. One request that tells you whether the kill switch works — Phase 39, before any invite

| | |
|---|---|
| **Act** | Set `O2_ADMISSION_KEY`, then redeploy, then read `killSwitch` back off `/self` — see the 2026-09-07 amendment below, which replaces the single act this row was written for |
| **Cost** | The secret: none. The redeploy: none beyond what `36-RUNBOOK.md` act 2 already costs. The read: one request |
| **Why not an agent** | The read is safe but the fix is a deploy, and deployment is a separately-triggered gate by this project's own `DEMO-04` ruling |
| **Unblocks** | Phase 39 criterion 5, and the kill switch itself — which is the control the run is supposed to be able to fall back on |

**This is the most urgent row on this list, and it was found rather than expected.**

`refuseMisaddressed` refuses **every** write to an object whose own region is `null` — with any
key, correctly addressed or not. The deployed `/self` **as recorded on 2026-09-04** answers
`region: null`. If that still holds, the kill switch answers `409` to everything and the fabric
has no stop control at all, while every document says it has one.

**It was not asserted from that record.** Plan 39-06 stood a second local `workerd` with no
`O2_REGION` and watched a correctly-keyed halt refused twice, the body containing `serves no
region`, the object unmoved. What is unverified is only whether the **deployed** object still
reports `null` — a redeploy since then may have set it, and `36-RUNBOOK.md` act 2 is the act
that would have.

### What to run

```
curl -s https://o2-bootstrap.af-4a0.workers.dev/self | grep -o '"region":[^,}]*'
```

### What it means

| reading | verdict |
|---|---|
| `"region":null` | **STOP.** There is no kill switch. `36-RUNBOOK.md` act 2 lands before any invite |
| `"region":"<a name>"` | The precondition holds. Phase 39's criterion 5 exercise can proceed |

A criterion that exercises the switch **during** the run, which is what criterion 5 asks for,
is worthless if the switch cannot be thrown at all — and this is a control on the run's only
way to stop. Full working, with the six-step observation script and its five stop arms:
`.planning/phases/phase-39-the-public-run/39-KILL-SWITCH-DURING-RUN.md`.

### AMENDED 2026-09-07 — the reading was taken, and it is WORSE than this row expected

The `curl` above was run against the deployed object. **`"region":null`** — the stop arm holds,
and the fabric has no kill switch.

Then a second reading nobody had asked for. A `POST /admission` carrying no key, which writes
nothing and is refused before anything is parsed, answered:

```
401 this object has no operator key configured, so it has no operator — every write to the
    admission directive is refused, including this one
```

**Both halves are absent, not one.** Setting `O2_REGION` alone would have left the switch just as
dead, and the owner would have found that out on the second attempt. This row asked one question
and the answer needed two.

Measured the same hour, from the same object: `outboundStopStreams: 143` — the relay had already
carried 143 real connections for real people while unable to be stopped by anyone.

#### What was changed in the tree, so this cannot recur

The cause was not a forgotten flag; it was that **`deploy-hosted.sh` verified exactly what it
injected** — the version, and a PeerId that is stable by construction. The kill switch was
neither injected nor read back, so no deploy ever noticed. Three changes, all landed:

1. The region label is **derived from `worker.ts`'s `SERVED_BY`** — the same constant that decides
   which object receives the traffic — and injected on every deploy. There is no `--region` flag,
   because a flag is a thing that can be forgotten and forgetting it is the defect.
2. `O2_ADMISSION_KEY` and `O2_IDENTITY_SECRET` are **required before the deploy spends a request**.
   Missing either refuses the deploy and prints the command that fixes it.
3. `GET /self` carries a **`killSwitch` field** — `{ operable, reason }` — and the deploy reads it
   back off the node afterwards. A node that cannot be stopped fails the run, which in CI also
   stops `publish-client`: no client goes in front of visitors while the node behind it cannot be
   halted.

`describeKillSwitch` does not restate the two conditions; it **runs** `authoriseWrite` and
`refuseMisaddressed` — the same functions the write path runs — against the best input an operator
could supply. A restatement could drift from the gate; this cannot.

### ACT A IS DONE — 2026-09-07, and it corrected a claim this row made

**`O2_IDENTITY_SECRET` was NOT set either.** This row said it was, inferring it from `/self`
answering with a PeerId. The inference was wrong: `wrangler secret list --name o2-bootstrap`
answered **`[]`** — the deployed script held *no secrets at all*. The reading was controlled both
ways: a non-existent script name errors, and `wrangler deployments list` shows the real script with
a deployment dated 2026-08-28. That deploy **predates AUTH-07**, so the object never needed the
secret and the PeerId told us nothing about it. An absence needs a positive control, and the
inference had none.

Both secrets were generated with `openssl rand -hex 32` (256 bits each), stored, and uploaded.
Neither value passed through a command-line argument, a log, or this document.

#### Where they are kept

**The macOS login keychain of this machine.** Read either one back with:

```
security find-generic-password -s 'o2.services/cloudflare/o2-bootstrap' -a O2_ADMISSION_KEY   -w
security find-generic-password -s 'o2.services/cloudflare/o2-bootstrap' -a O2_IDENTITY_SECRET -w
```

Both items carry a comment saying what they are and what losing them costs. **Copy them into a
password manager that is backed up.** The login keychain is on one machine: it survives a reboot
and a logout, and it does not survive that machine. `O2_IDENTITY_SECRET` is the more dangerous of
the two to lose — without it the node cannot open its own sealed seed, and a node that mints a new
one is a node every peer holding the published address can no longer reach.

#### What that already changed on the LIVE object, measured

`wrangler secret put` applies to the running script, so this took effect without a code deploy:

| | before | after |
|---|---|---|
| `POST /admission` with the correct key | `401 this object has no operator key configured` | `409 this object serves no region` |
| `peerId` | `12D3KooWKm587fnGat5xncq9kaWUk4bN5gUJQiF4q8EwJnrb7rsz` | **unchanged** |

The refusal moved *past* the key check. **One half of the kill switch is closed; the other is the
region, and only Act B carries that.** The probe that measured it was addressed `halted: false`
deliberately, so an accepted write would have stopped nobody.

### ACTS B AND C ARE DONE — 2026-09-07, on the owner's instruction, and the switch was EXERCISED

`scripts/deploy-hosted.sh --live` ran the full gate first — typecheck, 176 files / 2978 tests, the
bundle build — then deployed version `c4e59198-d33f-4452-ba27-289cccb9e2e2`, rollback target
`5d31d045-3891-4d16-be94-beb63df54574`. The pre-flight reported both secrets configured. The
read-back:

```json
"admission":{"region":"bootstrap-us","halted":false,...}
"killSwitch":{"operable":true,"reason":"a halt addressed to \"bootstrap-us\" and presenting
              this object's operator key would be accepted"}
```

**The identity survived and the migration ran.** `/self` calls `identity()`, so the first read
after the deploy is what performed AUTH-07's migration — plaintext seed read, sealed under
`O2_IDENTITY_SECRET`, envelope re-read and compared byte for byte, plaintext deleted. The PeerId
came back `12D3KooWKm587fnGat5xncq9kaWUk4bN5gUJQiF4q8EwJnrb7rsz`, unchanged, which IS the proof
that the envelope opened to the same bytes. The relay journal also survived the eviction:
`inboundHopStreams` continued past 7 227 and `firstInboundHopStreamAt` is still 1788191433180.

#### The switch was then thrown, and thrown back

`operable: true` is the object's claim about itself, so it was checked against the object's
behaviour. Four writes against production, with live traffic on it (24.6 connection-seconds
accrued since the deploy):

| write | result |
|---|---|
| `halted: true`, addressed `bootstrap-us`, correct key | `200`, and `/self` reads `halted: true` |
| `halted: false`, same | `200`, and `/self` reads `halted: false` — **it moves both ways** |
| `halted: true`, addressed `bootstrap-eu`, correct key | `409 this write is addressed to region "bootstrap-eu" and this object serves region "bootstrap-us"` |
| `halted: true`, addressed `bootstrap-us`, wrong key | `401 the X-O2-Admission-Key header does not match` |

Final state: `halted: false`, `note: ""`. The halt window was seconds against a 30 000 ms client
poll, so most likely no tab ever read it; a tab that did paused admitting and resumed on its next
poll, which is the designed behaviour rather than a mishap.

**This is the first deployed reading RUN-02 has ever had.** Every prior measurement was local
workerd.

#### One thing this deploy could NOT check, recorded rather than left to be discovered

The version read-back compared `2.0.0-rc.12` against `2.0.0-rc.12` and passed **trivially**: the
root manifest was not bumped, so the new build carries the same version string as the one it
replaced. What actually proves the new build landed is the `killSwitch` field, which the previous
build did not have. A deploy of a *changed* build under an *unchanged* version string is invisible
to that check — it is a real gap in `deploy-hosted.sh`, not a problem with this deploy, and closing
it means either bumping the version per deploy or reading something the build changes.

### To throw the switch for real

```
KEY="$(security find-generic-password -s 'o2.services/cloudflare/o2-bootstrap' -a O2_ADMISSION_KEY -w)"
curl -X POST https://o2-bootstrap.af-4a0.workers.dev/admission \
  -H "X-O2-Admission-Key: $KEY" -H 'Content-Type: application/json' \
  --data '{"region":"bootstrap-us","halted":true,"versions":"all","since":null,"note":"why"}'
```

Set `halted` back to `false` to resume. Tabs pick it up within one 30 s poll. `versions` takes a
list instead of `"all"` to stop only certain client builds.

### What it means

| reading of `/self` | verdict |
|---|---|
| `"operable":true` | The switch exists. **This is the current state.** |
| `"operable":false` | **STOP.** `reason` names which half is missing. Do not invite anyone |
| no `killSwitch` field at all | An older build is serving — the deploy did not land |


---

# The run, as a sequence

Rows 10 to 14 are the public run, and they are an **order** rather than a menu. Each one is
blocked by the one above it, and two of them are ordered for a reason that costs something if it
is ignored.

| # | act | why it sits here |
|---|---|---|
| 10 | rule on what a peer may announce about its machine | must precede 11 — the release re-asks every returning visitor **once regardless**, and a decision taken after it costs a **second** re-ask of a cohort that is spendable once |
| 3c | **RULED 2026-09-16: one provider, and the lower ceiling accepted with it.** `independent` is unreachable until a second provider exists; the strongest label is `single-issuer` | **Done.** No longer gates 3b — see §3c |
| 3b | **DONE 2026-09-17 — `O2_MAX_ISSUED_PER_WINDOW` = 600 per hour.** The live node reports `enrolment.issues: true` with that number, and the release path now carries the value so a deploy cannot silently drop it | **Done.** No longer gates 11 — see §3b |
| 11 | **DONE 2026-09-17 — `v2.0.0-rc.14` deployed and read back.** The node reports its own version, the kill switch is operable, and the client is published carrying `enrollmentProvider` | **Done.** **Row 13 is now the next act in this sequence** — see §11 |
| 12 | the Telegram remainder | a device that participates once is a cohort spent once |
| 13 | the pre-invite funnel reading | must come after 11 and before 14 — criterion 2 asks for a reading whose **timestamp precedes the invite** |
| 14 | the first invite, in stages | everything above is its gate |

Row 15, the mid-run kill-switch exercise, happens **inside** 14, at a stage boundary.

---

## 10. What a peer may announce about its machine — `BENCH-06`

> **RULED 2026-09-28 — route (b). The page's promise does not move and nobody is re-asked.**
> Owner's words: *"peer id выводится из ключа? он — хэш? публикуй, пофигу. Это не IP address,
> не email, не имя владельца, не PII."*
>
> **The question was settled by running it, and the answer is the opposite of the usual
> assumption: a peer id is not a hash.** For an Ed25519 key libp2p uses the `identity`
> multihash — code `0x00`, no hashing — so the 36-byte digest is a four-byte protobuf header
> followed by the 32-byte public key **verbatim**, and `publicKeyFromProtobuf` recovers the
> identical key from the peer id alone. `12D3KooW…` *is* the public key, base58-encoded. An RSA
> key would be sha256'd because it exceeds the 42-byte identity limit; this project generates
> Ed25519 (`visitor-key.ts:19`).
>
> So publishing a peer id publishes a public key that was generated in the visitor's own
> browser and is attached to no name, no address and no network address. The owner's reading
> holds on the measurement, not just on the intent.
>
> **What gets published: the distinct-peer count, as a pair of bounds.** The key persists in
> IndexedDB and is per **origin**, so ten tabs on one laptop are one peer id — distinct peer
> ids count browser profiles, which over-count machines, while countries under-count them.
> Published as bounds they bracket the real number honestly, at no disclosure cost.
>
> **One property the next reader is owed.** A peer id is stable per origin, so a published
> *list* of them would let anyone link one participant's activity from stage to stage —
> pseudonymous rather than anonymous. This ruling permits publishing them; the criterion needs
> only the count. **RULED 2026-09-28: no list — the count only.** And the shape of what exists
> already enforces it rather than leaving it to somebody's memory: the funnel journal is a single
> key overwritten in place whose only dimension is `country` (`funnel-journal.ts:64,280`), so there
> is nowhere for a per-visitor identity to accumulate, and the count itself comes from
> `distinctParticipants(outcome.executedBy)` over a `ReduceOutcome` rather than from any store. A
> published list would have to be built on purpose.
>
> `BENCH-06`'s distinct-machine half therefore stays unmeasured **by decision** rather than by
> omission. That is a different sentence from the one the row used to carry, and the honest one.


| | |
|---|---|
| **Act** | Choose one of the three routes in `39-PARTICIPANT-COUNT.md` § 3 |
| **Cost** | Route (a) costs a disclosure version bump and a re-ask. Routes (b) and (c) cost nothing and leave the distinct-machine half unmeasured |
| **Why not an agent** | It changes what the page promises a visitor. `packages/browser/src/disclosure.ts:241` promises *"no identifiers beyond the key named below"*, and that promise is the thing being widened |
| **Unblocks** | Criterion 4's distinct-machine half, partially — the rest waits on the run itself |

**The ordering this row used to ask for has EXPIRED — corrected 2026-09-28.** It read: *"Decide
this BEFORE row 11. The release cut re-asks every returning visitor once whatever you choose, so a
decision taken now rides a re-ask that is already owed."* That was true while the published page
lagged the tree's `DISCLOSURE_VERSION`. It stopped being true on **2026-09-07**, when a publish
built from `779443e` carried version `'8'` — the tree's own value — and three releases since have
kept it there. There is no owed re-ask left to ride.

**So route (a) is no longer the cheap option it was, and that is the whole change to this
decision.** It now costs a fresh re-ask of a few hundred people who will grant it once, rather
than riding one they were owed anyway. Route (b) still costs nothing. Nothing about the choice is
urgent any more; what was urgent was a window that is closed.

One correction worth carrying into the choice, because it changes what the cheap route buys: a
browser peer id is per **origin**, not per tab. Ten tabs on one laptop are one peer id, so
distinct peer ids already count distinct browser profiles rather than tabs — much closer to a
machine count than this row originally assumed. Published as a pair of bounds (profiles
over-count, countries under-count) it brackets the real number honestly and costs no disclosure
change and no extra byte on the wire.

**Answered 2026-09-28: (b).** Nothing further is owed on this row.

---

## 11. Cut the release — the disclosure gate

> **DONE AGAIN 2026-09-28 — `v2.1.0-rc.2` is deployed, and the read-back was taken in full.**
> `GET /self` answers `version: 2.1.0-rc.2`, `enrolment: {maxIssuedPerWindow: 600, issues: true}`
> and `killSwitch.operable: true`, and the object kept its PeerId
> `12D3KooWKm587fnGat5xncq9kaWUk4bN5gUJQiF4q8EwJnrb7rsz` across the deploy. On the published
> bundle `assets/index-KIkEkfAC.js` both greps read `1`, the positive control included, so the
> instrument was reading the bundle rather than returning zero for having read nothing.
> `gh-pages` is at `83f4188`, built from `6da6e735`.
>
> **The issuance budget was carried rather than dropped, and the mechanism is worth naming**:
> `deploy.yml:91` passes `vars.O2_MAX_ISSUED_PER_WINDOW` (set to `600`) into
> `scripts/deploy-hosted.sh`, which **refuses the deploy** rather than silently switching
> issuance off when it is absent. A release cannot quietly turn enrolment off.
>
> **Row 10's ordering was not spent by this release either, measured the same way as below.**
> `packages/browser/src/disclosure.ts` is byte-identical between `v2.1.0-rc.1` and
> `v2.1.0-rc.2` and `DISCLOSURE_VERSION` is still `'8'`, so no stored consent was invalidated
> and nobody was re-asked. **What does NOT follow, and was written here anyway a few hours
> before being corrected: that row 10's decision still rides an unspent re-ask.** It does not.
> The owed re-ask was a consequence of the published page lagging the tree's version, and the
> publish caught up on 2026-09-07 — see the correction in the block below, which this one
> repeated instead of checking. Route (a) of row 10 now costs a **fresh** re-ask of the whole
> cohort, not a free ride on one already owed.
>
> **This block had been stale for four days before it was written.** It said `v2.0.0-rc.14`
> was the deployed version while `v2.1.0-rc.1` had been deployed on 2026-09-24. The reading
> below is kept, dated, because its reasoning about row 10 is what this one reuses.

> **DONE 2026-09-17 — `v2.0.0-rc.14` is deployed, and the read-back below was taken.**
> The node answers with the version that was deployed, `killSwitch.operable` is `true`, and the
> published client's `bootstrap.json` carries an `enrollmentProvider` — which it had never
> carried before, because the previous build predated enrolment entirely. Both greps in the
> read-back returned `1`, including the positive control, so the instrument was reading the
> bundle rather than returning zero for having read nothing.
>
> **The ordering against row 10 was NOT lost, and that is measured rather than assumed.** This
> row's own "Waits on" said rows 10 and 3b, and 10 is still unruled — so the naive reading is
> that the release spent the re-ask row 10 was counting on riding. It did not:
> `packages/browser/src/disclosure.ts` is byte-identical across `v2.0.0-rc.13..v2.0.0-rc.14`
> and `DISCLOSURE_VERSION` stayed `'8'`, so no stored consent was invalidated and no visitor
> was re-asked.>
> **CORRECTED 2026-09-28, and this sentence was a non-sequitur rather than a stale figure.**
> "`disclosure.ts` is unchanged between two releases, so nobody was re-asked" is true and was
> measured correctly. "Therefore the re-ask row 10 was counting on riding is still owed" does
> **not** follow from it. That re-ask existed only while the PUBLISHED page lagged the tree's
> `DISCLOSURE_VERSION`; once the publish caught up, there is no owed re-ask to ride, and a
> release that keeps the version steady re-asks nobody — which is the opposite of one waiting
> to be spent. **The publish caught up on 2026-09-07 at the latest**: `gh-pages` commit
> `12871d0` was built from `779443e`, where `DISCLOSURE_VERSION` was already `'8'`, and the
> live page carries version 8's headline word `passphrase` seven times in `index.html`.
> So this block was already wrong the day it was written, and row 10's cheap window had
> closed ten days earlier.
>
> **What this row does NOT mean.** Nothing has been sent to anybody. The doors are open and the
> funnel has seen development traces only. Row 13 — one timestamped funnel reading — is the next
> act in the sequence, and it is unblocked now rather than waiting on anything.

| | |
|---|---|
| **Act** | `scripts/deploy-hosted.sh --live`, then `scripts/deploy-pages.sh --live` |
| **Cost** | **Money, on an account with no hard spending ceiling** — Cloudflare's own wording for budget alerts is *"informational only. It does not cap your usage."* |
| **Why not an agent** | `DEMO-04`'s ruling makes deployment a separately-triggered gate, never an automatic consequence of a phase completing |
| **Waits on** | Nothing — done 2026-09-17. It had waited on rows 10 and 3b; 3b was done the same day, and the block above measures why row 10 being open cost nothing |

Carry the issuance budget through the deploy — `O2_MAX_ISSUED_PER_WINDOW=<n> scripts/deploy-hosted.sh --live`.
A deploy replaces the Worker's vars, so a budget set by an earlier standalone deploy would be
dropped by this one. The script refuses rather than doing that silently, and names the variable.

**Read back, with its positive control, because an absence needs one.** Find the bundle:

    curl -s https://o2alexanderfedin.github.io/o2.services/ | grep -o 'assets/[a-zA-Z0-9._-]*\.js'

then on that bundle:

    grep -c "What does this page report about my visit"   # expect 1 — the telemetry ground question
    grep -c "This page can use your processor"            # expect 1 — the control that proves the grep sees the bundle

**Both read `1` today**, on `assets/index-Wa6lCgcZ.js`, measured 2026-09-10. An earlier version of
this row told you to grep for *"your permission, and nothing else"* and expect `1`; that needle is
**retired**. It is version 6's wording and the tree is on version 8, so it reads `0` on a page
that is perfectly current — an absence that means a sentence was rewritten, not that it is
missing. That is the exact mistake the funnel row in `39-GO-NO-GO.md` records being made once.

Also read `GET /self`: `version` must be the one just deployed, and `enrolment.issues` must be
`true` if you set a budget.

**What to say back:** the two grep counts, the version `/self` reports, and `enrolment.issues`.

---

## 12. The Telegram remainder — `RUN-06`

| | |
|---|---|
| **Act** | Per device, one iOS and one Android: open the real link from a real Telegram message, let the node start, then **switch away from Telegram while the phone stays awake and the screen is on**, wait one minute, come back |
| **Cost** | None. Not a disclosure event — the link is already public |
| **Why not an agent** | Criterion 1 rejects a green obtained from a spoofed user-agent by name. The check *is* the engine |
| **Unblocks** | `RUN-06`, and with it criterion 1's gate |

Record four answers per device: (1) is the node still connected on return; (2) if not, does it
reconnect without a reload; (3) did the tab's own indicator survive; (4) reload once — is consent
remembered?

`38-DEVICE-OBSERVATIONS.md` already covers a **sleeping** phone waking. What is missing is
backgrounding while the device stays awake, which is the ordinary case.

**What means no-go:** a device on which the node neither survives nor reconnects. That is a cohort
that participates once.

**What to say back:** the four answers, per device.

---

## 13. The pre-invite funnel reading — criterion 2's evidence

| | |
|---|---|
| **Act** | `curl -s https://o2-bootstrap.af-4a0.workers.dev/funnel` and paste the whole response, with a UTC timestamp, into `39-PRE-INVITE-READING.md` |
| **Cost** | None |
| **Why not an agent** | It must be taken **after** row 11 and **before** row 14, and only you control that ordering |
| **Unblocks** | Criterion 2 |

Criterion 2 asks for a funnel *"reporting live at the moment the first invite is sent, observable
in its own record with a timestamp preceding the invite — not stood up afterwards from stored
events."* A reading taken before the release is a reading of a different build; one taken after
the invite is the thing the criterion refuses. Hence the position.

Check `schemaDigest` reads `3911527f1a04abee`. A different digest means the schema moved and every
between-stage comparison would be against a different shape.

**AMENDED 2026-11-23 (47-GAPS B23, owner ruling):** the schema moved before any invite, by ruling. It gained the hosted runtime's name and version (each capped at 15 characters) and a fourth question, so a fresh object now reads `schemaDigest` `9a4ce5787b8c6e66`. An object that banked a record before the redeploy keeps the digest that record was written under, `3911527f1a04abee`, because the journal never rewrites a stored digest. Both are this build. Whichever one the pre-invite reading records is the one that must not move afterwards.

**What to say back:** the file is written, and the digest matched.

---

## 14. The mid-run kill-switch exercise — criterion 5

| | |
|---|---|
| **Act** | The six steps in `39-KILL-SWITCH-DURING-RUN.md` § 3, at a stage boundary during the run |
| **Cost** | A deliberate, brief, **cohort-global** halt — production has one region today, so there is no such thing as halting a slice of it |
| **Why not an agent** | It is an operator-key write to production |
| **Unblocks** | Criterion 5 |

**The un-halt is part of the act**, not a follow-up. The exercise is not complete until the fabric
is admitting again and that has been read back.

**What means stop:** no observed transition within three poll intervals; or the status page and
`/self` disagreeing; or a keyless write succeeding. Any of the three means the control is not
doing what it reports, and the run pauses rather than continuing with a switch nobody has seen work.

**What to say back:** the observed window in milliseconds, and the final `halted` value.
