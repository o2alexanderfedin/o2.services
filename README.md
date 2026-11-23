# o2.services — P2P Native Cloud

A peer-to-peer compute fabric that runs untrusted code safely on volunteer and
enterprise nodes, moves code to data instead of data to code, and keeps each
owner's data pinned to their own device.

The node agent is TypeScript + WASM, so the same build runs unmodified in a
browser tab, in Node.js, or embedded in a host application — which makes every
visitor to a web page a potential compute node.

**Live:** <https://o2alexanderfedin.github.io/o2.services/>

Built by [Alexander Fedin](https://linkedin.com/in/alex-fedin).

Sole authorship is deliberate rather than incidental — pull requests are triaged and
merged only by an owner ruling naming the author, and absent one any fix is implemented
independently of the reported diff, so that provenance for the later relicensing track is
preserved by one person holding it. **One ruling has been made, on 2026-09-27**, for two
documentation files by an external author; see `CONTRIBUTING.md` for its scope and its
cost. Saying who holds provenance makes the claim checkable rather than merely stated.

> That page is a real node, but it cannot join anything on its own and it says so.
> A browser cannot accept incoming connections, so two tabs need a publicly
> reachable [Circuit Relay v2](https://github.com/libp2p/specs/blob/master/relay/circuit-v2.md)
> peer to exchange WebRTC signalling, and GitHub Pages runs no server process.
> Supply one with `?relay=<multiaddr>`.
>
> **CORRECTED 2026-09-27, and the correction itself re-measured a day later.** This read
> *"The deployed bundle predates Phase 9 — the consent gate, the running bar and the
> colouring job are in this repository but not on that URL."* All three are on that URL, and
> Phase 9 merged on 2026-07-27 — two months before the publish that was live when this was
> written. The durable citation is the publish commit: `gh-pages` carries *"Publish the
> browser client built from `6da6e735` — verified against node `2.1.0-rc.2`"*.
>
> **The first version of this correction counted lines in the deployed `index.html`, and the
> count went stale inside a day** — fifty-seven mentions of `colouring` became fifty-one at
> the next publish, with the claim's substance untouched. A number about a build artifact
> cannot stay true across builds, so it is replaced here by the thing that can. Republishing
> is still a deliberate human act, and the link that used to sit here pointed at a
> `## Disclosure` section this file does not have: see [Deployment](#deployment).

---

## Core value

**Usable capacity grows super-linearly with the user base, without any raw data
leaving its owner's device.**

Stated as a falsifiable claim: a map/reduce job must distribute across N
independently-owned nodes, return a result whose integrity is demonstrable, and
demonstrably never move the underlying data off the owner's node.

### What "demonstrable integrity" means precisely

Sovereignty and N-version verification **cannot both apply to the same task** —
pinning data to one node removes the second independent executor. The system
therefore splits the claim rather than blurring it:

| Data | Integrity mechanism |
| --- | --- |
| Public / shared | Full N-version redundant execution with commit–reveal, ≥1 replica backbone-anchored |
| Sovereign (owner-pinned) | Map is **owner-attested**; the aggregation *over* contributions is verified |

Plainly: *the owner's contribution is trusted; the aggregation over contributions
is verified.* The sovereignty claim itself is carried by an egress manifest and a
coverage report, not by a quorum.

---

## Quick start

```bash
git clone https://github.com/o2alexanderfedin/o2.services.git
cd o2.services
npm install          # Node 24 LTS is specified; 23.x works but prints EBADENGINE
```

Run a seed on your own machine and open the URL it prints — including from a
phone on the same network:

```bash
node packages/node/src/bin/seed.ts
```

It prints a `.local` URL and a QR code. The page asks its own origin which relay
to dial, so nothing needs configuring.

### Other entry points

| Command | What it does |
| --- | --- |
| `node packages/node/src/bin/seed.ts` | Seed node: relay, rendezvous, and serves the demo page |
| `node packages/node/src/bin/agent.ts` | Headless node agent. Takes `--owner-id`, `--can-execute-sovereign` |
| `node packages/node/src/bin/bench.ts` | Benchmark harness |
| `npm run build:demo` | Builds the static browser bundle. Builds only — it publishes nothing |
| `npm test` | Full suite (~5 min; the AOT tests really do drive Docker) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run aot:lift` | native → WASM ahead-of-time translation CLI |

---

## Architecture

Eight workspace packages. The split exists so the kernel stays portable and every
environment-specific concern lives at an edge.

| Package | Role |
| --- | --- |
| `@o2/core` | The portable kernel — executor, determinism gate, verifier, job submission, placement, sovereignty guard. No network, no filesystem, no DOM |
| `@o2/net` | Wire protocol, RPC, the `serveAgent` hook contract, egress guard |
| `@o2/libp2p` | libp2p transport adapter |
| `@o2/node` | `FabricNode`, the three `bin/` entry points, filesystem blockstore |
| `@o2/browser` | `BrowserNode`, consent gate, IndexedDB blockstore, the demo page |
| `@o2/aot` | native → WASM translation pipeline (elfconv), ABI router |
| `@o2/bench` | Benchmark harness, statistics, reporting |
| `@o2/demo` | Demo workloads |

**The kernel is byte-identical across environments.** The same job runs in one
Node process, across two OS processes over TCP, and between two browser tabs over
WebRTC, with only adapters swapped.

### Constraints that shaped the design

These are measured or documented facts, not preferences. Several were discovered
the expensive way.

- **Browser→browser is WebRTC, and only WebRTC.** There is no alternative and no
  fallback. Every browser peer needs a reachable Circuit Relay v2 server to be
  dialable at all.
- **The relay is a signalling channel, not a data path** — and the two figures that
  used to be quoted here as verified defaults were re-measured on 2026-08-24 against
  a relay this project runs, with both moving. **The data limit counts BOTH
  directions**, so the `131072` default gives a symmetric request/response 64 KiB
  each way rather than 128 KiB, and the cut lands on the same byte whether it is
  written in sixteen chunks or one. **The duration limit was not observed at all**:
  a relayed connection held 206 s through ten pings with no cut, reproduced, while
  `conn.limits` reported no limits and the data limit was being enforced. The
  asymmetry is recorded and not explained. What survives is the conclusion, on the
  64 KiB reading rather than the 128 KiB one. 15 concurrent reservations is
  unamended. These are defaults **of the relay server**, so an operator running one
  sets them; read as facts about the fabric they are wrong twice over.
- **The browser mesh cannot carry bulk data.** WebRTC caps messages at 16 KiB in
  js-libp2p; Chromium closes the channel above 256 KiB and will not reassemble
  Firefox's fragments. Partials stay small; artifacts fetch over an IPFS gateway.
- **Determinism is a property of the published artifact, not a runtime setting.**
  V8 exposes no NaN-canonicalization and no relaxed-SIMD control — verified
  against `node --v8-options`. Both must therefore be settled at publish time.
- **`WebAssembly.instantiate` is the sandbox.** There is no host-import allow-list,
  by decision — the engine already refuses and names the offending import.
- **The kernel never requires `crypto.subtle`.** A LAN origin is not a secure
  context, and the demo has to work on a phone on your own network.
- **elfconv's exit code is never trusted.** It exits `0` on binaries it could not
  fully translate — 174 unrecovered addresses on a hello-world. The driver measures
  the produced module instead.

---

## Status

**Current milestone: v2.1 — Run Somebody Else's Lambda**, status `planning` in
`.planning/STATE.md`. Its one planned phase so far, Phase 46 ("A Module Declares Its
Reach, and the Data Decides"), is complete and verified 6/6.

The milestone before it, v2.0 "Open the Doors", closed 2026-09-17 by owner ruling at
29 of 38 milestone requirements. Its own closing document opens with the sentence this
section owes the reader before any other number does:

> **The doors are open and nobody has walked through them.**

The hosted tier is deployed and the browser client can reach it, but that milestone's
other half — a real scaling curve across hundreds of independently-owned devices on
the public internet, which is this project's stated Core Value — was not taken, and
closing the milestone did not take it. No invitation has been sent to the tester
cohort; that is unspent. See `.planning/milestones/v2.0-SHIPPED.md`.

Requirements ledger, counted from `.planning/REQUIREMENTS.md`'s own checkboxes:
**131 closed, 13 open.**

v1.1 ("Wire What Was Built", shipped 2026-08-18 at 15 of 15 phases) was measured
against how many of v1.0's capabilities were built but never called by a runnable
program. That count is not tracked any more — it retired with the milestone it
measured. The nearest live figure today is a different metric entirely:
`ORPHAN_MODULE_CEILING` in `packages/node/src/reachability-guard.node.test.ts`, which
bounds unimported production **modules**, not capabilities, and must not be read as a
continuation of the old count.

### What is demonstrated

- A redundant, verified map job running in one Node process, in a browser, and in
  a Worker.
- The same job across two OS processes over real TCP + Noise + yamux, with the
  kernel unchanged.
- Two browser tabs completing a 2×-redundant job over a **direct** WebRTC
  connection, with the relay proven out of the data path.
- An iPhone running Safari and a laptop running Chromium completing the same job
  over direct WebRTC.
- IndexedDB and filesystem blockstores producing identical CIDs.
- 16 browser peers holding relay reservations simultaneously.
- A real elfconv-translated artifact executing against the WASI executor, ABI
  verified: 23 WASI imports, `_start` and `memory`, every import answered.
- Sovereign data pinned to its owner: a job whose input never leaves the owning
  node, with an egress manifest recording what crossed the wire.
- **Code that runs only if a trusted key vouched for it.** Modules resolve through
  a signed name→CID mapping; an unsigned or wrongly-signed one is refused *before
  the bytes are fetched*, shown by finding the node's block directory empty after a
  refusal — read from a separate process, not inferred.
- **Tasks that carry their own permission.** A dispatched task presents a chain of
  delegation rooted in the data owner's key, and the receiving node verifies it
  before instantiating anything.
- **Results merged up a derived tree** across eight and nine spawned processes,
  matching a single-machine reference byte-for-byte.
- **Nodes with cryptographic identities of their own**, enrolled with a provider
  and verifiable by other nodes **offline** — proven with the authority process shut
  down and asserted dead, so nobody could have been consulted.
- **Browser tabs enrolled on identical terms**, including on a plain-HTTP LAN
  origin where WebCrypto is unavailable.
- **V8's own WASM code cache, not just the streaming compiler.** A gateway-served
  artifact writes a `wasm.SerializeModule` entry on its first load and reads it
  back through `wasm.GetNativeModuleFromCache`, `wasm.Deserialize` and
  `wasm.CompilationAfterDeserialization` on the second, through the raw platform
  API and the shipped loader alike (AOT-05). An earlier reading of no cache entry
  was a fixture defect — a synthetic module whose functions called nothing never
  produced enough top-tier code to cross V8's caching threshold — not a fact about
  the loader or the engine.
- **A spawned agent accepting a peer it dialled, not only refusing a forged one.**
  `bin/agent.ts --peer-addr` connects one process to another over a real process
  boundary and `PeerVerifier` reaches a verdict on it; the accepting node fetches a
  block only the dialled peer holds, and a node that refuses the same peer cannot
  fetch it, so the identical task fails (AUTH-02).
- **Parallel speedup, measured on one host.** N node identities run as N spawned
  operating-system processes rather than N objects sharing one event loop, and
  makespan moves 1591.1 ms to 590.0 ms from N=1 to N=8 — a measured 2.70×
  (BENCH-07). Speedup across machines that do not share a scheduler is a separate,
  still-open claim; see below.

### What is explicitly *not* demonstrated

The project distinguishes **descoped** from **satisfied**, and **unmeasured** from
**met**. These are recorded as unmet:

- **A map/reduce job across independently-owned devices on the public internet,
  at scale.** The hosted relay is deployed and dialable — a Cloudflare Durable
  Object holding one PeerId across evictions since 2026-08-27, see Status — so the
  precondition this bullet used to name is met. What is missing is the run itself:
  no invitation has gone out to the tester cohort (RUN-01, RUN-07), so this
  project's stated Core Value has been exercised past one LAN in owner-observed
  form only, never measured at scale.
- **Distinct-machine benchmarking, and the parallel speedup that would ride on it
  (BENCH-06).** Every published curve — including the process-per-node one above
  that measures real operating-system parallelism — still runs on one host: one
  CPU, one V8 and one libc hold constant the exact variables a distinct-machine
  measurement exists to expose, so contention is measured and divergence is not.
  No curve yet shows parallel speedup across machines that do not share a
  scheduler. The gate is not hardware: the owner's tester cohort spans continents
  and is ready as soon as there is something to give it access to. Named closer:
  Phase 39 criterion 4 (RUN-01, RUN-07).
- **Cross-machine reproducible CID (AOT-03).** Repeated lifts on one host are
  byte-identical; two lifts on two separate hosts have never been compared, and
  `CROSS_MACHINE_BLIND_SPOT` stays on every artifact — Phase 10 found the blind
  spot structural, an address-order-dependent hash map inside elfconv's own
  register promotion, not configurational. The second host is obtainable — a
  GitHub-hosted `aarch64` runner, wired and guarded in
  `.github/workflows/aot-cross-host.yml` — and dispatching it is an un-run owner
  act, not an unmet hardware need. **CORRECTED 2026-09-27** — this read *"a push to a
  public repository"*, and no push is involved: the workflow's only trigger is
  `workflow_dispatch`, it is already present on the default branch, and GitHub lists it
  as active. Dispatching it is one command against a workflow that is registered and
  waiting, and it is the owner's to run for the reason `.planning/OWNER-ACTIONS.md` §7
  gives in its own words — it *runs against* a public repository, which is not the same
  sentence as a push to one.
- **A cost on creating fake identities.** Enrollment is rate-limited two ways — a
  cap per user key and a separate aggregate cap per provider per window, held in a
  ledger durable enough to survive a provider restart — but nothing in an
  enrolment request is scarce: a fresh user key is one `ed25519.keygen()`, and
  twenty distinct ones were issued with none of them slowed down. So the
  hundredth fake identity costs an attacker what the first did. Rate-limiting is
  measured; cost is not, and the difference is recorded rather than blurred.
- **Distribution of large lifted artifacts.** A visitor can bring a CID and have
  the page fetch, verify and store the bytes over a real HTTP path — but every
  fetch exercised so far serves one of the two small bundled demo kernels, not
  the elfconv-lifted native program, which is 5.40 MiB at its smallest and stays
  either bundled into the demo bundle or read straight off local disk in every
  fixture that touches it. Nothing has yet moved that artifact between two
  processes that did not already hold it. Content addressing says whether the
  bytes are right, never whether anyone still holds them.

---

## Testing

```bash
npm test              # everything
npm run typecheck     # tsc --noEmit
```

Vitest runs **five** projects from one config — `node`, `aot`, `browser` (Playwright:
Chromium, Firefox, WebKit), `e2e`, and `perf` (gated behind `O2_PERF=1`) — over the
same test files where applicable. Test suffixes are load-bearing:
`*.node.test.ts`, `*.browser.test.ts`, `*.e2e.test.ts`, `*.perf.test.ts`.

**`aot` is routed by PATH rather than by suffix, and it is a lane rather than a
subset.** It takes `tools/**/*.node.test.ts` at `fileParallelism: false`, so a
`.node.test.ts` file under `tools/` runs there and not in `node`. Run it alone: the
eleven container specs it holds competed inside the `node` project and a full sweep
lost five of them at once. Separated, the two lanes are both faster and greener than
the combination.

Select a project explicitly (`vitest run --project node`). A bare path filter fans
out across all five and is far slower than it looks.

**The `e2e` lane needs `turnserver` (coturn) on `PATH`.** `turn-end-to-end` and
`turn-fallback` start a loopback coturn and fail, not skip, when it is absent. With
Homebrew: `brew install coturn`. With no Homebrew, build it from source into a
private prefix, and install nothing system-wide (done on 2026-11-21 with coturn
4.19.2, OpenSSL 4.1.0 and libevent 2.1.13-stable):

```bash
PREFIX=$HOME/.local/coturn        # any directory you own
# OpenSSL (release tarball from github.com/openssl/openssl/releases)
./Configure --prefix=$PREFIX --openssldir=$PREFIX/ssl --libdir=lib no-shared no-tests \
  && make -j8 && make install_sw
# libevent (release tarball from github.com/libevent/libevent/releases)
PKG_CONFIG_PATH=$PREFIX/lib/pkgconfig CPPFLAGS=-I$PREFIX/include LDFLAGS=-L$PREFIX/lib \
  ./configure --prefix=$PREFIX --disable-shared --disable-samples && make -j8 && make install
# coturn (tag tarball from github.com/coturn/coturn/releases)
PKG_CONFIG_PATH=$PREFIX/lib/pkgconfig CPPFLAGS=-I$PREFIX/include LDFLAGS=-L$PREFIX/lib \
  ./configure --prefix=$PREFIX && make -j8 && make install
PATH=$PREFIX/bin:$PATH npx vitest run --project e2e
```

The lane is green only while that prefix is on `PATH` for the run.

Multi-node tests come in three shapes: in-process over a memory transport for
determinism, real OS processes spawned via `spawn(process.execPath, …)` for
genuine cross-process behaviour, and Playwright browser contexts for real WebRTC.

**Testing standard:** same machine, different browsers, browser contexts, or OS
processes. "A second machine" is not a blocker on any criterion in this project.

**Nine guard suites** protect constraints that are easy to erode silently, and
`scripts/cheap-guards.sh` runs all of them on every commit: `vocabulary`,
`disclosure-gate`, `purity`, `mutation-guard`, `slow-specs`, `state-frontmatter`,
`requirements-ledger`, `acceptance-traceability` and `reachability-guard`. A
failure there is a finding about the staged tree, not flake.

---

## Deployment

**A deploy spends money on an account with no hard spending ceiling**, so it is a
separately-triggered act rather than something a merge can cause.

**CORRECTED 2026-09-27.** This paragraph read *"no deploy workflow file may exist in
this repository at all — absent, not disabled"* and had been false for a month.
`.github/workflows/deploy.yml` exists, on `develop` and on `main`, and its own first
line says what it is: the one file in the repository that spends money. The absence was
only ever a **proxy** for the real claim, and the proxy was replaced on 2026-08-27 by
owner ruling so the claim could be checked directly instead.

What is enforced now, by `disclosure-gate.node.test.ts`:

- A workflow that deploys is found by **content**, so renaming it or moving the
  directory does not hide it from the rule.
- It may not fire on `push`, on `pull_request`, or on a `schedule`, and its trigger must
  require a human act. `deploy.yml`'s is `release: types: [published]`.
- **Why `release:` and not `on: push: tags:`** — both fire on a tag, but a tag filter
  widens into `branches: ['**']` in a two-word diff that reads like a widening rather
  than a change of kind. A `release:` trigger cannot be widened that way, so the human
  act is structural rather than remembered.
- The dry-run build stays out of the deploy definition, so CI may still build.
- No `package.json` script publishes, root or workspace, and none is named `deploy`.
- Each publish-command pattern is itself proved live: it must match every command it
  claims to catch and leave the commands that publish nothing alone.

`build:demo` builds and publishes nothing. Deployment remains a separately-triggered
human act — now because a trigger is checked rather than because a file is missing.

---

## Documentation

| Document | Contents |
| -------- | -------- |
| [P2P Native Cloud — Master Architecture Design](docs/p2p-native-cloud-design.md) | Part I: the execution substrate (native→WASM AOT, artifact caching). Part II: the P2P fabric (trust topology, scheduling, map/reduce, sovereignty). |
| [CLAUDE.md](CLAUDE.md) | Verified technology stack, version compatibility matrix, and the constraints above with their evidence. |

---

## Development

This project uses [git-flow](https://github.com/nvie/gitflow) (v0.4.1).

| Branch      | Purpose                 | `git flow` subcommand |
| ----------- | ----------------------- | --------------------- |
| `main`      | Production releases     | —                     |
| `develop`   | Development integration | —                     |
| `feature/*` | New features            | `feature`             |
| `release/*` | Release preparation     | `release`             |
| `hotfix/*`  | Production fixes        | `hotfix`              |
| `support/*` | Long-lived support      | `support`             |

`bugfix/*` is also accepted by the hook, but has no `git flow` subcommand in
v0.4.1 — create it manually, or upgrade to
[gitflow-avh](https://github.com/petervanderdoes/gitflow-avh)
(`brew install git-flow-avh`) which adds `git flow bugfix`.

`main` and `develop` are protected by a `pre-commit` hook — direct commits are
rejected. All work goes through a branch:

```bash
git flow feature start <feature-name>
# make changes, commit
git flow feature finish <feature-name>
```

### Hook installation

Git hooks live in `.git/hooks/` and are **not** cloned. After cloning, install the
branch-protection hook:

```bash
./scripts/install-hooks.sh
```

---

## License

**[AGPL-3.0-or-later](LICENSE)** by default — free to use, modify and
redistribute — **or a [commercial licence](LICENSE-COMMERCIAL.md)** for anyone
who cannot accept AGPL §13. The AGPL applies automatically; you sign nothing and
ask no one. Full explanation: **[LICENSING.md](LICENSING.md)**.

| | [AGPL-3.0-or-later](LICENSE) | [Commercial](LICENSE-COMMERCIAL.md) |
| --- | --- | --- |
| Applies to | everyone, automatically | signed parties only |
| Cost | free | negotiated |
| Use, including in production | ✅ | ✅ |
| Modification, derivative works | ✅ | ✅ |
| Redistribution, embedding | ✅ | ✅ |
| Patent licence | ✅ granted (§11) | ✅ negotiated |
| **Publish your source changes** | ✅ **required** | ❌ not required |
| **Publish source to network users** | ✅ **required** (§13) | ❌ not required |
| Warranty, SLA, indemnity | ❌ none | ✅ negotiated |

**If you are a volunteer running a node, you owe nothing.** §13 asks the source
of a *modified* version from whoever *offers it as a service*. Joining the fabric
is using it, not offering it.

Commercial licensing: **af@O2.services**

**Changed 2026-08-30.** The previous default was the source-available
*O2.services Trial License 1.0* — view only, 32-day evaluation, no modification.
It contradicted this project's own recorded decision to be open source, and is
preserved at [LICENSE-TRIAL-1.0.md](LICENSE-TRIAL-1.0.md) so that anyone who
accepted it keeps that grant. The change only loosens: everyone else now has
strictly more than those terms allowed.

> **Draft — not reviewed by counsel.** The AGPL text is the Free Software
> Foundation's, unmodified. `LICENSE-COMMERCIAL.md` and `LICENSING.md` are this
> project's own and have not been reviewed by an attorney.

## Contributions

**Not accepted by default**, and merged only by an owner ruling naming the author —
see [CONTRIBUTING.md](CONTRIBUTING.md). This keeps the dual-license model intact by
construction: the licensor owns every right in the software, so the commercial track
stays available for all of it.

**One ruling has been made**, on 2026-09-27, for two documentation files by Praxis, an
external AI agent the owner works with over Telegram. Their authorship is preserved in
`git log`, each file carries a header naming them, and those two files sit outside the
commercial track as a stated consequence. Nothing under `packages/` is affected.

Bug reports are welcome as issues. Security reports go to **af@O2.services**.
