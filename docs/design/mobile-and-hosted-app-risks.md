# Mobile-browser and hosted-app risk register

**Written 2026-11-19.** This register started from the risk table of a photo-archive app
designed to run on O2 (generative `.spic` compression, WebGPU, offline multi-device sync).
Each risk is restated twice: what it means for **O2 itself**, and what it means for **apps
hosted on O2**. Each risk has a GitHub issue that holds the full detail and the discussion.

Facts about browser platforms are marked **to verify** where no primary source settles them.

## Summary

| # | Risk | O2 itself | Hosted apps | Issue |
|---|------|-----------|-------------|-------|
| 1 | iOS Safari 7-day storage cap | Browser identity, blocks and sovereign data are evicted; a returning iPhone is a new node and inflates peer and churn counts | Browser storage is never the durable copy; "safe to delete the original" needs replication, not only Home Screen + `persist()` | [#49](https://github.com/o2alexanderfedin/o2.services/issues/49) |
| 2 | Mobile GPU/memory limits | A tab is killed under memory pressure; node memory capability must be platform-aware | Sequential GPU queue, `.destroy()`, `device.lost` recovery, resumable work, size from `adapter.limits` | [#50](https://github.com/o2alexanderfedin/o2.services/issues/50) |
| 3 | Offline edits diverge (split brain) | No replicated mutable-state primitive; tie-break defects already seen (#27) | LWW + HLC converges but loses edits unless per-field, skew-clamped, tie-broken, with tombstone retention | [#51](https://github.com/o2alexanderfedin/o2.services/issues/51) |
| 4 | Battery drain, no background on iOS | Mobile node profile; a suspended tab is not churn | Sync in bursts on foreground; no Battery, Network Information or Background Sync APIs on Safari | [#52](https://github.com/o2alexanderfedin/o2.services/issues/52) |
| 5 | Native Node addons | Pure TS/WASM is a rule nothing enforces; add a CI guard | Same rule; check each replacement's real shape (`fzstd` decompresses only) | [#53](https://github.com/o2alexanderfedin/o2.services/issues/53) |
| 6 | Generative reconstruction drift | Lossy output must be declared non-reproducible; fidelity check can run as a sovereign task | Verify fidelity at encode time while the original exists; drift is not limited to detected faces | [#54](https://github.com/o2alexanderfedin/o2.services/issues/54) |
| 7 | GPU output not bit-identical | N-version byte comparison fails for GPU work between honest nodes | Never compare rendered pixels across devices | [#55](https://github.com/o2alexanderfedin/o2.services/issues/55) |
| 8 | Decoder versioning and retention | Mutable name records can move; no retention guarantee for referenced artifacts | Reference the decoder model by hash; keep every referenced version | [#56](https://github.com/o2alexanderfedin/o2.services/issues/56) |
| 9 | Mesh metadata exposure | Sovereignty covers raw data, not metadata (topics, DHT keys, traffic) | End-to-end encrypt content; derive topic and record keys from a user secret | [#57](https://github.com/o2alexanderfedin/o2.services/issues/57) |

## 1. iOS Safari 7-day storage cap — [#49](https://github.com/o2alexanderfedin/o2.services/issues/49)

WebKit's Intelligent Tracking Prevention (since Safari 13.1) deletes all script-writable
storage of an origin — IndexedDB, OPFS, localStorage, Cache API, service workers — after seven
days of Safari use with no user interaction on that site. Home Screen web apps are not subject to
the same counter, but their storage dies when the icon is removed.

**O2.** The browser node keeps its seed in IndexedDB, and the default
`whenSeedIsGone: 'mints-a-new-identity'` (`packages/browser/src/browser-node.ts`) makes a
returning iPhone a new node: new PeerId, new enrolment, an extra distinct peer, and a false
departure and arrival in the churn curve. A tab that holds the only copy of sovereign data loses
it. `navigator.storage.persist()` is never called; the reasoning at
`packages/browser/demo/main.ts` against it does not consider this eviction path.

**Apps.** A web app cannot read or delete the iOS Photos library, so a deletion gate is a "safe to
delete" indicator. Home Screen + `persist()` is necessary and not sufficient: the gate is that at
least one other device the user owns has acknowledged the archive by content hash.

**Mitigation.** Detect WebKit + not standalone + not persisted; such a node declares itself
ephemeral; metrics segment or deduplicate it; telemetry gains `standalone` and `persisted`.

**To verify.** Whether a granted `persist()` exempts an origin from the 7-day cap — WebKit's
Safari 17 storage-policy post says grants are heuristic (e.g. Home Screen web app) and does not
say they bypass ITP. Whether in-app WebViews (Telegram) apply the same cap.

## 2. Mobile GPU and memory limits — [#50](https://github.com/o2alexanderfedin/o2.services/issues/50)

Heavy GPU work on mobile Safari causes `GPUDeviceLostError`, or more often the OS kills the
WebContent process and the tab reloads with no event. WebGPU is on by default only from Safari 26
(iOS/iPadOS 26).

**O2.** Guests are WASM, but the node shares the tab and dies the same way. Advertised guest
memory must reflect the platform (see #46). GPU compute for guests, if added, inherits this risk
and risk 7.

**Apps.** One `GPUDevice` queue, sequential models, `.destroy()` per item, `device.lost` recovery,
per-item idempotent and checkpointed work so a reload resumes, limits read from `adapter.limits`,
and a fallback when `navigator.gpu` is absent.

## 3. Offline edits diverge — [#51](https://github.com/o2alexanderfedin/o2.services/issues/51)

The app's mitigation is a signed LWW-Element-Set CRDT ordered by Hybrid Logical Clocks.

**O2.** O2 has signed mutable records with their own ordering rules, and #27 is a tie-break defect
of this class. It offers apps no replicated mutable-state primitive; a signed, HLC-ordered op log
is a candidate platform feature.

**Apps — the pitfalls.** Per-field LWW registers, not whole-record. Decide add-wins or
remove-wins explicitly, and prefer a Trash with undo. Reject or clamp remote timestamps beyond a
maximum drift. Tie-break equal HLCs by device id. Plan tombstone retention for devices offline for
months. An evicted replica (risk 1) must rejoin as a fresh replica.

## 4. Battery drain and no background execution — [#52](https://github.com/o2alexanderfedin/o2.services/issues/52)

**O2.** A mobile node profile: DHT client mode, reduced heartbeats, suspension-aware liveness.
The scheduler treats iOS nodes as foreground-only, and a suspended tab is not counted as churn
without saying so.

**Apps.** Sync in bursts on `visibilitychange`, after user actions and at start. Safari has no
Battery Status API, no Network Information API and no Background Sync, so "sync on charging or
Wi-Fi" is a Chromium-only optimisation. On iOS the real risk is that a device the user does not
open never syncs.

## 5. Native Node addons — [#53](https://github.com/o2alexanderfedin/o2.services/issues/53)

**O2.** TypeScript + WASM is a project constraint that nothing enforces. A CI guard should fail on
any installed package that ships `binding.gyp`, a prebuilt `*.node`, or a native-build install
script.

**Apps.** Same rule: TypeScript, WASM and WGSL only. Check each replacement — `fzstd` is, to our
knowledge, pure JavaScript and decompression-only, so a compressor is needed elsewhere.

## 6. Generative reconstruction drift — [#54](https://github.com/o2alexanderfedin/o2.services/issues/54)

Residual JPEG XL crops over facial landmarks cover detected faces only. Drift also affects missed
faces, text, documents, hands and fine texture, and is unrecoverable once the original is deleted.

**O2.** A lossy or generative artifact must declare itself not byte-reproducible, so comparison
routes it to "cannot decide" rather than "disagree". A fidelity check can run as a sovereign task
next to the original and return only a score.

**Apps.** Measure fidelity at encode time (SSIM or LPIPS, plus face-embedding distance); on
failure store more residual or keep plain JPEG XL. Chrome needs a WASM JPEG XL decoder.

## 7. GPU output is not bit-identical — [#55](https://github.com/o2alexanderfedin/o2.services/issues/55)

**O2.** GPU work under N-version byte comparison makes honest nodes disagree. Such artifacts must
declare non-reproducibility at publish time, and O2 must define what it verifies for them.

**Apps.** Never hash or compare rendered pixels across devices; compare the stored
representation, or decode on the CPU in integer math where identical output matters.

## 8. Decoder versioning and retention — [#56](https://github.com/o2alexanderfedin/o2.services/issues/56)

**O2.** CIDs pin bytes, but apps resolve modules through mutable signed names, and nothing keeps
a referenced artifact fetchable.

**Apps.** Store the decoder's CID in the file format; keep every referenced model version; treat
removing a model as a data migration.

## 9. Mesh metadata exposure — [#57](https://github.com/o2alexanderfedin/o2.services/issues/57)

**O2.** Noise protects links, but relays and peers see who talks to whom, when and how much, and
topic names and DHT keys can link a user's devices. The sovereignty claim covers raw data, not
metadata; the threat model should say which metadata O2 protects.

**Apps.** End-to-end encrypt content with keys held only by the user's devices; derive topic
names and record keys from a user secret; assume relay operators see timing and volume.

## Sources

- WebKit, *Updates to Storage Policy* (Safari 17): https://webkit.org/?p=14403
- WebKit bug 211775, ITP 7-day cap on script-writable storage: https://bugs.webkit.org/show_bug.cgi?id=211775
- web.dev, *WebGPU is now supported in major browsers*: https://web.dev/blog/webgpu-supported-major-browsers
- gpuweb implementation status: https://github.com/gpuweb/gpuweb/wiki/Implementation-Status
