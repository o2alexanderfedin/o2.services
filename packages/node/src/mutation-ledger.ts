/**
 * The mutation ledger — every deliberate defect this repository has proved a test
 * can see, written down as data instead of prose.
 *
 * ## Why this exists
 *
 * Phase 13.1's verification planted ten defects by hand and watched nine of them go
 * red. That exercise established something real and then threw it away: the record
 * lived in a report, so if somebody later deletes one of these lines, nothing
 * re-checks that a test still notices. A mutation proved once is not a guard; a
 * mutation re-proved on demand is.
 *
 * ## Two layers read this file, and they answer different questions
 *
 * - `mutation-guard.node.test.ts` runs in the ordinary suite and plants **nothing**.
 *   It asks whether each entry still *describes* the source: that its {@link
 *   Mutation.find} text appears in its file exactly once, that every file named in
 *   {@link Mutation.caughtBy} is still on disk, and — for the entries whose
 *   {@link Mutation.signatureSource} says the signature is source text — that the
 *   test it names is still in one of those files.
 * - `mutation-guard.mutate.ts` is a script — `npm run test:mutations` — that plants
 *   each mutation for real, runs its `caughtBy` files, and requires a non-zero exit
 *   carrying the recorded {@link Mutation.signature}.
 *
 * The split is not about speed. Planting a mutation rewrites a source file while
 * vitest is running other files in the same process pool, and a test that edits
 * `agent.ts` while a sibling file imports it is not a test, it is a race.
 *
 * ## The failure mode the cheap layer catches
 *
 * A `find` string that no longer matches is a guard that has silently stopped
 * guarding, and it reads exactly like a healthy one — the mutation simply never
 * applies. This repository has already shipped that bug once, in its own disclosure
 * gate: the pattern for `wrangler pages deploy` required the verb to follow the tool
 * name directly, so it matched nothing, and every absence assertion built on it
 * passed for as long as it existed. See the instrument check in
 * `disclosure-gate.node.test.ts`, which is the same idea one file over.
 *
 * ## What a `signature` is, and what it is not
 *
 * It is a substring **observed** in the failing run's output, not a prediction. Each
 * one below was read off a real planted run — Phase 13.1's ten on 2026-07-29, and every
 * entry added since on the run its own comment names. It exists so that "the suite went
 * red" is not accepted on its own: a mutation that trips an unrelated flake, a port
 * collision or an OOM would also produce a non-zero exit, and that is not evidence the
 * guard saw anything.
 *
 * A signature is therefore *output*, and most output has no literal in any file. But a
 * large majority of these are the test's own title, which vitest echoes verbatim, and a
 * title **is** source text. **How large is {@link TITLE_SIGNATURE_COUNT}, which is derived
 * from the array below rather than written here.** That is deliberate, and it is the fix
 * for a defect this paragraph committed three times: it read *"26 of the 40"*, then
 * *"48 of the 72"* — already stale by eight when it was written — then *"60 of the 82"*,
 * which was stale by three the next day. Each time, the sentence warning that a count
 * written into prose expires exactly the way a `find` string does was itself the sentence
 * that had expired, and nothing read it. Its own diagnosis was that *"the right fix is a
 * derived count, not a third transcription"*; that fix is now taken, here and in
 * `mutation-guard.node.test.ts`, which reads the derived constants instead of integers
 * somebody typed. That is the half the cheap layer
 * can check, and until 2026-08-01 it did not: `B1` and `B2` named a test that had
 * been renamed from `five sentinels` to `six` four commits earlier, and every
 * ordinary run stayed green because nothing compared the signature to anything.
 * {@link Mutation.signatureSource} is how each entry says which half it is in, and
 * {@link problemsWith} checks the half that can be checked and states plainly that
 * it checks nothing about the other.
 *
 * Pure module: data and one predicate. No I/O, so both layers can import it and the
 * script can import it without a test runner.
 */

/** One deliberate defect, and the evidence that something notices it. */
export interface Mutation {
  /** Stable id. Referred to by the report the script prints and by nothing else. */
  readonly id: string
  /**
   * What breaks in the world if this line goes, in prose. Not a restatement of the
   * diff — a diff is already below — but the reason the line is load-bearing.
   */
  readonly why: string
  /** Repo-relative POSIX path of the file the mutation edits. */
  readonly file: string
  /**
   * Exact source text to replace. Must occur **exactly once** in `file`: zero means
   * the ledger has drifted off the source and this entry guards nothing, and two or
   * more means the mutation is not well defined.
   */
  readonly find: string
  /** What `find` becomes. Empty string deletes the matched text. */
  readonly replace: string
  /**
   * Test files that were **measured** to fail with this mutation planted, as
   * repo-relative POSIX paths. Not the set that ought to catch it — the set that
   * did, on the run recorded in each entry.
   */
  readonly caughtBy: readonly string[]
  /**
   * A substring of the failing run's output, observed rather than predicted. The
   * script requires it, so a non-zero exit produced by something other than this
   * guard does not count as the guard working.
   */
  readonly signature: string
  /**
   * Where the {@link Mutation.signature} text comes from — and therefore whether the
   * cheap layer can check it at all.
   *
   * This is declared per entry rather than guessed from the string, and that is the
   * whole point of the field. A classifier that sniffed the text would put `M7`'s
   * `63 raw bytes inside a 106-byte frame` in the greppable arm — it has none of the
   * `expected `/`AssertionError` markers an assertion string carries — and then fail
   * an entry that is perfectly healthy, because that sentence is assembled from a
   * template at run time and exists nowhere in source. Guessing is wrong in both
   * directions here, so nothing guesses.
   *
   * - `test-title` — the signature is verbatim source text in at least one
   *   {@link Mutation.caughtBy} file, normally the `it(...)`/`describe(...)` title
   *   vitest prints on the FAIL line. Drift is a string comparison, so
   *   {@link problemsWith} makes it one.
   * - `rendered-at-runtime` — the signature is produced while the test runs:
   *   assertion output (`expected 32 to be less than or equal to 2`), runner output
   *   (`Error: Test timed out in 5000ms.`), or refusal text built from a template
   *   (`63 raw bytes inside a 106-byte frame`). There is no literal in source to
   *   compare against, so the cheap layer checks **nothing** about these and says so
   *   rather than implying otherwise.
   */
  readonly signatureSource: 'test-title' | 'rendered-at-runtime'
  /**
   * The vitest project the `caughtBy` files belong to. Defaults to `node`.
   *
   * Present because one defect in this ledger lives in rendered text on a real page,
   * and nothing below the `e2e` project can observe a template string. Without this
   * the script would run `--project node` over an `*.e2e.test.ts`, match no files,
   * and report a failure that has nothing to do with the mutation.
   *
   * **Widened 2026-11-22 (47-GAPS B8).** Phase 47.1 moved every spec that starts an agent
   * into the `agents` lane (`AGENT_SPECS` in `vitest.config.ts`), and 21-08 moved `tools/**`
   * into `aot`. Entries caught there still ran in `node`, matched no file, and read
   * `wrong-signature` from `No test files found` (M27, M52 and M68 were seen doing so). An
   * entry whose `caughtBy` spans two lanes names both, and the script passes one
   * `--project` per lane. `mutation-guard.node.test.ts` holds each entry's lanes equal to
   * the lanes of its `caughtBy` files.
   */
  readonly project?: MutationLane | readonly MutationLane[]
}

/**
 * A vitest project a `caughtBy` file can run in.
 *
 * **`browser` added 2026-11-22 (47-24, 47-GAPS B11(f)).** The script passes `--project browser`
 * like any other lane, and that project runs each file on chromium, firefox and webkit, so one
 * run reads all three engines. Until then a plant on `browser-node.ts` was read by hand and its
 * readings kept in 47-GAPS.md (B10's AR1-AR4 browser counts, B12's NG1).
 */
export type MutationLane = 'node' | 'e2e' | 'agents' | 'aot' | 'browser'

/** An entry's lanes as a list, with the `node` default applied. */
export function lanesOf(entry: Pick<Mutation, 'project'>): readonly MutationLane[] {
  const project = entry.project ?? 'node'
  return typeof project === 'string' ? [project] : project
}

/**
 * Every mutation, with the run that established it.
 *
 * The ten `M*` entries are Phase 13.1's ledger, re-verified against current source
 * before being encoded here — `M3a` in particular had been surviving and was closed
 * by `82220c2` in the meantime, so its `caughtBy` is new. The two `B*` entries are
 * the benchmark driver's admission wiring, whose sentinel reversion is caught by the
 * structural count in `serve-agent-hooks.node.test.ts`.
 *
 * The three `P*` entries are `packages/bench/src/perf-workload.ts`, added 2026-08-04 for
 * defect #19. They are worth a sentence because of what the count was before them:
 * **sixty-seven entries and not one mention of that file**, against a tracked non-test
 * source holding two production `serveAgent` call sites and one production
 * `RemoteExecutor` site. The sites were not wrong — `19-15` and `19-16` ruled that both
 * keep the `attest` sentinel permanently, because neither holds a certificate — they were
 * simply somewhere this ledger did not look, which is a different failure and the one
 * that lets a file drift from its four siblings silently. `P3` in particular records the
 * one hook where it already had.
 *
 * The two `E*` entries are AUTH-04's cost half, added the same day for defect #20. They
 * pin an exposure the owner **accepted** on 2026-08-02 rather than a guarantee, which
 * makes them the only entries here whose correct end is deletion: when a price at the
 * enrolment frame is ruled in, they and their readings go, and nothing about them may be
 * loosened in the meantime to keep a suite green.
 *
 * Every `caughtBy` and every `signature` below was measured on 2026-07-29 by
 * planting the mutation and running exactly the listed files under
 * `vitest run --project node`.
 */
export const MUTATIONS: readonly Mutation[] = [
  {
    id: 'M1',
    why:
      "SCHED-06. The exec branch must *take* a slot, and `offer()` is the taking form; " +
      '`would()` is the same question asked without consuming anything, which is what the ' +
      "`offer` request branch answers with. Swapping them leaves the bound readable and " +
      'inert — every concurrent exec is admitted, `peakInFlight` climbs past `slots`, and ' +
      'no requestor is ever told `over-committed:`.',
    file: 'packages/net/src/agent.ts',
    find: 'const admission = capacity.offer({ shardId: slotKey, nodeId: executor.nodeId })',
    replace: 'const admission = capacity.would({ shardId: slotKey, nodeId: executor.nodeId })',
    caughtBy: ['packages/net/src/admission.test.ts', 'packages/node/src/admission.node.test.ts'],
    signature: 'expected 32 to be less than or equal to 2',
    signatureSource: 'rendered-at-runtime',
  },
  {
    id: 'M2a',
    why:
      'SCHED-06. `FabricNode.start` hands `serveAgent` a real `LocalCapacity`. The sentinel ' +
      'is what shipped for two milestones, and `fabric-node.ts`’s own comment records what ' +
      'that cost when it was finally measured: 64 simultaneous `executor.execute()` calls, ' +
      'zero refusals, and half the requestors’ RPCs timed out waiting. Reverting this one ' +
      'line puts that back — which makes it the regression a reader would least expect to ' +
      'be caught and most expect to pass review.',
    file: 'packages/node/src/fabric-node.ts',
    find: '      capacity: admission,',
    replace: "      capacity: 'accepts-every-offer',",
    caughtBy: [
      'packages/node/src/admission.node.test.ts',
      'packages/node/src/serve-agent-hooks.node.test.ts',
    ],
    signature: 'expected 64 to be less than or equal to 2',
    signatureSource: 'rendered-at-runtime',
  },
  {
    id: 'M2b',
    why:
      'The same reversion on the browser factory, and the only instrument that sees it ' +
      'is still the structural count in `serve-agent-hooks.node.test.ts` — a weaker ' +
      'guard than `M2a` has, which is why this is a separate entry rather than one ' +
      'strong result covering two call sites. **The reason is not that the factory is ' +
      'unreachable.** That claim stood here until 2026-07-31 and was false: the `e2e` ' +
      'project drives a real tab from Node, and `M30` below plants a defect in this ' +
      'same file and watches a live tab catch it. **The sentence that used to close this ' +
      'entry said the admission bound had never been read through a tab, and Plan 19-04 ' +
      'made it false** — `M59` below is that reading, taken off a real reply frame with ' +
      'the number in its text. This entry is not retired with it: the two are caught by ' +
      'different layers, a source-text count here and a live tab there, and a fix to one ' +
      'has never implied a fix to the other. What remains true is why the reading had to ' +
      'go to `e2e`: the `browser` project genuinely cannot host it, because a Circuit ' +
      'Relay v2 server *"will not work in browsers"* in `@libp2p/circuit-relay-v2`’s own ' +
      'words.',
    file: 'packages/browser/src/browser-node.ts',
    find: '      capacity: admission,',
    replace: "      capacity: 'accepts-every-offer',",
    caughtBy: ['packages/node/src/serve-agent-hooks.node.test.ts'],
    signature: 'browser-node.ts: real onDispatch, real admission, four sentinels',
    signatureSource: 'test-title',
  },
  {
    id: 'M3a',
    why:
      'NET-08 asks `readMessage` to enforce the cap **and** reset the stream past it. This ' +
      'entry exists because the abort half was, for a while, proved by nothing — `82220c2` ' +
      'records that deleting the line left 22 tests across three files green — and that ' +
      'commit added the two readings that see it: the sender still holding a yamux window ' +
      'is told, and the receiver logs the reason. The entry is here to keep that closed, ' +
      'not to commemorate that it once was not. Re-indented on 2026-07-30 when the ' +
      "accumulation budget's `try`/`finally` wrapped the loop; same line, two spaces " +
      'deeper, and the find text was moved with it rather than dropped. RE-SITED ' +
      '2026-11-21 by Phase 47.1: the default dial now negotiates `/o2/rpc/2.0.0`, so the ' +
      "old line is no longer on the default path (V1a guards it); this entry now plants " +
      "into `readFramed`'s one `stream.abort(refusal)` line, shared by every oversized " +
      'arm. Planted that day: the reset case went red with the signature below, and the ' +
      'log case and the shipped-default case went red with it. SIGNATURE MOVED 2026-11-21 by ' +
      '47.1-04, on the bumped family (`@libp2p/utils` 7.4.5): the reset case no longer sees ' +
      'this plant. Its 1 MiB send against a 128 KiB cap is refused by the overflow arm, and ' +
      'on 7.4.5 the library aborts the stream itself on a `StreamBufferError`, so the sender ' +
      'is told with or without this line. The declared-length arm still needs it. Planted ' +
      'that day by the mutation script: four cases went red and the reset case stayed green. ' +
      'They were the shipped-default case, whose sender is no longer told (the signature ' +
      'below), the log case (`expected false to be true`), the before-body refusal, and ' +
      'trap 2. The key stays a rendered assertion, for the reason the original one was.',
    file: 'packages/libp2p/src/libp2p-transport.ts',
    find: '        stream.abort(refusal)\n',
    replace: '',
    caughtBy: ['packages/node/src/transport-bounds.node.test.ts'],
    signature: "expected 'resolved' to be 'rejected'",
    signatureSource: 'rendered-at-runtime',
  },
  {
    id: 'M3b',
    why:
      'NET-08, the cap itself. Multiplying the bound by 100 keeps every declared limit ' +
      'readable and stops it binding at any size a test ships, which is the shape a ' +
      '"temporarily raise this while I debug" edit leaves behind. It is deliberately not ' +
      'a deletion: a deleted `if` fails to compile-check as obviously wrong, while a ' +
      'loosened one looks like a tuning decision. RE-SITED 2026-11-21 by Phase 47.1: the ' +
      'default dial now negotiates `/o2/rpc/2.0.0`, so the old `if` is no longer on the ' +
      "default path (V1b guards it); this entry now multiplies `readFramed`'s " +
      '`maxDataLength`. Planted that day, `admission.node.test.ts` stayed GREEN and is no ' +
      'longer listed: at its 64 KiB cap the oversized block still overflows the read ' +
      'buffer, which is also `InboundTooLarge`, so its count of 1 holds. What goes red is ' +
      'the case that asserts the refusal names the declared length: the shipped-default ' +
      'case (the title below) and the log case at a 256 KiB cap.',
    file: 'packages/libp2p/src/libp2p-transport.ts',
    find: 'maxDataLength: max,',
    replace: 'maxDataLength: max * 100,',
    caughtBy: ['packages/node/src/transport-bounds.node.test.ts'],
    signature: 'enforces the shipped default with no override anywhere',
    signatureSource: 'test-title',
  },
  {
    id: 'M13',
    why:
      'NET-08, the per-peer half. The cap above it bounds one message; this line is the ' +
      'whole of what bounds one peer. Without it a peer opens streams it never finishes ' +
      'and every message stays legal, so `refusedInbound` reads 0 while the accumulations ' +
      'add up — measured on 2026-07-30 at 65 MB retained against an 8 MiB budget for 32 ' +
      'streams, and the reproduction that opened this bug measured 263 MB at the shipped ' +
      'cap. It is the one line, so deleting it is the honest mutation. RE-SITED ' +
      '2026-11-21 by Phase 47.1: the default dial now negotiates `/o2/rpc/2.0.0`, so the ' +
      "old line is no longer on the default path (V1c guards it); this entry now deletes " +
      "the charge in `readFramed`'s `message` listener. Planted that day: the case below " +
      'and the budget-frees-up case went red, and the heap case read 54.9 / 58.5 / 56.9 MB ' +
      'retained against its 40 MiB line.',
    file: 'packages/libp2p/src/libp2p-transport.ts',
    find: '      budget.charge(evt.data.byteLength)\n',
    replace: '',
    caughtBy: ['packages/node/src/transport-bounds.node.test.ts'],
    signature: 'refuses accumulation past the budget while every single message stays in limit',
    signatureSource: 'test-title',
  },
  {
    id: 'V1a',
    why:
      "NET-16 / D-07: the old `/o2/rpc/1.0.0` reader's abort past the cap, which M3a " +
      'guarded until Phase 47.1 re-sited it. Every default node still offers the old id ' +
      'for an older build (the hosted node until its redeploy), so this line still runs. ' +
      'Planted 2026-11-21: the old-id twin of the reset case went red, the sender ' +
      'resolving instead of being told. Retires with the old id (D-08).',
    file: 'packages/libp2p/src/libp2p-transport.ts',
    find: '        stream.abort(error)\n',
    replace: '',
    caughtBy: ['packages/node/src/transport-bounds.node.test.ts'],
    signature: 'resets an old-id stream past an overridden cap, so the sender is told',
    signatureSource: 'test-title',
  },
  {
    id: 'V1b',
    why:
      "NET-16 / D-07: the old `/o2/rpc/1.0.0` reader's cap, which M3b guarded until Phase " +
      '47.1 re-sited it. Planted 2026-11-21 (multiplied by 100): the old-id shipped-default ' +
      'case and the old-id reset case both went red, neither receiver counting a refusal. ' +
      'Retires with the old id (D-08).',
    file: 'packages/libp2p/src/libp2p-transport.ts',
    find: 'if (total > max) {',
    replace: 'if (total > max * 100) {',
    caughtBy: ['packages/node/src/transport-bounds.node.test.ts'],
    signature: 'refuses 8 MiB + 1 on the old id at the shipped default, delivering nothing',
    signatureSource: 'test-title',
  },
  {
    id: 'V1c',
    why:
      "NET-16 / D-07: the old `/o2/rpc/1.0.0` reader's per-peer budget charge, which M13 " +
      'guarded until Phase 47.1 re-sited it. Planted 2026-11-21: the old-id accumulation ' +
      'twin went red, no read refused over budget. Retires with the old id (D-08).',
    file: 'packages/libp2p/src/libp2p-transport.ts',
    find: '      budget.charge(flat.byteLength)\n',
    replace: '',
    caughtBy: ['packages/node/src/transport-bounds.node.test.ts'],
    signature: 'refuses old-id accumulation past the budget while every message stays in limit',
    signatureSource: 'test-title',
  },
  {
    id: 'NF1',
    why:
      'NET-16 / D-03: the count of framed messages refused as truncated. Without it the ' +
      "relay's cut on `/o2/rpc/2.0.0` is still refused and never delivered, but nothing " +
      'reads that it happened, which is the old id\'s silence in a new place. Planted ' +
      '2026-11-21 (the handler line deleted): the 63 KiB and the 64 KiB relayed cases both ' +
      'went red with "timed out waiting for a to refuse the cut echo as truncated". ' +
      'Planted again the same day by 47.1-02: the five direct truncation cases in ' +
      '`transport-bounds.node.test.ts` (short body, half prefix, empty stream, sender reset, ' +
      'read deadline) all went red with `refusedTruncated` at 0.',
    file: 'packages/libp2p/src/libp2p-transport.ts',
    find: '            else if (cause instanceof InboundTruncated) transport.#refusedTruncated += 1\n',
    replace: '',
    caughtBy: ['packages/node/src/relayed-budget.node.test.ts', 'packages/node/src/transport-bounds.node.test.ts'],
    signature: 'refuses the 63 KiB echo as truncated when the relay cuts it, and delivers nothing short',
    signatureSource: 'test-title',
  },
  {
    id: 'NF2',
    why:
      'NET-16 / D-02: the mapping of the library\'s oversized-declaration error to this ' +
      "project's `InboundTooLarge`. The bound and its name are ours, not the library's. " +
      'Planted 2026-11-21 by Phase 47.1 (the arm deleted, so the error falls through to the ' +
      'truncation arm): the before-body case at a 256 KiB cap went red with the truncation ' +
      'counter at 1 and `refusedInbound` at 0, which is the proof that the name comes from ' +
      'the mapping. The log case and the shipped-default case went red too.',
    file: 'packages/libp2p/src/libp2p-transport.ts',
    find:
      "      } else if (name === 'InvalidDataLengthError') {\n" +
      '        refusal = new InboundTooLarge(\n' +
      '          `inbound message from ${from} declares ${String(declared)} bytes, over the ${max}-byte bound — stream aborted`,\n' +
      '        )\n',
    replace: '',
    caughtBy: ['packages/node/src/transport-bounds.node.test.ts'],
    signature: 'refuses a declared length one over the bound before reading its body',
    signatureSource: 'test-title',
  },
  {
    id: 'NF3',
    why:
      'NET-16 / D-02: `maxDataLength` is what refuses a declared length after the prefix and ' +
      'before the body. M3b loosens it; this deletes it, so the library default applies. ' +
      'Planted 2026-11-21 by Phase 47.1: the before-body case went red with every counter at ' +
      '0, because the reader waited for a body that was never sent. The log case and the ' +
      'shipped-default case went red too.',
    file: 'packages/libp2p/src/libp2p-transport.ts',
    find: '        maxDataLength: max,\n',
    replace: '',
    caughtBy: ['packages/node/src/transport-bounds.node.test.ts'],
    signature: 'refuses a declared length one over the bound before reading its body',
    signatureSource: 'test-title',
  },
  {
    id: 'NF4',
    why:
      'NET-16 / T-47.1-04: the read deadline on a framed read. Without the signal a peer that ' +
      'opens a frame and never finishes it holds its share of the budget for as long as it ' +
      'likes. Planted 2026-11-21 by Phase 47.1: only the deadline case went red, with ' +
      '`refusedTruncated` still 0 after 5 s against a 1 s deadline.',
    file: 'packages/libp2p/src/libp2p-transport.ts',
    find: 'frame = await lp.read({ signal })',
    replace: 'frame = await lp.read()',
    caughtBy: ['packages/node/src/transport-bounds.node.test.ts'],
    signature: 'refuses a frame not finished within the read deadline, as truncated',
    signatureSource: 'test-title',
  },
  {
    id: 'NF5',
    why:
      'NET-16 / D-06: the dial order, new id first, which is what makes two current nodes ' +
      'speak the length-prefixed framing. With the old id first every pair would settle on ' +
      'the stream-end framing and its silent relay cut, and every exchange would still ' +
      'succeed. Planted 2026-11-21 by 47.1-02 (the two ids swapped): the tracer case read ' +
      '`/o2/rpc/1.0.0` where it expects `/o2/rpc/2.0.0`; the log case and the shipped-default ' +
      'case went red too, because the old reader names a reached length. The old-only ' +
      'interop case stayed green, as it should.',
    file: 'packages/libp2p/src/libp2p-transport.ts',
    find: 'return [O2_RPC_PROTOCOL, O2_RPC_PROTOCOL_V1]',
    replace: 'return [O2_RPC_PROTOCOL_V1, O2_RPC_PROTOCOL]',
    caughtBy: ['packages/node/src/transport-bounds.node.test.ts'],
    signature: 'a default pair negotiates /o2/rpc/2.0.0 and delivers a message byte-identical, refusing nothing',
    signatureSource: 'test-title',
  },
  {
    id: 'NF6',
    why:
      'NET-16 / D-06, T-47.1-07: the old id in a default node\'s list, which both registers ' +
      'its handler and lets the node dial it. Without it a peer of an older build, the ' +
      'deployed hosted node until its redeploy, can no longer talk to a current node. ' +
      'Planted 2026-11-21 by 47.1-02 (the old id dropped): the interop case failed with ' +
      '"Protocol selection failed - could not negotiate /o2/rpc/2.0.0"; the old-id cases ' +
      'that V1a, V1b and V1c plant into went red with it.',
    file: 'packages/libp2p/src/libp2p-transport.ts',
    find: 'return [O2_RPC_PROTOCOL, O2_RPC_PROTOCOL_V1]',
    replace: 'return [O2_RPC_PROTOCOL]',
    caughtBy: ['packages/node/src/transport-bounds.node.test.ts'],
    signature: 'a /o2/rpc/1.0.0-only peer and a default peer answer each other’s requests in both directions',
    signatureSource: 'test-title',
  },
  {
    id: 'NF7',
    why:
      'NET-16 / D-16, T-47.1-08: an app endpoint reads and writes length-prefixed frames on ' +
      'its own id. Planted 2026-11-21 by 47.1-02 (the app id treated as a stream-end id): a ' +
      'raw framed request on the app id went unserved and the case failed with "timed out ' +
      'waiting for the raw framed request to be served". The first APP-01 case stayed green, ' +
      'because two planted endpoints agree with each other: only a raw frame can see this.',
    file: 'packages/libp2p/src/libp2p-transport.ts',
    find: 'protocols.includes(O2_RPC_PROTOCOL_V1) ? O2_RPC_PROTOCOL_V1 : null',
    replace:
      'protocols.includes(O2_RPC_PROTOCOL_V1) ? O2_RPC_PROTOCOL_V1 : ' +
      'protocols[0] === O2_RPC_PROTOCOL ? null : (protocols[0] ?? null)',
    caughtBy: ['packages/node/src/app-endpoint.node.test.ts'],
    signature: 'NET-16 — an app endpoint frames on its own id and registers no second one',
    signatureSource: 'test-title',
  },
  {
    id: 'NF8',
    why:
      'NET-16 / D-03: the declared length, not the bytes that arrived, decides where a frame ' +
      'ends. A reader that takes the smaller of the two delivers a cut frame as if it were ' +
      'whole, which is the old id\'s weakness on the new one. Planted 2026-11-21 by 47.1-02: ' +
      'a valid request frame whose prefix declared ten bytes more than were sent was served, ' +
      'and the app case read "expected 3 to be 2" on the handled count.',
    file: 'packages/libp2p/src/libp2p-transport.ts',
    find: 'const length = varint.decode(buf)',
    replace: 'const length = Math.min(varint.decode(buf), arrived - buf.byteLength)',
    caughtBy: ['packages/node/src/app-endpoint.node.test.ts'],
    signature: 'NET-16 — an app endpoint frames on its own id and registers no second one',
    signatureSource: 'test-title',
  },
  {
    id: 'NF9',
    why:
      'NET-16 / D-19 trap 1 (47.1-RESEARCH Pitfall 1): `maxBufferSize` raised to the bound ' +
      "plus its prefix. Without it the library's 4 194 304-byte read buffer applies, half " +
      'the shipped 8 MiB bound, and a legal message above 4 MiB is refused. Planted ' +
      '2026-11-21 by 47.1-03 (the property deleted): the 8 MiB case went red, refused by the ' +
      "overflow arm (7.3.0's plain `Error`, `Read buffer overflow`), which logged " +
      '"overflowed the 8388612-byte read buffer — stream aborted". RE-OBSERVED 2026-11-21 ' +
      'by 47.1-04 on `@libp2p/utils` 7.4.5, where the 7.3.0 arm is gone and the overflow is ' +
      'a `StreamBufferError`: the 8 MiB case went red with `expected StreamResetError: The ' +
      'stream has been res… to be null`, and the trap 4 case went red with it.',
    file: 'packages/libp2p/src/libp2p-transport.ts',
    find: '        maxBufferSize: max + prefixMax,\n',
    replace: '',
    caughtBy: ['packages/node/src/transport-bounds.node.test.ts'],
    signature: 'delivers exactly MAX_INBOUND_MESSAGE_BYTES at the shipped default',
    signatureSource: 'test-title',
  },
  {
    id: 'NF10',
    why:
      'NET-16 / D-19 trap 2 (47.1-RESEARCH Pitfall 2): the length guard in the ' +
      '`lengthDecoder`. The varint decoder throws `RangeError` for an incomplete prefix and ' +
      "for an endless one alike, and `lpStream` reads every `RangeError` as 'read another " +
      "byte'. Planted 2026-11-21 by 47.1-03 (the guard deleted, the decode kept): 64 KiB of " +
      '`0x80` was not refused within 2 s, and the case read `refusedInbound` 0 where it ' +
      'expects 1.',
    file: 'packages/libp2p/src/libp2p-transport.ts',
    find:
      '          if (buf.byteLength > prefixMax) {\n' +
      '            throw new InboundTooLarge(\n' +
      '              `inbound message from ${from} has a length prefix longer than the ${prefixMax} bytes a ${max}-byte bound needs — stream aborted`,\n' +
      '            )\n' +
      '          }\n',
    replace: '',
    caughtBy: ['packages/node/src/transport-bounds.node.test.ts'],
    signature: 'refuses a length prefix longer than the bound can need',
    signatureSource: 'test-title',
  },
  {
    id: 'NF11',
    why:
      'NET-16 / D-19 trap 3 (47.1-RESEARCH Pitfall 3): our own budget abort, recorded in ' +
      '`ours` and checked ahead of every other arm. Once this node aborts the stream, ' +
      "`lp.read()` rejects with the library's end-of-stream error, not the reason. Planted " +
      '2026-11-21 by 47.1-03 (arm 1 deleted): the accumulation case read `refusedOverBudget` ' +
      '0 and `refusedTruncated` 10.',
    file: 'packages/libp2p/src/libp2p-transport.ts',
    find: '    } catch (cause) {\n      if (ours !== null) throw ours\n',
    replace: '    } catch (cause) {\n',
    caughtBy: ['packages/node/src/transport-bounds.node.test.ts'],
    signature: 'counts an accumulation it aborted itself as over budget, never as truncated',
    signatureSource: 'test-title',
  },
  {
    id: 'NF12',
    why:
      'NET-16 / D-19 trap 4: a fresh options literal per framed read. `lpStream` writes ' +
      '`maxLengthLength` into the object it is given, so a shared object would carry one ' +
      "read's settings into the next, and a frozen one makes the library throw. Planted " +
      '2026-11-21 by 47.1-03 (the literal wrapped in `Object.freeze`): every framed read was ' +
      'refused, and the trap 4 case read `refusedTruncated` 3 on the default receiver and 1 on ' +
      'the capped one. All six D-19 cases went red with it. The find spans the whole literal ' +
      'because the plant changes both of its ends.',
    file: 'packages/libp2p/src/libp2p-transport.ts',
    find:
      '      const lp = lpStream(stream, {\n' +
      '        maxDataLength: max,\n' +
      '        maxBufferSize: max + prefixMax,\n' +
      '        lengthDecoder: (buf) => {\n' +
      '          if (buf.byteLength > prefixMax) {\n' +
      '            throw new InboundTooLarge(\n' +
      '              `inbound message from ${from} has a length prefix longer than the ${prefixMax} bytes a ${max}-byte bound needs — stream aborted`,\n' +
      '            )\n' +
      '          }\n' +
      '          const length = varint.decode(buf)\n' +
      '          declared = length\n' +
      '          return length\n' +
      '        },\n' +
      '      })\n',
    replace:
      '      const lp = lpStream(stream, Object.freeze({\n' +
      '        maxDataLength: max,\n' +
      '        maxBufferSize: max + prefixMax,\n' +
      '        lengthDecoder: (buf) => {\n' +
      '          if (buf.byteLength > prefixMax) {\n' +
      '            throw new InboundTooLarge(\n' +
      '              `inbound message from ${from} has a length prefix longer than the ${prefixMax} bytes a ${max}-byte bound needs — stream aborted`,\n' +
      '            )\n' +
      '          }\n' +
      '          const length = varint.decode(buf)\n' +
      '          declared = length\n' +
      '          return length\n' +
      '        },\n' +
      '      }))\n',
    caughtBy: ['packages/node/src/transport-bounds.node.test.ts'],
    signature: 'reads each framed stream with an options object of its own, which lpStream writes into',
    signatureSource: 'test-title',
  },
  {
    id: 'NF13',
    why:
      'NET-16 / D-19 trap 5 (47.1-RESEARCH Pitfall 9): `closeRead()` right after the frame. ' +
      'The reader returns at the declared length, and closing only the write side leaves the ' +
      'read side open, so bytes the peer writes later land in a buffer whose budget was ' +
      'released. Planted 2026-11-21 by 47.1-03 (the call deleted): the trap 5 case went red ' +
      "on its observable, the receiver's own stream still reading `readable` 2 s after the " +
      'frame was delivered. The trailing-bytes case stayed green, as it should: its bytes ' +
      "arrive in the frame's own event.",
    file: 'packages/libp2p/src/libp2p-transport.ts',
    find: '      await stream.closeRead({ signal })\n',
    replace: '',
    caughtBy: ['packages/node/src/transport-bounds.node.test.ts'],
    signature: 'closes its read side after the frame, so a peer cannot keep writing past a released budget',
    signatureSource: 'test-title',
  },
  {
    id: 'NF14',
    why:
      'NET-16 / D-05: one frame per direction. Bytes that arrived with the frame, after its ' +
      'declared end, are refused by name and the frame is not delivered. Planted 2026-11-21 ' +
      'by 47.1-03 (the check disabled): the frame was delivered and the case read ' +
      '`refusedTrailing` 0 where it expects 1.',
    file: 'packages/libp2p/src/libp2p-transport.ts',
    find: '    if (extra > 0) {\n',
    replace: '    if (false) {\n',
    caughtBy: ['packages/node/src/transport-bounds.node.test.ts'],
    signature: 'refuses a frame followed by more bytes on the same stream',
    signatureSource: 'test-title',
  },
  {
    id: 'NF15',
    why:
      '47.1-GAPS G1: the one exit of `send` that turns a stream event into an `Error`. ' +
      "`AbstractStream.close()` and `lpStream`'s write both wait through `pEvent` with " +
      "`rejectionEvents: ['close']`, so a stream that closes first rejects with the event, " +
      'and an rpc failure read `[object Event]`. Planted 2026-11-21 by 47.1-03 (the ' +
      'conversion replaced by a bare rethrow): both G1 cases went red, the first with ' +
      '"expected Event { type: \'close\', … } to be Error: the receiver reset the stream".',
    file: 'packages/libp2p/src/libp2p-transport.ts',
    find: '      throw writeFailure(cause)\n',
    replace: '      throw cause\n',
    caughtBy: ['packages/node/src/transport-bounds.node.test.ts'],
    signature: 'rejects with the error a close event carries, not with the event',
    signatureSource: 'test-title',
  },
  {
    id: 'NF16',
    why:
      "47.1-GAPS G2: `PeerVerifier`'s `#stopped` guard on `peer:connect`, kept by ruling as " +
      'defence in depth after `main-event` 1.0.5 fixed `removeEventListener`. No real emitter ' +
      'can show it any more, so the case hands the verifier one that keeps every listener. ' +
      'Planted 2026-11-21 (the guard deleted from `#onConnect`): the unserved peer got a ' +
      'verdict after stop, "expected { ok: false, failure: { …(3) }, …(1) } to be undefined".',
    file: 'packages/libp2p/src/peer-verifier.ts',
    find: 'kept by ruling. See {@link stop}.\n    if (this.#stopped) return\n',
    replace: 'kept by ruling. See {@link stop}.\n',
    caughtBy: ['packages/node/src/peer-verifier.node.test.ts'],
    signature: 'ignores events after stop even when the emitter never removes a listener',
    signatureSource: 'test-title',
  },
  {
    id: 'NF17',
    why:
      "47.1-GAPS G2: the same guard on `peer:disconnect`. Planted 2026-11-21 (the guard " +
      "deleted from `#onDisconnect`): a disconnect sent after stop dropped the served peer's " +
      'verdict, "expected undefined to be true".',
    file: 'packages/libp2p/src/peer-verifier.ts',
    find: '  readonly #onDisconnect = (event: CustomEvent<PeerId>): void => {\n    if (this.#stopped) return\n',
    replace: '  readonly #onDisconnect = (event: CustomEvent<PeerId>): void => {\n',
    caughtBy: ['packages/node/src/peer-verifier.node.test.ts'],
    signature: 'ignores events after stop even when the emitter never removes a listener',
    signatureSource: 'test-title',
  },
  {
    id: 'NF18',
    why:
      "47.1-GAPS G3(b): AOT-05's quiet pair needs one profile left at V8's default caching " +
      'window. Re-sited 2026-11-21 on 125 x 500 with in-run ratio bounds. Planted the same day ' +
      '(the timer-disabling flag passed to `quiet-default` as well): the uncached case read ' +
      '"entry 57368 B / reading 476265 B: expected 0.12045394895698823 to be greater than 16", ' +
      'and the pair case read "expected 0.8532644641113666 to be greater than 100".',
    file: 'packages/node/src/code-cache.e2e.test.ts',
    find: "  quietDefault = await launchProfile('quiet-default')\n",
    replace: "  quietDefault = await launchProfile('quiet-default', DISABLE_QUIESCENCE_TIMER)\n",
    caughtBy: ['packages/node/src/code-cache.e2e.test.ts'],
    project: 'e2e',
    signature: 'default quiescence window, reproducing the residual',
    signatureSource: 'test-title',
  },
  {
    id: 'NF19',
    why:
      '47.1-GAPS G3(b): the flag that makes the quiet pair a reading of one variable. A ' +
      '`--js-flags` that were silently dropped would make both profiles agree. Planted ' +
      '2026-11-21 (the flag removed from `quiet-disabled`): both read 72 B and the pair case ' +
      'went red with "quiet-disabled 72 B / quiet-default 72 B: expected 1 to be greater than 100".',
    file: 'packages/node/src/code-cache.e2e.test.ts',
    find: "  quietDisabled = await launchProfile('quiet-disabled', DISABLE_QUIESCENCE_TIMER)\n",
    replace: "  quietDisabled = await launchProfile('quiet-disabled')\n",
    caughtBy: ['packages/node/src/code-cache.e2e.test.ts'],
    project: 'e2e',
    signature: 'caches that same shape once the quiescence timer is disabled — the governing variable',
    signatureSource: 'test-title',
  },
  {
    id: 'M4',
    why:
      "NET-09's per-peer send gate. With the condition always true every send takes a slot " +
      'immediately: nothing queues and nothing is refused. What the planted run actually ' +
      'shows — quoted rather than predicted, because `libp2p-transport.ts` sites this bound ' +
      "against libp2p's `maxEarlyStreams` and it would be easy to assume that is the error " +
      'you get — is `StreamResetError: The stream has been reset`, raised from yamux’s ' +
      '`onRemoteReset`, arriving where the test expected a `SendRefused` this node had ' +
      'raised itself. That is the whole point of the gate: a tear-down the peer performed, ' +
      'standing in for a refusal this node should have made and could have named.',
    file: 'packages/libp2p/src/libp2p-transport.ts',
    find: 'if (gate.active < this.#maxStreamsPerPeer) {',
    replace: 'if (true) {',
    caughtBy: ['packages/node/src/transport-bounds.node.test.ts'],
    signature: 'to be an instance of SendRefused',
    signatureSource: 'rendered-at-runtime',
  },
  {
    id: 'M14',
    why:
      'The release for the one resource `FabricNode.start` acquires before anything that ' +
      'can fail. `createLibp2p` has bound a listening socket by that line, and every step ' +
      'after it used to reject with the socket still bound and no handle anywhere to close ' +
      'it. The second attempt then failed with EADDRINUSE, which names the wrong problem ' +
      'entirely. **This entry used to name the relay dials as the likeliest such failure, ' +
      'and Plan 18-11 made that false**: NET-05 rules that a node which could not reach one ' +
      'relay can still work, so that dial no longer rejects at all. The trigger moved to an ' +
      'unreachable enrollment provider, which fails in the same place — after the bind, and ' +
      'over the network — and the signature below moved with it.',
    file: 'packages/node/src/fabric-node.ts',
    find: '    undo.push(() => libp2p.stop())\n',
    replace: '',
    caughtBy: ['packages/node/src/start-unwind.node.test.ts'],
    signature: 'gives the port back when a provider dial fails',
    signatureSource: 'test-title',
  },
  {
    id: 'M15',
    why:
      'The same release one composition up, and its own entry because a seed strands more: ' +
      'the node it started holds two bound listeners, the WebSocket port a browser dials ' +
      'and the plain TCP one another node dials. The throw that reaches it is not exotic — ' +
      'a Vite server that cannot bind, or the node binding no WebSocket port at all — and ' +
      'both sit after `FabricNode.start` has returned.',
    file: 'packages/node/src/seed-server.ts',
    find: '    undo.push(() => node.stop())\n',
    replace: '',
    caughtBy: ['packages/node/src/start-unwind.node.test.ts'],
    signature: 'stops the node it already started when the HTTP server cannot bind',
    signatureSource: 'test-title',
  },
  {
    id: 'M5',
    why:
      "NET-09's classification. A send this node's own bound refused is a `sender` " +
      'failure — the peer was never asked — and every other rejection is `node`. Disabling ' +
      'the branch records a dead peer where there was a live one this node declined to ' +
      'call. **This entry read "which is the reading `runResilient` retries on" until ' +
      '2026-08-05, and that had stopped being true**: Plan 20-12 deleted `runResilient` ' +
      'under WIRE-04, and 20-12 reported the stale sentence rather than editing a file it ' +
      'did not own. The distinction survives its old consumer and is narrower than it was. ' +
      '`remoteDispatch` is the only thing that reads `DispatchOutcome.kind`, and it now has ' +
      'no production caller at all — `submitJob` gets `ExecutionOutcome` from the `Executor` ' +
      'port, which flattens every failure to `{nodeId, reason}` by deliberate design, so the ' +
      'one job path **cannot** see this classification. What the generation loop counts ' +
      'instead is distinct nodes that failed, bounded by `DEFAULT_MAX_GENERATIONS`; the cost ' +
      'is that a shard whose module traps burns up to three nodes rather than being given up ' +
      'on after one classified `task` failure, and that trade is recorded rather than hidden. ' +
      'The entry stays because the classification is still computed, still correct, and still ' +
      'the thing a kind on `ExecutionOutcome` would restore — see this phase’s deferred list.',
    file: 'packages/net/src/churn.ts',
    find: "if (cause instanceof RpcFailure && cause.detail.kind === 'send-refused') {",
    replace: "if (false && cause instanceof RpcFailure && cause.detail.kind === 'send-refused') {",
    caughtBy: ['packages/net/src/churn.test.ts'],
    signature: "expected 'node' to be 'sender'",
    signatureSource: 'rendered-at-runtime',
  },
  {
    id: 'M6',
    why:
      "NET-10, on the exec branch. `EgressGuard.send` still refuses the frame, so the " +
      'bytes do not leave either way — what the pre-scan buys is that the requestor is ' +
      '*told*. Without it the responding leg of `rpc.ts` swallows the refusal by design ' +
      'and the requestor waits out its whole budget, unable to tell "your data may not ' +
      'leave that node" from "that node is gone". This is the mutation that proves a ' +
      'sovereignty refusal is legible and not merely effective.',
    file: 'packages/net/src/agent.ts',
    find: 'const violated = refusedReason(egress, from, candidateBody, executor.nodeId)',
    replace: 'const violated = null',
    caughtBy: [
      'packages/net/src/sovereign-egress.test.ts',
      'packages/net/src/sovereign-execution.test.ts',
      'packages/node/src/named-refusal.node.test.ts',
    ],
    signature: 'stops a map step that forgot to aggregate and tried to ship its input',
    signatureSource: 'test-title',
  },
  {
    id: 'M7',
    why:
      "DATA-10. `submitJobWithEgress` registers each sovereign shard's input on every " +
      'supplied guard before the job runs, and gives the holds back in a `finally`. ' +
      'Removing the registration leaves the release loop and the manifest slicing intact, ' +
      'so the code still looks like it is guarding something — and the raw row crosses the ' +
      'wire inside a block reply.',
    file: 'packages/net/src/submit-with-egress.ts',
    find: 'for (const guard of guards) held.push(guard.guard(label, encoded.bytes))',
    replace: 'void label',
    caughtBy: ['packages/node/src/sovereign-block-refusal.node.test.ts'],
    signature: '63 raw bytes inside a 106-byte frame',
    signatureSource: 'rendered-at-runtime',
  },
  {
    id: 'M8',
    why:
      'NET-10, on the block branch. Same mechanism as `M6` one branch over, and it needs ' +
      'its own entry because it fails differently: a block request for registered bytes ' +
      'that is not pre-scanned is not refused-and-named, it hangs until the requestor’s ' +
      'budget expires. A peer cannot tell that from a node that has gone away.',
    file: 'packages/net/src/agent.ts',
    // The line grew a second consultation on 2026-08-02 — DATA-10's durable CID set is
    // asked before the payload scan. `find` follows it rather than being loosened: an
    // entry that matched a prefix would keep passing while the half it names stopped
    // running. `replace` nulls BOTH consultations, because either one surviving would
    // still refuse and this entry's claim is that the branch asks at all.
    find:
      '      const violated =\n' +
      '        durable ?? refusedReason(options.egress, from, encodeResponse(found), executor.nodeId)',
    replace: '      const violated: string | null = null',
    caughtBy: [
      'packages/net/src/named-refusal.test.ts',
      'packages/node/src/named-refusal.node.test.ts',
      'packages/node/src/sovereign-block-refusal.node.test.ts',
    ],
    signature: 'does ask, on the same instrument, once something is registered',
    signatureSource: 'test-title',
  },
  {
    id: 'M12',
    why:
      'SCHED-06 / BROW-04. The one line that makes a wall-clock bound on untrusted guest code ' +
      'exist at all. A guest `run()` is synchronous and V8 has no fuel metering, so nothing ' +
      'on the executing thread can interrupt it and killing the thread is the only mechanism ' +
      'available. Left inert, a 52-byte looping module wedges an unauthenticated node ' +
      'outright — the admission slot’s `finally` sits around an await that never settles and ' +
      'the RPC timeout’s own `setTimeout` never runs either. It is a substitution rather than ' +
      'a deletion because deleting it leaves `timer` undefined, which fails as a ' +
      'ReferenceError rather than as the hang the defect actually is.',
    file: 'packages/core/src/executor/worker-executor.ts',
    find: '      const timer = setTimeout(() => this.#expire(id), this.#deadlineMs)',
    replace: '      const timer = setTimeout(() => {}, this.#deadlineMs)',
    caughtBy: ['packages/core/src/executor/worker-executor.test.ts'],
    signature: 'Error: Test timed out in 5000ms.',
    signatureSource: 'rendered-at-runtime',
  },
  {
    id: 'M16',
    why:
      'DET-06. A refusal in `output_write` is absorbing, and this line is the whole of ' +
      'that. Without it a module spends its refusal — an over-cap write the host will not ' +
      'take — and then launders it with a small acceptable one, and the host returns the ' +
      'small write as the module’s answer with `ok: true`. It is the case that separates ' +
      'this fix from the obvious one, which clears the slot on refusal and leaves the ' +
      'mirror wide open.',
    file: 'packages/core/src/executor/wasm.ts',
    find: "          if (sink.at.state === 'refused') return\n",
    replace: '',
    caughtBy: ['packages/core/src/executor/wasm.test.ts'],
    signature: 'cannot have a refusal laundered by a smaller write that follows it',
    signatureSource: 'test-title',
  },
  {
    id: 'M10',
    why:
      'DATA-05, the taking half. `serveAgent` is the only production caller that declares a ' +
      "sovereign task's input to this node's tap, and it is the caller precisely because it " +
      'is also the layer that gives the hold back once the reply frame has settled. With this ' +
      'line inert the tap holds nothing for a dispatched sovereign task, so the reply carrying ' +
      'the raw row is scanned against an empty set and forwarded — the leak the whole of ' +
      'DATA-05 exists to stop, with every surrounding mechanism still present and looking ' +
      'correct.',
    file: 'packages/net/src/agent.ts',
    find: "        egress === 'holds-no-registrations'\n          ? null",
    replace: "        egress === 'holds-no-registrations' || true\n          ? null",
    caughtBy: ['packages/net/src/sovereign-egress.test.ts'],
    signature: 'and the tap refuses the leaking reply',
    signatureSource: 'test-title',
  },
  {
    id: 'M11',
    why:
      'DATA-05, the giving-back half. A hold is a value so that nobody can give back a hold ' +
      'they did not take — the defect where one unauthenticated public exec stripped a ' +
      "sovereign payload's guard. This flag is what stops the *same* holder doing it twice: " +
      'without it, a caller that releases on two exits decrements the count twice and steals ' +
      "a concurrent dispatch's hold, which is the identical failure reached by a different " +
      'route. `serveAgent` releases inside a `finally`, so double release is a live path.',
    file: 'packages/net/src/egress.ts',
    find: '        if (given) return\n',
    replace: '',
    caughtBy: ['packages/net/src/egress.test.ts'],
    signature: "expected [] to deeply equal [ 'alice-row' ]",
    signatureSource: 'rendered-at-runtime',
  },
  {
    id: 'M17',
    why:
      'AUTH-04. The refusal that makes a certificate name a user who consented to it. ' +
      'Left inert, anybody obtains a provider-signed certificate naming any victim’s user ' +
      'key — reproduced before the fix, `verifyCertificate` accepted it — and the victim ' +
      'is then locked out of enrolling their own nodes, because the per-owner limiter ' +
      'keys on the very field the attacker chose. A guard made inert rather than deleted, ' +
      'because that is the shape a "just let it through while I debug" edit leaves.',
    file: 'packages/core/src/enrollment.ts',
    find: '    if (!holdsOwner) {',
    replace: '    if (false) {',
    caughtBy: ['packages/core/src/enrollment.test.ts'],
    signature: 'does not let a refused cross-user request consume the victim',
    signatureSource: 'test-title',
  },
  {
    id: 'M9',
    why:
      'A reply is matched against the peer its request went to, and this expression is the ' +
      'whole of that. Keying on the id alone restores the state where any peer that could ' +
      'reach this node could answer a request it was never sent — ids are a per-endpoint ' +
      'counter and every RemoteExecutor in a job shares one endpoint, so a sibling id is one ' +
      'increment away and the first frame wins. That is enough to forge N-version agreement ' +
      'out of a single machine, which is the one claim redundant execution exists to make.',
    file: 'packages/net/src/rpc.ts',
    find: 'return `${peer}\\u0000${id}`',
    replace: 'return String(id)',
    caughtBy: ['packages/net/src/rpc.test.ts'],
    signature: "expected 'FORGED-BY-C' to be 'ANSWERED-BY-B'",
    signatureSource: 'rendered-at-runtime',
  },
  {
    id: 'M20',
    why:
      'The same guarantee, pinned at the lookup instead of at the key, because the two ' +
      'catch different edits. M9 catches a key that stops naming the peer, which breaks ' +
      'both sides at once and is obviously wrong on sight. This catches the edit that ' +
      'looks reasonable: a receive path made tolerant so a peer whose address is spelled ' +
      'slightly differently still gets its reply matched. Correlation would then be by id ' +
      'alone again, on the one side an attacker controls, while `request` went on filing ' +
      'under the destination and every comment in the file went on being true. Pinned on ' +
      'the call rather than on the key’s body so the entry survives the separator being ' +
      'respelled — `27633c7` already respelled it once, from a raw byte to an escape.',
    file: 'packages/net/src/rpc.ts',
    find: 'const key = this.#pendingKey(from, id)',
    replace: "const key = [...this.#pending.keys()].find((k) => k.endsWith(`\\u0000${id}`)) ?? ''",
    caughtBy: ['packages/net/src/rpc.test.ts'],
    signature: "expected 'FORGED-BY-C' to be 'ANSWERED-BY-B'",
    signatureSource: 'rendered-at-runtime',
  },
  {
    id: 'M21',
    why:
      'DATA-05, the exit with nothing to show for itself. A reply abandoned because the ' +
      'endpoint closed sends no frame, so the only evidence the dispatch happened at all ' +
      'is what the tap holds afterwards — which is why the `#closed` check sits inside ' +
      'the try rather than as a bare return above it. Hoisting it is the tidy any reader ' +
      'would think safe: the send is skipped either way, and every test in the file still ' +
      'passes except the one that watches the tap. What it costs is a registration that ' +
      'is never given back, scanned against every frame the node sends for the rest of ' +
      'its life, produced by the ordinary act of shutting a node down mid-dispatch.',
    file: 'packages/net/src/rpc.ts',
    find: '    try {\n      if (this.#closed) return\n',
    replace: '    if (this.#closed) return\n    try {\n',
    caughtBy: ['packages/net/src/sovereign-egress.test.ts'],
    signature: 'releases when the endpoint closes between the outcome and the frame',
    signatureSource: 'test-title',
  },
  {
    id: 'M18',
    why:
      'CHURN-01. A shard’s history has to explain itself. A speculative copy that answered ' +
      '*with a failure* after the winner was taken fell between every bucket — not ' +
      '`uncompared`, because it did answer; not in the shard’s failures, because those ' +
      'were sealed when the winner returned — while still appearing in `attempted`. ' +
      '`attempted` and the copy record are the raw material any later exclusion or scoring ' +
      'mechanism reads, so a peer that reliably fails just after losing a race accrued no ' +
      'recorded failure at all.\n\n' +
      '**RE-TARGETED by Plan 20-12, not rewritten.** This pinned `coordinator.ts`’s ' +
      '`LateOutcome` recorder and was caught by `coordinator.test.ts`; 20-12 deleted both ' +
      'under WIRE-04. The behaviour did not go with them — 20-07 built the same bucket into ' +
      '`submitJob` as `SpeculativeCopy`’s `failed` arm, with a reason composed from the ' +
      'refusing node’s own words rather than `executeVerified`’s summary sentence. So the ' +
      'entry follows its subject to the module that now holds it. The plant is the same ' +
      'act — remove the arm — and the collapse it produces is the same: a copy that ' +
      'answered with a failure reads as one that never answered.',
    file: 'packages/core/src/job/submit.ts',
    find: "              outcome: 'failed',\n",
    replace: "              outcome: 'uncompared',\n",
    caughtBy: ['packages/core/src/job/submit.test.ts'],
    signature: 'gives a losing copy that answers with a FAILURE its own bucket, neither silent nor agreeing',
    signatureSource: 'test-title',
  },
  // `M19` stood here and is gone, deleted by Phase 20 plan 06 on 2026-08-04. It pinned
  // the **absence** of a peer count beside the start-outcome panel, and its `why` rested
  // on a premise that is now false in the tree: *"a report whose every production call
  // site opts out of the ledger that would fill it"*. Plan 20-02 gave both node factories
  // a real `StartOutcomeLedger` holding their own row, so a peer answers with something
  // it observed, the merged panel carries browser families the reading tab is not, and
  // `peers answering: N of M asked` beside those rows is a truthful tally of the peers
  // whose rows are in them rather than a tally of contributors that has none. The lie was
  // the juxtaposition and the juxtaposition has stopped being one — `demo/index.html`'s
  // `refreshReport` quotes the removed sentence at the line so the history is not lost.
  //
  // **Deleted rather than left drifting, and not deleted silently.** Its `find` —
  // `showReportOnly(report.text)` — no longer occurs, so the pre-commit guard refused the
  // commit that changed the render; an entry that cannot be planted guards nothing.
  //
  // **What replaces it, measured and handed to plan 20-13**, which owns this file: the
  // inverse defect is now `peers: () => running.transport.peers` in `demo/main.ts`'s
  // `startReport`, replaced by `peers: () => []`. That renders the local ledger instead
  // of the merged one — the page still shows a plausible report, `reached` and `asked`
  // both read 0, and every foreign family row disappears. It is invisible to any
  // single-tab reading, which is why its `caughtBy` is the three-engine
  // `peer-ledger.e2e.test.ts` and not this file's older two-tab sibling. The observed
  // failure text is recorded in `20-06-SUMMARY.md`.
  {
    id: 'B1',
    why:
      "SCHED-06 on the benchmark driver's requestor endpoint. Why it matters beyond " +
      'tidiness is recorded in `serve-agent-hooks.node.test.ts` itself: the memory-transport ' +
      'curve in `.planning/BENCHMARK-RESULTS.md` was measured with the sentinel at both of ' +
      'this driver’s `serveAgent` calls while the real-transport curve went through ' +
      '`FabricNode.start` and did admit, so the two published curves were taken under ' +
      'different node behaviour. Re-adding the sentinel at *either* call site puts that back.',
    file: 'packages/node/src/bin/bench.ts',
    find: "capacity: new LocalCapacity({ nodeId: 'requestor', maxConcurrent: DECLARED_ADMISSION_LIMIT }),",
    replace: "capacity: 'accepts-every-offer',",
    caughtBy: ['packages/node/src/serve-agent-hooks.node.test.ts'],
    signature: 'bin/bench.ts: two call sites, real admission at both, six sentinels twice',
    signatureSource: 'test-title',
  },
  {
    id: 'B2',
    why:
      'The same reversion on the driver’s worker loop. Two entries and not one, because ' +
      'the count that catches them is a count over the whole file: a single entry would be ' +
      'satisfied by a guard that only ever sees one of the two call sites, and this pair is ' +
      'what proves it sees either.',
    file: 'packages/node/src/bin/bench.ts',
    find: 'capacity: new LocalCapacity({ nodeId: id, maxConcurrent: DECLARED_ADMISSION_LIMIT }),',
    replace: "capacity: 'accepts-every-offer',",
    caughtBy: ['packages/node/src/serve-agent-hooks.node.test.ts'],
    signature: 'bin/bench.ts: two call sites, real admission at both, six sentinels twice',
    signatureSource: 'test-title',
  },
  {
    id: 'M2c',
    why:
      'SCHED-06 in the browser tier. `BrowserNode` composed a bare `WasmExecutor` whenever ' +
      '`createWorker` was omitted, so a tab ran an arbitrary peer’s WASM on its own main ' +
      'thread — where a wall-clock deadline cannot fire, because a guest `run()` is a ' +
      'synchronous call holding the very loop the timer would fire on, and where there is ' +
      'no thread to terminate. A 52-byte `loop br 0` wedged the tab permanently, `stop()` ' +
      'included. The Node tier had already been fixed by `WorkerExecutor({deadlineMs})`; ' +
      'the browser tier kept a route around it, justified in its own comment by tests that ' +
      'were never written. Restoring the branch on the option’s absence restores the ' +
      'unbounded path. The guard is a structural count rather than a behavioural one, for ' +
      'the same reason `M2b` is: the stronger half of this proof is a compile error, and ' +
      '`Mutation.project` admits no entry that would run `tsc`.',
    file: 'packages/browser/src/browser-node.ts',
    find: '    const worker = browserWorkerExecutor({',
    replace: '    const worker = options.createWorker === undefined ? null : browserWorkerExecutor({',
    caughtBy: ['packages/browser/src/browser-node-contract.node.test.ts'],
    project: 'node',
    signature:
      'browser-node.ts composes a killable thread and nothing else > constructs no main-thread executor, one worker-backed one, and branches on neither',
    signatureSource: 'test-title',
  },
  {
    id: 'M22',
    why:
      'VER-01. Reporting a disagreement is the one thing this module exists to do, and a ' +
      'majority rule is the “obvious” improvement that silently removes it: two colluding ' +
      'replicas out-vote an honest one, the fabric publishes their answer as verified, and ' +
      'the honest result appears nowhere in the record. The line is load-bearing precisely ' +
      'because the edit that breaks it reads like a fix — `groups.size > 1` must mean ' +
      'disagreement however the sizes are distributed.',
    file: 'packages/core/src/job/verify.ts',
    find: 'if (groups.size > 1) {',
    replace: 'if (groups.size > 1 && [...groups.values()].every((n) => n.length < 2)) {',
    caughtBy: ['packages/core/src/job/verify.test.ts'],
    signature: "expected 'agreed' to be 'disagreed'",
    signatureSource: 'rendered-at-runtime',
  },
  {
    id: 'M23',
    why:
      'The dial budget. `runDiscoveryRound` dials sequentially and a failed dial costs a ' +
      'full timeout, so this line is the whole of what bounds a discovery round’s wall ' +
      'clock — without it one round sits out dozens of timeouts and the tab discovers ' +
      'nothing until it returns. It lived inline in `demo/main.ts`, which does `fetch`, ' +
      'real libp2p dials and DOM notification, so no vitest project could import it: ' +
      'verification deleted the line and the whole suite stayed green. Extracting the ' +
      'decision into `dial-plan.ts` is what made the line observable at all; this entry ' +
      'is what keeps it observed.',
    file: 'packages/browser/src/dial-plan.ts',
    find: '    if (plan.length >= MAX_DIALS_PER_ROUND) break\n',
    replace: '',
    caughtBy: ['packages/browser/src/dial-plan.test.ts'],
    signature: 'stops at the budget rather than sitting out a timeout per candidate',
    signatureSource: 'test-title',
  },
  {
    id: 'M24',
    why:
      'AUTH-04, the caller-side half. `enrol` refuses a hand-assembled request naming a ' +
      'user who did not sign, but `requestEnrollment` is the path every honest node takes, ' +
      'and it closes the same hole one step earlier: the user key comes from whatever holds ' +
      'the private half, so naming a stranger is not something the function can be asked to ' +
      'do. Make it honour a supplied field and a rogue enrols under a victim’s identity ' +
      'through the front door — mislabelling the certificate and, because the per-owner ' +
      'limiter keys on that same field, spending the victim’s enrollment window too. ' +
      'Restored as a `??` fallback rather than a deletion, because “accept it if the caller ' +
      'bothered to pass one” is the shape a convenience edit leaves behind. ' +
      '**Retargeted 2026-08-16**, when the second parameter became a `UserSigner` so a ' +
      'visitor’s key could be a non-extractable `CryptoKey`: the derivation moved down into ' +
      '`seedUserSigner` and the line this plants on is now the read of it. The property, the ' +
      'catching case and the mechanism are all unchanged — a rogue `userKey` in `fields` is ' +
      'inert because the local below overwrites it in the returned spread, and planting this ' +
      'line is what makes the local itself rogue.',
    file: 'packages/core/src/enrollment.ts',
    find: '  const userKey = signer.userKey',
    replace:
      '  const userKey = (fields as { userKey?: PublicKeyHex }).userKey ?? signer.userKey',
    caughtBy: ['packages/core/src/enrollment.test.ts'],
    signature: 'cannot be handed a user key through its fields at all',
    signatureSource: 'test-title',
  },
  {
    id: 'M25',
    why:
      'B19 as reported did not reproduce — `settleRace` stopped inventing a `taskId`, and ' +
      '`RaceOutcome.losers` is a `RaceLoser[]`, so the hollow field has no spelling there. ' +
      'What did not exist was a guard on the half that survived: ' +
      '`SpeculationLedger.discard` is now the only path that mints a `Discarded`, and ' +
      'stamping its records with `\'\'` — the exact value the split removed from ' +
      '`settleRace`, relocated to the one place that can still hold it — left every case ' +
      'in `speculation.test.ts` and `coordinator.test.ts` green. Attribution is the whole ' +
      'reason the record is kept, and it was correct by inspection only. Stated honestly: ' +
      '`discarded` has no reader in this repository yet, so this guards a record that is ' +
      'written and not yet consumed.',
    file: 'packages/core/src/speculation.ts',
    find: 'this.#discarded.push({ taskId, nodeId, disagreed })',
    replace: "this.#discarded.push({ taskId: '', nodeId, disagreed })",
    caughtBy: ['packages/core/src/speculation.test.ts'],
    signature: 'names the task each discarded copy was a copy of, over a job of several',
    signatureSource: 'test-title',
  },
  {
    id: 'M26',
    why:
      'BROW-02. The negative count this parser already dropped and the enormous one it did ' +
      'not are the same attack from opposite ends — one erases another peer’s evidence, ' +
      'the other buries it — and the second is the more effective, because ' +
      '`StartOutcomeLedger.mergeOverlapping` keeps the *largest* count it is shown ' +
      '(`start-outcome.ts:364`). One entry claiming four billion therefore decided every ' +
      'rate in a merged report by itself. Measured with the ceiling removed: an aggregate ' +
      'that should read 100 read 4000000100.',
    file: 'packages/net/src/protocol.ts',
    find: ' || count > MAX_REPORTED_COUNT',
    replace: '',
    caughtBy: ['packages/net/src/start-report.test.ts'],
    signature: 'lets no single peer decide the aggregate by claiming a number nobody can hold',
    signatureSource: 'test-title',
  },
  {
    id: 'M27',
    why:
      'DET-03/DATA-08, the Node tier. Phase 14 made `trustAnchors` a required option, but a ' +
      'required option that is read and then not composed buys nothing — the whole milestone ' +
      'exists because a well-built mechanism was read and its wiring assumed. Unwrapping the ' +
      'guard here leaves every symbol in place and every anchor still declared, and the node ' +
      'silently runs modules nobody vouched for. Measured with it unwrapped: four of the five ' +
      'cross-process cases turn `insufficient` into `agreed`, and the accepted case stays ' +
      'green — a wiring proof made only of successes would not have moved at all. ' +
      'AOT-04 moved the find text from `provenance(compute)` to `provenance(abi)` on ' +
      '2026-08-04: the guard did not move and neither did the wrap order, but what it now ' +
      'wraps is the ABI router rather than the killable-thread executor directly, so the ' +
      'unwrapping this entry plants exempts a translated artifact as well as a ' +
      'source-compiled one. The measured counts above were taken before that change and ' +
      'are left as taken.',
    file: 'packages/node/src/fabric-node.ts',
    find: 'provenance(abi)',
    replace: 'abi',
    caughtBy: ['packages/node/src/signed-artifact.node.test.ts'],
    signature: "expected 'agreed' to be 'insufficient'",
    signatureSource: 'rendered-at-runtime',
    project: 'agents',
  },
  {
    id: 'M28',
    why:
      'DET-03/DATA-08, the browser tier, and the reason it needs its own entry: ' +
      '`trust-anchors.node.test.ts` stays green under this mutation, because ' +
      '`guardModuleProvenance(` is still textually present in the file and merely applied to ' +
      'nothing. A census that counts call sites cannot tell a composed guard from a decorative ' +
      'one; only a job dispatched through a real tab can. All nodes have equal functionality, ' +
      'so the browser tier needs the same proof as the Node tier rather than an argument by ' +
      'analogy from it. **The count that used to stand here — 20/20 — was measured on the ' +
      'tree of 2026-07-31 and expired**: 19-15 added the `attestResults` composition cases ' +
      'and the file now carries 26. The mutation has not been re-planted against them, so ' +
      'what this entry claims is the insensitivity and not a number; the number is struck ' +
      'rather than renumbered, because renumbering it would report a reading nobody took. ' +
      'AOT-04 moved the find text from `provenance(worker)` to `provenance(abi)` on ' +
      '2026-08-04, for the reason M27 records at its own line: the guard now wraps the ABI ' +
      'router rather than the worker executor directly, and the two tiers still spell it ' +
      'identically.',
    file: 'packages/browser/src/browser-node.ts',
    find: 'provenance(abi)',
    replace: 'abi',
    caughtBy: ['packages/node/src/two-tabs.e2e.test.ts'],
    project: 'e2e',
    signature: 'refuses a job whose record no tab pinned',
    signatureSource: 'test-title',
  },
  {
    id: 'M29',
    why:
      'DET-03 at the demo tier, and the one entry here that records a *change* rather than a ' +
      'guard. Before Phase 14, planting exactly this — both demo anchor sets emptied — changed ' +
      'nothing across fifteen e2e tests, which is what "built, not wired" reads like from the ' +
      'outside: a pinned authority nothing ever consults. It now takes the colouring job down. ' +
      'The entry exists so that if the demo ever stops dispatching its record, the silence ' +
      'comes back as a red test instead of as a passing suite.',
    file: 'packages/browser/demo/main.ts',
    find: 'options.trustAnchors ?? [KERNEL_TRUST_ANCHOR]',
    replace: '[]',
    caughtBy: ['packages/node/src/colouring-demo.e2e.test.ts'],
    project: 'e2e',
    signature: 'runs every cube on two nodes and shows which two',
    signatureSource: 'test-title',
  },
  {
    id: 'M30',
    why:
      'AUTH-03 in the browser tier, and the entry that closes the largest measured hole ' +
      'this ledger has ever recorded. Plan 15-03 planted exactly this scrambling — the ' +
      'owner id and owner key transposed, the audience replaced by an eight-character ' +
      'literal, the clock frozen at zero — and nothing in the repository moved: `tsc` ' +
      'exited 0, the substring count in `serve-agent-hooks.node.test.ts` stayed at 1, and ' +
      '345 browser tests passed in three engines. Phase 15’s verifier re-planted it and ' +
      'reproduced all three readings. What makes it the defect a reviewer would least ' +
      'expect to be caught is that the mutated node still *refuses* — it simply refuses ' +
      'for the wrong reason, naming the owner key where the owner id belongs, so every ' +
      'assertion of the form "the job failed" passes. Only a test that reads the refusal ' +
      '**text** against a live tab sees it, which is why `caughtBy` is an e2e file and ' +
      'not the argument-equality check that also fires: that check is source text, and ' +
      'the same defect planted in both factories would satisfy it.',
    file: 'packages/browser/src/browser-node.ts',
    // **Re-indented 2026-08-18, not re-aimed.** The authorizer was hoisted out of the
    // `serveAgent({…})` literal into a `const authorize` above the node construction, so
    // the local-combine path could read the same value; the four lines this plants into
    // are byte-identical apart from losing two spaces of indent. The entry is edited
    // rather than retired because the defect it plants, and the reading that catches it,
    // are unchanged — and because a ledger entry silently dropped on a refactor is the
    // failure the drift check above exists to make impossible.
    find:
      '      ownerId: sovereignty.ownerId,\n' +
      '      ...(sovereignty.ownerKey === undefined ? {} : { ownerKey: sovereignty.ownerKey }),\n' +
      '      audience,\n' +
      '      now: Date.now,',
    replace:
      "      ownerId: sovereignty.ownerKey ?? '',\n" +
      '      ...(sovereignty.ownerKey === undefined ? {} : { ownerKey: sovereignty.ownerId }),\n' +
      "      audience: 'deadbeef',\n" +
      '      now: () => 0,',
    caughtBy: ['packages/node/src/browser-capability.e2e.test.ts'],
    project: 'e2e',
    signature: "to contain 'no capability chain supplied'",
    signatureSource: 'rendered-at-runtime',
  },
  {
    id: 'M31',
    why:
      'SCHED-06 on the combine branch — the *taking* half. `offer()` reserves and `would()` ' +
      'asks the same question without consuming anything, so swapping them leaves the ' +
      'refusal text readable and the bound inert: no combine ever occupies a slot, ' +
      '`peakInFlight` never rises off zero, and a node answers an unlimited number of ' +
      'concurrent combines while still appearing to have admission control. It is M1 one ' +
      'branch over, and it is a separate entry because the two branches release ' +
      'separately and a fix to one has never implied a fix to the other. **What this ' +
      'mutation deliberately does not catch is worth writing down**: the two bound cases ' +
      'declare their saturation by reserving a slot directly on the node’s own ' +
      '`LocalCapacity`, so `would()` still sees a full table and still refuses — they stay ' +
      'green. Only the three release readings see it, which is why `caughtBy` names the ' +
      'in-process file and not the real-node one.',
    file: 'packages/net/src/agent.ts',
    find: 'const admission = capacity.offer({ shardId: slotKey, nodeId: options.executor.nodeId })',
    replace: 'const admission = capacity.would({ shardId: slotKey, nodeId: options.executor.nodeId })',
    caughtBy: ['packages/net/src/combine.test.ts'],
    signature: 'does not climb its high-water mark across twenty combines',
    signatureSource: 'test-title',
  },
  {
    id: 'M32',
    why:
      'SCHED-06 on the combine branch — the *refusing* half, and the line that closes ' +
      '16-05’s measured consequence. Until 16-06 nothing this repository could start was ' +
      'able to refuse a combine: `authorizeCapability` reaches its refusal rules through ' +
      '`task.label === "sovereign"` and no combine can carry that label, so every node ' +
      'admitted every combine and the fetch-amplification residue covered the whole ' +
      'fabric rather than only unauthenticated nodes. Deleting this return puts that back ' +
      'exactly, and it is the shape a "the reduce is stalling, let it through for now" ' +
      'edit leaves behind — the slot is still taken, the counters still read plausibly, ' +
      'and only the reply says anything is wrong. Caught on **both** layers, which is the ' +
      'point of listing two files: the in-process rig can count reads, and the real ' +
      '`FabricNode` proves the production factory is what wires it — a distinction this ' +
      'phase exists because 16-05’s defect survived two milestones by hiding from cheap ' +
      'fabrics.',
    file: 'packages/net/src/agent.ts',
    // Re-anchored 2026-08-03 by Plan 19-16, which gave the combine reply an
    // `attestation` field, so this return grew a key. The mutation is unchanged — delete
    // the refusal and the branch falls through to run the combine anyway — and only the
    // text it is keyed on moved. The cheap layer is what caught the drift.
    find:
      "      return { kind: 'combine', resultCid: null, reason: admission.reason, " +
      "attestation: 'signed-by-nobody' }\n",
    replace: '',
    caughtBy: ['packages/net/src/combine.test.ts', 'packages/node/src/admission.node.test.ts'],
    signature: 'AssertionError: expected CID(',
    signatureSource: 'rendered-at-runtime',
  },
  {
    id: 'M33',
    why:
      'AUTH-02 — the line that stops a verdict being permanent. `PeerVerifier` settled a ' +
      'peer’s verdict once and cached it for the life of the connection, so a node that ' +
      'enrolled *after* a peer had connected to it was excluded by that peer for ever, ' +
      'silently and with a correctly-named refusal the whole time. Deleting this call ' +
      'restores exactly that: every other reading stays green — the refusal is still named ' +
      '`no-records`, the peer is still connected, the gate still reports itself working — ' +
      'and only a peer whose answer *changes* is lost. It is the shape a "this getter ' +
      'should be pure" cleanup leaves behind, and the reason the side effect is documented ' +
      'on the getter rather than left to be discovered.',
    file: 'packages/libp2p/src/peer-verifier.ts',
    find: '    for (const peer of peers) this.#refresh(peer)\n',
    replace: '',
    caughtBy: ['packages/node/src/peer-verifier.node.test.ts'],
    signature: 'takes it once it holds a certificate',
    signatureSource: 'test-title',
  },
  {
    id: 'M34',
    why:
      'AUTH-02 — the half of the retry that bounds it rather than enables it. Re-asking ' +
      'is only safe because a refusal that cannot change is never re-asked; drop one kind ' +
      'out of `FINAL` and this node spends an RPC per interval, for ever, on a peer that ' +
      'already presented somebody else’s certificate. `nodeKey-mismatch` is the right kind ' +
      'to plant on because it is the impersonation case — the one where repeatedly asking ' +
      'is not merely wasteful but is work an unverified peer gets to command. Nothing ' +
      'about the verdict changes, so every refusal-name assertion in the file stays green ' +
      'and only the request count moves: the same shape as NET-08, where a bound placed ' +
      'below a fetch loop left both refusal-text readings intact while reads went 0 to 2.',
    file: 'packages/libp2p/src/peer-verifier.ts',
    find: "  'nodeKey-mismatch',\n",
    replace: '',
    caughtBy: ['packages/node/src/peer-verifier.node.test.ts'],
    signature: 'never re-asks a refusal that cannot change',
    signatureSource: 'test-title',
  },
  {
    id: 'M35',
    why:
      'AUTH-02 — the generation counter must be per verifier, and this plants the version ' +
      'that looks right. Re-asking made two asks for one peer able to be in flight at ' +
      'once, so a stale answer can now arrive after a fresh one and overwrite it. A ' +
      'counter kept beside each peer’s own entry is the obvious shape and is wrong: ' +
      '`#onDisconnect` deletes that entry, so the ask issued after a reconnect is handed ' +
      'the same number as the one still in flight from before the disconnect, the guard ' +
      'compares equal on two different asks, and a peer that is verified right now is ' +
      'excluded by an answer about a connection that has ended. **This was a real defect ' +
      'and not a hypothetical** — it was found by probing the guard rather than trusting ' +
      'it, which is why the entry exists at all: the first version of the guard was ' +
      'unmeasured and nothing in the suite moved when it was weakened.',
    file: 'packages/libp2p/src/peer-verifier.ts',
    find: '    this.#generations += 1\n    const generation = this.#generations\n',
    replace: '    const generation = (this.#lastAsk.get(peerId)?.generation ?? 0) + 1\n',
    caughtBy: ['packages/node/src/peer-verifier.node.test.ts'],
    signature: 'discards an answer from an ask that a disconnect and reconnect superseded',
    signatureSource: 'test-title',
  },
  // `M36` stood here and is gone, deleted by Phase 20 plan 01 on 2026-08-04 exactly as
  // its own `why` instructed: *"When WIRE-04 really lands, this entry is the thing to
  // delete — not the assertion, which by then has a behaviour to describe."* It pinned an
  // **absence** — that `submitJob` called `executeVerified` once per shard and nothing
  // retried a selected executor that refused at exec — and the absence is closed: the
  // generation loop is `submit.ts`'s, and `W1` through `W5` below are the five defects
  // planted into it and watched go red. The assertion `M36` protected, in
  // `discovery-agents.node.test.ts`, is the armed tripwire this plan deliberately turned
  // red and does **not** repair; plan 20-04 rewrites it to require the re-pick. An entry
  // deleted with no note in its place reads as an entry that was never there, which is
  // the failure this whole file exists to prevent, so the note stays.
  {
    id: 'M37',
    why:
      'SCHED-04 on the browser tier — the defect this catches is a **divergence**, not a ' +
      'breakage, which is why nothing already in the repository saw it. `window.o2.' +
      'capacity()` reads `node.admission`; the wire answer is composed by whatever object ' +
      '`serveAgent` was handed. Hand it a second `LocalCapacity` built without the ' +
      'governor and the two stop agreeing: the page still reports `{dutyCycle: 0.25, ' +
      'slots: 2}` and every in-page assertion in `duty-cycle-tab.e2e.test.ts` stays green, ' +
      'while the tab advertises 8 slots to every peer that asks and takes on four times ' +
      'the work its user capped it to. It is the same class of defect that file already ' +
      'records against `GovernedExecutor` — the right value read from the wrong object — ' +
      'and it survived there once for exactly this reason. **Measured: 5 passed, 1 ' +
      'failed**, the one being the peer’s reading. That divergence is the whole argument ' +
      'for taking criterion 3’s browser half off the wire instead of inferring it from ' +
      'shared construction, and this entry is what keeps the reading honest.',
    file: 'packages/browser/src/browser-node.ts',
    find: '      capacity: admission,',
    replace:
      '      capacity: new LocalCapacity({\n' +
      '        nodeId,\n' +
      '        maxConcurrent: options.maxConcurrentTasks ?? DEFAULT_MAX_CONCURRENT_TASKS,\n' +
      '      }),',
    caughtBy: ['packages/node/src/duty-cycle-tab.e2e.test.ts'],
    signature: 'expected { slots: 8, inFlight: +0 } to deeply equal { slots: 2, inFlight: +0 }',
    signatureSource: 'rendered-at-runtime',
    project: 'e2e',
  },
  {
    id: 'M38',
    why:
      'VER-10. `composeQuorum`’s ok arm returned the literal `\'independent\'` from Phase 6 until ' +
      '2026-08-02 while `classifyAttestation` sat two functions below, written in the same file in ' +
      'the same phase to compute exactly this. The constant was right in every case the unit tests ' +
      'reached and wrong at size 1 — one node reporting that separate operators agreed with each ' +
      'other — which is a defect that is correct wherever it is looked at. **What this entry also ' +
      'records is where the property is NOT guarded**: Plan 19-08 planted this same substitution ' +
      'and `quorum-agents.node.test.ts` stayed GREEN at 3 passed, because a shard’s receipt comes ' +
      'from `attestationReceipt(verified)` in `receiptFor` and never from `QuorumResult.strength`. ' +
      'That separation is correct and is why the across-process file cannot carry this claim. ' +
      '**One clause added 2026-09-16 so the sentence above is not read as a statement about ' +
      'today:** the literal it names, `\'independent\'`, is no longer a label this fabric can ' +
      'reach at all. VER-12 made it require two certificate issuers and the owner ruled one ' +
      'provider (`.planning/OWNER-ACTIONS.md` §3c), so the strongest label composition now ' +
      'produces is `\'single-issuer\'`. The defect this entry records is historical and its ' +
      'plant was NOT re-run on 2026-09-16 — plan 45-04 planted M42, the issuer refusal and the ' +
      'issuer conjunct, and this entry was not among them. What is claimed here is only that ' +
      'the constant would now be a stronger lie than it was when it ran, not that it was ' +
      're-observed.',
    file: 'packages/core/src/quorum.ts',
    find: '    strength: classifyAttestation(members),',
    replace: "    strength: 'independent',",
    caughtBy: ['packages/core/src/quorum.test.ts'],
    signature: 'composes a quorum whose strength its own members support, not a constant',
    signatureSource: 'test-title',
  },
  {
    id: 'M39',
    why:
      'VER-03 — eclipse resistance, and the position of the rule rather than the rule itself. ' +
      'Asking `sharedRelay` of the candidate **pool** instead of the chosen **members** is the ' +
      'tempting simplification, and it was live in this file for a day: a pool on relay-1, relay-1 ' +
      'and relay-2 has no shared dependency, so the pool-level check passes, and the two members ' +
      'drawn at `size: 2` both hang off relay-1. That composition reports a redundancy of two ' +
      'against a single point of failure. Pool-refusal implies member-refusal and the converse ' +
      'fails, so the pool position is strictly the weaker one — measured rather than argued, on ' +
      'the run that moved it back.',
    file: 'packages/core/src/quorum.ts',
    find: '    const shared = sharedRelay(members, rules.peerIdOf)',
    replace: '    const shared = sharedRelay(distinct, rules.peerIdOf)',
    caughtBy: ['packages/core/src/quorum.test.ts'],
    signature: 'refuses a one-member quorum that hangs off a single relay',
    signatureSource: 'test-title',
  },
  {
    id: 'M39b',
    why:
      'VER-03 — the second arm of rule 2, added 2026-08-14, and the argument that it is not ' +
      'decoration. `relayIds` names relays by PEER ID while a quorum member is identified by ' +
      '`nodeKey`; two spellings of one node that never compare equal. So when the relay every ' +
      'other member depends on was ITSELF a member, no comparison in `quorum.ts` could see it — ' +
      'and because a relay binds a socket it enrols `seed`, whose dependency set is empty, so ' +
      '`sharedRelay` returned `null` and the quorum composed while reporting a redundancy one ' +
      'node’s failure would erase. That is the browser tier’s own topology, not a contrived ' +
      'one. Dropping the mapping at the call site restores exactly the old, silent behaviour ' +
      'while leaving every other line of the rule in place, which is what makes it the right ' +
      'plant: it cannot be caught by a test that merely reads rule 2, only by one that reads ' +
      'this case.',
    file: 'packages/core/src/job/submit.ts',
    find: '          peerIdOf: (certificate) => peerIdByNodeKey.get(certificate.nodeKey) ?? null,\n',
    replace: '',
    caughtBy: ['packages/core/src/job/submit.test.ts'],
    signature: 'refuses when the relay every other candidate depends on is itself a candidate',
    signatureSource: 'test-title',
  },
  {
    id: 'M40',
    why:
      'VER-03, the rule deleted outright rather than moved, and the entry that says which case ' +
      'carries the claim — **re-measured across real processes on 2026-08-04, which is the ' +
      'whole of what Plan 19-19 was for.** Planted against the whole file: 1 failed, 3 passed, ' +
      'and the one that failed is the one-relay fabric, whose three executors are now spawned ' +
      '`bin/agent.ts` processes given `--relay-addr` and no `--port`. Before 19-19 that same ' +
      'plant reddened only an IN-PROCESS fixture (19-08 recorded 1 failed, 2 passed), because ' +
      'the binary bound a port unconditionally and could make nothing but a `seed` with ' +
      '`relayIds: []`; `19-VERIFICATION.md` scored criterion 1 PARTIAL for exactly that, since ' +
      'the criterion names `bin/agent.ts` as the entry point. The other three cases still ' +
      'CANNOT redden here and that is by construction, not by luck: their agents are given no ' +
      'relay at all, so `sharedRelay` answers `null` on sight of a seed. A reader who takes the ' +
      'three-operator fabric as evidence for rule 2 has taken a green that could not have gone ' +
      'red.',
    file: 'packages/core/src/quorum.ts',
    find: '  if (requireIndependentPaths) {',
    replace: '  if (false as boolean) {',
    caughtBy: ['packages/node/src/quorum-agents.node.test.ts'],
    signature: "expected 'composed' to be 'not-composed'",
    signatureSource: 'rendered-at-runtime',
    project: 'agents',
  },
  {
    id: 'M41',
    why:
      'The one entry here that guards a **retraction**. Between 2026-08-02 and 2026-08-03 this ' +
      'function required a member with `discoverability === \'seed\'`, and the owner retracted it ' +
      'in `0314208` for keying on node kind — which `STATE.md` forbids outright, and which Phase ' +
      '3 had already falsified by dialling an iPhone at its `/p2p-circuit/webrtc` address and ' +
      'watching it run half of a 2×-redundant job. Reinstating the predicate disqualifies ' +
      'relay-discovered peers from quorum slots again, and six cases see it. The refusal payload ' +
      'in `replace` is reconstructed; the **predicate** is the one that was planted, and it is the ' +
      'predicate the cases read — each asserts `result.ok`, which inverts whatever the refusal ' +
      'carries. **RE-SITED 2026-09-16, Phase 45/VER-12.** The line this used to name — ' +
      '`const members = ordered.slice(0, rules.size)` — no longer exists: composition is now an ' +
      'issuer-grouped round-robin, and `ordered` went with it. What the plant needs is not that ' +
      'text but the point where the member set is COMPLETE, because the predicate it reinstates ' +
      'reads `members`. Sited on a declaration still being filled — an empty-array binding, say — ' +
      'the same plant would refuse every composition, which is an over-broad new rule rather than ' +
      'a re-site of the retracted one.',
    file: 'packages/core/src/quorum.ts',
    find: '  const members = spreadAcrossIssuers(distinct, rules.size)',
    replace:
      '  const members = spreadAcrossIssuers(distinct, rules.size)\n' +
      "  if (!members.some((c) => c.discoverability === 'seed')) {\n" +
      "    return refuse({ kind: 'no-candidates' }, 'no member of this quorum is a seed')\n" +
      '  }',
    // `signature` is left exactly as it was, and the forward reference this comment used
    // to carry is answered rather than left standing: it said *"plan 45-04 does that"*,
    // and 45-04 planted M42, the issuer refusal and the issuer conjunct — **not this
    // entry.** So no run has re-observed this string. That is not the state M42 was in
    // and the difference is the point: this is a `test-title` signature, so the cheap
    // layer checks it on every ordinary run and did, against a title that has not moved.
    // Read the untouched string as untouched, not as drift, and not as unverified either.
    caughtBy: ['packages/core/src/quorum.test.ts'],
    signature: 'does not disqualify relay-discovered peers from the slots of a quorum',
    signatureSource: 'test-title',
  },
  {
    id: 'M42',
    why:
      'VER-10 / criterion 1 — the conflation the whole requirement exists to forbid. One operator ' +
      'agreeing with itself is `owner-domain`; two operators agreeing is `independent`, and the ' +
      'stronger claim may never be reported for the weaker fact. Relaxing the threshold by one is ' +
      'the shape a "surely one is enough" edit leaves behind, and it is invisible to every ' +
      'assertion of the form "a strength was reported". Plan 19-09 planted a two-line variant of ' +
      'the same defect and watched `owner-domain-agents.node.test.ts` report ' +
      '`expected \'independent\' to be \'owner-domain\'` on one arm and ' +
      '`expected \'independent\' to be \'owner-attested\'` on the other **under one plant**, which ' +
      'is the evidence that one expression produces both labels. ' +
      '**RE-SITED 2026-09-16, Phase 45/VER-12, and the choice of branch is the whole of the ' +
      'entry.** `classifyAttestation` now decides in two steps: ' +
      '`operators.size >= 2 && issuers.size >= 2` answers `independent`, and ' +
      '`operators.size >= 2` answers `single-issuer`. The obvious new home is the first line — ' +
      'relax its operator conjunct to `>= 1` — and that plant is INERT on every fixture that ' +
      'catches this entry: those fixtures carry ONE issuer, so `issuers.size >= 2` is false, ' +
      'control falls straight through, and the answer does not move. That is a mutation sited ' +
      'downstream of a decision already taken, which is the Phase 44 shape that stayed green and ' +
      'was reported as a blind instrument. It is therefore sited on the branch that actually ' +
      'decides for a one-issuer fixture: relaxed to `>= 1`, a two-node ONE-operator set reports ' +
      '`single-issuer` where it should report `owner-domain`, and the label moves.',
    file: 'packages/core/src/quorum.ts',
    find: "  if (operators.size >= 2) return 'single-issuer'",
    replace: "  if (operators.size >= 1) return 'single-issuer'",
    // **`signature` REWRITTEN 2026-09-16 from a run, by plan 45-04, and this closes the
    // interim state 45-01 opened.** It read `expected 'independent' to be 'owner-domain'`
    // — observed, but against the pre-Phase-45 expression, and the label this plant now
    // produces has moved. 45-01 left it alone rather than guess, because the cheap layer
    // checks a `rendered-at-runtime` signature against nothing and an UNOBSERVED sentence
    // in the ledger is worse than a stale observed one. It is no longer a guess: the
    // re-sited `find` below was planted against a GREEN tree and
    // `quorum-agents.node.test.ts` printed the string recorded here at `:734`, in
    // *degrades to owner-domain on the default dial…* — 1 failed, 3 passed (4), exit 1,
    // 14.44 s on a host its own banner called quiet (load/core 0.70 before, 0.73 after).
    // `quorum.ts` was restored by the surgical inverse and `cmp` exited 0.
    caughtBy: ['packages/node/src/quorum-agents.node.test.ts'],
    signature: "expected 'single-issuer' to be 'owner-domain'",
    signatureSource: 'rendered-at-runtime',
    project: 'agents',
  },
  {
    id: 'M81',
    why:
      'VER-12 / criterion 1 — the issuer refusal itself, deleted rather than moved. A quorum every ' +
      'member of which was vouched for by ONE provider is one attacker’s reach however many ' +
      'operators its certificates name: subvert that provider and every member is forgeable, so ' +
      'the redundancy the caller asked for is one a single party could have minted entirely. With ' +
      'this condition disabled `composeQuorum` never emits `single-issuer-quorum` and goes back to ' +
      'composing the one-issuer member set it composed before Phase 45 — the exact pre-phase ' +
      'behaviour, which is what makes M40’s `false as boolean` idiom the right plant here rather ' +
      'than a new rule invented for the occasion. **Why the rule is load-bearing even though the ' +
      'live path waives it, stated because a reader will otherwise wonder:** ' +
      '`packages/core/src/job/submit.ts` passes `requireDistinctIssuers: false` under the owner ' +
      'ruling of 2026-09-16 — `.planning/OWNER-ACTIONS.md` §3c, one certificate provider with the ' +
      'lower ceiling accepted — because refusing on the live path would stop every public shard at ' +
      '`redundancy >= 2` from composing at all, killing redundant verification. That waiver turns ' +
      'off the REFUSAL and not the PREFERENCE: the issuer-grouped round-robin still runs ' +
      'unconditionally, so this condition is precisely what a second provider’s arrival switches ' +
      'back on, and it is the only thing standing between a caller who does NOT waive it and a ' +
      'member set that reports a redundancy one provider supplied.',
    file: 'packages/core/src/quorum.ts',
    find: '  if (requireDistinctIssuers && members.length >= 2 && memberIssuers.size === 1) {',
    replace: '  if (false as boolean) {',
    // Observed 2026-09-16 under the plant, not predicted: `1 failed | 31 passed (32)`,
    // exit 1, the assertion reading `expected true to be false` at
    // `quorum.test.ts:666` on `refused.ok`. The **title** is recorded rather than that
    // assertion because a title is source text, so the cheap layer can check it — and
    // `expected true to be false` names no property at all. Both were in the same run.
    caughtBy: ['packages/core/src/quorum.test.ts'],
    signature: 'refuses a one-issuer quorum under the default rule, and composes it when waived',
    signatureSource: 'test-title',
  },
  {
    id: 'M82',
    why:
      'VER-12 / criterion 2 — the conjunct is the whole of the requirement, so dropping it restores ' +
      'the exact expression Phase 45 replaced. Before 2026-09-16 `classifyAttestation` answered ' +
      '`independent` on `operators.size >= 2` alone, which reads two operator NAMES as two parties; ' +
      'VER-11 had already established that a provider derives `operatorId` from the user key, and a ' +
      'user key is one keygen, so the operator count bounds an attacker only as far as the provider ' +
      'that signed it. The second conjunct is what makes the label a statement about PROVIDERS. ' +
      'This is the companion plant to M81 and it fails in the opposite direction: M81 lets a ' +
      'one-issuer set through the composer, this one lets a one-issuer set wear the strongest label ' +
      'once it is through. A green here would mean the phase’s central claim is unguarded. ' +
      '**Sited on the conjunct and not on its operator threshold**, for the reason M42 records at ' +
      'length: relaxing `operators.size` in this same line is INERT on a one-issuer fixture, ' +
      'because `issuers.size >= 2` is false and control falls straight through.',
    file: 'packages/core/src/quorum.ts',
    find: "  if (operators.size >= 2 && issuers.size >= 2) return 'independent'",
    replace: "  if (operators.size >= 2) return 'independent'",
    // Observed 2026-09-16 under the plant: `4 failed | 28 passed (32)`, exit 1, every one
    // of the four reading `expected 'independent' to be 'single-issuer'`. Three of those
    // four are cases this entry does not claim — the census fixtures at `:270` and `:485`
    // and criterion 1’s waived half at `:682` — and the title recorded below is criterion
    // 2’s own, `:748`. A signature of the assertion text would have matched whichever of
    // the four happened to print first and could not tell them apart.
    caughtBy: ['packages/core/src/quorum.test.ts'],
    signature: 'classifies all four strengths off one expression, operators and issuers together',
    signatureSource: 'test-title',
  },
  {
    id: 'M43',
    why:
      'The 2026-08-03 quorum ruling, first half of a pair — and the pair must be read together, ' +
      'because each is the other’s opposite failure. Ignoring `onQuorumShortfall` and degrading ' +
      'every shortfall means a caller that said in as many words that a weaker answer is useless ' +
      'to it silently gets one: the job completes, the shard is marked degraded, and nothing the ' +
      'caller asked for was honoured. The dial is read at the one point a shortfall exists and ' +
      'nowhere else, so there is no second site where a fix could be applied and this one left. ' +
      'Plan 19-06 planted a narrower in-process variant of the same defect and took 1 failed / 60 ' +
      'passed in `submit.test.ts`; the entry is keyed on the across-process reading because that ' +
      'is the one measured against this exact `replace`.',
    file: 'packages/core/src/job/submit.ts',
    find:
      "      degraded: spec.onQuorumShortfall === 'runs-at-available-redundancy',\n" +
      "      refusal: spec.onQuorumShortfall === 'refuses-the-shard' ? composition.reason : null,",
    replace: '      degraded: true,\n      refusal: null,',
    caughtBy: ['packages/node/src/quorum-agents.node.test.ts'],
    signature: "expected 'agreed' to be 'insufficient'",
    signatureSource: 'rendered-at-runtime',
    project: 'agents',
  },
  {
    id: 'M44',
    why:
      'The same ruling, second half of the pair, and the reason `M43` alone is not enough: refusing ' +
      'every shortfall restores the pre-ruling behaviour the owner ruled **against**. A fabric too ' +
      'concentrated to compose stops running at all rather than running at available redundancy ' +
      'with a weaker label, so the default outcome of the whole mechanism inverts while every ' +
      'refusal string stays correct and every degrade assertion is simply never reached. A single ' +
      'entry pinned to one direction would be satisfied by a guard that only ever sees that ' +
      'direction; this pair is what proves the file sees either.',
    file: 'packages/core/src/job/submit.ts',
    find:
      "      degraded: spec.onQuorumShortfall === 'runs-at-available-redundancy',\n" +
      "      refusal: spec.onQuorumShortfall === 'refuses-the-shard' ? composition.reason : null,",
    replace: '      degraded: false,\n      refusal: composition.reason,',
    caughtBy: ['packages/node/src/quorum-agents.node.test.ts'],
    signature: "expected 'insufficient' to be 'agreed'",
    signatureSource: 'rendered-at-runtime',
    project: 'agents',
  },
  {
    id: 'M45',
    why:
      'The ruling’s third consequence, and the one this phase would most easily have shipped ' +
      'unpinned. `ShardResult.degraded` used to mean "fewer replicas than asked for" alone; 19-06 ' +
      'widened it to cover a verification shortfall too, so a shard that got its redundancy but ' +
      'not its independence reports degraded. Reverting the widening leaves a caller filtering on ' +
      'that flag accepting a shard whose quorum was refused, at full redundancy, with the ' +
      'composer’s reason sitting unread beside it. **The weakness of this entry is its signature ' +
      'and it is stated rather than hidden**: the only text recorded on the run that observed it ' +
      'is `expected false to be true`, which a flake could also produce, and the summary did not ' +
      'say which of the two degrading fabrics spoke. The cheap layer still holds the `find`; ' +
      'closing the rest is a matter of re-planting and pasting the FAIL line. ' +
      '**Both were done on 2026-08-04 by Phase 20 plan 01, and the entry moved for a reason ' +
      'that plan did not predict.** That plan’s interface block named `M36` as the one entry its ' +
      'edit would redden; this one reddened too, because the generation loop necessarily rewrites ' +
      'the `degraded` expression — it now reads the replicas that ANSWERED rather than the ones ' +
      'that were placed, so a shard topped up to full redundancy across two generations is ' +
      'correctly not degraded. The mutation is unchanged in substance: drop the `gate.degraded` ' +
      'term and a shard whose quorum was refused at full redundancy reports clean. Re-planted ' +
      'against the new expression and re-measured: **2 failed, 2 passed** in ' +
      '`quorum-agents.node.test.ts`, and the FAIL line is now pasted in below, which upgrades ' +
      'this entry out of the weak-signature class it spent a phase in.',
    file: 'packages/core/src/job/submit.ts',
    find:
      '        degraded:\n' +
      '          gate.degraded ||\n' +
      "          (settled.status === 'agreed' ? settled.replicas < spec.redundancy : placementDegraded),",
    replace:
      '        degraded:\n' +
      "          (settled.status === 'agreed' ? settled.replicas < spec.redundancy : placementDegraded),",
    caughtBy: ['packages/node/src/quorum-agents.node.test.ts'],
    signature:
      'degrades to owner-domain on the default dial, is refused in the composer’s words on the strict one, and leaves a redundancy-1 job untouched by either',
    signatureSource: 'test-title',
    project: 'agents',
  },
  {
    id: 'M46',
    why:
      'VER-08. The agreeing set’s node ids and their attestations are two projections of one ' +
      'receipt, and this line is the whole of what keeps them in step. Built from two separately ' +
      'ordered arrays they line up wrongly — entry `a` carrying node `c`’s certificate — and every ' +
      'node-id assertion in the file still passes, because the ids were never the evidence. That ' +
      'is the argument for one field holding both rather than two fields that can disagree, and it ' +
      'is the defect a receipt built from a lookup reintroduces one layer up.',
    file: 'packages/core/src/job/verify.ts',
    find: '    agreeing: answered.map((r) => ({ nodeId: r.nodeId, attestation: r.attestation })),',
    replace:
      '    agreeing: (() => {\n' +
      '      const signatures = [...answered].sort((x, y) => y.nodeId.localeCompare(x.nodeId))\n' +
      '      return answered.map((r, i) => ({ nodeId: r.nodeId, attestation: signatures[i]!.attestation }))\n' +
      '    })(),',
    caughtBy: ['packages/core/src/job/verify.test.ts'],
    signature: 'gives every entry the attestation of the node that entry names',
    signatureSource: 'test-title',
  },
  {
    id: 'M47',
    why:
      'The third signing leg. `outputCid` is what makes a result attestation a statement about **an ' +
      'answer** rather than about a task, and without it one node’s signature over one shard ' +
      'verifies against a different answer to the same shard — which is exactly the forgery ' +
      'redundant execution exists to detect, performed with a real key and a real certificate. It ' +
      'is a field-drop rather than a rewrite because that is the shape a "the challenge is ' +
      'getting long" tidy leaves behind, and every surrounding check still passes.',
    file: 'packages/core/src/result-attestation.ts',
    find: '    partitionIndex: work.partitionIndex,\n    outputCid: work.outputCid,\n',
    replace: '    partitionIndex: work.partitionIndex,\n',
    caughtBy: ['packages/core/src/result-attestation.test.ts'],
    signature: 'does not verify against a different answer',
    signatureSource: 'test-title',
  },
  {
    id: 'M48',
    why:
      'The same challenge’s `nodeKey`, and the entry exists because the argument for the field ' +
      'that was written down first is **false**. Plan 19-13 predicted that dropping it would let ' +
      'B’s certificate plus A’s signature verify; it planted the drop and all 14 cases stayed ' +
      'green, because `verifyResultAttestation` verifies under `certificate.nodeKey` and Ed25519’s ' +
      'own key binding does that work whatever bytes were signed. What the field really buys is ' +
      'that two replicas of one shard sign **different bytes**, so an attestation is ' +
      'self-describing rather than meaningful only in company with the certificate it travels ' +
      'with — and this entry pins that property, which is the one that can fail.',
    file: 'packages/core/src/result-attestation.ts',
    find: '    outputCid: work.outputCid,\n    nodeKey,\n',
    replace: '    outputCid: work.outputCid,\n',
    caughtBy: ['packages/core/src/result-attestation.test.ts'],
    signature: 'gives two nodes different bytes to sign',
    signatureSource: 'test-title',
  },
  {
    id: 'M49',
    why:
      'The combine verb, and it guards the half `PROJECT.md` calls the verified one. A reduction ' +
      'over sovereign contributions is trusted for the map and **verified for the aggregation**, ' +
      'so a combine signature has to cover the order the inputs were merged in. Sorting the list ' +
      'inside the challenge makes a reordered combine verify against a result it did not produce, ' +
      'and sorting is the reflex — `payloadOf` sorts `relayIds` one module over, for a genuinely ' +
      'different reason. The line carries a comment saying never to sort it; this entry is what ' +
      'makes the comment a reading.',
    file: 'packages/core/src/result-attestation.ts',
    find: '    inputCids: [...inputCids],',
    replace: '    inputCids: [...inputCids].sort(),',
    caughtBy: ['packages/core/src/result-attestation.test.ts'],
    signature: 'signs a combine over its inputs in merge order, never sorted',
    signatureSource: 'test-title',
  },
  {
    id: 'M50',
    why:
      'VER-08/09/10 — the wrapper that turns a result into evidence, replaced by the truthful ' +
      'sentinel. A node that reports `signed-by-nobody` is not lying, and that is what makes this ' +
      'the dangerous edit: nothing throws, no refusal is named, and every receipt downstream falls ' +
      'to the named absence with `agreeing: 2, verified: 0`. A reader sees a weaker report rather ' +
      'than a broken one. Planted by both 19-09 and 19-15; the caught file is the one 19-15 named ' +
      'with a line number, and the signature is that case’s title.',
    file: 'packages/core/src/executor/attesting-executor.ts',
    find:
      '        attestation: signResult(attestor, {\n' +
      '          moduleCid: task.moduleCid,\n' +
      '          inputCid: task.inputCid,\n' +
      '          partitionIndex: task.partitionIndex,\n' +
      '          outputCid: hashed.cid,\n' +
      '        }),',
    replace: "        attestation: 'signed-by-nobody' as const,",
    caughtBy: ['packages/node/src/result-signature.node.test.ts'],
    signature:
      'VER-08/09/10 — a result signed in one process verifies in another > carries a real attestation from every replica, verifiable against the provider key alone',
    signatureSource: 'test-title',
    project: 'agents',
  },
  {
    id: 'M51',
    why:
      'The Node factory’s composition of the signing wrapper — **the same shape `M27` already has ' +
      'for provenance, and the two should be read as a pair**: a reader who finds one should find ' +
      'the other, because a required option that is resolved and then not composed buys nothing ' +
      'and looks identical to one that is. Unwrapping it leaves `attestResults` imported, the ' +
      'attestor resolved and every symbol in place while the node signs nothing, and the guard is ' +
      'textual for the reason `M28` records: a census cannot tell a composed wrapper from a ' +
      'decorative one, so the check is that the call survives comment-stripping in this exact file.',
    file: 'packages/node/src/fabric-node.ts',
    // `find` re-cut 2026-11-23 (47-REVIEW WR-03): the executor is now wrapped by
    // `refusesWhileStopping` inside the signing layer; the plant still drops the signing layer.
    // Re-observed: EXIT=1, `Tests  1 failed | 28 passed (29)`, this title. Restored; `cmp` 0.
    find: 'const signing = attestResults(refusesWhileStopping(executor, () => !lifecycle.stopping), attestor)',
    replace: 'const signing = refusesWhileStopping(executor, () => !lifecycle.stopping)',
    caughtBy: ['packages/node/src/trust-anchors.node.test.ts'],
    signature: 'packages/node/src/fabric-node.ts composes attestResults',
    signatureSource: 'rendered-at-runtime',
  },
  {
    id: 'M52',
    why:
      'The **other** signing hook on the same factory, and it is a separate entry because it fails ' +
      'separately: with the executor wrapper composed and this one at the sentinel, every map ' +
      'result is signed and the aggregation over them is not — so a reduced job’s verified half is ' +
      'attested by nobody while every exec reading in the file stays green. A reader checking only ' +
      'the exec leg sees nothing wrong. That divergence is the whole argument for turning both ' +
      'verbs on in one plan rather than one at a time.',
    file: 'packages/node/src/fabric-node.ts',
    find: '      attest: attestor,',
    replace: "      attest: 'signs-nothing',",
    caughtBy: ['packages/node/src/result-signature.node.test.ts'],
    signature:
      'VER-08/09/10 — a result signed in one process verifies in another > carries a real attestation from every replica, verifiable against the provider key alone',
    signatureSource: 'test-title',
    project: 'agents',
  },
  {
    id: 'M53',
    why:
      'The aggregation’s own receipt, and the defect it exists to replace. Pushing the certificate ' +
      'the replica handed over — instead of the one `verifyCombineAttestation` returned — makes a ' +
      'reduction report a strength on the requestor’s own say-so: two peers presenting self-issued ' +
      'certificates under two operator ids read as `independent`, and a combine whose signature ' +
      'covers an input order it never merged is counted. Nothing empties, nothing throws, and the ' +
      'printed line is the strongest label the fabric has.',
    file: 'packages/net/src/reduce-job.ts',
    find:
      '      if (!checked.ok) {\n' +
      '        unaccounted.push(`${node.id}: ${checked.reason}`)\n' +
      '        continue\n' +
      '      }\n' +
      '      verified.push(checked.certificate)',
    replace: '      void checked\n      verified.push(replica.attestation.certificate)',
    caughtBy: ['packages/net/src/reduce-job.test.ts'],
    signature: 'does not count a combine whose signature covers an input order it did not merge',
    signatureSource: 'test-title',
  },
  {
    id: 'M54',
    why:
      'AUTH-04, and the only bound in this repository that a fresh key cannot rotate around. The ' +
      'per-user limiter keys on `userKey`, and a fresh user key is one `ed25519.keygen()` — Phase ' +
      '17 measured twenty free keygens enrolling unslowed against it. This block is the aggregate: ' +
      'how many certificates one provider signs per window, whoever asked. Deleted, that ' +
      'measurement comes straight back, with the per-user refusal still present and still correct ' +
      'about the wrong quantity.',
    file: 'packages/core/src/enrollment.ts',
    find:
      "    if (this.#maxIssuedPerWindow !== 'issues-without-an-aggregate-budget') {\n" +
      '      const issued = this.#recentForAnybody(now)\n' +
      '      if (issued.length >= this.#maxIssuedPerWindow) {\n' +
      '        const oldest = Math.min(...issued)\n' +
      '        return {\n' +
      '          ok: false,\n' +
      '          refusal: {\n' +
      "            kind: 'issuance-budget-exhausted',\n" +
      '            limit: this.#maxIssuedPerWindow,\n' +
      '            windowMs: this.#windowMs,\n' +
      '            retryAfterMs: oldest + this.#windowMs - now,\n' +
      '          },\n' +
      "          // Names no user key and no node key, deliberately. See the refusal's own\n" +
      '          // docblock: this requester is not what went wrong.\n' +
      '          reason: `this provider has issued ${issued.length} certificates in the last ${this.#windowMs}ms (limit ${this.#maxIssuedPerWindow})`,\n' +
      '        }\n' +
      '      }\n' +
      '    }\n',
    replace: '',
    caughtBy: ['packages/core/src/enrollment.test.ts'],
    signature: 'refuses past its stated number however many free keygens the requester mints',
    signatureSource: 'test-title',
  },
  {
    id: 'M55',
    why:
      'The trust decision behind the aggregate receipt, on the one CLI in this repository that runs ' +
      'jobs. `reduceJob` verifies a combine signature against the issuers it is handed, so emptying ' +
      'the set makes the rig check nothing while still printing a receipt — the "second place the ' +
      'decision is made" defect, where a requestor that pinned a provider for `exec` silently ' +
      'accepts anybody for `combine`. Caught by a call-site requirement rather than by a run, ' +
      'because the failure is an argument value on a binary no unit test constructs.',
    file: 'packages/node/src/bin/bench.ts',
    find: '        trustedIssuers: fabric.combineIssuers,',
    replace: '        trustedIssuers: new Set<string>(),',
    caughtBy: ['packages/node/src/bench-reduce.node.test.ts'],
    signature: 'the reduce is told what this rig checks combine signatures against',
    signatureSource: 'test-title',
  },
  {
    id: 'M56',
    why:
      'Two receipts about two different claims, each of which has to say which claim it is about. ' +
      'A reduced job carries a map attestation and an aggregate attestation, and they routinely ' +
      'disagree — on a default run the map half reads a strength and the aggregate half reads the ' +
      'named absence, because that rig pins no issuer. Dropping the word that labels one of them ' +
      'gives a reader two lines that look like one measurement taken twice, which is worse than ' +
      'printing neither.',
    file: 'packages/node/src/bin/bench.ts',
    find: 'map attestation (',
    replace: 'attestation (',
    caughtBy: ['packages/node/src/bench-reduce.node.test.ts'],
    signature: 'both receipts reach stdout, each naming the claim it is about',
    signatureSource: 'test-title',
  },
  {
    id: 'M57',
    why:
      'SCHED-02, and the entry that closes defect #31. **BOTH CLAUSES OF THIS REASON WENT FALSE ' +
      'ON 2026-08-16 AND ARE CORRECTED HERE, 2026-08-18 — the superseded text is quoted because a ' +
      'guard whose stated reason contradicts the ledger it guards is worse than one with no ' +
      'reason.** It read: *"This is the **only** production call of `rpcAdmission` in the ' +
      'repository — every other is a spec — so `REQUIREMENTS.md`s SCHED-02 row rests entirely on ' +
      'this expression for its claim that `planWithOffers` has a caller from a runnable entry ' +
      'point."* There are **three** production calls now — this one, `browser/demo/main.ts:1544` ' +
      'and `node/src/bin/agent.ts:1640` — and SCHED-02 does not rest on this one at all any ' +
      'more: under the owner flag ruling of 2026-08-15 a call behind `--discover` carries no ' +
      'entry-point claim, and the row was re-read on 2026-08-18 and kept its box on the demo ' +
      'page Run button path instead. **This entry stays, and its job changed rather than ' +
      'ended**: it no longer guards SCHED-02s entry point, it guards the published benchmark ' +
      'curve — that the discover rig places with offers and the default rig does not, which is ' +
      'the variable `bin/bench.ts` exists to pin. **The measurement that justifies the entry is ' +
      'what stayed green ' +
      'when it was deleted**: `tsc --noEmit` exit 0, because `Fabric.admit` is optional; all six ' +
      'cheap guards exit 0, including the requirements ledger itself; `discover-arm.node.test.ts` ' +
      'exit 0, though it reads this driver’s own stdout. One file noticed. The spread form is part ' +
      'of the `find` on purpose — `admit` must be **absent** on the default rig rather than ' +
      '`undefined`, or the published curve changes placer.',
    file: 'packages/node/src/bin/bench.ts',
    find: '    ...(DISCOVER ? { admit: rpcAdmission(requestor.rpc) } : {}),',
    replace: '',
    caughtBy: ['packages/node/src/bench-reduce.node.test.ts'],
    signature: 'the discover rig supplies admit, and the job spec passes it on',
    signatureSource: 'test-title',
  },
  {
    id: 'M58',
    why:
      'DATA-10 in a live tab. A node that refuses to serve a sovereign block and then **advertises ' +
      'itself as a provider of it** has told every peer where the data is while declining to hand ' +
      'it over, which is a worse answer than either alone. The two halves fail independently and ' +
      'this proves it: with the withholding predicate replaced by the sentinel the block refusal ' +
      'fifteen lines above stayed green and only the `providers` reading moved, naming the tab’s ' +
      'own node key for the CID it had just refused.',
    file: 'packages/browser/src/browser-node.ts',
    find: '      withholdingFrom(egressDisposition),',
    replace: "      'advertises-everything-it-holds',",
    caughtBy: ['packages/node/src/tab-refusals.e2e.test.ts'],
    project: 'e2e',
    signature:
      'serves a public block to the peer, refuses the sovereign one by name, and withholds it from its own providers answer',
    signatureSource: 'test-title',
  },
  {
    id: 'M59',
    why:
      'SCHED-06 / WIRE-03 in a live tab, and **the entry that closes the hole `M2b` names**. `M2b` ' +
      'records that the browser admission bound had never been read through a tab and that closing ' +
      'it was a matter of writing the case. Plan 19-04 wrote it: a tab started through `window.o2` ' +
      'with one slot, two concurrent `exec` dispatches from a Node peer, and the refusal read off ' +
      'the second reply frame with its number in the text. Under this plant the second dispatch ' +
      'succeeds and the count goes 1 → 2, while the sovereign-egress case in the same file stays ' +
      'green. Separate from `M2b` because the two are caught by different layers — a source-text ' +
      'count and a live tab — and a fix to one has never implied a fix to the other.',
    file: 'packages/browser/src/browser-node.ts',
    find: '      capacity: admission,',
    replace: "      capacity: 'accepts-every-offer',",
    caughtBy: ['packages/node/src/tab-refusals.e2e.test.ts'],
    project: 'e2e',
    signature:
      'admits one of two concurrent dispatches, refuses the other naming its one slot, and admits the refused one once the slot is free',
    signatureSource: 'test-title',
  },
  {
    id: 'M60',
    why:
      'NET-06 / WIRE-03 — the rendezvous a tab has no other way to perform. A browser peer holds no ' +
      'reservations of its own (`browser-node.ts` states the named absence), so the relay’s thunk ' +
      'is the whole of how three tabs on a static bundle learn that each other exist. Replacing it ' +
      'with the sentinel reproduces the pre-Phase-6 fabric exactly, and the shape of the failure is ' +
      'the point: every page still **asks**, no page errors, and the attempt count is zero. Asked, ' +
      'nothing attempted, nothing failed, nothing logged — a fabric that looks like it is ' +
      'discovering and is not.',
    file: 'packages/node/src/fabric-node.ts',
    find: '      reservations: () => node.reservedPeerIds,',
    replace: "      reservations: 'relays-for-nobody',",
    caughtBy: ['packages/node/src/static-rendezvous.e2e.test.ts'],
    project: 'e2e',
    signature: 'each peer asks the relay who is here and dials them, with no harness dial',
    signatureSource: 'test-title',
  },
  {
    id: 'M61',
    why:
      'VER-10 on the surface with the widest audience. `receiptFor` verifies a replica’s attestation ' +
      'against **the issuer named by the descriptor it was handed**, so a certificate taken off the ' +
      'wire and put on a descriptor unverified supplies its own trust root — two peers presenting ' +
      'self-issued certificates under two operator ids are then reported as `independent`. The pin ' +
      'has to be applied where an independently-held key exists, and this is that place. Measured: ' +
      'with it removed the page printed *independently verified — replicas from separate operators ' +
      'agreed* for a run whose second operator was a stranger the tab had never pinned, and only ' +
      'the stranger case moved.',
    file: 'packages/browser/demo/main.ts',
    find:
      '  const checked = verifyCertificate(answered.certificate, new Set([held.issuer]), Date.now())\n' +
      "  return checked.ok ? checked.certificate : 'carries-no-certificate'",
    replace: '  return answered.certificate',
    caughtBy: ['packages/node/src/attestation-ui.e2e.test.ts'],
    project: 'e2e',
    signature: 'states the same absence for a peer enrolled by a provider this tab does not pin',
    signatureSource: 'test-title',
  },
  {
    id: 'M62',
    why:
      'AUTH-05 / VER-08. `publicNodes` builds descriptors from anything carrying a `nodeId`, and the ' +
      'certificate literal it writes is the honest answer rather than a placeholder — this ' +
      'requestor holds no signed statement about that node. Dropping the write makes the field ' +
      '`undefined` at every such site, which is not a statement about anything and which every ' +
      'downstream `=== \'carries-no-certificate\'` comparison reads as "a certificate is present". ' +
      'The plant that was measured also made the field optional so `tsc` stayed at exit 0; this ' +
      'entry carries the **write** half, which is the half a run can see, and the type half is ' +
      'recorded here rather than encoded because a `Mutation` holds one `find` and the two hunks ' +
      'are not contiguous.',
    file: 'packages/core/src/sovereignty.ts',
    find: "    load: 0,\n    certificate: 'carries-no-certificate',\n  }))",
    replace: '    load: 0,\n  }))',
    caughtBy: ['packages/net/src/discover-candidates.test.ts'],
    signature: 'states the absence where there is no certificate to carry, rather than omitting it',
    signatureSource: 'test-title',
  },
  {
    id: 'M63',
    why:
      'AOT-01. The bound this replaced was absolute — `expect(elapsed).toBeLessThan(8_000)` — and ' +
      'an absolute encodes the machine, the load and the I/O weather of the day it was written. ' +
      'The claim is "the caller\'s timeout reached `resolveImage`", so the case now asks twice in ' +
      'one run, with a 400 ms budget and a 2 000 ms budget, and reads the difference: spawn cost ' +
      'cancels algebraically and only the driver\'s response to the request survives. This plant is ' +
      'the reason the timing half is kept at all — it spends a fixed budget while still *reporting* ' +
      'the caller\'s, so the classification assertion and both message assertions pass untouched and ' +
      'nothing but the difference sees it. Measured: `asking for 1600 ms more budget bought 0 ms ' +
      'more wall clock (403 ms → 403 ms): expected 0 to be greater than 800`, red in 813 ms.',
    file: 'tools/aot/lift.ts',
    // RE-SITED 2026-08-18. The anchor above read
    // `['image', 'inspect', image, '--format', '{{join .RepoDigests "\\n"}}'],\n    timeoutMs,`
    // until Phase 21's re-tag work replaced the inline format string with `INSPECT_FORMAT`
    // and collapsed the call onto one line, so the find text stopped matching and the
    // mutation stopped being plantable — which the guard reported as M63 drift. **The claim
    // is unchanged and so is the plant's semantics**: the caller's `timeoutMs` is replaced by
    // a hardcoded budget, and the case that names it goes red. Only the text it is anchored
    // to moved. Re-planted and watched red after re-siting, then restored by surgical inverse.
    find: '[\'image\', \'inspect\', image, \'--format\', INSPECT_FORMAT], timeoutMs)',
    replace: '[\'image\', \'inspect\', image, \'--format\', INSPECT_FORMAT], 400)',
    caughtBy: ['tools/aot/lift.node.test.ts'],
    signature: 'gives up on a wedged inspect in the time it was given, not in a hardcoded minute',
    signatureSource: 'test-title',
    project: 'aot',
  },
  {
    id: 'M64',
    why:
      'CHURN. The case this pins used to check that eight shard CIDs were **distinct**, which is a ' +
      'weaker claim than it reads as: distinct is not the same as correct, and an answer that ' +
      'depended on which node produced it would satisfy it every time. So the reading is now an ' +
      'equality between two arms of ONE fabric — the same job answered with 0% killed and then with ' +
      '30% killed, shard for shard — and the machine, the load and the I/O weather cancel between ' +
      'the arms rather than being budgeted for. This plant is what shows the old check could not ' +
      'see the failure that matters: the planted CID prefix is IDENTICAL and only the node suffix ' +
      'differs, so a distinctness check is blind to it by construction. Measured: shard `s3` ran on ' +
      '`n2` intact and on `n3` after `n2` left, red on a single differing suffix. The same plant ' +
      'against the pre-fix file exited 0 and passed.\n\n' +
      '**Its catcher was re-sited by Plan 20-12, and the reason is worth reading.** The case ' +
      'named here drove `runResilient` over a `MemoryNetwork` fabric; 20-12 deleted that ' +
      'function under WIRE-04, and the 30 %-kill claim moved to ' +
      '`churn-agents.node.test.ts` — which reads it over real spawned processes but through ' +
      '`submitJob` and `RemoteExecutor`, so it never enters `remoteDispatch` and could not ' +
      'catch this plant. That left the entry pinning a live line with **no** test able to ' +
      'redden it, which `problemsWith` reported. Rather than retire it, 20-12 restored the ' +
      'control at the only layer that still reaches the line: the same task answered by two ' +
      'nodes, compared to each other and to the CID computed from the output. The argument ' +
      'above is unchanged — a distinctness check is blind to a per-node suffix and an ' +
      'equality is not — and it is now made one layer lower.',
    file: 'packages/net/src/churn.ts',
    find: 'return { ok: true, resultCid: encoded.cid.toString() }',
    replace: 'return { ok: true, resultCid: `${encoded.cid.toString()}-ran-on-${nodeId}` }',
    caughtBy: ['packages/net/src/churn.test.ts'],
    signature: 'returns the CID of the output and stores the block, identically whichever node answered',
    signatureSource: 'test-title',
  },
  {
    id: 'M65',
    why:
      'NET-06 / defect 32 — `planDials` decided "already connected, skip" from ' +
      '`libp2p.getPeers()`, which counts a peer whose ONLY connection is a limited relay ' +
      'circuit. A relayed circuit is 2 min / 128 KiB of signalling channel that PROJECT.md ' +
      'says may not carry a job, so a pair that dialled in the same moment and lost ICE was ' +
      'skipped by every later round — measured `dialed: []`, `failed: []` on both sides, in ' +
      'two independent constructions, after a forced race that came out 4 of 4 rather than ' +
      'the 1 in 3 it was filed as. This plants the skip back. It is worth pinning because ' +
      'the repair is nearly invisible: libp2p already re-dials past a limited connection on ' +
      'every `dialProtocol`, so the pair sometimes recovers by accident and always recovers ' +
      'at the relay’s 120 s duration limit — which means a weaker `planDials` looks fine on ' +
      'any reading that waits. The guard does not wait: it constructs the state with a bare ' +
      '`/p2p-circuit` dial and reads the round immediately.',
    file: 'packages/browser/src/dial-plan.ts',
    find: '  const carries = new Set(round.held.filter((h) => h.carriesWork).map((h) => h.peer))',
    replace: '  const carries = new Set(round.held.map((h) => h.peer))',
    caughtBy: ['packages/browser/src/dial-plan.test.ts'],
    signature: 'dials it again, and says the dial is an upgrade rather than first contact',
    signatureSource: 'test-title',
  },
  {
    id: 'M66',
    why:
      'AUTH-02 / criterion 8 — **the gate itself, at the one branch that decides the ' +
      'criterion’s own subject.** A peer that answers the `records` ask and says it holds ' +
      'nothing is exactly *"a node that cannot present a provider-issued certificate"*, and ' +
      'this line is where that peer is turned away. Flipping the verdict leaves the whole ' +
      'mechanism in place and makes it decoration: the gater is still installed, still ' +
      'consulted, still asks, still records a decision with the identical operator-facing ' +
      'sentence — and admits everybody it was built to refuse. **That is the shape worth ' +
      'planting**, because every structural guard 24-01 and 24-03 built stays green through ' +
      'it: `relay-admission.node.test.ts`’s census counts postures and call sites, not ' +
      'verdicts, and `admissionDecisions` still fills up. The wrong-issuer branch below is ' +
      'untouched by this plant, so the named case fails on the no-certificate arm alone while ' +
      'the arm beside it still refuses — which is what makes the failure attributable.',
    file: 'packages/node/src/fabric-node.ts',
    find: '        return decide(false, `${peerId} holds no provider-issued certificate, so it is not admitted to this relay`)',
    replace: '        return decide(true, `${peerId} holds no provider-issued certificate, so it is not admitted to this relay`)',
    caughtBy: ['packages/node/src/enrolment-residual.node.test.ts'],
    signature: 'records why each peer was turned away, and the no-certificate reason is not the wrong-issuer one',
    signatureSource: 'test-title',
  },
  {
    id: 'M67',
    why:
      'AUTH-02 / criterion 8 — **the one line that decides whether the seed’s door can be ' +
      'closed at all.** `seed-server.ts` held `relayAdmission: \'admits-any-peer\'` as a literal ' +
      'until Plan 24-06, which is the structural fact `24-VERIFICATION.md` scored criterion 8 ' +
      'PARTIAL on in its own words: *"for the seed there is no knob"*. This plant puts the ' +
      'literal back while leaving **everything else in place** — `SeedServerOptions` still ' +
      'declares the required field, `bin/seed.ts` still parses `--admit-issuer`, still ' +
      'validates its hex, and still prints the closed arm of its banner naming the pinned ' +
      'keys. So the operator is told the door is shut and the door is open, which is the ' +
      'exact class of defect an operator has no way to detect from outside the process. ' +
      '**Measured rather than predicted, which guards move and which do not.** The two ' +
      'declaration guards stay green: the field is still declared once as a definition in ' +
      '`fabric-node.ts` and once as a forwarding indexed access in `seed-server.ts`, and this ' +
      'plant touches neither. The `bin/seed.ts` census row stays green: that file is unedited. ' +
      'What moves is the `seed-server.ts` `PRODUCTION_SITES` row, whose census counts raw ' +
      '`OPEN_POSTURE` occurrences in **text** and reads 1 where the repaired tree reads 0 — ' +
      'and, on the other side of the process boundary and sharing no code with it, the ' +
      'spawned-seed case named below, whose uncertificated joiner obtains real circuit ' +
      'multiaddrs through a seed that was told to close. A source census and a live libp2p ' +
      'node reddening on one defect is what makes the wiring claim real rather than textual. ' +
      '**`packages/node/src/closed-fabric-agents.node.test.ts` was ALSO measured to catch ' +
      'this** — Plan 24-07 planted exactly this edit and watched `/bootstrap.json` advertise ' +
      'an uncertificated peer and the whole-set reading name `door: "seed"` — but that file ' +
      'is untracked at the time this entry was written and `mutation-guard.node.test.ts` ' +
      'requires every path named here to be git-tracked. Whoever commits it should add it to ' +
      '`caughtBy`; the reading is recorded in `24-07-SUMMARY.md` as plants Pb and Pb′.',
    file: 'packages/node/src/seed-server.ts',
    find: '      relayAdmission: options.relayAdmission,',
    replace: "      relayAdmission: 'admits-any-peer',",
    caughtBy: ['packages/node/src/relay-admission.node.test.ts'],
    signature: 'and none when told an issuer nobody holds',
    signatureSource: 'test-title',
    project: 'agents',
  },
  {
    id: 'P1',
    why:
      'SCHED-06 on the **fourth** production `serveAgent` file, and the entry exists because ' +
      'until it was written this ledger had never once named `packages/bench/src/perf-workload.ts` ' +
      '— sixty-seven entries, zero mentions, against a file holding two production call sites. ' +
      'That is the condition defect #19 reports: not that the sites are wrong, but that they sit ' +
      'somewhere the ledger does not look, so they can drift from the other four with nothing ' +
      'saying so. `B1` records what the drift costs when it happens, on this rig’s sibling: the ' +
      'memory-transport curve in `.planning/BENCHMARK-RESULTS.md` was published having been ' +
      'measured with the sentinel at `bin/bench.ts`’s two call sites while the real-transport ' +
      'curve admitted, so two curves printed side by side were taken under different node ' +
      'behaviour. This rig is the one the **perf gate** runs, so the same reversion here moves a ' +
      'number that fails a build rather than one that is only printed.',
    file: 'packages/bench/src/perf-workload.ts',
    find: "capacity: new LocalCapacity({ nodeId: 'requestor', maxConcurrent: GATE_ADMISSION_LIMIT }),",
    replace: "capacity: 'accepts-every-offer',",
    caughtBy: ['packages/node/src/serve-agent-hooks.node.test.ts'],
    signature: 'bench/src/perf-workload.ts: the third production serveAgent file',
    signatureSource: 'test-title',
  },
  {
    id: 'P2',
    why:
      'The same reversion on this rig’s worker loop — `B1`/`B2`’s pairing one file over, and a ' +
      'pair for the identical reason: the guard that catches both is a count over the whole ' +
      'file, so a single entry would be satisfied by an instrument that only ever sees one of ' +
      'the two call sites, and this pair is what proves it sees either. The worker site is also ' +
      'the one where the sentinel would do real damage: `serveAgent` keys an exec slot on ' +
      '`inputCid:partitionIndex`, the gate runs at `redundancy: min(2, nodes)`, and a rig that ' +
      'admitted every offer would let all sixteen shards of every iteration land unbounded on ' +
      'one node — which the gate would report as a **ratio**, not as a failure.',
    file: 'packages/bench/src/perf-workload.ts',
    find: 'capacity: new LocalCapacity({ nodeId: id, maxConcurrent: GATE_ADMISSION_LIMIT }),',
    replace: "capacity: 'accepts-every-offer',",
    caughtBy: ['packages/node/src/serve-agent-hooks.node.test.ts'],
    signature: 'bench/src/perf-workload.ts: the third production serveAgent file',
    signatureSource: 'test-title',
  },
  {
    id: 'P3',
    why:
      'DET-03, and — like `M36` — this entry pins an **absence** rather than a line. The perf ' +
      'gate wraps neither side of its own ratio in `guardModuleProvenance`, while `bin/bench.ts` ' +
      'wraps all three of its rigs and says why against its own interest: *"if the fabrics pay ' +
      'for the check and the baseline does not, every reported speedup is inflated by exactly ' +
      'the difference."* The two rigs therefore do not measure the same quantity, and nothing ' +
      'said so until defect #19 went looking. **The absence is not the defect this pins — the ' +
      'silence is.** Wiring the guard changes what `measureGateLadder` measures, and ' +
      '`perf-baseline.ts` holds committed wall-clock numbers the gate asserts against, so the ' +
      'wiring and a re-baseline are one commit or the gate reports a change of workload as a ' +
      'regression. Planting the wrap is what turns that into a red test at the moment somebody ' +
      'tries it, instead of a surprise minutes later under `O2_PERF=1`. When the guard really ' +
      'lands with a retaken baseline, this entry is the thing to delete.',
    file: 'packages/bench/src/perf-workload.ts',
    find: "    executor: new WasmExecutor({ nodeId: 'requestor', blockstore: originStore }),",
    replace:
      '    executor: guardModuleProvenance(\n' +
      "      new WasmExecutor({ nodeId: 'requestor', blockstore: originStore }),\n" +
      '      { resolver: new SignedNameResolver([]), now: () => Date.now() },\n' +
      '    ),',
    caughtBy: ['packages/node/src/serve-agent-hooks.node.test.ts'],
    signature:
      'bench/src/perf-workload.ts composes no provenance guard where bin/bench.ts composes one at every rig',
    signatureSource: 'test-title',
  },
  {
    id: 'E1',
    why:
      'AUTH-04’s **cost** half, and the entry `19-VERIFICATION.md` asked for by name: *"`M54` ' +
      'pins the bound; nothing pins what it cost."* `serveAgent` serves `enrol` ' +
      'unauthenticated, and `enrol` checks possession and consent — two Ed25519 verifications — ' +
      '**before** either budget is read. That ordering is correct and `enrollment.ts` records ' +
      'why: the limiter keys on `userKey`, so a cross-user attempt that reached it would consume ' +
      'the victim’s window. It is also the whole of the CPU exposure, because a provider that ' +
      'has already decided to refuse pays those two verifications anyway. Hoisting a budget ' +
      'check above them is the obvious cheap mitigation and is the mutation planted here.\n\n' +
      '**Corrected 2026-08-05 by re-planting it, and one of the two figures it used to quote ' +
      'was never observable.** The sentence here read *"it collapses the measured verification ' +
      'tax from 56–146× to about 1, and the exchange rate against a fresh identity from 3.0 to ' +
      '0.02."* Three things are wrong with that. (1) `56–146×` was the spread of the ' +
      '**superseded summing estimator**, which `enrollment-dos.node.test.ts` replaced on ' +
      '2026-08-04 after measuring it inverting under load; the fastest-of-36 estimator in force ' +
      'reads 102.8×, 114.0× and 106.9× across three runs, a spread an order of magnitude ' +
      'narrower. (2) **The tax does not collapse to "about 1" under this plant, because it is ' +
      'never computed.** Re-executed 2026-08-05: the tax case reddens at its own positive ' +
      'control — the short-proof arm, which must be refused for `bad-proof-of-possession`, is ' +
      'refused by the hoisted budget instead — and the run returns before `pairedRatio` is ' +
      'called at all. So "collapses to about 1" was a prediction wearing a measurement’s ' +
      'clothes, and it is withdrawn rather than restated. (3) The exchange rate is the half that ' +
      '**is** observed, and its clean value is a band and not a point: nine readings across a ' +
      'thirty-fold range of host load sit inside 2.96–3.16. Under the plant it read ' +
      '**0.011853416149359378** on 2026-08-05 and **0.003615248196637649** on 2026-08-04 — two ' +
      'orders of magnitude below a floor of 1.5 on both runs, which is what the entry claims; ' +
      'the ratio between the two planted readings is host, not behaviour, and is why the floor ' +
      'is an order of magnitude clear rather than tight.\n\n' +
      '**The entry pins an accepted exposure, not a ' +
      'guarantee** — owner decision 2026-08-02 accepted it deliberately — so when a mitigation ' +
      'is ruled in, delete this entry and its readings rather than loosening them.',
    file: 'packages/core/src/enrollment.ts',
    find: '    const challenge = possessionChallenge(request.nodeKey, request.userKey)\n',
    replace:
      '    const challenge = possessionChallenge(request.nodeKey, request.userKey)\n' +
      "    if (this.#maxIssuedPerWindow !== 'issues-without-an-aggregate-budget') {\n" +
      '      const spent = this.#recentForAnybody(now)\n' +
      '      if (spent.length >= this.#maxIssuedPerWindow) {\n' +
      '        return {\n' +
      '          ok: false,\n' +
      "          refusal: {\n            kind: 'issuance-budget-exhausted',\n" +
      '            limit: this.#maxIssuedPerWindow,\n' +
      '            windowMs: this.#windowMs,\n' +
      '            retryAfterMs: Math.min(...spent) + this.#windowMs - now,\n' +
      '          },\n' +
      '          reason: `this provider has issued ${spent.length} certificates`,\n' +
      '        }\n' +
      '      }\n' +
      '    }\n',
    caughtBy: ['packages/node/src/enrollment-dos.node.test.ts'],
    signature: "expected 'issuance-budget-exhausted' to be 'bad-proof-of-possession'",
    signatureSource: 'rendered-at-runtime',
  },
  {
    id: 'E2',
    why:
      'AUTH-04’s cost half at the wire, and the second thing nothing pinned: the `enrol` branch ' +
      'takes no capacity slot **and consults no authorizer**, so a node sitting at its declared ' +
      'admission bound refuses seven of eight dispatches by name and serves eight of eight ' +
      'enrolments in the same instant. Planting an authorization step on that branch is what ' +
      'proves the reading is a reading — the counted call list goes from `[exec]` to `[exec]` ' +
      'plus one per enrolment. Like `M36` and `P3` this pins an **absence**, and the absence is ' +
      'accepted rather than approved: `enrollment.ts`’ header calls the DoS *"accepted ' +
      'deliberately rather than mitigated"*, and criterion 5’s second clause is an open owner ' +
      'ruling that this entry deliberately does not settle. **A capacity slot is not the ' +
      'mitigation**, and that was measured rather than argued from the docblock: planted, eight ' +
      'concurrent enrolments at `maxConcurrent: 1` with nothing else running were all served, ' +
      'because `enrol` is synchronous and nothing can interleave around it — while in a rig ' +
      'where one `exec` held the shared slot, **zero** of eight enrolments got through. The ' +
      'slot binds only against the wrong verb.',
    file: 'packages/net/src/agent.ts',
    find: "      response =\n        options.enroll === 'issues-no-certificates'\n",
    replace:
      '      const enrolRefusal =\n' +
      "        options.authorize === 'serves-unauthenticated'\n" +
      '          ? null\n' +
      '          : options.authorize({\n' +
      "              kind: 'combine',\n" +
      "              combine: { combineId: 'enrol', inputCids: [], level: 0 },\n" +
      '              capability: [],\n' +
      '            })\n' +
      '      response =\n' +
      '        enrolRefusal !== null\n' +
      '          ? { kind: \'error\', reason: `unauthorized: ${enrolRefusal}` }\n' +
      "          : options.enroll === 'issues-no-certificates'\n",
    caughtBy: ['packages/node/src/enrollment-dos.node.test.ts'],
    // Deliberately the right-hand side alone. The observed FAIL line was `expected
    // [ 'exec', 'combine', 'combine', …(6) ] to deeply equal [ 'exec' ]`, and the left
    // half is vitest's width-dependent truncation — a signature keyed on `…(6)` would
    // be a guard that stops matching when somebody resizes a terminal.
    signature: "to deeply equal [ 'exec' ]",
    signatureSource: 'rendered-at-runtime',
  },
  // ── W1…W5 — the generation loop, Phase 20 plan 01, measured 2026-08-04 ────────────
  //
  // Five defects planted into `job/submit.ts`'s new generation loop and watched go red
  // against `packages/core/src/job/submit.test.ts`. They replace `M36`, which pinned the
  // **absence** of this loop and whose own `why` named its deletion as the correct end.
  //
  // **A sixth was planted and left the file GREEN**, and it is recorded in `W3` rather
  // than dropped, because a plant that cannot fail is the finding. Substituting
  // `spec.nodes` for the gate's own pool in the re-placement — the obvious "eligibility
  // was widened" mutation — changes nothing observable: both placers call `eligibleNodes`
  // as their first act on whatever pool they are handed, so the sovereignty gate re-runs
  // inside the placer and refuses the foreign nodes regardless. Measured across the whole
  // of `packages/core/src`: **30 files, 516 tests, zero failures.** The claim that
  // sovereignty survives re-dispatch is therefore carried by `sovereignty.ts`, not by
  // this loop, and `W3` plants the mutation that *can* fail instead.
  {
    id: 'W1',
    why:
      'WIRE-04 — the whole of it. `submitJob` called `executeVerified` exactly once per shard ' +
      'until Phase 20, so a node that answered the offer while free and then refused the ' +
      'dispatch ended that shard and nothing tried anyone else. This plants that behaviour back: ' +
      'the loop runs its first generation and returns it unchanged. It is the entry that says ' +
      'the loop is a loop rather than dead code wrapped around a single pass, and it is the one ' +
      'to check first if any of the four below are ever weakened — a re-dispatch that never ' +
      'happens satisfies every assertion about *what* a re-dispatch may do.',
    file: 'packages/core/src/job/submit.ts',
    find: '        // How much is still missing. A shard that agreed at 1 of 2 needs one more',
    replace:
      '        break\n' +
      '        // How much is still missing. A shard that agreed at 1 of 2 needs one more',
    caughtBy: ['packages/core/src/job/submit.test.ts'],
    // Measured: 5 failed, 62 passed. The first FAIL line's title, which vitest echoes
    // verbatim; its rendered assertion was `expected 'insufficient' to be 'agreed'`.
    signature:
      're-places a refused shard onto an untried node, and says so beside a control that never had to',
    signatureSource: 'test-title',
  },
  {
    id: 'W2',
    why:
      'The **second** re-dispatch trigger, which is the common one and not the loud one. ' +
      '`executeVerified` returns `insufficient` only when *every* executor failed; at ' +
      'redundancy 2 with one executor dead it returns `agreed` with `replicas: 1` — a shard that ' +
      'silently got half the verification it asked for. This plants the version that looks ' +
      'finished: trigger on `insufficient` alone. **What makes this entry worth its own line is ' +
      'which case it reddens.** Measured: 1 failed, 66 passed — the top-up case goes red and the ' +
      'refused-then-re-placed case stays GREEN, because at redundancy 1 the only shortfall ' +
      'expressible is `insufficient` and that case satisfies the first trigger incidentally. So ' +
      'the top-up case, and only it, carries this claim.',
    file: 'packages/core/src/job/submit.ts',
    find:
      "          if (verification.status === 'agreed' && verification.replicas >= spec.redundancy) {",
    replace: "          if (verification.status === 'agreed') {",
    caughtBy: ['packages/core/src/job/submit.test.ts'],
    // Rendered assertion on that run: `expected 1 to be 2` — the replicas the top-up
    // reached against the redundancy the job asked for.
    signature:
      'tops up a shard that agreed below its redundancy, and reaches full redundancy across two generations',
    signatureSource: 'test-title',
  },
  {
    id: 'W3',
    why:
      'DATA-03/DATA-04 across generations, planted at the level where it can actually fail. The ' +
      'tempting mutation — hand the re-placement `spec.nodes` instead of the gate’s pool — leaves ' +
      'the tree green, because `planPlacement` and `placeWithOffers` both call `eligibleNodes` ' +
      'first on whatever pool they are given; widening a placer’s *input* cannot widen its ' +
      'output. So the mutation that has to be planted is the one that skips the placer ' +
      'altogether and dispatches to any untried executor, which is the shape a re-dispatch ' +
      'written for liveness alone would naturally take. Measured: 2 failed, 65 passed — a ' +
      'sovereign shard whose owner has exactly one node, which fails, reaches `agreed` on a ' +
      'foreign owner’s node instead of stopping, and a public job’s receipt reads `independent` ' +
      'where the fixture placed one operator. **Note what this does not say**: it does not say ' +
      'the loop enforces sovereignty. `sovereignty.ts` does. What it says is that the loop still ' +
      'goes through a placer at all.',
    file: 'packages/core/src/job/submit.ts',
    find:
      '        const again = await placeAgain(\n' +
      '          requestFor(shard, shardId, wanted),\n' +
      '          gate.pool,\n' +
      '          new Set(attempted),\n' +
      '          spec.admit,\n' +
      '        )',
    replace:
      '        const untried = spec.executors.filter((e) => !new Set(attempted).has(e.nodeId))\n' +
      '        const again = untried.length === 0\n' +
      '          ? ({ placed: false, rejections: [] } as const)\n' +
      '          : ({ placed: true, nodeIds: untried.slice(0, wanted).map((e) => e.nodeId), rejections: [], degraded: false } as const)',
    caughtBy: ['packages/core/src/job/submit.test.ts'],
    // Rendered assertion: `expected 'agreed' to be 'insufficient'` — the sovereign shard
    // that should have stalled instead completed, somewhere it may never run.
    signature:
      'keeps a sovereign shard on its owner’s nodes across generations, and stops rather than leaving them',
    signatureSource: 'test-title',
  },
  {
    id: 'W4',
    why:
      'CHURN-04’s bound, and where it lives. The loop keeps no counter of its own: it stops ' +
      'because `LeaseTable.grant` returns null once `DEFAULT_MAX_GENERATIONS` is spent, which is ' +
      'also what records the `abandoned` event that explains the stop. This plants a fabricated ' +
      'lease over the null, which is exactly what a loop that "handled" the null defensively ' +
      'would look like. Measured on a five-node fixture where every node fails: the shard walks ' +
      'all **five** instead of stopping at three — `expected 5 to be 3` — so the reading is a ' +
      'count and not "it terminated". A hardcoded counter of 3 would pass that count and fail ' +
      'the `abandoned` assertion beside it, which is what says the bound lives in the table.',
    file: 'packages/core/src/job/submit.ts',
    find:
      '        const lease = leases.grant(shardId, holderId, clock.now())\n' +
      '        if (lease === null) {\n' +
      "          ending = 'generations-spent'\n" +
      '          break\n' +
      '        }',
    replace:
      '        const lease = leases.grant(shardId, holderId, clock.now()) ?? {\n' +
      '          taskId: shardId,\n' +
      '          nodeId: holderId,\n' +
      '          grantedAt: clock.now(),\n' +
      '          expiresAt: clock.now() + 30_000,\n' +
      '          generation: generations + 1,\n' +
      '        }',
    caughtBy: ['packages/core/src/job/submit.test.ts'],
    signature: 'stops at the generation cap, naming every node that failed it, with the lease abandoned',
    signatureSource: 'test-title',
  },
  {
    id: 'W5',
    why:
      'CHURN-04, and the difference between a lease and a longer timeout. A renewal granted on a ' +
      'timer alone makes the bound unbounded; renewal here is conditional on the holder answering ' +
      'a probe on **this task’s own capacity slot key** with `LocalCapacity`’s duplicate refusal. ' +
      'This plants the unconditional form by deleting the evidence check, which is the single ' +
      'most plausible simplification anyone will propose against this file. ' +
      '**Two things this entry records that the plan it came from did not predict.** First, the ' +
      'mutation does not merely fail — it makes the run *non-terminating*: every wait in the ' +
      'renewal fixture is a microtask, so a lease renewed forever never yields to the macrotask ' +
      'queue and no vitest timeout can fire. The fixture therefore gives its virtual clock a ' +
      'horizon and refuses to pass it, which turns a hang into a named failure. Second, planting ' +
      'this found a real defect in the honest code: the wake-up instant was computed forward from ' +
      '`grantedAt`, and since `LeaseTable.renew` holds `grantedAt` fixed while pushing `expiresAt` ' +
      'out, the renewal point overtook the current instant once elapsed time passed twice the ' +
      'lease — after which a working holder’s lease lapsed anyway. Measuring back from the ' +
      'deadline fixes it. The mutation reddened the *wrong arm* until it was fixed, which is how ' +
      'it was found.',
    file: 'packages/core/src/job/submit.ts',
    find:
      '    if (!(await probeHolder(probe, lease.nodeId))) {\n' +
      '      // No evidence. **Not** a renewal, and not an expiry either — the holder keeps the\n' +
      '      // rest of its lease, which is the window in which a node that had just finished\n' +
      '      // and released its slot still answers in time.\n' +
      '      renewable = false\n' +
      '      continue\n' +
      '    }\n\n',
    replace: '',
    caughtBy: ['packages/core/src/job/submit.test.ts'],
    // Rendered on the observed run: `Error: the lease clock passed 300000ms of virtual
    // time — this dispatch is not bounded by its lease`.
    signature: 'renews a lease only against evidence the holder is still working — one fixture, both arms',
    signatureSource: 'test-title',
  },
  // ---------------------------------------------------------------------------
  // S1–S4 — the comment stripper, added 2026-08-04 for defect #40
  // ---------------------------------------------------------------------------
  //
  // Six source-scanning guards each carried their own stripper, five of them the same
  // regex pair. It has no notion of where it is in a file, so a comment opener inside a
  // string literal opened a comment the source never opened and deleted everything to the
  // next closer anywhere in the file. `packages/node/src/strip-comments.ts` replaces them
  // with a tokenizer and keeps that regex beside it, exported as `BLINDABLE`, for exactly
  // these four entries: each rewrites one guard's import so the guard runs with its old
  // blindness restored.
  //
  // **Why these four and not all six.** `bench-egress` is the one guard whose stated
  // defence held — every requirement in it is a presence check, so over-stripping fails
  // loudly there. `identity-store`'s stripper was a different (line-prefix) implementation
  // and its scan is a `subtle` census with no absence claim resting on the strip. The four
  // below are the ones that failed OPEN: three assert *absence* and one has a `forbidden`
  // arm, so for all four a blinded scan reads as a clean result.
  //
  // **Each of these needed a new case in its own guard before it could be planted at all,
  // and that is the finding rather than a detail.** Measured 2026-08-04 across all 314
  // tracked source files, no guard's found/not-found verdict differs between the two
  // strippers — the mechanism is live, and nothing a guard currently searches for overlaps
  // one of the 70 stray openers. So a swap alone reddened nothing. Every planted-pair block
  // in these files plants an *ordinary* comment, which a stripper that strips too much
  // satisfies perfectly; none of them planted a comment opener the source never opened,
  // which is the case that blinds them. Those cases were added with this change, and they
  // are what the reds below are.
  {
    id: 'S1',
    why:
      'DET-03’s absence guard, and the clearest instance of the class. `trust-anchors` asserts the ' +
      'provenance opt-out appears nowhere outside a test — an assertion of the form "this list is ' +
      'empty", which a blinded scan satisfies perfectly. Its docblock named stripping as dangerous ' +
      'and pointed at its planted-pair block as the defence; that block plants an ordinary comment ' +
      'and never a desync, so the defence did not cover the case. With the regex restored, an ' +
      'opt-out sitting below a string literal containing a comment opener is deleted before `flags` ' +
      'sees it, the repository reads clean, and the empty result the main assertion produces is a ' +
      'silence rather than a reading.',
    file: 'packages/node/src/trust-anchors.node.test.ts',
    find: "import { stripComments } from './strip-comments.ts'",
    replace: "import { BLINDABLE as stripComments } from './strip-comments.ts'",
    caughtBy: ['packages/node/src/trust-anchors.node.test.ts'],
    // Measured: 1 failed, 26 passed. Rendered assertion on that run:
    // `AssertionError: expected 0 to be greater than 0`.
    signature: 'flags it below a line whose string literal merely contains a comment opener',
    signatureSource: 'test-title',
  },
  {
    id: 'S2',
    why:
      'The guard failing open on the exact defect it exists to prevent. `requirements-ledger` checks ' +
      'that a row reading "X has no production caller" is true, by searching the production corpus ' +
      'for a call. Blind that search and an obvious caller reads as absent, so a false row PASSES — ' +
      'and the file whose entire subject is five rows that were false in that direction produced the ' +
      'blindness with its own instrument. Its docblock claimed "both errors are in the safe ' +
      'direction"; that sentence is about reachability and never covered the strip. The regex also ' +
      'carried a `[^:]` special case for `https://`, which is the argument against the approach ' +
      'rather than a fix for it — it rescued the one input somebody noticed and did nothing for ' +
      '`a // b`, the same bug one character over.',
    file: 'packages/node/src/requirements-ledger.node.test.ts',
    find: "import { stripComments } from './strip-comments.ts'",
    replace: "import { BLINDABLE as stripComments } from './strip-comments.ts'",
    caughtBy: ['packages/node/src/requirements-ledger.node.test.ts'],
    // Measured: 1 failed, 15 passed. Rendered assertion on that run:
    // `expected 'const a = 1 \n \nconst b = \'https:' to contain '\'https://x\''` — the
    // string literal truncated at the `//` the `[^:]` hack no longer rescues, because
    // `BLINDABLE` is the pair without it.
    signature: 'strips comments, without which every claim would read as violated',
    signatureSource: 'test-title',
  },
  {
    id: 'S3',
    why:
      'DATA-10’s scope scan, and the half its docblock got wrong. It claimed over-stripping "can ' +
      'only hide a real call site, which drops a file out of the found set and fails this scan ' +
      'loudly" — true for the three pinned files, because `toEqual` on the whole set catches a ' +
      // Note the wording: this sentence may not spell the bare call shape, paren included,
      // because `sovereign-block-refusal.node.test.ts` scans every non-test file under
      // `packages/` for it and this file is in that population. Strings are preserved by
      // the stripper — deliberately, that is the defect being fixed — so prose in a string
      // literal reads exactly like code. Caught by that guard on the first full run.
      'disappearance. It is false for a NEW file whose bare call is blinded: that file never ' +
      'enters `found`, `found === expected` still holds, and the scan passes. Detecting a new bare ' +
      'submit path is the entire reason this scan reads the repository instead of three files, so ' +
      'the guard failed open on its own purpose.',
    file: 'packages/node/src/sovereign-block-refusal.node.test.ts',
    find: "import { stripComments } from './strip-comments.ts'",
    replace: "import { BLINDABLE as stripComments } from './strip-comments.ts'",
    caughtBy: ['packages/node/src/sovereign-block-refusal.node.test.ts'],
    // Measured: 1 failed, 3 passed. Rendered assertion on that run:
    // `AssertionError: expected false to be true`.
    signature: 'can report a new call site, and is not satisfied by prose describing one',
    signatureSource: 'test-title',
  },
  {
    id: 'S4',
    why:
      'The `forbidden` arm, which inverts the defence this file inherited verbatim from ' +
      '`bench-egress.node.test.ts`. A `forbidden` pattern is must-NOT-match, so a scan blinded ' +
      'before it reaches the line reports the requirement SATISFIED — over-stripping fails open ' +
      'here, not loudly. The inherited sentence was already false at the moment the field was ' +
      'introduced, and the field’s own docblock explains why the field is needed without noticing ' +
      'that it reverses the claim four lines above. Concretely: `const complete = … && reduce.ok` ' +
      'would couple every published p50/p95/p99 to the reduce having succeeded, and a blinded scan ' +
      'reports that coupling absent.',
    file: 'packages/node/src/bench-reduce.node.test.ts',
    find: "import { stripComments } from './strip-comments.ts'",
    replace: "import { BLINDABLE as stripComments } from './strip-comments.ts'",
    caughtBy: ['packages/node/src/bench-reduce.node.test.ts'],
    // Measured: 1 failed, 18 passed. Rendered assertion on that run:
    // `AssertionError: expected [] to deeply equal [ Array(1) ]` — the empty list being
    // the blinded scan reporting the coupling requirement as met.
    signature: 'reports it even when a string literal above the coupling holds a comment opener',
    signatureSource: 'test-title',
  },
  // -------------------------------------------------------------------------
  // C1–C3 — defect #39, 2026-08-04. Narrowing what a guard blocks on.
  //
  // Every one of these turns five guards off without turning anything red, which is
  // why they are here: the change they protect is one whose failure mode is a green
  // run in which nothing was checked. `O2_SKIP_GUARDS=1` is at least visible in the
  // log; none of these three would be visible anywhere.
  // -------------------------------------------------------------------------
  {
    id: 'C1',
    why:
      'The whole safety of defect #39’s fix, inverted. `commit-scope` narrows a guard’s blocking ' +
      'set to the paths in the current commit, and `NO_COMMIT_SCOPE` is what it returns when it ' +
      'cannot tell whose commit this is — missing variable, unreadable file, empty file, malformed ' +
      'file. Under that value every finding must be treated as own. Swap the two arms and the ' +
      'opposite happens: a guard run by `npm test`, by a verifier, or by a hook whose environment ' +
      'did not reach the worker blocks on NOTHING, and reports a clean tree it never examined. ' +
      'There is no output that distinguishes that from a repository with no violations in it, ' +
      'which is why this cannot be left to a docblock saying the default is strict.',
    file: 'packages/node/src/commit-scope.ts',
    find: 'return { own: [...findings], foreign: [] }',
    replace: 'return { own: [], foreign: [...findings] }',
    caughtBy: ['packages/node/src/commit-scope.node.test.ts'],
    // Measured 2026-08-04: 1 failed, 18 passed. Rendered assertion on that run:
    // `AssertionError: expected [] to deeply equal [ { paths: [ …(2) ], …(1) }, { …(2) } ]`.
    signature: 'blocks on every finding when there is no scope',
    signatureSource: 'test-title',
  },
  {
    id: 'C2',
    why:
      'The union rule, reduced to an intersection — the real fail-open of a naive narrowing, and ' +
      'the one the `translationCid` case in `7717ade` turns on. A finding names EVERY path that ' +
      'participates: a requirements row broken by a new caller names the ledger and the caller ' +
      'both, because either author can resolve the contradiction and either may be the one ' +
      'committing. `some` holds whichever of them is present; `every` holds only somebody who ' +
      'staged all of them at once, which in a repository worked by concurrent agents is nobody. ' +
      'The guard would then pass for the author of the caller and for the author of the row alike, ' +
      'with the finding printed as somebody else’s and no red anywhere.',
    file: 'packages/node/src/commit-scope.ts',
    find: '!finding.paths.some((path) => scope.has(path))',
    replace: '!finding.paths.every((path) => scope.has(path))',
    caughtBy: ['packages/node/src/commit-scope.node.test.ts'],
    // Measured 2026-08-04: 4 failed, 15 passed — both union arms, the single-path
    // regression case, and the end-to-end `blocking` case. Rendered assertion:
    // `AssertionError: expected [] to deeply equal [ { paths: [ …(2) ], …(1) } ]`.
    signature: 'blocks the author of the caller',
    signatureSource: 'test-title',
  },
  {
    id: 'C3',
    why:
      'Path-form drift, which is the residual fail-open of defect #39’s fix and the one recorded ' +
      'as most likely to actually happen. Every guard emits repo-relative POSIX because that is ' +
      'what `git ls-files` and `git diff-index --name-only` print; a leading slash on either side ' +
      'of the comparison makes every finding foreign and the guards stop blocking with NO symptom ' +
      '— no red, no output, nothing that distinguishes it from a clean run. `isLsFilesForm` is the ' +
      'check at both ends, so weakening one of its clauses is exactly how the drift would arrive ' +
      'unnoticed: an absolute path in the scope file would then be accepted as a scope, and the ' +
      'per-guard round-trip assertions would accept a corpus that can never be matched.',
    file: 'packages/node/src/commit-scope.ts',
    find: "if (path.startsWith('/')) return false",
    replace: "if (path.startsWith('/')) return true",
    caughtBy: ['packages/node/src/commit-scope.node.test.ts'],
    // Measured 2026-08-04: 3 failed, 16 passed. Rendered assertion on the first:
    // `AssertionError: expected Set{ '/Volumes/x/packages/core/src/a…' } to be
    // 'no-commit-scope'`.
    signature: 'refuses an absolute or dot-prefixed path',
    signatureSource: 'test-title',
  },
  // ═══════════════════════════════════════════════════════════════════════════════════
  // Phase 20 — the single job path, the peer ledger, and churn. Plan 20-13, 2026-08-05.
  // ═══════════════════════════════════════════════════════════════════════════════════
  //
  // Twelve plans planted defects and watched them go red. `W1`…`W5` above are plan 20-01's
  // and were written at the time; the twenty-seven below are the rest, encoded by the
  // phase's last plan because it is the plan that owns this file.
  //
  // **Every one of the twenty-seven was RE-EXECUTED on 2026-08-05, not transcribed.** Each
  // was applied, run against its own `caughtBy` files, and restored inside a single shell
  // invocation, with the restore compared byte-for-byte and the comparison read. All
  // twenty-seven went red and all twenty-seven produced the signature recorded here in the
  // run's own output. That is a stronger statement than the ledger normally makes — most
  // entries here were measured once, by the plan that wrote them — and it is made because
  // twelve plans of edits sat between the observation and the encoding, so a `find` string
  // captured mid-phase had every opportunity to have stopped matching.
  //
  // ## What is NOT here, and why — the treatment Phase 19 used for six of its own
  //
  // **Plans 20-04, 20-05 and 20-06 contributed no entries at all.** Each was required to
  // record the observed failure text of its plants and none did; all three say so in their
  // own summaries, against their own interest. An entry invented from a plan's *intent*
  // would satisfy `problemsWith` perfectly and prove nothing, which is the failure this
  // whole file exists to prevent. So the plants are named and left unencoded:
  //
  // - 20-04's return-first-generation plant and its re-pick plant. Named by this phase's
  //   own plan as load-bearing; no text survives.
  // - 20-05's three plants on the re-dispatch reading.
  // - 20-06's plants, including the one `M19`'s replacement note above points at by name —
  //   `peers: () => running.transport.peers` in `demo/main.ts`'s `startReport` replaced by
  //   `peers: () => []`, whose `caughtBy` would have been the three-engine
  //   `peer-ledger.e2e.test.ts`. That note asks 20-13 to encode it. It is not encoded,
  //   because the observed text it needs was never captured, and the note above is left
  //   standing rather than quietly satisfied.
  //
  // **20-07's budget plant is omitted for a structural reason rather than a missing one.**
  // Its recorded red — fifteen duplicates against an allowance of two — required *two*
  // sites mutated together: the `|| ledger.remaining <= 0` term dropped from the
  // permanent-stop check, **and** `ledger.request`'s refusal ignored twenty-seven lines
  // below. `Mutation` encodes one site. Neither half alone was measured, and 20-07 states
  // that `speculationSpent` stays at 2 under the plant because `SpeculationLedger.request`
  // refuses to increment past the allowance even when its answer is ignored — so the
  // single-site forms are, if anything, likely to stay green. Encoding one would be a guess
  // dressed as a reading.
  //
  // **20-11's plants 7 and 8 are omitted for the same reason as 20-04's**: both recorded a
  // red *count* (`Tests 2 failed | 92 passed` and `Tests 1 failed | 93 passed`) and named
  // the cases, but neither recorded a signature string, and `problemsWith` rejects an entry
  // without one for exactly the reason that a count is not a signature.
  //
  // **Plants on a spec's own fixture are named, not encoded.** 20-03's A/C/D/E/F, 20-09's
  // A/B/C, 20-10's 1/1b/2/5, 20-11's B/C1/C2 and 20-02's plant 3 (a `tsc` reading, which
  // `Mutation.project` admits no entry for) all mutate the measuring instrument rather than
  // the thing measured. `S1`…`S4` are this file's only entries on test files and each
  // rewrites one import; that is a deliberate narrow exception, not a precedent for
  // encoding fixtures.
  //
  // ## The greens — plants that left a file passing, which is the more informative result
  //
  // - **20-02's plant 7.** The magnitude case sent `count: MAX_REPORTED_COUNT + 1`, so
  //   raising the constant raised the probe with it and the case stayed green: it could see
  //   the check deleted and could never see the ceiling *moved*. That matters precisely
  //   here, because 20-02 lifted a deferral that was conditional on the bound existing. The
  //   case was re-anchored on an absolute (`BEYOND_ANY_CEILING = 4_000_000_000`) with a
  //   relational assertion placed **last**, and `L4` below is the entry that can now fail.
  // - **20-09's plant E, and it is still open.** `submit-with-egress.ts`'s `job: result.job`
  //   replaced by a rebuild that drops `speculationMultiplier` — the shape a wrapper
  //   naturally takes. `npx tsc --noEmit` exit **0**, no test in the tree failed, and the
  //   only thing that moved was the published artifact: `bin/bench.ts --quick` still exited
  //   0 while the `spec. tax` column went from `1.00×` to an em dash on every rung, because
  //   `report.ts` renders a non-finite ratio as "unmeasured". **The wrapper's pass-through
  //   is guarded by a printed table and by nothing executable.** No entry, because no test
  //   produced a signature; recorded because the absence is the finding.
  // - **20-10's plant 2.** The requestor's drop-poll deleted while the owner's process is
  //   still stopped: green, exit 0, the identical `covered: 2/3 owners`. What carries that
  //   reading is not the poll — a dead process closes its connection on exit and answers no
  //   provider query — so the poll is a precondition, not the instrument. `O1` and `O6`
  //   below are what actually hold the denominator.
  // - **20-11's plant C2.** A carried shard made to report its `inputCid` instead of its
  //   `resultCid`: **green** against `checkpoint-agents.node.test.ts` and red against
  //   `submit.test.ts`. The process fixture runs `MODULE_ECHOES_INPUT`, the identity
  //   function, so on that fabric a shard's result CID *equals* its input CID and the
  //   corruption is invisible. Two files, one mutation, opposite verdicts — and the reason
  //   is the fixture's module, not the file's rigour.
  {
    id: 'L1',
    why:
      'BROW-02, and the half that is easy to build and easy to leave out. `serveAgent` records ' +
      'only what a **peer** told it, so a node’s own start outcome never enters its own ' +
      'serve-side ledger. With two tabs A and B that is not a small gap: A publishes to B, B ' +
      'publishes to A, and when A then asks B it is handed back **its own row** — ' +
      '`mergeOverlapping` takes the maximum per `(browser, result)` key, so A’s merged report ' +
      'reads 1 forever, however many tabs are open. Recording the node’s own row at ' +
      'construction is the whole of the fix and it is one line. Deleting it leaves every symbol ' +
      'in place, the hook still supplied, a real `StartOutcomeLedger` still built — and the ' +
      'merged panel can never carry a family the reading tab is not, which is the only reading ' +
      'criterion 5 accepts.',
    file: 'packages/node/src/fabric-node.ts',
    find: "  if (outcome !== 'reports-no-start-outcome') held.record(outcome)\n",
    replace: '  void outcome\n',
    caughtBy: ['packages/node/src/serve-agent-hooks.node.test.ts'],
    // Re-executed 2026-08-05: 2 failed. The second was the cross-tier equality,
    // `expected [ …(14) ] to deeply equal [ …(14) ]`, which is width-dependent and is
    // therefore not the signature. 20-02 observed the same pair.
    signature: 'expected +0 to be 1 // Object.is equality',
    signatureSource: 'rendered-at-runtime',
  },
  {
    id: 'L2',
    why:
      'The hook itself, reverted to the named opt-out — the state every production node was in ' +
      'until Plan 20-02. It is a separate entry from `L1` because it fails one step earlier and ' +
      'for a different reason: `L1` is a ledger that is built and never written to, this is a ' +
      'ledger that is never handed over. Both leave the report branch answering with something ' +
      'no peer contributed to, and a reader who fixed one would have no reason to look for the ' +
      'other. `demo/index.html`’s `refreshReport` deferred the serve-side ledger behind the ' +
      'magnitude bound and the label whitelist, both of which landed; this line is what spends ' +
      'that deferral, so putting the sentinel back un-spends it silently.',
    file: 'packages/node/src/fabric-node.ts',
    find: '      ledger: startLedger,',
    replace: "      ledger: 'keeps-no-ledger',",
    caughtBy: ['packages/node/src/serve-agent-hooks.node.test.ts'],
    signature: 'expected 1 to be +0 // Object.is equality',
    signatureSource: 'rendered-at-runtime',
  },
  {
    id: 'L3',
    why:
      'BROW-02 at the wire. The two entries above are structural counts over a source file; this ' +
      'is the behaviour they exist to protect, and it is the only one of the three that a peer ' +
      'could observe. The report branch answering `counts: []` is what shipped for two ' +
      'milestones — every node opted out of the ledger, so the branch was correct about an empty ' +
      'one — and the edit that restores it looks like a simplification of a nullish chain rather ' +
      'than a removal of a feature. What it costs is that `publishStartOutcome` merges nothing, ' +
      'so every merged panel in the fabric holds only rows the reading node produced itself.',
    file: 'packages/net/src/agent.ts',
    find:
      "      response = { kind: 'report', counts: ledger?.counts() ?? [], declined: ledger?.declined ?? 0 }",
    replace: "      response = { kind: 'report', counts: [], declined: ledger?.declined ?? 0 }",
    caughtBy: ['packages/net/src/start-report.test.ts'],
    // Re-executed 2026-08-05: 7 failed. The signature is the load-bearing one — a family
    // the asking node has no expression to produce.
    signature: "expected [ 'chromium 141' ] to include 'firefox 130'",
    signatureSource: 'rendered-at-runtime',
  },
  {
    id: 'L4',
    why:
      'The magnitude bound the demo’s deferral was conditional on. `demo/index.html` deferred ' +
      'publishing per-peer start outcomes *"behind the magnitude bound and the label ' +
      'whitelist"*, because a per-peer count is the fingerprint `start-outcome.ts`’s disclosure ' +
      'promise exists to prevent. Both landed and the deferral was spent — so a **raise** of ' +
      'this constant re-opens the surface without deleting anything, and reads as a tuning ' +
      'decision. This is the entry the green recorded above was rewritten to make possible: the ' +
      'case that used to hold this bound probed at `MAX_REPORTED_COUNT + 1`, so raising the ' +
      'constant raised the probe and the case could not see it move.',
    file: 'packages/net/src/protocol.ts',
    find: 'export const MAX_REPORTED_COUNT = 65_536',
    replace: 'export const MAX_REPORTED_COUNT = 8_000_000_000',
    caughtBy: ['packages/net/src/start-report.test.ts'],
    // The right-hand side alone, on `E2`'s precedent: the observed line was
    // `expected [ 'safari 18', 'firefox 130', …(1) ] to not include 'safari 18'`, and the
    // left half is vitest's width-dependent truncation.
    signature: "to not include 'safari 18'",
    signatureSource: 'rendered-at-runtime',
  },
  {
    id: 'L5',
    why:
      'The other half of the same deferral — the label whitelist. `BROWSER_LABEL` is what keeps ' +
      'a reported label a coarse family and major version rather than a full user-agent string, ' +
      'and a full UA string published per peer across the fabric is precisely the fingerprint ' +
      'the disclosure promise forbids. Weakening the predicate to a bare `typeof value === ' +
      "'string'` is the shape a *“be liberal in what you accept”* edit leaves behind, and it is " +
      'invisible to any reading that only sends well-formed labels. Its own entry rather than ' +
      '`L4`’s, because the two bounds fail independently and a fix to one has never implied a ' +
      'fix to the other.',
    file: 'packages/core/src/start-outcome.ts',
    find: "  return typeof value === 'string' && BROWSER_LABEL.test(value)",
    replace: "  return typeof value === 'string'",
    caughtBy: ['packages/net/src/start-report.test.ts'],
    signature: "to not include 'Mozilla/5.0 (X11; Linux x86_64) Apple",
    signatureSource: 'rendered-at-runtime',
  },
  {
    id: 'R1',
    why:
      'MR-04/MR-07 — criterion 6’s entire mechanism, and it is one line that does nothing. ' +
      '`tree-reduce-agents.node.test.ts` recorded that *"`executeReduce` has no late-arrival ' +
      'channel"*, which is true of `executeReduce` and **false of the endpoint underneath it**: ' +
      'a reply whose pending entry the timeout already deleted is received, decoded, and dropped ' +
      'here. Phase 16 could not exercise it because it had no way to produce a genuine late ' +
      'arrival; 20-03 produced one by SIGSTOPping the process holding rank 0 of a combine’s ' +
      'ranking and resuming it after the requestor had walked on. Throwing instead of returning ' +
      'is the right plant because `#receive` is subscribed as `void this.#receive(...)`, so the ' +
      'throw has no caller left and becomes an unhandled rejection — **it therefore reddens only ' +
      'if the frame actually arrived**, which proves the channel and the discard in one reading. ' +
      'A plant that made the line drop the frame more loudly would have proved only the discard.',
    file: 'packages/net/src/rpc.ts',
    find: '      if (entry === undefined) return // late or duplicate reply',
    replace: "      if (entry === undefined) throw new Error('late reply')",
    caughtBy: ['packages/node/src/late-combine.node.test.ts', 'packages/net/src/rpc.test.ts'],
    // RE-READ 2026-11-22 (47-GAPS B8), the first run in the `agents` lane since 47.1 moved
    // `late-combine.node.test.ts` there. The same case goes red on the same assertion, and
    // the rendered array holds one late reply per late duplicate: two readings gave
    // `[ 'Error: late reply', …(1) ]` and `[ 'Error: late reply', …(2) ]`. So the signature
    // is the prefix every count renders, not the one-reply form.
    //
    // WIDENED 2026-11-22 (47-22, 47-GAPS B9(b)). R1 survived once at load ~23: both
    // late-combine cases skipped on their host-starvation preconditions (`2 skipped`, exit 0).
    // MR-04 skipped AFTER its late reply arrived, because its rejection reading was the last
    // line of the case; that reading now runs before the timing skips. And `rpc.test.ts`
    // gained a case with no process and no clock race (the request times out, then its reply
    // is delivered), which renders `expected [ 'Error: late reply' ] to deeply equal []` on
    // every run, observed by hand in the node lane and on all three browser engines. The
    // browser lane is not in `project`: the reading taken through the script is node + agents.
    signature: "expected [ 'Error: late reply'",
    signatureSource: 'rendered-at-runtime',
    project: ['node', 'agents'],
  },
  {
    id: 'D1',
    why:
      'CHURN-02 — that duplication happens at all, which is the entry to check first if any of ' +
      'the two below are ever weakened, on `W1`’s logic: a duplicate that never starts satisfies ' +
      'every assertion about what a duplicate may do. Truncating the straggler set at the call ' +
      'site leaves `stragglers`, `speculativeCandidates`, the ledger and the whole watchdog in ' +
      'place and running. **The plant found a weak case before the recorded reading was taken.** ' +
      'On its first run *"takes the first answer, and it is the copy’s own bytes"* stayed GREEN, ' +
      'because with duplication suppressed the holder’s lease simply lapses and the generation ' +
      'loop re-dispatches onto the same node, which answers the same bytes — every assertion in ' +
      'that case was satisfied by the slower road. It now also asserts `speculated` and ' +
      '`generations`, which is what says a **race** decided it rather than a timeout.',
    file: 'packages/core/src/job/submit.ts',
    find: '          const slow = stragglers(',
    replace: '          const slow: never[] = []\n          void stragglers(',
    caughtBy: ['packages/core/src/job/submit.test.ts'],
    // Re-executed 2026-08-05: 8 failed, 89 passed. Rendered on that run:
    // `expected [ 'n00#0', 'n01#1', 'n02#2', …(7) ] to have a length of 11 but got 10`.
    signature:
      'duplicates a shard that has fallen behind its peers, onto a node the placement did not choose',
    signatureSource: 'test-title',
  },
  {
    id: 'D1b',
    why:
      'CHURN-02 in the OTHER direction, and it is a separate entry because for most of this ' +
      'repository\u2019s life nothing could see it. `D1` above suppresses duplication and reddens ' +
      'eleven cases in `submit.test.ts`; the mirror plant \u2014 a threshold 150\u00d7 too low, so every ' +
      'task in flight is a straggler \u2014 was **measured on 2026-08-25 to leave all 104 GREEN**. ' +
      'The reason it hid is worth stating because it is a shape, not an accident: the budget ' +
      'caps the count, so an over-eager scheduler spends exactly the allowance a correct one ' +
      'spends and dispatches exactly as many copies. What differs is WHICH shard and WHEN. ' +
      'Every assertion in the file read a count, so none of them could tell the two apart. ' +
      'The cost is real rather than cosmetic: the allowance is a tenth of the job, and spending ' +
      'it on shards that were merely a little behind leaves nothing for the tail the threshold ' +
      'exists to catch. `duplicates nothing before there is a tail` cannot cover this \u2014 ' +
      'instrumented at this call site, that fixture produces ZERO straggler evaluations, ' +
      'because nothing is in flight when the watchdog wakes. The case named below was written ' +
      'against this plant and is the only thing that reddens on it.',
    file: 'packages/core/src/job/submit.ts',
    find: '            { completed: speculation.completed, factor: speculation.factor },',
    replace: '            { completed: speculation.completed, factor: 0.01 },',
    caughtBy: ['packages/core/src/job/submit.test.ts'],
    // Planted 2026-08-25: 1 failed, 104 passed. Rendered on that run: `a shard that was
    // behind its peers and inside the threshold was duplicated anyway \u2014 the budget is now
    // partly spent on a shard that was never a straggler: expected 1 to be +0`.
    signature:
      'duplicates nothing for a shard slower than its peers but not slow ENOUGH',
    signatureSource: 'test-title',
  },
  {
    id: 'D2',
    why:
      'CHURN-01/CHURN-02 — **the load-bearing plant of the whole speculation build**, and it is ' +
      'the defect the deleted `coordinator.ts` actually shipped: break out of the race on first ' +
      'arrival and drop the copies still in flight. A job that does that is not wrong about its ' +
      'answer and is wrong about everything else. A losing copy that agrees is never recorded as ' +
      'having agreed; a losing copy that **disagrees** vanishes, so redundant execution silently ' +
      'becomes majority-vote-by-race with a sample of one; and a copy that answers with a ' +
      'failure accrues no failure anywhere, so a peer that reliably fails just after losing a ' +
      'race is never accounted for. Emptying `outstanding` is the smallest expression of it and ' +
      'leaves every field, every type and every timer intact.',
    file: 'packages/core/src/job/submit.ts',
    find:
      '          outstanding: [...copies.values()].map((copy) => ({\n' +
      '            nodeIds: copy.nodeIds,\n' +
      '            pending: copy.pending,\n' +
      '          })),',
    replace: '          outstanding: [],',
    caughtBy: ['packages/core/src/job/submit.test.ts'],
    // Re-executed 2026-08-05: 5 failed, 92 passed. Rendered on the signature case:
    // `expected [] to strictly equal [ { nodeIds: [ 'n01' ], …(1) } ]` — the same text
    // 20-07 observed. The disagreement case reddens beside it, which is what says
    // `disagreed` is reachable through a lost copy at all.
    signature: 'reads a losing copy that agrees, and records it as compared rather than as absent',
    signatureSource: 'test-title',
  },
  {
    id: 'D3',
    why:
      'CHURN-06 — a sovereign shard’s duplicate may only land on its owner’s own nodes, planted ' +
      'at the level where it can actually fail. Handing `speculativeCandidates` a **wider pool** ' +
      'cannot fail, for the reason `W3` records: it calls `eligibleNodes` on whatever it is ' +
      'given, so widening a gate’s *input* cannot widen its output. Bypassing the call ' +
      'altogether is a different mutation and it is the one a re-dispatch written for liveness ' +
      'alone would naturally contain — take any untried node in the pool. Carol’s shard, whose ' +
      'owner has one node and no spare, then acquires a duplicate on a foreign owner’s node. The ' +
      'breach is named by the field rather than inferred from a reason string, which is what ' +
      'makes it a reading.',
    file: 'packages/core/src/job/submit.ts',
    find:
      '        const candidates = speculativeCandidates(\n' +
      '          speculation.request,\n' +
      '          speculation.pool,\n' +
      '          speculation.attempted,\n' +
      '        )',
    replace:
      '        const candidates = speculation.pool.filter(\n' +
      '          (node) => !speculation.attempted.includes(node.nodeId),\n' +
      '        )',
    caughtBy: ['packages/core/src/job/submit.test.ts'],
    // Re-executed 2026-08-05: exactly 1 failed, 96 passed. Rendered:
    // `expected true to be false // Object.is equality` at `expect(carols.speculated)`.
    signature: 'scopes a sovereign duplicate to its owner, and starts none where the owner has no spare',
    signatureSource: 'test-title',
  },
  {
    id: 'X1',
    why:
      'CHURN-02’s cost accounting, at the place it is published. `Observation.speculationMultiplier` ' +
      'was the literal `1` at this site for two milestones, with a comment saying why, and ' +
      '`harness.ts` averaged that literal into a `spec. tax` column that `report.ts` printed on ' +
      'every rung of every published sweep. A constant printed as a measurement is worse than a ' +
      'missing column, and the reversion replaces one expression with a literal, leaving the ' +
      'column present and plausible. **Measured against the rest of the tree first**: with both reads reverted, ' +
      '`bench-reduce`, `bench-egress`, `harness.test.ts` and `serve-agent-hooks` ran 66 tests ' +
      'green — nothing anywhere noticed — which is why the guard this entry names had to be ' +
      'written before the reads could be trusted.',
    file: 'packages/node/src/bin/bench.ts',
    find: '      speculationMultiplier: result.ok ? result.job.speculationMultiplier : 0,',
    replace: '      speculationMultiplier: 1,',
    caughtBy: ['packages/node/src/speculation-agents.node.test.ts'],
    // Re-executed 2026-08-05 as a SINGLE-site plant: 1 failed, 5 passed,
    // `expected [ Array(1) ] to deeply equal []`. 20-09 reverted both reads at once and
    // observed both requirement sentences in one diff; the pair is `B1`/`B2`'s shape.
    signature: 'the speculation multiplier is read from the job',
    signatureSource: 'test-title',
    project: 'agents',
  },
  {
    id: 'X2',
    why:
      'CHURN-01’s figure at the same site, and a separate entry for `B1`/`B2`’s reason: the ' +
      'guard that catches both reads a list of requirements over the whole file, so a single ' +
      'entry would be satisfied by an instrument that only ever sees one of the two. This pair ' +
      'proves it sees either. `redispatches` is the more dangerous of the two to leave written ' +
      'down, because `churn/task` is the column a reader consults to decide whether churn cost ' +
      'anything — a hardcoded `0` answers "no" for every fabric ever measured.',
    file: 'packages/node/src/bin/bench.ts',
    find: '      redispatches: result.ok ? result.job.redispatches : 0,',
    replace: '      redispatches: 0,',
    caughtBy: ['packages/node/src/speculation-agents.node.test.ts'],
    signature: 'the re-dispatch count is read from the job',
    signatureSource: 'test-title',
    project: 'agents',
  },
  {
    id: 'O1',
    why:
      'CHURN-05 — **the per-owner gate**, and the argument for it is the deleted `coordinator.ts`’s ' +
      'own, reproduced at the site because this is now the clearest statement of the rule in the ' +
      'tree. An owner counts as covered when its shards *all* landed, never on its first. The ' +
      'one-shard rule is the obvious reading of "did this owner contribute", it is right whenever ' +
      'every owner owes one shard, and it is wrong exactly when coverage matters: an owner who ' +
      'delivered one of four reads as fully covered and a reader is told the aggregate rests on ' +
      'evidence it does not have. Two `caughtBy` files rather than one, because 20-08 planted it ' +
      'against the kernel and 20-10 planted the identical mutation across spawned `bin/agent.ts` ' +
      'processes — and there the **partial-owner arm alone** carries it: the 3/3 control and the ' +
      'stopped-owner arm both stay green, because a stopped owner delivers nothing and lands in ' +
      '`missing` under the shipped rule *and* under the wrong one.',
    file: 'packages/core/src/job/submit.ts',
    find: '            .filter(([owner, owed]) => (doneByOwner.get(owner) ?? 0) >= owed)',
    replace: '            .filter(([owner]) => (doneByOwner.get(owner) ?? 0) >= 1)',
    caughtBy: [
      'packages/core/src/job/submit.test.ts',
      'packages/node/src/coverage-agents.node.test.ts',
    ],
    // Re-executed 2026-08-05 against BOTH files in one run: 3 failed. Rendered —
    // `expected [] to strictly equal [ 'alice' ]` in the kernel, and `expected 2 to be 1`
    // across processes, at `expect(thin.covered).toBe(1)`.
    signature: 'refuses to count an owner who delivered one shard of four — the per-owner gate',
    signatureSource: 'test-title',
    project: ['node', 'agents'],
  },
  {
    id: 'O2',
    why:
      'CHURN-05, and the trap 20-CONTEXT.md predicted would be got wrong. `coverageOf`’s own ' +
      'comment says *"An empty job is not a complete one — 0 of 0 owners answers nothing"*, so a ' +
      'bare `CoverageReport` for a job with no owners has `complete: false` and ' +
      '`describeCoverage` renders `covered: 0/0 owners — PARTIAL (no owners were expected)`. ' +
      '**Every public job in this repository defines no owners**, so shipping the bare report ' +
      'would have printed that sentence on every rung of every benchmark sweep. The named union ' +
      'is what lets a public job say what it is instead of failing a test it was never entered ' +
      'for, and this plant is what keeps the union load-bearing rather than decorative. The ' +
      'rendering half was measured separately and is quoted at `O7`, because the run above ' +
      'short-circuits at the union assertion and never reaches it.',
    file: 'packages/core/src/job/submit.ts',
    find: "      ? 'defines-no-owners'",
    replace: '      ? coverageOf([], [])',
    caughtBy: ['packages/core/src/job/submit.test.ts'],
    // Re-executed 2026-08-05: 1 failed, 96 passed. Rendered: `expected { covered: +0,
    // total: +0, …(3) } to be 'defines-no-owners'`.
    signature:
      'says by name that a public job defines no owners, and never renders it as a partial anything',
    signatureSource: 'test-title',
  },
  {
    id: 'O3',
    why:
      'Coverage and completeness are different questions, and the collapse is a one-line ' +
      '"simplification" that reads as tidying. `complete` asks whether every shard reached ' +
      'agreement at its redundancy with no copy disagreeing; coverage asks how many owners ' +
      'contributed. Deriving one from the other makes a job with a disagreeing public shard ' +
      'report complete, and a degraded-but-agreed shard likewise, because neither moves an ' +
      'owner out of the covered set. **What this entry also records is that the plan predicted ' +
      'the wrong case.** 20-08 named the disagreeing-shard case (public, no owners) as the one ' +
      'that must redden; a public job takes the sentinel arm, so its `complete` is unchanged and ' +
      'it stays green. What reddens is the cases with owners **and** a non-coverage reason to be ' +
      'incomplete — including a pre-existing Phase 19 case, which means the tree already held an ' +
      'independent guard against this collapse.',
    file: 'packages/core/src/job/submit.ts',
    // `find` updated by 47-04 (2026-11-20) to the edited expression, which now also counts a
    // network-attested shard (CAP-05); `replace` and `signature` unchanged. Re-observed
    // 2026-11-22 (47-21) on this `find`: EXIT=1, `Tests  10 failed | 114 passed (124)`; this
    // case among them, `expected true to be false`, so the signature holds. The tenth is
    // CAP-05's `ends insufficient with every attempt counted when every executor fails, and the
    // job is not complete`. Restored by the surgical inverse; `cmp` exit 0; re-run 124 passed.
    // `find` updated again 2026-11-23 (47-GAPS B18) to the expression that no longer admits a
    // sovereign network-attested shard; `replace` and `signature` unchanged. See B18a.
    // `find` updated again 2026-11-23 (47-REVIEW WR-04): the expression moved into the exported
    // `jobCompleteOver`, and the call site is what this plant replaces. Re-observed on the new
    // `find`: EXIT=1, `Tests  10 failed | 116 passed (126)`, this case among them, `expected
    // true to be false`. Restored by the surgical inverse; `cmp` exit 0.
    find: '      complete: jobCompleteOver(shards, spec.shards),',
    replace: "      complete: coverage === 'defines-no-owners' ? true : coverage.complete,",
    caughtBy: ['packages/core/src/job/submit.test.ts'],
    // Re-executed 2026-08-05: 8 failed, 89 passed — the three 20-08 recorded plus five
    // more that have accrued since. Rendered: `expected true to be false`.
    signature: 'counts an owner whose shard agreed at REDUCED redundancy — the degraded decision, stated',
    signatureSource: 'test-title',
  },
  {
    id: 'O4',
    why:
      'The owner set comes from the job’s own **shards**, never from the owners of its nodes — ' +
      'the decision that let this phase avoid adding a required `JobSpec` field, and therefore ' +
      'the decision most worth pinning. A shard is defined for an owner whether or not that ' +
      'owner has a node up, so an owner with an unplaceable shard is still *expected* and ' +
      'correctly lands in `missing`. Deriving the set from the candidate pool inverts that in ' +
      'both directions at once: an owner whose nodes are all offline drops out of the ' +
      'denominator, so the job reports full coverage of a set it quietly shrank, and an owner ' +
      'with a node but no shard is added to it, sending somebody to find a node that was there ' +
      'all along.',
    file: 'packages/core/src/job/submit.ts',
    find: '          [...owedByOwner.keys()],',
    replace: '          [...new Set(candidateNodes.map((node) => node.ownerId))],',
    caughtBy: ['packages/core/src/job/submit.test.ts'],
    // Re-executed 2026-08-05: 4 failed, 93 passed. Rendered on the anti-vacuity reading:
    // `expected 2 to be 1` — a node-derived set reports two owners where the job defines
    // one. `expected [] to strictly equal [ 'carol' ]` on the disappearing owner.
    signature: 'derives the owner set from the job’s own shards, never from the owners of its nodes',
    signatureSource: 'test-title',
  },
  {
    id: 'O5',
    why:
      'The clause that makes coverage read the *late* comparison rather than the dispatch. A ' +
      'shard whose winner agreed and whose losing copy then hashed differently has not landed ' +
      'for its owner — a disagreement is a failed run, not a run with a footnote — and dropping ' +
      'the clause counts it. It is worth its own entry because the clause has no other reader: ' +
      'it was added with speculation, and until the case named below existed **nothing in the ' +
      'tree held it at all**. Reaching a late disagreement takes the only shape that can produce ' +
      'one — ten sovereign shards, nine finishing at once so the median clears `MIN_SAMPLES`, ' +
      'and the tenth held until its duplicate, which lies, has been dispatched.',
    file: 'packages/core/src/job/submit.ts',
    find: "  return shard.verification.status === 'agreed' && !shard.disagreed",
    replace: "  return shard.verification.status === 'agreed'",
    caughtBy: ['packages/core/src/job/submit.test.ts'],
    // Re-executed 2026-08-05: exactly 1 failed, 96 passed.
    // Rendered: `expected 1 to be +0 // Object.is equality`.
    signature: 'does not count a shard whose losing copy answered DIFFERENTLY, however well it agreed',
    signatureSource: 'test-title',
  },
  {
    id: 'O6',
    why:
      'The named sentinel must not leak onto a job that **does** define owners, which is the ' +
      'inverse of `O2` and fails in the direction nobody watches. `O2` catches a public job ' +
      'rendered as a partial; this catches a four-shard, three-owner sovereign job answering ' +
      '"this job defines no owners" — a coverage report replaced by a confident denial that ' +
      'there was anything to cover. Widening the emptiness test by one character is the whole ' +
      'mutation. Caught across real spawned `bin/agent.ts` processes rather than in the kernel, ' +
      'because the reading that matters is the one an operator sees.',
    file: 'packages/core/src/job/submit.ts',
    find: '    owedByOwner.size === 0',
    replace: '    owedByOwner.size >= 0',
    caughtBy: ['packages/node/src/coverage-agents.node.test.ts'],
    // Re-executed 2026-08-05: 1 failed, 1 passed. The signature is the thrown Error's own
    // text, which is a string literal in the catching file, so this is the checkable arm.
    signature: 'this job reported the no-owners sentinel; it defines four sovereign shards across ',
    signatureSource: 'test-title',
    project: 'agents',
  },
  {
    id: 'O7',
    why:
      'The display site, and the half of `O2` that a type cannot hold. The union forces every ' +
      'renderer to decide what a job with no owners says; **`npx tsc --noEmit` exits 0 with this ' +
      'plant applied**, because rendering a report the caller built by hand is perfectly ' +
      'well-typed. So the guarantee is behavioural, not structural, and this is the entry that ' +
      'makes it a reading. The line’s own comment says *"deleting this line does not fail to ' +
      'compile; it changes what five rungs print"*, and what it prints is quoted in the ' +
      'signature: the sentence every published benchmark sweep in this repository would have ' +
      'started carrying. That is an observation off the driver’s own stdout, not a prediction.',
    file: 'packages/node/src/bin/bench.ts',
    find: "  if (coverage === 'defines-no-owners') return null",
    replace:
      "  if (coverage === 'defines-no-owners')\n" +
      '    return describeCoverage({ covered: 0, total: 0, complete: false, missing: [], unexpected: [] })',
    caughtBy: ['packages/node/src/coverage-agents.node.test.ts'],
    // Re-executed 2026-08-05: 1 failed, 1 passed. Rendered:
    // `expected 'o2 benchmark — quick run, 6 iteration…' not to match
    // /covered: \d+\/\d+ owners/`, with the sentence below on every rung of the stdout.
    signature: 'covered: 0/0 owners — PARTIAL (no owners were expected)',
    signatureSource: 'test-title',
    project: 'agents',
  },
  {
    id: 'K1',
    why:
      'CHURN-03 — the whole of what a resume is for. A second requestor handed nothing but a ' +
      'CID must dispatch **only** the shards the checkpoint does not name; ignoring what it ' +
      'carried leaves a resume that is correct in its answer, complete in its report, and pays ' +
      'for the entire job twice. That is the failure a caller cannot see from the outside, which ' +
      'is why the reading is a dispatch count and not a result comparison. Two `caughtBy` files ' +
      'because the same mutation was planted against the kernel and against three spawned ' +
      '`bin/agent.ts` processes: in the kernel eight dispatches arrive where four are owed, and ' +
      'across processes the per-partition totals for the carried shards go from 2 to 4.',
    file: 'packages/core/src/job/submit.ts',
    find: '  const carried = resumed.carried',
    replace: '  const carried = new Map<number, CarriedShard>()',
    caughtBy: [
      'packages/core/src/job/submit.test.ts',
      'packages/node/src/checkpoint-agents.node.test.ts',
    ],
    // Re-executed 2026-08-05 against both: 6 failed. Rendered in the kernel,
    // `expected [ +0, 1, 2, 3, 4, 5, 6, 7 ] to deeply equal [ 4, 5, 6, 7 ]`.
    signature: 'resumes from a CID and dispatches ONLY the shards the checkpoint does not name',
    signatureSource: 'test-title',
    project: ['node', 'agents'],
  },
  {
    id: 'K2',
    why:
      'Recovery is the point of the handle **list**, not a fallback on it. A requestor departs ' +
      'having published several handles and the newest block is the one most likely to be ' +
      'missing, because it is the one that had least time to propagate. Reading only the newest ' +
      'turns a job that could have resumed at some cost in re-run work into a job that refuses ' +
      'outright — correctness preserved, liveness thrown away, and the refusal is by name so it ' +
      'reads like a designed behaviour. `recoverCheckpoint` also reports **how many** it had to ' +
      'skip, which is the number that says what the recovery cost; a single read cannot report ' +
      'it at all.',
    file: 'packages/core/src/job/submit.ts',
    find: '  const recovered = await recoverCheckpoint(handles, blockstore)',
    replace:
      '  const newestOnly = await readCheckpoint(handles[0] as CID, blockstore)\n' +
      '  const recovered = newestOnly.ok\n' +
      '    ? { checkpoint: newestOnly.checkpoint, cid: handles[0] as CID, skipped: 0 }\n' +
      '    : null',
    caughtBy: ['packages/core/src/job/submit.test.ts'],
    // Re-executed 2026-08-05: exactly 1 failed, 96 passed. Rendered:
    // `expected false to be true` — `resumed.ok` is false, the resume refuses rather than
    // falling back, exactly as 20-11 predicted.
    signature:
      'recovers to an OLDER handle when the newest checkpoint block is lost, at the cost of work and not of correctness',
    signatureSource: 'test-title',
  },
  {
    id: 'K3',
    why:
      'A checkpoint **names** results and never carries them, which is what makes it a handle ' +
      'rather than a copy of the job. Appending the answer to the recorded CID is the shape a ' +
      '"save a round trip" optimisation takes, and it is invisible to every correctness ' +
      'assertion — the resume still works, the shards still match, and the only thing that moves ' +
      'is a block size. **Measured, and the numbers are what the property is worth**: 1 176 ' +
      'bytes becomes 65 120. The reading is comparative by construction — two jobs over the same ' +
      'inputs, hence the same derived job id, whose answers differ by an order of magnitude, ' +
      'with `at` frozen so the blocks are byte-comparable — so no absolute threshold encodes the ' +
      'host it was taken on.',
    file: 'packages/core/src/job/submit.ts',
    find: '          resultCid: settled.resultCid.toString(),',
    replace: '          resultCid: settled.resultCid.toString() + JSON.stringify(settled.output),',
    caughtBy: ['packages/core/src/job/submit.test.ts'],
    // Re-executed 2026-08-05: 6 failed, 91 passed. 20-11 recorded
    // `expected 65120 to be 1176` on the size-independence case.
    signature: 'names results rather than carrying them — the block is the same size whatever the answers weigh',
    signatureSource: 'test-title',
  },
  {
    id: 'K4',
    why:
      'The one check that makes a checkpoint a statement about **this** job. `jobIdOf` derives ' +
      'the id from the module and the input CIDs, so two jobs can differ while their checkpoints ' +
      'agree on partition count and shape — and a checkpoint from another job then reads as a ' +
      'set of partitions this job may skip. The result is a job that returns answers it never ' +
      'computed, from inputs it never saw, reporting `complete`. Disabling the comparison is a ' +
      'two-character edit and every other validation in `readCheckpoint` still runs, which is what ' +
      'makes it look safe.',
    file: 'packages/core/src/job/submit.ts',
    find: '  if (recovered.checkpoint.jobId !== jobId) {',
    replace: '  if (false as boolean) {',
    caughtBy: ['packages/core/src/job/submit.test.ts'],
    // Re-executed 2026-08-05: exactly 1 failed, 96 passed.
    // Rendered: `expected true to be false // Object.is equality`.
    signature: 'refuses a valid checkpoint that belongs to ANOTHER job',
    signatureSource: 'test-title',
  },
  {
    id: 'K5',
    why:
      'A checkpoint names a result **and the block has to still be there**. The two are ' +
      'different facts and this line is the whole of what keeps them together: a handle that ' +
      'survives while the block it names is evicted is the ordinary case, not the exotic one, ' +
      'because a browser tier evicts IndexedDB silently under storage pressure. Carrying the ' +
      'shard anyway hands the caller an answer nobody holds — a CID that resolves to nothing, ' +
      'reported as a completed partition. Re-running it is the only correct response and it is ' +
      'one `continue`.',
    file: 'packages/core/src/job/submit.ts',
    find: '    if (bytes === undefined) continue',
    replace:
      '    if (bytes === undefined) {\n' +
      '      carried.set(shard.partitionIndex, { resultCid, output: null })\n' +
      '      continue\n' +
      '    }',
    caughtBy: ['packages/core/src/job/submit.test.ts'],
    // Re-executed 2026-08-05: exactly 1 failed, 96 passed.
    // Rendered: `expected [] to deeply equal [ +0 ]` — the partition that should have run.
    signature: 're-runs a shard whose named result block is gone',
    signatureSource: 'test-title',
  },
  {
    id: 'K6',
    why:
      'The write chain, and why the checkpoints form a chain at all. Each record names its ' +
      'predecessor, so `checkpointChain` can walk a departed requestor’s history back through ' +
      'the hand-off. Run the bodies immediately instead of through the promise chain and the ' +
      'chain **forks**: every shard reads `previous` before any of them has written, so eight ' +
      'checkpoints all claim `previous: null` and the history becomes eight unrelated leaves. ' +
      'Nothing throws, every block is well formed, and the corruption is only visible to a ' +
      'reader that walks the links. It is also the edit a reviewer would call an obvious ' +
      'de-serialisation win, because the writes really are independent — of each other, and not ' +
      'of the variable they share.',
    file: 'packages/core/src/job/submit.ts',
    find: '      chain = chain.then(async (): Promise<void> => {',
    replace: '      chain = (async (): Promise<void> => {',
    caughtBy: ['packages/core/src/job/submit.test.ts'],
    // Re-executed 2026-08-05: 8 failed, 89 passed. 20-11 recorded
    // `expected null to be 'bafyreiccjatizolyxoysdzey3tsnhyd2yamb…'` on the link.
    signature:
      'writes one checkpoint per shard that answers, and none at all for a caller that named no sink',
    signatureSource: 'test-title',
  },
  {
    id: 'K7',
    why:
      'A refusal has to name **which** failure, and this is the branch that can tell them apart. ' +
      '`recoverCheckpoint` reports how many handles it skipped and not why each failed, so the ' +
      'newest is read once more purely to produce a nameable reason — one extra lookup on a path ' +
      'that is already returning an error. Collapsing it to a constant `block-missing` is the ' +
      'obvious removal of that "redundant" read, and it turns a malformed block, a block naming ' +
      'a partition outside the job, and a block that is genuinely absent into one answer. A ' +
      'caller that would retry on absence and give up on corruption can no longer tell which it ' +
      'has. Caught across real spawned processes, which is where a caller actually faces the ' +
      'distinction.',
    file: 'packages/core/src/job/submit.ts',
    find:
      '        failure: newest.ok\n' +
      "          ? { kind: 'block-missing', cid: (handles[0] as CID).toString() }\n" +
      '          : newest.failure,',
    replace: "        failure: { kind: 'block-missing', cid: (handles[0] as CID).toString() },",
    caughtBy: ['packages/node/src/checkpoint-agents.node.test.ts'],
    // Re-executed 2026-08-05: 1 failed (the file's one case). The rendered arm rather than
    // a title, on `M40`'s logic: this file's single `it` carries dozens of assertions
    // across three spawned agents, so a title-keyed signature would accept a red produced
    // by any of them, including one produced by load.
    signature: "expected 'block-missing' to be 'malformed'",
    signatureSource: 'rendered-at-runtime',
    project: 'agents',
  },
  {
    id: 'J1',
    why:
      'CHURN-02’s floor, pinned through the **composition** rather than through the unit. ' +
      '`stragglers` compares against a median, so with too few completions there is nothing to ' +
      'compare against and a duplicate would be started on no evidence at all — which is a ' +
      'timeout wearing a race’s clothes, the same error `W5` guards one function over. The unit ' +
      'case in `speculation.test.ts` has held the floor since Phase 7; what this adds is that ' +
      '`submitJob` **feeds it a real `completed` list and omits `minSamples`**, so the default ' +
      'is the one in force on the production path. Both files redden under one plant and they ' +
      'are named together here so nobody reads the pair as two independent readings: they share ' +
      'a mechanism, and only the composition is new.',
    file: 'packages/core/src/speculation.ts',
    find: '  if (options.completed.length < minSamples) return []',
    replace: '  if (false && options.completed.length < minSamples) return []',
    caughtBy: ['packages/core/src/job/submit.test.ts', 'packages/core/src/speculation.test.ts'],
    // Re-executed 2026-08-05: 2 files failed, 1 case each.
    // Rendered on the composition case: `expected 1 to be +0 // Object.is equality`.
    signature:
      'duplicates nothing until MIN_SAMPLES shards have finished — one fixture, two arms differing only in how many did',
    signatureSource: 'test-title',
  },
  {
    id: 'J2',
    why:
      'WIRE-04 itself — *"the fabric has exactly one job entry point"* — planted at the barrel ' +
      'and not against a helper, because a guard proved only against its own helper proves a ' +
      'helper. **This is the requirement nothing held for thirteen phases**: a complete second ' +
      'job implementation, `runResilient`, sat exported beside `submitJob` with the whole suite ' +
      'green, and the requirement’s own wording — *"without the caller choosing between two ' +
      'functions"* — makes a barrel export that lets a caller bypass `submitJob` the failure ' +
      'mode rather than a side effect of it. Re-adding an alias is the cheapest possible ' +
      'regression and the likeliest: it is what a deprecation shim looks like.',
    file: 'packages/core/src/index.ts',
    find: "export { submitJob } from './job/submit.ts'",
    replace:
      "export { submitJob } from './job/submit.ts'\n" +
      "export { submitJob as runResilient } from './job/submit.ts'",
    caughtBy: ['packages/core/src/job/submit.test.ts'],
    // Re-executed 2026-08-05: exactly 1 failed, 96 passed. Rendered:
    // `expected [ 'executeReduce', …(5) ] to strictly equal [ 'executeReduce', …(4) ]`,
    // with `+ "runResilient"` in the printed diff.
    signature: 'exports submitJob and no second job runner beside it',
    signatureSource: 'test-title',
  },
  {
    id: 'M68',
    why:
      'AUTH-04 / criterion 3 — **the certificate-to-peer binding at the relay door, which was ' +
      'guarded by nothing at all until 2026-08-06.** `relayAdmissionGate` derives `expected` ' +
      'from the asking peer id and refuses a certificate naming a different key. That is not ' +
      'redundant with the signature check and the difference is the whole of what admission ' +
      'means: `verifyCertificate` is handed a certificate and an issuer set and **cannot know ' +
      'which peer is holding it**. This exact plant was measured against the tree before the ' +
      'case below existed and stayed **green across eight admission specs and five runs**, ' +
      'while a control plant on `enrollment.ts`’s aggregate budget reddened at exit 1 — so the ' +
      'silence was a fact about the corpus, not about the day. **The near-miss form is ' +
      'deliberate**: `&& expected === \'\'` leaves every type, symbol and refusal string ' +
      'byte-intact, so the gate is still installed, still consulted, still asks, still records ' +
      'a decision — and admits any peer that can replay somebody else’s certificate. Every ' +
      'structural guard survives it: `relay-admission.node.test.ts`’s census counts postures ' +
      'and call sites rather than verdicts, and the three live arms above vary ' +
      'enrolled-versus-unenrolled, never **borrowed**. **Why it matters beyond one line:** ' +
      'bounded issuance prices identity creation only while one certificate admits exactly one ' +
      'peer. Planted, one legitimately-issued certificate admits an unbounded number of peers ' +
      'through every closed door in this fabric, and the issuance budget prices nothing. ' +
      '**Independence measured in both directions, not assumed.** The identical edit in ' +
      '`peer-verifier.ts:527` — the SELECTION-side copy, guarded since 17-05 — leaves the case ' +
      'below green while reddening `peer-verifier.node.test.ts`’s borrowed-certificate row; ' +
      'this plant reddens the case below and not that one. Two copies of one comparison, two ' +
      'separate guards, neither standing in for the other.',
    file: 'packages/node/src/fabric-node.ts',
    find: '      if (certificate.nodeKey !== expected) {',
    replace: "      if (certificate.nodeKey !== expected && expected === '') {",
    caughtBy: ['packages/node/src/relay-admission.node.test.ts'],
    // Observed 2026-08-06, exit 1, `1 failed | 37 skipped`, 54 ms of test time on a host at
    // 1-minute load 13.46. Rendered: `AssertionError: expected false to be true` at
    // `relay-admission.node.test.ts:1391` — arm 1, the borrower, admitted by a door that had
    // stopped reading who was holding the certificate.
    signature: 'refuses a peer presenting a certificate issued to a different peer, and admits the peer that certificate names',
    signatureSource: 'test-title',
    project: 'agents',
  },
  {
    id: 'M69',
    why:
      'WIRE-02 / Phase 22 — **the order of `classify`\'s two branches, which is load-bearing and ' +
      'does not look it.** `SymbolFlags.Type` is a COMPOSITE mask and it includes ' +
      '`SymbolFlags.Class`: `Type & Class === 32`, measured rather than assumed. So an exported ' +
      'class matches BOTH tests, and swapping them moves every exported class out of the guard\'s ' +
      'jurisdiction and into `type-only`. **Measured when planted: callable fell 217 -> 171** — 46 ' +
      'classes — while the TOTAL export count did not move at all, which is why no total-based ' +
      'floor could see it. The jurisdiction empties and the guard keeps reading clean.',
    file: 'packages/node/src/reachability.ts',
    find: '  if ((flags & (SymbolFlags.Function | SymbolFlags.Class | SymbolFlags.Method)) !== 0) {',
    replace: '  if ((flags & (SymbolFlags.Interface | SymbolFlags.TypeAlias)) !== 0) {',
    caughtBy: ['packages/node/src/reachability.node.test.ts'],
    // Observed 2026-08-08, not predicted: three cases failed, and this is the one that names
    // the mechanism rather than the count.
    signature: 'classifies a class as callable even though it also matches the type mask',
    signatureSource: 'test-title',
  },
  {
    id: 'M70',
    why:
      'WIRE-02 / Phase 22 — **alias resolution, without which the guard\'s jurisdiction is empty ' +
      'and its totals are right.** A barrel entry\'s own flags are `SymbolFlags.Alias`, which ' +
      'matches neither the callable mask nor the type mask, so every export classifies as ' +
      '`other-value`. **Measured when planted: callable 0, type-only 0, and the 604-export total ' +
      'STILL SATISFIED** — the exact silent failure `22-CONTEXT.md` names, where the instrument ' +
      'stops looking and the numbers still look like numbers.',
    file: 'packages/node/src/reachability.ts',
    find: '  const resolveAliases = options.resolveAliases ?? true',
    replace: '  const resolveAliases = false',
    caughtBy: ['packages/node/src/reachability.node.test.ts'],
    // Observed 2026-08-08: three cases failed, including the two per-package floors.
    signature: 'alias resolution changes the reading, and by how much',
    signatureSource: 'test-title',
  },
  {
    id: 'M71',
    why:
      'WIRE-02 / Phase 22 — **criterion 2\'s first half, at a real production call site.** ' +
      'Commenting out a wired call must turn the guard red naming the symbol AND the barrel it ' +
      'came from, so a reader is not left grepping a corpus of 604 exports across eight barrels. ' +
      '`tools/aot/lift.ts` is the site: it is single-line, and `tools/` is the least contended ' +
      'tree here. **Measured when planted: two cases failed and the finding count moved 58 -> 60**, ' +
      'so the guard saw the wiring regression rather than merely failing.',
    file: 'tools/aot/lift.ts',
    find: '    const named = await translationCid(translationKeyOf(lifted))',
    replace: '    const named = await PLANTED_translationCid(translationKeyOf(lifted))',
    caughtBy: ['packages/node/src/reachability-guard.node.test.ts'],
    // Observed 2026-08-08 verbatim: "aot/translationCid is wired and must not be reported
    // unreachable". The title below is the case that carried it.
    signature: 'does not report a wired capability unreachable',
    signatureSource: 'test-title',
  },
  {
    id: 'G1',
    why:
      '**The population a guard acts on must be the population that pays for it — the eighth ' +
      'instance of that shape in this repository** (priors: #38, #39, #66, `bench-reduce`, ' +
      'WIRE-04 / `@o2/net`, `orphan-leash`, the five `advertisedBy` sites). ' +
      '`closed-fabric-agents.node.test.ts` reads criterion 8 over *"a fabric whose every ' +
      'relay-capable peer was told to close"*, and until 2026-08-06 it read it over a ' +
      'hand-written literal of five participants sitting beside the spawns. ' +
      '`CLOSED_RELAY_CAPABLE`’s docblock claimed that a participant added to `standUp` without ' +
      'being added to that literal would redden. **Measured false**: a verifier added a ' +
      'seventh, open, relay-capable agent to the fixture, never added it to `closedSet`, and ' +
      '**both population assertions stayed green** — the guard caught only the opposite case, a ' +
      'set naming a peer that was not there. So the file described a redness it did not have, ' +
      'which is worse than a gap it reported: the next person to add a peer would believe a ' +
      'guard was watching them. The repair was not a better literal but the removal of the ' +
      'literal — the set is now derived from the processes that actually stood up, with `door` ' +
      'the default disposition, so an added participant is dialled, asked and counted whether ' +
      'or not anybody meant it to be. **This entry is that plant, kept**: it is the exact case ' +
      'the docblock describes, and a fixture whose claim is again untested would repeat the ' +
      'original defect rather than fix it.',
    file: 'packages/node/src/closed-fabric-agents.node.test.ts',
    find: "  const openControl = await spawnAgent('open-control', ['--port', '0'])\n",
    replace:
      "  const openControl = await spawnAgent('open-control', ['--port', '0'])\n" +
      "  await spawnAgent('PLANT-open-seventh', ['--port', '0'])\n",
    caughtBy: ['packages/node/src/closed-fabric-agents.node.test.ts'],
    // Observed 2026-08-06, exit 1, `1 failed | 1 passed (2)`, `real 13.87 user 9.44 sys 1.76`
    // on a host at 1-minute load 8.58. Rendered: the assertion names the intruder and its peer
    // id — `+ [ "PLANT-open-seventh (12D3KooWSEAkQEaniQ4FpryKqiPRLi2wHxdQBuVGtGojnUm5MyeP)" ]`.
    // The same plant made **closed** (`--admit-issuer issuer`) reddens the counted budget
    // instead — `expected [ 'provider', 'relay', …(4) ] to have a length of 5 but got 6` — so
    // both directions are covered and neither is the other's restatement.
    signature: 'a relay-capable peer is standing in this fabric with an OPEN posture and is not the control',
    signatureSource: 'test-title',
    project: 'agents',
  },
  {
    id: 'G2',
    why:
      '**An instrument that reddens without saying which of two unrelated defects it found, ' +
      'priced at 111 executions.** Arm 3 of the live admission reading asserted the reservation ' +
      'store *before* the decision record, so its only failure text was *"a peer that should be ' +
      'out is in"* — which cannot distinguish **(a) the gate ANSWERED ADMIT**, a defect in ' +
      'admission and the event criterion 8 says cannot happen, from **(b) an entry appeared ' +
      'WITHOUT a grant**, a defect in `@libp2p/circuit-relay-v2` or in the fixture and no ' +
      'statement about the gate at all. On 2026-08-06 that ambiguity turned a concurrent ' +
      'agent’s live plant into a reported security defect escalated to the owner; refuting it ' +
      'cost 111 executions across loads 5.45–37.76, a patch to `node_modules` to read the ' +
      'gater’s return value directly, and a reading of the library’s call ordering to establish ' +
      'that branch (b) is unreachable by construction — the gater is awaited strictly before ' +
      '`reservationStore.reserve(…)`, and `reserve()` has one caller. The gate had carried the ' +
      'evidence the whole time: `decide(…)` produces `{admitted, reason}` through an ' +
      '`onDecision` callback the file already used. Reading the verdict first costs nothing and ' +
      'answers on the first red. **This plant is the proof that it does.** It admits `theirs` ' +
      'honestly — by pinning provider B’s issuer alongside provider A’s — so the relay really ' +
      'does grant a reservation to a peer the arm expects refused, which is byte-for-byte the ' +
      'state a fail-open gate would produce at the assertion site.',
    file: 'packages/node/src/relay-admission.node.test.ts',
    find: '        relayAdmission: new Set([pinned as string]),',
    replace: '        relayAdmission: new Set([pinned as string, providerB.issuerKey as string]),',
    caughtBy: ['packages/node/src/relay-admission.node.test.ts'],
    // Observed 2026-08-06, exit 1, `1 failed | 37 passed (38)` — the census rows are untouched,
    // because this file excludes itself from its own counting. The rendered message names the
    // branch and quotes the gate's own words back: `(a) THE GATE ANSWERED ADMIT for theirs —
    // relayAdmissionGate returned "allow" for a peer this relay pins against. … Reason the gate
    // gave: "12D3KooW… holds a certificate from a pinned issuer"`.
    // **The comparative half, same plant, same host, same session:** with the old store-first
    // order restored the identical run rendered `AssertionError: expected [ …(2) ] to not
    // include '12D3KooWKQKmVeG78VhHz5P9tJPTronZ1YwdM…'` — both arrays elided, the peer id
    // truncated, and no statement about the gate. That is the difference this entry protects.
    signature: '(a) THE GATE ANSWERED ADMIT for',
    signatureSource: 'test-title',
    project: 'agents',
  },
  {
    id: 'M72',
    why:
      'AUTH-01/04 — **the audit finding G1: a stated deployment requirement with no mechanism.** ' +
      "`SeedServerOptions.relayAdmission` obliges a closed seed to *\"serve enrolment itself, or " +
      'name a provider a joining peer can reach without a reservation"*, and no field, flag or ' +
      '`BootstrapInfo` member existed with which to name one — a requirement that reads as ' +
      'though a mechanism exists is worse than an absent one. This plant stops the seed ' +
      'publishing the provider it was given. **It must redden the browser tier, not merely the ' +
      'unit**: the claim is that a *tab* learns the address from its own origin, and before ' +
      '2026-08-08 `gated-seed.e2e.test.ts` supplied that value from Node through `page.evaluate`, ' +
      'so the whole path was green with nothing publishing anything.',
    file: 'packages/node/src/seed-server.ts',
    find: '      : { enrollmentProvider: input.enrollmentProvider }),',
    replace: '      : {}),',
    caughtBy: [
      'packages/node/src/seed-enrollment-provider.node.test.ts',
      'packages/node/src/gated-seed.e2e.test.ts',
    ],
    // Observed 2026-08-08. Unit: exit 1, `2 failed | 2 passed (4)`. E2E: exit 1, **all three
    // engines**, `page.evaluate: Error: the origin published no enrollmentProvider, so this tab
    // cannot enrol` — chromium, firefox and webkit each. Restored by the surgical inverse and
    // `cmp` against the pre-plant snapshot returned 0, sha256 back to 2826344a.
    signature: 'the origin published no enrollmentProvider',
    signatureSource: 'test-title',
    project: ['node', 'e2e'],
  },
  {
    id: 'M73',
    why:
      'AUTH-01/04 — **the operator half of the same finding, which no test reached.** The seed ' +
      'banner is the only surface telling an operator which of the two states their closed seed ' +
      'is in: a named provider, or the case `relayAdmission`’s docblock calls **operator ' +
      'error**. A line nothing reads is a line that rots, and this repository has shipped ' +
      'exactly that before. Disabling the branch must redden both banner cases while leaving ' +
      "the file's other 27 untouched — a plant that reddens everything proves only that the " +
      'file runs.',
    file: 'packages/node/src/bin/seed.ts',
    find: 'if (admitIssuers.length > 0 || enrollmentProvider !== undefined) {',
    replace: 'if (false && (admitIssuers.length > 0 || enrollmentProvider !== undefined)) {',
    caughtBy: ['packages/node/src/trust-anchors.node.test.ts'],
    // Observed 2026-08-08: exit 1, `2 failed | 27 passed (29)`, both failures reading
    // `expected '<no enrol line>' to contain 'NOBODY'` and `… to contain '/ip4/127.0.0.1/…'`.
    // The 27 that stayed green are the point: the plant hit its own two cases and nothing else.
    // Restored by the surgical inverse; `cmp` returned 0, sha256 back to 6b5e4619.
    signature: 'a closed seed naming no provider says so in the banner',
    signatureSource: 'test-title',
  },
  {
    id: 'M74',
    why:
      'DATA-05/DATA-06 — **the sovereignty claim\'s only operator-facing surface.** Every run of ' +
      'the demo produced an egress manifest and the page displayed none of it: `index.html` held ' +
      'zero occurrences of `egress`, `withheld` or `sovereign`, so the property this project ' +
      'puts first was the one thing a visitor could not see. Audit finding G13. The plant feeds ' +
      'the renderer `undefined` instead of the run\'s own manifest — the failure mode that ' +
      'matters, because a panel wired to nothing looks identical to a panel wired correctly on a ' +
      'run that happened to send no frames.',
    // **Moved by Plan 27-04, not weakened.** The line was `lines.push(...egressLines(best.egress))`
    // in `index.html`'s `#run` handler until the colouring surface got a formatter of its own;
    // the call it plants is the same call, one file over, and it still feeds the renderer
    // `undefined` instead of the run's own manifest. The one thing the move changes is reach:
    // the binding now feeds BOTH the text view and the C17 region, so the plant takes out the
    // rendered card as well as the block `attestation-ui.e2e.test.ts` reads.
    file: 'packages/browser/demo/surfaces/colouring.ts',
    find: '  const egress = egressLines(best.egress)',
    replace: '  const egress = egressLines(undefined)',
    caughtBy: ['packages/node/src/attestation-ui.e2e.test.ts'],
    // Observed 2026-08-08 at the old site: exit 1, `1 failed | 3 passed (4)`, reading `expected
    // '0 peer(s) · 8 cubes per rung\n\nn =  …' to contain 'What left this device:'`. The 3 that
    // stayed green were the point — the plant hit the egress panel and left every attestation
    // reading alone. Restored by surgical inverse; cmp exit 0, sha256 back to 8d369d3e.
    //
    // Re-observed 2026-08-10 at the NEW site, because an observation about a different file is
    // not an observation about this one: exit 1, `Tests 1 failed | 3 passed (4)`, reading
    // `AssertionError: expected '0 peer(s) · 8 cubes per rung\n\nn =  …' to contain 'What left
    // this device:'`. Identical to the 2026-08-08 reading in every respect including the split
    // — the plant still hits the egress panel alone. Restored by the surgical inverse of that
    // one line and verified with `cmp` against a snapshot taken immediately before planting;
    // `cmp` exit 0.
    signature: 'What left this device:',
    signatureSource: 'test-title',
    project: 'e2e',
  },
  {
    id: 'M75',
    why:
      'VER-02, and the exact defect that got the previous ceremony deleted. `855cdf5` removed a ' +
      'commit-reveal whose check compared a value with itself — the requestor minted the nonce, ' +
      'computed the digest, recomputed it from the same two values and compared — so both ' +
      'failure branches were unreachable, measured over 1171 tests with no reach. This line is ' +
      'the correction: the requestor hashes the **revealed output it was handed** and compares ' +
      'that against the digest the node published in round 1, which is a comparison it did not ' +
      'author either side of. Replacing it with the stored digest restores the tautology exactly, ' +
      'and the plant is therefore a direct re-run of the question that phase answered.',
    file: 'packages/core/src/job/commit-reveal.ts',
    find: '    const expected = await commitmentDigest(outcome.nonce, task, hashed.cid)',
    replace: '    const expected = entry.digest',
    caughtBy: ['packages/core/src/job/commit-reveal.test.ts'],
    // Observed 2026-08-11: exit 1, `Tests 3 failed | 17 passed (20)`, the three being the
    // plagiarist (`expected 2 to be 1`), the cross-shard replay (`expected 'disagreed' to be
    // 'agreed'`) and the all-plagiarist case (`expected 'agreed' to be 'insufficient'`). The
    // 17 that stayed green are the point: the plant hit the refusal and nothing else.
    // Restored by the surgical inverse and `cmp`'d byte-identical against a snapshot taken
    // immediately before planting; `cmp` exit 0.
    signature: 'refuses a replica that reveals a peer answer it did not commit to',
    signatureSource: 'test-title',
  },
  {
    id: 'M76',
    why:
      'VER-02\u2019s **hiding** half, which is the half the deleted ceremony failed silently. Its ' +
      'nonce was `nodeId:moduleCid:partitionIndex` \u2014 three public values \u2014 so anybody ' +
      'holding a commitment could recompute the digest for a guessed answer and check it, and ' +
      'a shard\u2019s output space is often a boolean or a small sum. Draw the nonce from anything ' +
      'predictable and the commitment binds without hiding, which looks identical in every ' +
      'happy-path assertion.',
    file: 'packages/core/src/job/commit-reveal.ts',
    find: '  nonce.set(randomBytes(CEREMONY_NONCE_BYTES))',
    replace: '',
    caughtBy: ['packages/core/src/job/commit-reveal.test.ts'],
    // Observed 2026-08-11: exit 1, `Tests 2 failed | 18 passed (20)`, on the two hiding cases
    // and on nothing else \u2014 every refusal case stayed green, which is exactly the point:
    // a commitment that binds but does not hide passes every test about binding. Restored by
    // the surgical inverse; `cmp` exit 0.
    signature: 'gives two different digests for one answer, because the nonce is secret and fresh',
    signatureSource: 'test-title',
  },
  {
    id: 'M77',
    why:
      'VER-02\u2019s barrier, and the one property in that module with no branch to plant \u2014 ' +
      'which is precisely why it needs an entry here. Round 2 begins only after every round-1 ' +
      'answer has settled; a single `await executor.reveal(\u2026)` inside round 1 is the ' +
      'interleaving somebody writes who does not know why the two passes are separate, and it ' +
      'discloses one node\u2019s answer while another\u2019s is still unfixed. Nothing about the ' +
      'happy path changes, and every digest still checks out.',
    file: 'packages/core/src/job/commit-reveal.ts',
    find: '      if (!outcome.ok) return { failed: outcome.reason }',
    replace:
      '      if (!outcome.ok) return { failed: outcome.reason }\n' +
      '      await executor.reveal(outcome.handle)',
    caughtBy: ['packages/core/src/job/commit-reveal.test.ts'],
    // Observed 2026-08-11: exit 1, `Tests 2 failed | 18 passed (20)`, the barrier case reading
    // `AssertionError: expected 3 to be greater than 4` \u2014 the first reveal entering the log
    // at index 3 while the last commit did not leave until index 4. Restored by deleting the one
    // inserted line; `cmp` exit 0.
    signature: 'enters no reveal until every commit has returned',
    signatureSource: 'test-title',
  },
  {
    id: 'M78',
    why:
      'VER-02\u2019s serving half. A commitment only means something if the node holding the ' +
      'unrevealed answer will not hand it to anybody else \u2014 a co-replica that could ask for a ' +
      'peer\u2019s pending result would have the answer **before** revealing its own, which is the ' +
      'plagiarism the ceremony exists to make detectable, arriving by a different door. This is ' +
      'the only line that says no, and without it every requestor-side assertion still passes.',
    file: 'packages/net/src/commit-store.ts',
    find: '    if (pending.committedBy !== by) {',
    replace: '    if (pending.committedBy !== by && false) {',
    caughtBy: ['packages/net/src/commit-reveal-wire.test.ts'],
    // Observed 2026-08-11: exit 1, `Tests 1 failed | 19 passed (20)`, reading `AssertionError:
    // expected true to be false` \u2014 the second peer\u2019s reveal succeeding. The 19 that stayed
    // green are the point: nothing else in the ceremony notices. Restored by the surgical
    // inverse; `cmp` exit 0.
    signature: 'commits to a real answer and reveals it only to the peer that asked',
    signatureSource: 'test-title',
  },
  {
    id: 'M79',
    why:
      'VER-02\u2019s **wiring**, which is the difference between a mechanism and a requirement. ' +
      '`submitJob` picks the ceremony for a public shard at two or more replicas whose executors ' +
      'speak both rounds, and falls through to the post-hoc comparison otherwise. Force the ' +
      'selection false and every unit test of the ceremony still passes while no job ever runs ' +
      'one \u2014 the *"built, not wired"* state this milestone exists to empty, reproduced in ' +
      'the act of closing it.',
    file: 'packages/core/src/job/submit.ts',
    find: '          chosen.every((e) => isCommitting(e))\n        ) {',
    replace: '          chosen.every((e) => isCommitting(e)) &&\n          false\n        ) {',
    caughtBy: ['packages/net/src/commit-reveal-wire.test.ts'],
    // Observed 2026-08-11: exit 1, `Tests 2 failed | 18 passed (20)`. The first reads `expected
    // [ 'execute' ] to deeply equal [ 'commit', 'reveal' ]`; the second is the one worth
    // recording \u2014 `expected 2 to be 1`, i.e. the same fixture reporting a forged answer as
    // verified agreement between two independent replicas, silently. Restored by the surgical
    // inverse; `cmp` exit 0.
    signature: 'asks a public redundancy-2 shard for two rounds and never for a one-call execute',
    signatureSource: 'test-title',
  },
  {
    id: 'M80',
    why:
      'VER-02 across shards. The commitment preimage carries the shard\u2019s own identity, so one ' +
      'digest cannot stand in for another shard of the same job. Without it a lazy executor ' +
      'commits once, hands the same digest back for every remaining shard, reveals the same ' +
      'nonce and output each time, and **every check passes** \u2014 a ceremony that is running ' +
      'and establishing nothing, which is the failure mode this whole requirement was reopened ' +
      'for.',
    file: 'packages/core/src/job/commit-reveal.ts',
    find: '  for (const part of [nonce, module, input, index, result]) {',
    replace: '  for (const part of [nonce, module, input, result]) {',
    caughtBy: ['packages/core/src/job/commit-reveal.test.ts'],
    // Observed 2026-08-11: exit 1, `Tests 2 failed | 18 passed (20)` \u2014 the shard-binding
    // case and the cross-shard replay, and nothing else. Restored by the surgical inverse;
    // `cmp` exit 0.
    signature: 'refuses a replica replaying one commitment across two shards',
    signatureSource: 'test-title',
  },
  // ── MR-02, the sovereign arm of the aggregation ─────────────────────────────────
  //
  // Fifteen entries for one function, which is the point rather than the cost. The
  // predecessor this arm is modelled against — `VER-02`'s first commit-reveal — was
  // DELETED rather than relabelled, because its check was unconditionally true and both
  // of its failure branches were unreachable. An admission gate is exactly that shape of
  // thing, so every refusal it can make is planted here and each one was watched red
  // against the case that names it.
  {
    id: 'SA1',
    why:
      "MR-02. The floor is what makes the word *verified* true of the aggregation rather than a preference: one executor performing a merge and signing it produces a statement that a merge happened and no comparison at all, so `executeReduce` has nothing to disagree about. Lowering the bound leaves the option readable and inert, and a caller asking for redundancy 1 gets a sovereign aggregate whose only verified half is not verified.",
    file: 'packages/net/src/reduce-sovereign.ts',
    find: "  if (wanted < MIN_SOVEREIGN_COMBINE_REPLICAS) {",
    replace: "  if (wanted < -1) {",
    caughtBy: ['packages/net/src/reduce-sovereign.test.ts'],
    // Observed 2026-08-11 in the plant sweep that added this file: exit 1, with the named
    // case red and the unvaried control still green. Restored by the surgical inverse;
    // `cmp` exit 0.
    signature: "redundancy below the minimum \u2014 the caller asked for an unverified aggregation",
    signatureSource: 'test-title',
  },
  {
    id: 'SA2',
    why:
      "MR-02. This is the exact reading the v1.1 audit says Phase 16 took: the aggregation run over public shards and reported as though it carried a sovereignty claim. With the guard inert the arm accepts an all-public job, derives a coverage report over zero owners and attaches an egress reading to a run that pinned nothing \u2014 a sovereignty sentence about a job that made none.",
    file: 'packages/net/src/reduce-sovereign.ts',
    find: "  if (pinned.size === 0) {",
    replace: "  if (pinned.size === -1) {",
    caughtBy: ['packages/net/src/reduce-sovereign.test.ts'],
    // Observed 2026-08-11 in the plant sweep that added this file: exit 1, with the named
    // case red and the unvaried control still green. Restored by the surgical inverse;
    // `cmp` exit 0.
    signature: "a job that pins no shard to an owner \u2014 Phase 16\u2019s reading, refused by name",
    signatureSource: 'test-title',
  },
  {
    id: 'SA3',
    why:
      "MR-02. `PROJECT.md` says the sovereignty claim is carried by the egress manifest and the coverage report rather than by a quorum. A sentinel that no longer matches lets a caller reach a sovereign aggregate having stated that nothing watched the owner-pinned rows, which is the claim made with its own evidence declared absent.",
    file: 'packages/net/src/reduce-sovereign.ts',
    find: "  if (options.egress === 'holds-no-egress-manifest') {",
    replace: "  if (options.egress === 'holds-no-egress-manifest-XX') {",
    caughtBy: ['packages/net/src/reduce-sovereign.test.ts'],
    // Observed 2026-08-11 in the plant sweep that added this file: exit 1, with the named
    // case red and the unvaried control still green. Restored by the surgical inverse;
    // `cmp` exit 0.
    signature: "the named absence of an egress manifest",
    signatureSource: 'test-title',
  },
  {
    id: 'SA4',
    why:
      "MR-02. An empty list satisfies the type and watches nothing, so it is the cheapest way to spell the sentinel without writing it. Inert, the arm reduces `registeredSovereign` over no manifests to POSITIVE_INFINITY and every shortfall check below passes vacuously.",
    file: 'packages/net/src/reduce-sovereign.ts',
    find: "  if (manifests.length === 0) {",
    replace: "  if (manifests.length === -1) {",
    caughtBy: ['packages/net/src/reduce-sovereign.test.ts'],
    // Observed 2026-08-11 in the plant sweep that added this file: exit 1, with the named
    // case red and the unvaried control still green. Restored by the surgical inverse;
    // `cmp` exit 0.
    signature: "an empty manifest list, which is not a manifest",
    signatureSource: 'test-title',
  },
  {
    id: 'SA5',
    why:
      "MR-02, DATA-05. A violation means a frame carrying a registered sovereign payload was offered to the exit and refused. The bytes stayed home, but a map that tried to move data is not a map this arm may aggregate over and then describe as sovereign. Inert, the aggregate is computed and the attempted leak is nowhere in what it reports.",
    file: 'packages/net/src/reduce-sovereign.ts',
    find: "    if (manifest.violations.length > 0) {",
    replace: "    if (manifest.violations.length > 99) {",
    caughtBy: ['packages/net/src/reduce-sovereign.test.ts'],
    // Observed 2026-08-11 in the plant sweep that added this file: exit 1, with the named
    // case red and the unvaried control still green. Restored by the surgical inverse;
    // `cmp` exit 0.
    signature: "a manifest that recorded a refused frame carrying a registered row",
    signatureSource: 'test-title',
  },
  {
    id: 'SA6',
    why:
      "EGR-01's whole subject, one requirement over. `violations: []` answers two different questions with one sentence \u2014 *this run registered no sovereign data* and *this run registered sovereign data and none of it left* \u2014 and only the second is a statement about sovereignty. Inert, a guard that was handed nothing reports a clean manifest and the arm reads it as evidence.",
    file: 'packages/net/src/reduce-sovereign.ts',
    find: "  if (registeredSovereign < pinned.size) {",
    replace: "  if (registeredSovereign < -1) {",
    caughtBy: ['packages/net/src/reduce-sovereign.test.ts'],
    // Observed 2026-08-11 in the plant sweep that added this file: exit 1, with the named
    // case red and the unvaried control still green. Restored by the surgical inverse;
    // `cmp` exit 0.
    signature: "a guard that watched fewer rows than the job pinned",
    signatureSource: 'test-title',
  },
  {
    id: 'SA7',
    why:
      "MR-02. A public shard inside a job this arm aggregates would contribute a partial to the number while contributing nothing to the coverage report, so the aggregate and its denominator would describe different sets \u2014 the exact failure `coverage.ts` exists to prevent, arriving through the composition. Inert, the shard is skipped silently and the number is quietly over a different population than the one printed beside it.",
    file: 'packages/net/src/reduce-sovereign.ts',
    find: "    if (owner === undefined) {",
    replace: "    if (owner === undefined && false) {",
    caughtBy: ['packages/net/src/reduce-sovereign.test.ts'],
    // Observed 2026-08-11 in the plant sweep that added this file: exit 1, with the named
    // case red and the unvaried control still green. Restored by the surgical inverse;
    // `cmp` exit 0.
    signature: "a public shard smuggled into a job this arm was asked to aggregate",
    signatureSource: 'test-title',
  },
  {
    id: 'SA8',
    why:
      "MR-02. *Map is owner-attested* is one of the two halves of `PROJECT.md`'s split, and the named absence is `submitJob`'s way of saying this requestor cannot say who ran the shard. Inert, the arm reads `userKeys` off the absence \u2014 `undefined` \u2014 and admits a partial nobody attested as though the owner had produced it.",
    file: 'packages/net/src/reduce-sovereign.ts',
    find: "  if ('kind' in receipt) {",
    replace: "  if ('kind' in receipt && false) {",
    caughtBy: ['packages/net/src/reduce-sovereign.test.ts'],
    // Observed 2026-08-11 in the plant sweep that added this file: exit 1, with the named
    // case red and the unvaried control still green. Restored by the surgical inverse;
    // `cmp` exit 0.
    signature: "an agreed sovereign shard whose map nobody attested",
    signatureSource: 'test-title',
  },
  {
    id: 'SA9',
    why:
      "MR-02. This is the comparison between two independently derived facts \u2014 the owner the requestor pinned the shard to, and the certified user key of the node that actually ran it. It is the one check a requestor cannot satisfy by writing its own descriptors, because it cannot forge a certificate. Inert, a partial produced under a stranger's key is aggregated as the owner's own.",
    file: 'packages/net/src/reduce-sovereign.ts',
    find: "  if (!keys.includes(pinnedTo)) {",
    replace: "  if (!keys.includes(pinnedTo) && false) {",
    caughtBy: ['packages/net/src/reduce-sovereign.test.ts'],
    // Observed 2026-08-11 in the plant sweep that added this file: exit 1, with the named
    // case red and the unvaried control still green. Restored by the surgical inverse;
    // `cmp` exit 0.
    signature: "a partial attested under a user key that is not the owner it was pinned to",
    signatureSource: 'test-title',
  },
  {
    id: 'SA10',
    why:
      "MR-02. The owner-attested half means the owner produced the partial, not that the owner was among those who did. A receipt naming the owner *and* a second user key describes a shard that ran outside the owner's trust domain, which is the placement leak `sovereignty.ts` is structurally built to prevent, arriving after the fact. Inert, such a shard is admitted.",
    file: 'packages/net/src/reduce-sovereign.ts',
    find: "  if (keys.length > 1) {",
    replace: "  if (keys.length > 99) {",
    caughtBy: ['packages/net/src/reduce-sovereign.test.ts'],
    // Observed 2026-08-11 in the plant sweep that added this file: exit 1, with the named
    // case red and the unvaried control still green. Restored by the surgical inverse;
    // `cmp` exit 0.
    signature: "a partial attested by the owner AND by somebody else",
    signatureSource: 'test-title',
  },
  {
    id: 'SA11',
    why:
      "MR-02. A job whose every owner failed has no contribution to aggregate, and `deriveReduceTree` throws a `RangeError` on an empty set \u2014 this module reports failures as values, so an escaping exception is a different contract. Inert, the arm reaches `reduceJob` with nothing and the caller gets whichever refusal falls out rather than the one that names the cause.",
    file: 'packages/net/src/reduce-sovereign.ts',
    find: "  if (contributions.length === 0) {",
    replace: "  if (contributions.length === -1) {",
    caughtBy: ['packages/net/src/reduce-sovereign.test.ts'],
    // Observed 2026-08-11 in the plant sweep that added this file: exit 1, with the named
    // case red and the unvaried control still green. Restored by the surgical inverse;
    // `cmp` exit 0.
    signature: "no owner-pinned shard agreed",
    signatureSource: 'test-title',
  },
  {
    id: 'SA12',
    why:
      "MR-02. `deriveReduceTree` keys a leaf on `(contributor, cid)`, so one owner contributing two identical partials collapses to a single leaf and the aggregate counts that owner's data once instead of twice. That is a silent undercount \u2014 the number is well-formed and simply wrong \u2014 and it is the mirror of the defect `ReduceContribution` was introduced to close.",
    file: 'packages/net/src/reduce-sovereign.ts',
    find: "    if (seen.has(key)) {",
    replace: "    if (seen.has(key) && false) {",
    caughtBy: ['packages/net/src/reduce-sovereign.test.ts'],
    // Observed 2026-08-11 in the plant sweep that added this file: exit 1, with the named
    // case red and the unvaried control still green. Restored by the surgical inverse;
    // `cmp` exit 0.
    signature: "one owner\u2019s two partials that address alike, which would merge into one leaf",
    signatureSource: 'test-title',
  },
  {
    id: 'SA13',
    why:
      "MR-02. A lone contribution is *promoted* rather than combined, so no node performed an aggregation at all. Inert, the arm returns an aggregate whose verification claim is about a step that never ran \u2014 the conflation the aggregate receipt's own named absence exists to prevent one layer up.",
    file: 'packages/net/src/reduce-sovereign.ts',
    find: "  if (reduced.tree.nodes.length === 0) {",
    replace: "  if (reduced.tree.nodes.length === -1) {",
    caughtBy: ['packages/net/src/reduce-sovereign.test.ts'],
    // Observed 2026-08-11 in the plant sweep that added this file: exit 1, with the named
    // case red and the unvaried control still green. Restored by the surgical inverse;
    // `cmp` exit 0.
    signature: "a single contribution, which is promoted rather than combined",
    signatureSource: 'test-title',
  },
  {
    id: 'SA14',
    why:
      "MR-02. The floor above is what the caller ASKED for; this is what the fabric ACHIEVED, and the two differ whenever the executor set is too small to satisfy the request. A tree is no better verified than its weakest step, so a run whose weakest combine found one executor is an unverified aggregation reported at the redundancy that was requested.",
    file: 'packages/net/src/reduce-sovereign.ts',
    find: "  if (reduced.outcome.minReplicas < MIN_SOVEREIGN_COMBINE_REPLICAS) {",
    replace: "  if (reduced.outcome.minReplicas < -1) {",
    caughtBy: ['packages/net/src/reduce-sovereign.test.ts'],
    // Observed 2026-08-11 in the plant sweep that added this file: exit 1, with the named
    // case red and the unvaried control still green. Restored by the surgical inverse;
    // `cmp` exit 0.
    signature: "a tree whose weakest combine found only one executor",
    signatureSource: 'test-title',
  },
  {
    id: 'SA15',
    why:
      "MR-02. `reduceJob`'s own named refusals \u2014 no executor, a projection that threw, a partial over the size budget \u2014 reach the caller through this line. Replacing the carried reason with a constant keeps every refusal a refusal and deletes the diagnosis, which is the shape this repository names *silent filtering*: a requestor left unable to tell a dead network from a broken projection.",
    file: 'packages/net/src/reduce-sovereign.ts',
    find: "  if (!reduced.ok) return refuse(reduced.reason)",
    replace: "  if (!reduced.ok) return refuse('a reduce could not be attempted')",
    caughtBy: ['packages/net/src/reduce-sovereign.test.ts'],
    // Observed 2026-08-11 in the plant sweep that added this file: exit 1, with the named
    // case red and the unvaried control still green. Restored by the surgical inverse;
    // `cmp` exit 0.
    signature: "no executor at all \u2014 reduceJob\u2019s own refusal, carried through rather than reworded",
    signatureSource: 'test-title',
  },
  // ── MR-02 across real processes ─────────────────────────────────────────────────
  //
  // Four production lines, planted against the two-owner process fixture rather than
  // against a literal. SB2 is the one worth reading before the others: it is the entry
  // that records a plant whose OUTCOME-shaped readings stayed green, and what had to be
  // asserted instead.
  {
    id: 'SB1',
    why:
      "MR-02, DATA-10, EGR-01. This loop is the only expression in the system that knows a job's sovereign shard set, and it does two things at once: it registers each owner-pinned row on every supplied guard for the job's duration, and it counts what it registered. Inert, the submitter holds both owners' rows unguarded and every manifest reports zero \u2014 and the sovereign aggregation refuses, naming the shortfall, because a guard that was never given the rows cannot report that none of them left.",
    file: 'packages/net/src/submit-with-egress.ts',
    find: "    if (shard.label !== 'sovereign') continue",
    replace: "    if (shard.label !== 'sovereign' || true) continue",
    caughtBy: ['packages/node/src/sovereign-aggregation.node.test.ts'],
    // Observed 2026-08-11 across three spawned `bin/agent.ts` processes: exit 1, one case
    // red. Restored by the surgical inverse; `cmp` exit 0.
    signature: "aggregates two owners\u2019 locally-computed partials into the sum of their row sizes",
    signatureSource: 'test-title',
    project: 'agents',
  },
  {
    id: 'SB2',
    why:
      "SCHED-05, DATA-03. The sovereign narrowing, made inert. **What this entry costs to state honestly is the reason it is here**: the outcome-shaped readings in the catching file \u2014 the set that ANSWERED, and `job.complete` \u2014 both stay GREEN under this plant, because the foreign node refuses a task it should never have been offered and the generation loop re-dispatches onto the owner's own node. Defence in depth, and a repair that hides the defect from any assertion about outcomes. What sees it is `ShardResult.attempted` and `generations`: the set ASKED names the foreign process whatever the outcome was repaired to.",
    file: 'packages/core/src/sovereignty.ts',
    find: "  if (request.label === 'public') return nodes",
    replace: "  if (request.label === 'public' || true) return nodes",
    caughtBy: ['packages/node/src/sovereign-aggregation.node.test.ts'],
    // Observed 2026-08-11 across three spawned `bin/agent.ts` processes: exit 1, one case
    // red. Restored by the surgical inverse; `cmp` exit 0.
    signature: "aggregates two owners\u2019 locally-computed partials into the sum of their row sizes",
    signatureSource: 'test-title',
    project: 'agents',
  },
  {
    id: 'SB3',
    why:
      "MR-02's attribution half. The arm would go on reporting owners in its own return value while keying every leaf on the partition index, so the aggregation itself would carry no owner at all \u2014 an aggregate whose coverage report describes owners and whose tree describes shards. Caught by reading the leaf ids off the DERIVED TREE rather than off the contribution list, which is the only place the attribution reaches the reduce.",
    file: 'packages/net/src/reduce-sovereign.ts',
    find: "    contributors: attribution,",
    replace: "    contributors: 'attributes-each-shard-to-its-own-partition-index',",
    caughtBy: ['packages/node/src/sovereign-aggregation.node.test.ts'],
    // Observed 2026-08-11 across three spawned `bin/agent.ts` processes: exit 1, one case
    // red. Restored by the surgical inverse; `cmp` exit 0.
    signature: "aggregates two owners\u2019 locally-computed partials into the sum of their row sizes",
    signatureSource: 'test-title',
    project: 'agents',
  },
  {
    id: 'SB4',
    why:
      "MR-02's map-side half, as arithmetic. `MODULE_COUNTS_INPUT_BYTES` reverted to emitting the PARTITION INDEX \u2014 the number every other fixture emits, and the number the host supplied. The job still completes, still places on the owners' own nodes and still aggregates; the aggregate simply stops depending on anyone's data. That is the defect this fixture exists to make impossible, and it is invisible to every assertion about placement or coverage.",
    file: 'packages/core/src/executor/fixtures.ts',
    find: "  ...i32(4),\n  0x10, 0x00,\n  0x36, 0x00, 0x00, // i32.store align=0 offset=0\n  ...WRITE(0, 8),",
    replace: "  ...i32(4),\n  0x10, 0x03,\n  ...i32(16), SHR_U,\n  0x36, 0x00, 0x00, // i32.store align=0 offset=0\n  ...WRITE(0, 8),",
    caughtBy: ['packages/node/src/sovereign-aggregation.node.test.ts'],
    // Observed 2026-08-11 across three spawned `bin/agent.ts` processes: exit 1, one case
    // red. Restored by the surgical inverse; `cmp` exit 0.
    signature: "aggregates two owners\u2019 locally-computed partials into the sum of their row sizes",
    signatureSource: 'test-title',
    project: 'agents',
  },
  {
    id: 'XW1',
    why:
      "X509-01\u202607's wiring, and the only entry here that reverts a whole family from delivered to " +
      'decorative in one line. With this branch inert, `verifyCertificate` still calls the profile and ' +
      'still gets its refusal \u2014 and then returns `ok: true` anyway. That is the fail-open the owner ' +
      'ruling of 2026-08-11 refused by name: a malformed certificate treated more leniently than an ' +
      'absent one. Nothing else in the function notices, because every fixture that reaches it was ' +
      'signed by a pinned provider, so the envelope signature below verifies perfectly.',
    file: 'packages/core/src/enrollment.ts',
    find: '  if (x509Failure) {',
    replace: '  if (false && x509Failure) {',
    caughtBy: [
      'packages/core/src/x509.test.ts',
      'packages/core/src/enrollment.test.ts',
      'packages/net/src/enrol-protocol.test.ts',
    ],
    // Observed 2026-08-11: EXIT=1, `Tests  17 failed | 101 passed (118)` \u2014 every one of the
    // seven obligations' trust-path cases, plus the graft and the wire case. Restored by the
    // surgical inverse; `cmp` exit 0.
    signature: 'refuses a second userKey extension rather than letting the last one win',
    signatureSource: 'test-title',
  },
  {
    id: 'XW2',
    why:
      'The whole-`TBSCertificate` comparison, which is what covers every field the gate does not name ' +
      'one by one \u2014 `version` and `serialNumber` above all. Without it a certificate whose X.509 form ' +
      'carries a serial the envelope would never have produced passes every named check, and the ' +
      'binding between the two envelopes is only as wide as the list somebody remembered to write.',
    file: 'packages/core/src/enrollment.ts',
    find: '  if (toHex(expected) !== toHex(decoded.tbsBytes)) {',
    replace: '  if (false && toHex(expected) !== toHex(decoded.tbsBytes)) {',
    caughtBy: ['packages/core/src/x509.test.ts'],
    // Observed 2026-08-11: EXIT=1, one case red, `expected 'x509-bad-signature' to be
    // 'x509-mismatch'`. Restored by the surgical inverse; `cmp` exit 0.
    signature: "expected 'x509-bad-signature' to be 'x509-mismatch'",
    signatureSource: 'rendered-at-runtime',
  },
  {
    id: 'XW3',
    why:
      "The X.509 form's own signature. With it inert the form becomes an unsigned assertion stapled to " +
      'a signed one \u2014 which reads as harmless only while the envelope is present, and is exactly ' +
      'wrong for the relying party X.509 was adopted for: a third party handed the DER alone has ' +
      'nothing but this signature and this profile.',
    file: 'packages/core/src/enrollment.ts',
    find: "  if (!valid) return { kind: 'x509-bad-signature', nodeKey: certificate.nodeKey }",
    replace: "  if (false && !valid) return { kind: 'x509-bad-signature', nodeKey: certificate.nodeKey }",
    caughtBy: ['packages/core/src/x509.test.ts'],
    // Observed 2026-08-11: EXIT=1, one case red. Restored by the surgical inverse; `cmp` exit 0.
    signature: 'refuses an X.509 form the issuer did not sign, even when every field agrees',
    signatureSource: 'test-title',
  },
  {
    id: 'XW4',
    why:
      'The wire carry. Dropping the field looks like losing an optional extra and is worse than that: ' +
      'the issuer signed a payload containing it, so a certificate this encoder strips no longer ' +
      'verifies at all, and the reader is told `bad-signature` about a frame the parser damaged rather ' +
      'than about anything the peer did.',
    file: 'packages/net/src/protocol.ts',
    find: '    ...(certificate.x509 === undefined ? {} : { x509: certificate.x509 }),',
    replace: '    ...(certificate.x509 === undefined || true ? {} : { x509: certificate.x509 }),',
    caughtBy: ['packages/net/src/enrol-protocol.test.ts'],
    // Observed 2026-08-11: EXIT=1, `Tests  2 failed | 23 passed (25)`. Restored by the
    // surgical inverse; `cmp` exit 0.
    signature: 'carries the form across the wire intact, so the certificate still verifies',
    signatureSource: 'test-title',
  },
  {
    id: 'NR1',
    why:
      'Dropping `wantsNetworkReach` from the wire is not a lost optional extra: a publisher’s ' +
      'declaration that a module wants network reach silently arrives as declares-nothing, which is ' +
      'the one field this whole phase exists to make load-bearing. `guardNetworkReach` reads exactly ' +
      'this field off the parsed record, so a frame this encoder strips passes a sovereign task ' +
      'straight through with no refusal at all — not a weaker check, no check.',
    file: 'packages/net/src/protocol.ts',
    find:
      '    ...(record.wantsNetworkReach === undefined\n' +
      '      ? {}\n' +
      '      : { wantsNetworkReach: record.wantsNetworkReach }),',
    replace:
      '    ...(record.wantsNetworkReach === undefined || true\n' +
      '      ? {}\n' +
      '      : { wantsNetworkReach: record.wantsNetworkReach }),',
    caughtBy: ['packages/net/src/protocol.test.ts'],
    // Observed 2026-09-23: EXIT=1, `Tests  1 failed | 23 passed (24)`. The failing case is
    // DET-03's NETWORK-REACH round trip; restored by the surgical inverse, `cmp` exit 0.
    signature: 'carries a NETWORK-REACH declaration across the wire so it still verifies',
    signatureSource: 'test-title',
  },
  {
    id: 'NR2',
    why:
      'CAP-01’s central claim. Removing the sovereign check does not merely weaken it — ' +
      'it turns `guardNetworkReach` into an always-pass-through adapter that refuses nothing, and it ' +
      'is the one line the roadmap’s criterion 2 depends on entirely: every other case in this ' +
      'guard’s own test file is a control proving the guard stays out of the way, and none of ' +
      'them would notice if the refusal branch were dead.',
    file: 'packages/core/src/executor/network-reach-guard.ts',
    find: "      if (task.label === 'sovereign' && task.moduleRecord?.wantsNetworkReach === true) {",
    replace:
      "      if (false && task.label === 'sovereign' && task.moduleRecord?.wantsNetworkReach === true) {",
    caughtBy: ['packages/core/src/executor/network-reach-guard.test.ts'],
    // Observed 2026-09-23: EXIT=1, `Tests  1 failed | 5 passed (6)`. Only the refusal case
    // (Case A) reddened; the positive control and the two declares-nothing controls (Cases
    // B-E) stayed green, as expected — the plant only removes a refusal, it never adds
    // one. Restored by the surgical inverse; `cmp` exit 0.
    signature: 'refuses a sovereign task whose module declares network reach, before inner.execute runs',
    signatureSource: 'test-title',
  },
  // NR3-NR9 (47-20): the CAP-03 and CAP-02 guards. Before adding them, the ledger was searched
  // for each site's text (`wantedHosts`, `delegation.hosts`, `intersectHostPatterns`,
  // `label !== 'public'`, `refuseDeclaredReach`): no earlier entry planted any of these lines.
  {
    id: 'NR3',
    why:
      'CAP-03 (47-02). The wire codec must carry `wantedHosts`. A frame that drops it arrives as a ' +
      'record that declares no host, so every request a granted module makes is refused as ' +
      'undeclared; and a later, more relaxed parser would read the record as unscoped.',
    file: 'packages/net/src/protocol.ts',
    find: '    ...(record.wantedHosts === undefined ? {} : { wantedHosts: [...record.wantedHosts] }),',
    replace: '    ...(record.wantedHosts === undefined || true ? {} : { wantedHosts: [...record.wantedHosts] }),',
    caughtBy: ['packages/net/src/protocol.test.ts'],
    // Observed 2026-11-22: EXIT=1, `Tests  2 failed | 39 passed (41)`. This case read
    // `expected undefined to deeply equal [ 'api.example.com' ]`, and the malformed-list case
    // (`refuses the WHOLE frame for a malformed host list ...`) read the same shape. Restored by
    // the surgical inverse; `cmp` exit 0; re-run 41 passed.
    signature: 'carries a DECLARED HOST LIST across the wire so it still verifies, and a swapped host is a forgery',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'NR4',
    why:
      'CAP-03 (47-02). The JSON line `encodeNameRecord` writes must carry `wantedHosts`. A file ' +
      'that drops it decodes to a record whose payload no longer matches its signature, or, read ' +
      'by a lenient reader, to a module that declares no host.',
    file: 'packages/core/src/naming.ts',
    find: '      ...(record.wantedHosts === undefined ? {} : { wantedHosts: [...record.wantedHosts] }),',
    replace: '      ...(record.wantedHosts === undefined || true ? {} : { wantedHosts: [...record.wantedHosts] }),',
    caughtBy: ['packages/core/src/naming.test.ts'],
    // Observed 2026-11-22: EXIT=1, `Tests  1 failed | 47 passed (48)`,
    // `expected undefined to deeply equal [ '*.cdn.example.com', …(1) ]`. Restored by the
    // surgical inverse; `cmp` exit 0; re-run 48 passed.
    signature: 'round-trips the list through the JSON line so it still verifies, and refuses every non-canonical rewrite whole',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'NR5',
    why:
      'CAP-03 (47-02). The declared hosts must be inside the signed payload. Leaving them out ' +
      'means anyone holding a signed record can add, alter or strip a host and the record still ' +
      'verifies, so the host list stops being the publisher\'s statement.',
    file: 'packages/core/src/naming.ts',
    find: '    ...(record.wantedHosts === undefined ? {} : { wantedHosts: [...new Set(record.wantedHosts)].sort() }),',
    replace:
      '    ...(record.wantedHosts === undefined || true ? {} : { wantedHosts: [...new Set(record.wantedHosts)].sort() }),',
    caughtBy: ['packages/core/src/naming.test.ts'],
    // Observed 2026-11-22: EXIT=1, `Tests  2 failed | 46 passed (48)`. This case read
    // `expected true to be false`; `[47-GAPS A3] refuses, by name and without throwing, ...`
    // read `expected 'bad-signature' to be 'ok'`. Restored by the surgical inverse; `cmp`
    // exit 0; re-run 48 passed.
    signature:
      'refuses the signed set reordered as not canonical, and a host altered, added or stripped after signing as bad-signature',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'NR6',
    why:
      'CAP-02 (47-07). A reach link\'s `hosts` must be inside the signed payload. Leaving them out ' +
      'lets any holder of a link widen the hosts it grants without breaking the signature, which ' +
      'is the grant itself rewritten by its recipient.',
    file: 'packages/core/src/capability.ts',
    find: '    ...(delegation.hosts === undefined ? {} : { hosts: [...new Set(delegation.hosts)].sort() }),',
    replace: '    ...(delegation.hosts === undefined || true ? {} : { hosts: [...new Set(delegation.hosts)].sort() }),',
    caughtBy: ['packages/core/src/capability.test.ts'],
    // Observed 2026-11-22: EXIT=1, `Tests  2 failed | 36 passed (38)`. This case read
    // `expected 'host altered: ok' to be 'host altered: bad-signature'`; `[47-GAPS A9] refuses
    // a malformed hosts, ...` read `expected 'bad-signature' to be 'ok'`. Restored by the
    // surgical inverse; `cmp` exit 0; re-run 38 passed.
    signature: 'refuses a link whose hosts or subject were altered, added or stripped after signing, as bad-signature',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'NR7',
    why:
      'CAP-02 (47-13), Pitfall 2. The granted set is the intersection of every link\'s hosts. ' +
      'Taking the last link\'s hosts alone lets an onward link widen what the operator granted: ' +
      'a fleet given `a` grants its node `a` and `b`.',
    file: 'packages/core/src/executor/reach-grant.ts',
    find: '    granted = granted === null ? link.hosts : intersectHostPatterns(granted, link.hosts)',
    replace: '    granted = link.hosts',
    caughtBy: ['packages/core/src/capability.test.ts'],
    // Observed 2026-11-22: EXIT=1, `Tests  1 failed | 53 passed (54)` over capability.test.ts and
    // network-reach-guard.test.ts; only capability.test.ts went red,
    // `expected [ 'a.example.com', 'b.example.com' ] to deeply equal [ 'a.example.com' ]`.
    // Restored by the surgical inverse; `cmp` exit 0; re-run 54 passed. The plan's first form
    // (keep link 0's hosts, ignore onward links) SURVIVED both files, 54 passed: no case has an
    // onward link narrow the hosts. Not entered; 47-GAPS row B17. (2026-11-22, 47-21: B17 closed;
    // the narrowing case is in capability.test.ts and the link-0 plant is NR10.)
    signature: 'an onward link cannot widen: operator -> fleet grants a, fleet -> node lists a and b, and only a is granted',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'NR8',
    why:
      'CAP-02 (47-13), Pitfall 5. A grant applies only to a task labelled public. Testing for ' +
      'not-sovereign instead grants reach to a task with no label at all, and an absent label is ' +
      'never public.',
    file: 'packages/core/src/executor/reach-grant.ts',
    find: "      if (task.label !== 'public') {",
    replace: "      if (task.label === 'sovereign') {",
    caughtBy: ['packages/core/src/executor/network-reach-guard.test.ts'],
    // Observed 2026-11-22: EXIT=1, `Tests  1 failed | 15 passed (16)`. Only the unlabelled row
    // of the not-public table went red, `expected 1 to be +0` (inner ran once); the sovereign
    // row stayed green, as expected. The title is a template, so the signature is its rendered
    // text. Restored by the surgical inverse; `cmp` exit 0; re-run 16 passed.
    signature: 'refuses a declaring task labelled nothing as not-public, and inner never runs',
    signatureSource: 'rendered-at-runtime',
    project: 'node',
  },
  {
    id: 'NR9',
    why:
      'CAP-02 (47-16). A node that runs unsigned artifacts has no verified record to decide a ' +
      'grant from, so it refuses every declaring task by name. Passing `inner` straight through ' +
      'on that branch leaves the guest to fail at instantiation with no reason the requestor or ' +
      'the reach log can read.',
    file: 'packages/node/src/fabric-node.ts',
    find: 'refuseDeclaredReach(inner, {',
    replace: '((i: Executor, _o: unknown): Executor => i)(inner, {',
    caughtBy: ['packages/node/src/reach-fetch.node.test.ts'],
    // Observed 2026-11-22: EXIT=1, `Tests  1 failed | 62 passed (63)`, real 27.08 s,
    // `expected 'instantiation failed: WebAssembly.ins…' to be 'network reach refused on
    // 12D3KooWNMUu…'`. The title is built from a row table, so the signature is its rendered
    // text. Restored by the surgical inverse; `cmp` exit 0; re-run 63 passed.
    signature: 'refuses a node that runs unsigned artifacts as reach-not-offered (unsigned-artifacts), by name',
    signatureSource: 'rendered-at-runtime',
    project: 'node',
  },
  {
    id: 'NR10',
    why:
      'CAP-02 (47-13), 47-GAPS B17. The other direction of NR7. Keeping link 0\'s hosts and ' +
      'ignoring every onward link lets a node reach a host its fleet chose not to pass on: the ' +
      'operator grants the fleet `a` and `b`, the fleet grants the node `a`, and the node gets `b` too.',
    file: 'packages/core/src/executor/reach-grant.ts',
    // Same `find` as NR7, a different defect (M43/M44 precedent for two entries on one line).
    find: '    granted = granted === null ? link.hosts : intersectHostPatterns(granted, link.hosts)',
    replace: '    granted = granted === null ? link.hosts : granted',
    caughtBy: ['packages/core/src/capability.test.ts'],
    // Observed 2026-11-22 (47-21): EXIT=1, `Tests  1 failed | 54 passed (55)` over
    // capability.test.ts and network-reach-guard.test.ts; only the B17 case went red,
    // `expected [ 'a.example.com', 'b.example.com' ] to deeply equal [ 'a.example.com' ]`.
    // Restored by the surgical inverse; `cmp` exit 0; re-run 55 passed. Before the B17 case
    // existed this plant survived both files, 54 passed (47-20).
    signature: 'an onward link narrows: operator -> fleet grants a and b, fleet -> node lists a, and b is refused',
    signatureSource: 'test-title',
    project: 'node',
  },
  // RF1, RF4, RF5 and NA1 (47-21): the CAP-04 and CAP-05 guards. The plan named them NF1-NF5
  // and NA1, but `NF1`-`NF19` already name Phase 47.1's framing entries, so the fetch entries
  // are `RF<n>` with the plan's number kept. The plan's NF2 (the `isGranted` refusal) is FS2
  // and its NF3 (the `admitOutbound` call) is FS3: same lines, already planted, no duplicate.
  {
    id: 'RF1',
    why:
      'CAP-04 (47-12). The fetch service fetches over HTTPS only. Without the scheme check a ' +
      'plain-HTTP request leaves the node in the clear, and a granted host can be reached over a ' +
      'downgraded scheme that anyone on the path can read and rewrite.',
    file: 'packages/net/src/fetch-service.ts',
    find: "    if (url.protocol !== 'https:') return",
    replace: "    if (false as boolean && url.protocol !== 'https:') return",
    caughtBy: ['packages/net/src/fetch-service.test.ts'],
    // Observed 2026-11-22: EXIT=1, `Tests  2 failed | 30 passed (32)`. The http and the ftp
    // rows of the refusal-arm table went red, `Error: expected a refusal, got
    // {"kind":"response","response":{"status":200,...}}` (the recording port answered; it is
    // a stub, nothing left the host). The title is a template, so the signature is the http
    // row's rendered text. Restored by the surgical inverse; `cmp` exit 0; re-run 32 passed.
    signature: 'refuses an http URL: the port is never called and the manifest gains nothing',
    signatureSource: 'rendered-at-runtime',
    project: 'node',
  },
  {
    id: 'RF4',
    why:
      'CAP-04 (47-09), Pitfall 6a. Whether a run is complete is decided from the host\'s fetch ' +
      'state, never from whether the sentinel escaped. A guest that catches the sentinel returns ' +
      'normally with a fetch still pending, and deciding from how it ended reports its catch value ' +
      'as the answer.',
    file: 'packages/core/src/executor/wasm.ts',
    find: '    if (fetching !== undefined) {',
    replace: '    if (fetching !== undefined && failed !== null) {',
    caughtBy: ['packages/core/src/executor/wasm.test.ts'],
    // Observed 2026-11-22: EXIT=1, `Tests  2 failed | 62 passed (64)`. This case read
    // `expected 7 not to be 7`; `ends the task on a session refusal with its reason, and never
    // runs the guest again` read `expected true to be false`. Restored by the surgical inverse;
    // `cmp` exit 0; re-run 64 passed.
    signature: 'returns the logged response to a guest that swallows the sentinel, never its catch value',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'RF5',
    why:
      'CAP-04 (47-10), Pitfall 7. The deadline is armed once per task. Re-arming it on every ' +
      'replay post lets a guest that fetches again and again outlive its bound, one fetch that ' +
      'fits at a time. (M12, on the `setTimeout` in `execute`, makes the deadline inert; ' +
      'this one adds a second arming in `#fetchFor`.)',
    file: 'packages/core/src/executor/worker-executor.ts',
    find: '        thread.post({ ...replaying.request, moduleBytes: NO_MODULE_BYTES, reuseModule: true, fetchLog: [...replaying.log] })',
    replace:
      '        clearTimeout(waiting.timer), ((waiting as { timer: unknown }).timer = setTimeout(() => this.#expire(id), this.#deadlineMs)), ' +
      'thread.post({ ...replaying.request, moduleBytes: NO_MODULE_BYTES, reuseModule: true, fetchLog: [...replaying.log] })',
    caughtBy: ['packages/core/src/executor/worker-executor.test.ts'],
    // Observed 2026-11-22: EXIT=1, `Tests  1 failed | 23 passed (24)`, `expected { ok: true,
    // output: { …(3) }, …(5) } to strictly equal { ok: false, …(1) }`. The plan named the
    // slow-session case (`bounds the whole task by one deadline, armed once, ...`); it stayed
    // green, because the re-arm happens after the one slow await. Restored by the surgical
    // inverse; `cmp` exit 0; re-run 24 passed.
    signature: 'keeps the one deadline across re-posts, so two fetches that each fit cannot outlive it together',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'NA1',
    why:
      'CAP-05 (47-04). A network-attested answer ends its shard. Falling through to the agreed ' +
      'check re-places the shard, so a module that reaches the network runs again on another ' +
      'executor: a second fetch, and an answer that can never agree because it is never compared.',
    file: 'packages/core/src/job/submit.ts',
    find: "          if (verification.status === 'network-attested') {",
    replace: "          if (false as boolean && verification.status === 'network-attested') {",
    caughtBy: ['packages/core/src/job/submit.test.ts'],
    // Observed 2026-11-22: EXIT=1, `Tests  6 failed | 118 passed (124)`, real 3.86 s. This
    // case read `expected 6 to be 2`; five more CAP-05 cases went red (re-placement,
    // late answer, speculation, commit-reveal, checkpoint). Restored by the surgical inverse;
    // `cmp` exit 0; re-run 124 passed.
    signature:
      'runs a declaring module on one executor per shard and returns network-attested, complete, beside a control that agrees at 3',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'KDF1',
    why:
      'The whole point of raising the default KDF cost above the cheap test parameters is that ' +
      'it actually costs more. If a future edit quietly lands the two params objects on the same ' +
      'work — the exact regression this fix exists to catch on CI, restated as a source mutation ' +
      "rather than a config drift — sealing a real secret under `DEFAULT_KDF_PARAMS` buys none of " +
      'the slowdown an offline guesser is supposed to pay for, and nothing before this entry would ' +
      'have noticed short of a full planted run.',
    file: 'packages/core/src/sealed-secret.ts',
    find: 'export const DEFAULT_KDF_PARAMS: SealKdfParams = { t: 2, m: 19_456, p: 1, dkLen: 32 }',
    replace: 'export const DEFAULT_KDF_PARAMS: SealKdfParams = { t: 1, m: 8192, p: 1, dkLen: 32 }',
    caughtBy: ['packages/core/src/sealed-secret.test.ts'],
    // Observed 2026-09-23: EXIT=1, `Tests  2 failed | 16 passed (18)`. Two cases reddened, not
    // one — `criterion 5`'s literal-pinned `expect(DEFAULT_KDF_PARAMS.m).toBe(19456)` failed
    // first (`expected 8192 to be 19456`), and the median case failed on
    // `expected 0.9807864850687442 to be greater than 2` (median of five reps read 0.97-0.98,
    // both params objects now doing identical work). The median's ratio is a fresh sample
    // every run and cannot be a signature; its compound title, which vitest renders verbatim
    // on the FAIL line, is used instead. Restored by the surgical inverse; `cmp` exit 0.
    signature:
      'cost is read comparatively, never against a millisecond bound > costs more at the ' +
      'defaults than at the cheap parameters, by a MEDIAN ratio taken inside one run',
    signatureSource: 'test-title',
  },
  // ── CAP-04, plan 47-12, and 47-GAPS A15 (o2 #63) ──────────────────────────────────────
  //
  // Every entry below was planted on 2026-11-22 against the committed tree, alone, with the
  // listed file run under `--project node`, and restored by the surgical inverse of the plant;
  // `cmp` against a snapshot taken immediately before planting exited 0 each time.
  {
    id: 'RA1',
    why:
      'A15, the name-only check. With the public-only rule gone, a granted name whose DNS answer is ' +
      '127.0.0.1, 10/8, 169.254/16, ::1 or fc00::/7 is connected to: the operator’s own loopback ' +
      'and LAN services become reachable by whoever controls the name or the local resolver, ' +
      'which is the defect o2 #63 names. Rules on names cannot close it; this line does.',
    file: 'packages/node/src/reach-address.ts',
    find: '      if (rule !== null) return { ok: false, address: answer.address, rule: `not publicly routable: ${rule}` }',
    replace:
      '      if (rule !== null && false) return { ok: false, address: answer.address, rule: `not publicly routable: ${rule}` }',
    caughtBy: ['packages/node/src/reach-fetch.node.test.ts'],
    // Observed: EXIT=1, `Tests  7 failed | 21 passed (28)` - the six per-address refusals and
    // the refusal-recorded case, whose line read `fetch answered host=reach.o2.test ...`.
    signature:
      'records the refusal before egress: one operator line with the host, the address and the rule, and no manifest entry',
    signatureSource: 'test-title',
  },
  {
    id: 'RA2',
    why:
      'A15, the operator listing. A listed host may resolve only to what is listed. Without this ' +
      'check a name that answers one listed address and one private address is allowed, so a listing ' +
      'meant to open one intranet address opens every address the name can be made to resolve to.',
    file: 'packages/node/src/reach-address.ts',
    find: '        if (!allowed.some((list) => list.check(answer.address, family))) {',
    replace: '        if (false as boolean && !allowed.some((list) => list.check(answer.address, family))) {',
    caughtBy: ['packages/node/src/reach-fetch.node.test.ts'],
    // Observed: EXIT=1, `Tests  1 failed | 27 passed (28)`.
    signature: 'refuses when any one resolved address is outside the listing, even if another is inside it',
    signatureSource: 'test-title',
  },
  {
    id: 'RA3',
    why:
      'A15, rebinding. The check is worth nothing if the connect uses a second answer: a resolver that ' +
      'answers a listed address first and a private one second walks straight past it. The pinner ' +
      'returns the address it checked, from the one question it asked.',
    file: 'packages/node/src/reach-address.ts',
    find: '    const target: PinnedAddress = { address: first.address, family: isIP(first.address) === 6 ? 6 : 4 }',
    replace:
      '    const again = (await resolve(bare))[0] ?? first\n' +
      '    const target: PinnedAddress = { address: again.address, family: isIP(again.address) === 6 ? 6 : 4 }',
    caughtBy: ['packages/node/src/reach-fetch.node.test.ts'],
    // Observed: EXIT=1, `Tests  1 failed | 27 passed (28)`. The harness port refuses any target
    // but 127.0.0.1, so the second answer (127.0.0.2) got no socket while the case went red.
    signature:
      'a rebinding resolver cannot slip its second answer through: one question, and the socket goes to the first, checked answer',
    signatureSource: 'test-title',
  },
  {
    id: 'RA4',
    why:
      'A15, connect to what was checked. A port that connects by name hands the name back to the ' +
      'system resolver at connect time, which is the check-then-resolve-again window rebinding needs. ' +
      'The checked address is the socket host; the name is only the TLS server name.',
    file: 'packages/node/src/reach-address.ts',
    find: '          host: target.address,',
    replace: '          host: url.hostname,',
    caughtBy: ['packages/node/src/reach-fetch.node.test.ts'],
    // Observed: EXIT=1, `Tests  6 failed | 22 passed (28)`, with `getaddrinfo ENOTFOUND
    // reach.o2.test` on the production-port case: under the plant the system resolver was asked.
    signature:
      'the production port resolves nothing: it reaches a name no resolver knows, through the address it is given, and refuses a null target',
    signatureSource: 'test-title',
  },
  {
    id: 'FS1',
    why:
      'A15 at the service. Skipping the pinner passes a null target and no address check at all on ' +
      'the Node tier, so the service would be back to checking names only, and an address refusal ' +
      'could never reach the operator log with its audience split.',
    file: 'packages/net/src/fetch-service.ts',
    find: "    if (this.#pin !== 'browser-resolves-names') {",
    replace: "    if (false as boolean && this.#pin !== 'browser-resolves-names') {",
    caughtBy: ['packages/net/src/fetch-service.test.ts'],
    // Observed: EXIT=1, `Tests  3 failed | 28 passed (31)`.
    signature:
      'asks the pinner once per request and hands the port the address it checked, so a second answer is never asked for',
    signatureSource: 'test-title',
  },
  {
    id: 'FS2',
    why:
      'CAP-04, the operator’s grant. Without the granted check a host the module declares is ' +
      'fetched whether or not the operator granted it, so a module publisher alone decides what a ' +
      'node reaches - the decision this phase gives to the operator.',
    file: 'packages/net/src/fetch-service.ts',
    find: "    if (!scope.isGranted(host)) return this.#refuse({ ...base, kind: 'host-not-granted' })",
    replace: "    if (false) return this.#refuse({ ...base, kind: 'host-not-granted' })",
    caughtBy: ['packages/net/src/fetch-service.test.ts'],
    // Observed: EXIT=1, `Tests  2 failed | 29 passed (31)`.
    signature: 'refuses a host the module declares and the operator did not grant, before the port and the manifest',
    signatureSource: 'test-title',
  },
  {
    id: 'FS3',
    why:
      'CAP-04, the one audit trail. A request that leaves without `admitOutbound` is neither scanned ' +
      'for sovereign payloads nor in the manifest, which is the "complete by construction" claim ' +
      'egress.ts makes about every exit.',
    file: 'packages/net/src/fetch-service.ts',
    find: '    const violation = this.#egress.admitOutbound(`https://${host}`, bytes)',
    replace: '    const violation = null as string | null',
    caughtBy: ['packages/node/src/reach-fetch.node.test.ts'],
    // Observed: EXIT=1, `Tests  1 failed | 7 passed (8)` (planted at the Task 1 tree):
    // `expected [] to deeply equal [ { …(2) } ]`.
    signature: 'sends a granted request through the service over a real TLS socket, and the manifest records it',
    signatureSource: 'test-title',
  },
  {
    id: 'FR1',
    why:
      'CAP-04, who may offer reach. A node with no certificate cannot sign what it fetched, so a ' +
      'network-attested result from it would name nobody. Dropping the certificate condition builds ' +
      'the fetch service on an unenrolled node and lets it offer reach it cannot attest.',
    file: 'packages/node/src/fabric-node.ts',
    // `find` re-cut 2026-11-23 (47-REVIEW WR-01): a fourth condition now follows the certificate
    // line. Re-observed on the new cut: EXIT=1, `Tests  2 failed | 62 passed (64)`, this title
    // with `expected true to be false`, plus the unenrolled not-offered row. Restored; `cmp` 0.
    find: '      certificate !== null &&\n      sovereignCids',
    replace: '      true &&\n      sovereignCids',
    caughtBy: ['packages/node/src/reach-fetch.node.test.ts'],
    // Observed: EXIT=1, `Tests  1 failed | 27 passed (28)`, `expected true to be false`. First
    // planted as the whole condition line; re-cut onto the certificate line alone because the
    // opt-out literal may not appear in this file (`trust-anchors.node.test.ts`), and re-run.
    signature: 'does not offer it on a node that holds no certificate',
    signatureSource: 'test-title',
  },
  {
    id: 'RA5',
    why:
      'A15, the production port honours its signal. Without the abort listener a silent server holds ' +
      'the socket open after the task gave up on it, and the service learns of the timeout only from ' +
      'its own race; the port is the Node default, so this is every Node-tier fetch.',
    file: 'packages/node/src/reach-address.ts',
    find: "      signal?.addEventListener('abort', onAbort, { once: true })",
    replace: '      void onAbort',
    caughtBy: ['packages/node/src/reach-fetch.node.test.ts'],
    // Observed: EXIT=1, `Tests  1 failed | 32 passed (33)`, `the port did not settle within one
    // event-loop turn of the abort: expected false to be true`.
    signature: 'the production port settles within one event-loop turn of an abort',
    signatureSource: 'test-title',
  },
  {
    id: 'FR2',
    why:
      'A15, the factory wiring. RA1-RA4 plant the module; this plants the node. A factory that drops ' +
      'the operator listing leaves every listed intranet host refused as non-public and every ' +
      'malformed listing unreported, and nothing in the module itself can see it.',
    file: 'packages/node/src/fabric-node.ts',
    find: '              ...(reach.addresses === undefined ? {} : { addresses: reach.addresses }),',
    replace: '              ...({} as { addresses?: Record<string, readonly string[]> }),',
    caughtBy: ['packages/node/src/reach-fetch.node.test.ts'],
    // Observed: EXIT=1, `Tests  1 failed | 32 passed (33)`: the start resolved instead of
    // rejecting (printed as `PrettyFormatPluginError: $$typeof not set` over the node object).
    signature: 'refuses to start with a malformed address listing, by name',
    signatureSource: 'test-title',
  },
  {
    id: 'FS4',
    why:
      'CAP-04, the timeout bounds the task whatever the port does. Without the race a port that ' +
      'ignores `init.signal` holds a guest`s task until its deadline, and the timeout the service ' +
      'promises is only as good as each tier`s port.',
    file: 'packages/net/src/fetch-service.ts',
    find: '      response = await untilAborted(this.#port(url.href, init, target), signal)',
    replace: '      response = await this.#port(url.href, init, target)',
    caughtBy: ['packages/net/src/fetch-service.test.ts'],
    // Observed: EXIT=1, `Tests  1 failed | 31 passed (32)`, `Error: Test timed out in 5000ms.`
    signature: 'a port that ignores the signal still cannot hold the task past its timeout',
    signatureSource: 'test-title',
  },
  // ── AR1-AR3, 47-GAPS B10 (2026-11-22): an app endpoint is released, after its replies ──
  //
  // Each was planted and watched red at real nodes, restored by the surgical inverse and
  // checked with `cmp`. The same plants on `browser-node.ts` and on `host-runtime.ts` were
  // read in the browser lane too: AR1 9 of 21 red, AR2 3 of 21, AR3 3 of 21, AR4 3 of 21, AR5
  // not run there, each count summed over chromium, firefox and webkit. That lane was not a
  // `MutationLane` then, so those readings are recorded in 47-GAPS.md, row B10. AR4 and AR5 split
  // AR1's two lines, because `Libp2pTransport.stop()` also unhandles the id.
  //
  // 2026-11-22 (47-24, 47-GAPS B11(f)): the browser lane is a `MutationLane` now, and AR1b,
  // AR3b, AR4b and AR5b below plant the same lines on `browser-node.ts` through the script. AR5b
  // is the browser reading B10 never took.
  {
    id: 'AR1',
    why:
      'B10, the id goes back to libp2p. A release that drains and closes but never deregisters ' +
      'the protocol leaves the id handled by a stopped transport: a peer still negotiates it and ' +
      'its message reaches nothing, and a reopen on the same id fails because libp2p already ' +
      'holds a handler for it, so a second host runtime on the node cannot open the id at all.',
    file: 'packages/node/src/fabric-node.ts',
    find:
      '        await this.libp2p.unhandle(protocol).catch(() => {})\n' +
      '        await draining\n' +
      '        rpc.close()\n' +
      '        await entry.transport?.stop().catch(() => {})\n',
    replace: '        await draining\n        rpc.close()\n',
    caughtBy: ['packages/node/src/app-endpoint.node.test.ts', 'packages/node/src/host-runtime.node.test.ts'],
    // Observed: EXIT=1, `Tests  4 failed | 14 passed (18)`, `AssertionError: expected [
    // '/ipfs/id/1.0.0', …(8) ] to not include '/spic/rpc/1.0.0'` and `Error: timed out waiting
    // for the id to be unhandled`; the second-host case read `expected { v: 1, id: 2, ok: false,
    // …(2) } to match object { ok: true }`.
    signature: 'after a release a peer dialing the id fails send-failed at once',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'AR2',
    why:
      'B10, a closed host gives its ids back. A close that refuses and settles everything but ' +
      'skips the release keeps every app id the port opened held until the node stops, which is ' +
      'the defect B10 reports: a second runtime on the node, or the same runtime reconnecting, ' +
      'is refused already-open.',
    file: 'packages/net/src/host-runtime.ts',
    find: 'opened.map((protocol) => this.#node.releaseAppEndpoint(protocol).catch(() => {})),',
    replace: 'opened.map(async () => {}),',
    caughtBy: ['packages/node/src/host-runtime.node.test.ts'],
    // Observed: EXIT=1, `Tests  2 failed | 5 passed (7)`, the close case `expected [
    // '/ipfs/id/1.0.0', …(7) ] to not include '/spic/rpc/1.0.0'`, the second-host case
    // `expected { v: 1, id: 2, ok: false, …(2) } to match object { ok: true }`.
    signature: 'a second host on the same node opens the same app id after the first closes',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'AR3',
    why:
      'B10, replies in flight go out before the endpoint closes. Closing before the drain ' +
      'resolves is the order 47-14 first wrote: the handler reply to a request taken before the ' +
      'release is dropped by the closed endpoint, and the refusal the bound would send is dropped ' +
      'too, so the remote peer learns nothing until its own 30 s timeout.',
    file: 'packages/node/src/fabric-node.ts',
    find: '        await draining\n        rpc.close()\n        await entry.transport',
    replace: '        rpc.close()\n        await draining\n        await entry.transport',
    caughtBy: ['packages/node/src/app-endpoint.node.test.ts'],
    // Observed: EXIT=1, `Tests  1 failed | 17 passed (18)`, the case failed at 30150 ms with
    // `RpcFailure: rpc to 12D3KooW... timed out after 30000ms`. The host-runtime close case
    // stayed green under this plant: its reply leaves before the unhandle resolves, so this
    // case alone carries the order.
    signature: 'a release sends the reply to a request in flight',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'AR4',
    why:
      'B10, the app transport leaves the shared limits. A release that unhandles and closes but ' +
      'never stops the transport looks complete, since the id is gone and a reopen works, yet ' +
      'every release leaves one more attachment on the limits the fabric shares, so the last ' +
      'transport to leave never clears the gates and the inbound backlog keyed on peer ids.',
    file: 'packages/node/src/fabric-node.ts',
    find: '        rpc.close()\n        await entry.transport?.stop().catch(() => {})\n',
    replace: '        rpc.close()\n',
    caughtBy: ['packages/node/src/app-endpoint.node.test.ts'],
    // Observed: EXIT=1, `Tests  1 failed | 17 passed (18)`, `AssertionError: expected 3 to be 2
    // // Object.is equality`. Green before the limits assertion was added (18 of 18).
    signature: 'after a release a peer dialing the id fails send-failed at once',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'AR5',
    why:
      'B10, the id stops being offered before the drain waits. Without the explicit unhandle the ' +
      'id is unhandled only when the transport stops, after the drain, so for the whole bound ' +
      'new peers still negotiate an id that is going away, and a reply that was about to be sent ' +
      'is answered with the refusal instead.',
    file: 'packages/node/src/fabric-node.ts',
    find: '        await this.libp2p.unhandle(protocol).catch(() => {})\n',
    replace: '',
    caughtBy: ['packages/node/src/app-endpoint.node.test.ts'],
    // Observed: EXIT=1, `Tests  1 failed | 17 passed (18)`, `AssertionError: expected { Object
    // (error) } to deeply equal { answered: 'slow' }`.
    signature: 'answers one past its bound and one that arrives meanwhile by name',
    signatureSource: 'test-title',
    project: 'node',
  },
  // ── SD1-SD3, 47-GAPS B11 (c) and (d) (2026-11-22, 47-24): `stop` drains app endpoints ──
  //
  // `stop` releases each app endpoint through `releaseAppEndpoint`, with a 1000 ms bound, and
  // joins a release already running. SD1 and SD2 are planted on both factories: the node lane
  // reads `fabric-node.ts`, the browser lane (`SD1b`, `SD2b`) reads `browser-node.ts`. Each was
  // planted by hand first, watched red, restored by the surgical inverse and checked with `cmp`.
  {
    id: 'SD1',
    why:
      'B11(c), a stop lets the replies in flight out. Closing each app endpoint at once, as stop ' +
      'did before, drops the reply to a request its handler is about to answer: the connection ' +
      'goes with the node, and the remote peer learns nothing until its own 30 s timeout.',
    file: 'packages/node/src/fabric-node.ts',
    find: '        await this.releaseAppEndpoint(protocol, { drainWithinMs: APP_STOP_DRAIN_WITHIN_MS }).catch(() => {})\n',
    replace: '        app.rpc.close()\n        await app.transport?.stop().catch(() => {})\n',
    caughtBy: ['packages/node/src/app-endpoint.node.test.ts'],
    // Observed: EXIT=1, `Tests  2 failed | 11 passed (13)`. The B11c case failed at 30162 ms:
    // `expected RpcFailure: rpc to 12D3KooW... timed out after 30000ms to be null`, the old
    // stop's cost measured. The B11d case read `expected [ 'stop', 'release' ] to deeply equal
    // [ 'release', 'stop' ]`.
    signature: 'stop sends the reply to an app request in flight',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'SD2',
    why:
      'B11(d), a stop joins a release already running. A stop that skips an endpoint whose release ' +
      'has begun stops the fabric transport and libp2p under a drain that is still waiting, and ' +
      'resolves before that release has: a caller that awaited stop still has a drain timer and a ' +
      'live handler on a stopped node.',
    file: 'packages/node/src/fabric-node.ts',
    find: '        if (app.rpc === null) return\n',
    replace: '        if (app.rpc === null || app.released !== null) return\n',
    caughtBy: ['packages/node/src/app-endpoint.node.test.ts'],
    // Observed: EXIT=1, `Tests  1 failed | 12 passed (13)`, `expected [ 'stop', 'release' ] to
    // deeply equal [ 'release', 'stop' ]`.
    signature: 'stop joins a release already running and resolves after it',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'SD3',
    why:
      'B11(d), an open that races stop. Without the check after the transport starts, an app ' +
      'endpoint whose open was in flight when stop began is handed out on a node that is stopping, ' +
      'with a transport nothing will stop.',
    file: 'packages/node/src/fabric-node.ts',
    find:
      '      // 47-GAPS B11: `stop` began while the transport started. The catch below stops it.\n' +
      '      if (this.#lifecycle.stopping) throw new Error(`the node is stopping, so no app endpoint opens on ${protocol}`)\n',
    replace: '      // 47-GAPS B11: `stop` began while the transport started. The catch below stops it.\n',
    caughtBy: ['packages/node/src/app-endpoint.node.test.ts'],
    // `find` re-cut 2026-11-23 (47-REVIEW WR-03): `#stopping` became the shared lifecycle cell.
    // Re-observed: EXIT=1, `Tests  1 failed | 15 passed (16)`, the B11d case. Restored; `cmp` 0.
    // Observed: EXIT=1, `Tests  1 failed | 12 passed (13)`, `expected null to be an instance of
    // Error`: the open resolved.
    signature: 'an open during stop is refused, and a release after stop is a no-op',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'SD1b',
    why: 'SD1 on the tab tier: `browser-node.ts` carries the same stop body.',
    file: 'packages/browser/src/browser-node.ts',
    find: '        await this.releaseAppEndpoint(protocol, { drainWithinMs: APP_STOP_DRAIN_WITHIN_MS }).catch(() => {})\n',
    replace: '        app.rpc.close()\n        await app.transport?.stop().catch(() => {})\n',
    caughtBy: ['packages/browser/src/app-endpoint.browser.test.ts'],
    // Observed by hand: EXIT=1, `Tests  6 failed | 21 passed (27)`, the B11c and B11d cases on
    // chromium, firefox and webkit; B11c at about 15 300 ms, the lane request's own timeout.
    signature: 'stop sends the reply to an app request in flight',
    signatureSource: 'test-title',
    project: 'browser',
  },
  {
    id: 'SD2b',
    why: 'SD2 on the tab tier: `browser-node.ts` carries the same stop body.',
    file: 'packages/browser/src/browser-node.ts',
    find: '        if (app.rpc === null) return\n',
    replace: '        if (app.rpc === null || app.released !== null) return\n',
    caughtBy: ['packages/browser/src/app-endpoint.browser.test.ts'],
    // Observed by hand: EXIT=1, `Tests  3 failed | 24 passed (27)`, the B11d case on each engine.
    signature: 'stop joins a release already running and resolves after it',
    signatureSource: 'test-title',
    project: 'browser',
  },
  {
    id: 'SD4',
    why:
      'B11(c), the fabric keeps answering while the app drain holds the stop. Closing the fabric ' +
      'endpoint first, as stop did before the drain existed, drops every fabric request that ' +
      'arrives during the drain, so a peer asking for records or an exec waits out its own 30 s ' +
      'timeout for a node that is still up.',
    file: 'packages/node/src/fabric-node.ts',
    find: '  async stop(): Promise<void> {\n    // APP-01:',
    replace: '  async stop(): Promise<void> {\n    this.rpc.close()\n    // APP-01:',
    caughtBy: ['packages/node/src/app-endpoint.node.test.ts'],
    // Observed (the tree before the fix was this plant): EXIT=1, `Tests  1 failed | 3 passed |
    // 11 skipped (15)`, `47-GAPS B11 fabric request during the app drain: RpcFailure: rpc to
    // 12D3KooW... timed out after 30000ms in 30001 ms`. After the fix: answered in 11 ms.
    signature: '[B11c] the fabric keeps answering while stop drains an app endpoint',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'AR1b',
    why: 'AR1 on the tab tier: `browser-node.ts` carries the same release body.',
    file: 'packages/browser/src/browser-node.ts',
    find:
      '        await this.libp2p.unhandle(protocol).catch(() => {})\n' +
      '        await draining\n' +
      '        rpc.close()\n' +
      '        await entry.transport?.stop().catch(() => {})\n',
    replace: '        await draining\n        rpc.close()\n',
    caughtBy: ['packages/browser/src/app-endpoint.browser.test.ts'],
    // B10 read 9 of 21 by hand; this entry is the script's reading.
    signature: '[B10] after a release a peer request fails send-failed, and the same id reopens and serves',
    signatureSource: 'test-title',
    project: 'browser',
  },
  {
    id: 'AR3b',
    why: 'AR3 on the tab tier: `browser-node.ts` carries the same release body.',
    file: 'packages/browser/src/browser-node.ts',
    find: '        await draining\n        rpc.close()\n        await entry.transport',
    replace: '        rpc.close()\n        await draining\n        await entry.transport',
    caughtBy: ['packages/browser/src/app-endpoint.browser.test.ts'],
    // B10 read 3 of 21 by hand, `kind: 'timeout'` at 15 s.
    signature: '[B10] a release sends the reply to a request in flight, and answers one past its bound by name',
    signatureSource: 'test-title',
    project: 'browser',
  },
  {
    id: 'AR4b',
    why: 'AR4 on the tab tier: `browser-node.ts` carries the same release body.',
    file: 'packages/browser/src/browser-node.ts',
    find: '        rpc.close()\n        await entry.transport?.stop().catch(() => {})\n',
    replace: '        rpc.close()\n',
    caughtBy: ['packages/browser/src/app-endpoint.browser.test.ts'],
    // B10 read 3 of 21 by hand, `expected 2 to be 1`.
    signature: '[B10] after a release a peer request fails send-failed, and the same id reopens and serves',
    signatureSource: 'test-title',
    project: 'browser',
  },
  {
    id: 'AR5b',
    why: 'AR5 on the tab tier, the reading B10 did not take: `browser-node.ts` carries the same release body.',
    file: 'packages/browser/src/browser-node.ts',
    find: '        await this.libp2p.unhandle(protocol).catch(() => {})\n',
    replace: '',
    caughtBy: ['packages/browser/src/app-endpoint.browser.test.ts'],
    // Observed by hand (47-24): EXIT=1, `Tests  6 failed | 21 passed (27)`, the B10 drain case
    // and the B11c stop case on chromium, firefox and webkit, `expected { answered: true, …(1) }
    // to deeply equal { answered: true, reply: { bytes: 1 } }`: the in-flight reply became the
    // refusal.
    signature: '[B10] a release sends the reply to a request in flight, and answers one past its bound by name',
    signatureSource: 'test-title',
    project: 'browser',
  },
  // ── HC1 and AD1b (2026-11-22, 47-24): read over real tabs, in the e2e lane ──
  {
    id: 'HC1',
    why:
      'B11(e), a host that closes answers the app requests its runtime still owes at once. ' +
      'Without that, the release drains them only at its bound: the remote peer reads the ' +
      'release refusal after 5 s instead of the host close at once, and a peer with a shorter ' +
      'timeout than the bound reads its own timeout.',
    file: 'packages/net/src/host-runtime.ts',
    find: "      waiting.reject(new Error('the host runtime closed'))\n",
    replace: '',
    caughtBy: ['packages/node/src/host-runtime.e2e.test.ts'],
    // Observed by hand: EXIT=1, `Tests  1 failed | 2 passed (3)`, `expected { Object (reply) }
    // to deeply equal { Object (reply) }`: tab B read `{ error: 'the app endpoint on
    // /spic/rpc/1.0.0 was released' }` 5014 ms after the close began, the release 5010 ms.
    signature: '[47-GAPS B11e] a host closed with requests in flight answers both by name in a real tab',
    signatureSource: 'test-title',
    project: 'e2e',
  },
  {
    id: 'AD1b',
    why:
      '47-GAPS B13, closed by 47-24: AD1 on the tab tier. The serving index must publish ' +
      '`network-reach` exactly when the tab built a fetch service; `false` there makes a tab that ' +
      'offers reach answer a peer\'s records request with no feature, while the copy its publisher ' +
      'put into the keyspace still carries it, so only a peer asking over RPC can see the defect.',
    file: 'packages/browser/src/browser-node.ts',
    find: '      withholdingFrom(egressDisposition),\n      fetchService !== null,',
    replace: '      withholdingFrom(egressDisposition),\n      false && fetchService !== null,',
    caughtBy: ['packages/node/src/host-runtime.e2e.test.ts'],
    // Observed by hand: EXIT=1, `Tests  1 failed | 2 passed (3)`, the B13 case `expected { …(2) }
    // to deeply equal { …(2) }`: the granting tab answered `features: []`.
    signature: '[47-GAPS B13] a tab that offers reach answers records with network-reach',
    signatureSource: 'test-title',
    project: 'e2e',
  },
  {
    id: 'NG1',
    why:
      '47-GAPS B12, closed by 47-17. The grant adapter\'s not-granted text must equal, byte for byte, ' +
      'the text a requestor reads when the fetch service refuses a host the grant does not cover. ' +
      'Building it bare again restores the old divergence: the kernel\'s `refused-by-node: ` prefix ' +
      'alone would tell a requestor whether a grant exists for the module, which is the operator\'s ' +
      'policy and belongs only in the reach log.',
    file: 'packages/core/src/executor/network-reach-guard.ts',
    find: '      return describeGuestFetchRefusal({',
    replace: '      return (({ reason }: { kind: string; reason: string }) => reason)({',
    caughtBy: ['packages/node/src/reach-fetch.node.test.ts'],
    // Observed 2026-11-22: EXIT=1, `Tests  4 failed | 48 passed (52)`. The B12 case went red on
    // `expect(decisionText).toBe(fetchText)`: `expected 'network reach not granted on 12D3KooW…'
    // to be 'refused-by-node: network reach not gr…'`; the three decision-level rows (no
    // delegation, expired, grants cover nothing) went red on their pins. Browser lane, by hand
    // (no browser `MutationLane`, 47-GAPS B11(f)): `Tests  12 failed | 48 passed (60)`, the B12
    // case and the same three rows on chromium, firefox and webkit. Restored by the surgical
    // inverse; `cmp` exit 0 after each. (2026-11-22, 47-24: a `browser` lane exists now; NG1's
    // browser reading above was taken before it and stays a hand reading.)
    signature:
      '[47-GAPS B12] gives the requestor one text for a decision-level and a fetch-level not-granted on the same node; the log tells them apart',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'AD1',
    why:
      'CAP-04 (47-17), what a peer reads over RPC. The serving index must publish `network-reach` ' +
      'exactly when the node built a fetch service. Passing `false` there makes a node that offers ' +
      'reach invisible to every requestor that asks for it, while its refusals say it offers it.',
    file: 'packages/node/src/fabric-node.ts',
    find: '      withholdingFrom(egressDisposition),\n      fetchService !== null,',
    replace: '      withholdingFrom(egressDisposition),\n      false && fetchService !== null,',
    caughtBy: ['packages/node/src/fabric-node.node.test.ts'],
    // Observed 2026-11-22: EXIT=1, `Tests  1 failed | 18 skipped (19)`,
    // `expected [] to strictly equal [ 'network-reach' ]` (the RPC reading). Restored by the
    // surgical inverse; `cmp` exit 0.
    signature: 'publishes network-reach only on the node with a fetch service, and discovery selects it by that feature',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'AD2',
    why:
      'CAP-04 (47-17), what the keyspace holds. The DHT publisher calls `recordsFrom` a second time, ' +
      'so the RPC reading alone cannot see it: passing `false` there publishes a record into the ' +
      'keyspace that disagrees with the one the node serves.',
    file: 'packages/node/src/fabric-node.ts',
    find: '              sovereignty.canExecuteSovereign,\n              fetchService !== null,',
    replace: '              sovereignty.canExecuteSovereign,\n              false && fetchService !== null,',
    caughtBy: ['packages/node/src/fabric-node.node.test.ts'],
    // Observed 2026-11-22: EXIT=1, `Tests  1 failed | 18 skipped (19)`,
    // `expected [ [], [], [] ] to strictly equal [ [ 'network-reach' ], [], [] ]` (the keyspace
    // reading). Restored by the surgical inverse; `cmp` exit 0.
    signature: 'publishes network-reach only on the node with a fetch service, and discovery selects it by that feature',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'RQ1',
    why:
      'CAP-04 (47-18). `requiredFeaturesFor` is what makes a declaring job ask for `network-reach`. ' +
      'Inverting its test asks for the feature on plain records and never on declaring ones, so a ' +
      'declaring module is offered to nodes that can only refuse it.',
    file: 'packages/net/src/discover-candidates.ts',
    find: '  return record?.wantsNetworkReach === true ? [NETWORK_REACH_FEATURE] : []',
    replace: '  return record?.wantsNetworkReach === false ? [NETWORK_REACH_FEATURE] : []',
    caughtBy: ['packages/net/src/discover-candidates.test.ts'],
    // Observed 2026-11-22: EXIT=1, `Tests  2 failed | 9 passed (11)`,
    // `expected [ 'peer-1', 'peer-0' ] to strictly equal [ 'peer-0' ]`. Restored by the
    // surgical inverse; `cmp` exit 0.
    signature: 'returns only the advertising node for a declaring record, and both for a plain one',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'RQ2',
    why:
      'CAP-04 (47-18). No shipped record declares reach, so dropping the argument at a caller is ' +
      'invisible to every behavioural test; the source census is what notices it, per call site.',
    file: 'packages/node/src/bin/agent.ts',
    find: '        requiredFeatures: requiredFeaturesFor(PRIMES_RECORD),',
    replace: '        requiredFeaturesX: requiredFeaturesFor(PRIMES_RECORD),',
    caughtBy: ['packages/node/src/reach-feature-callers.node.test.ts'],
    // Observed 2026-11-22: EXIT=1, `Tests  1 failed | 3 passed (4)`. Restored; `cmp` exit 0.
    // The title is a template over the file; its literal tail is the checkable half.
    signature: 'passes requiredFeatures: requiredFeaturesFor(...) in each query',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'RQ3',
    why: 'CAP-04 (47-18). As RQ2, at the benchmark driver\'s call.',
    file: 'packages/node/src/bin/bench.ts',
    find: '          requiredFeatures: requiredFeaturesFor(moduleRecord),',
    replace: '          requiredFeaturesX: requiredFeaturesFor(moduleRecord),',
    caughtBy: ['packages/node/src/reach-feature-callers.node.test.ts'],
    // Observed 2026-11-22: EXIT=1, `Tests  1 failed | 3 passed (4)`. Restored; `cmp` exit 0.
    // The title is a template over the file; its literal tail is the checkable half.
    signature: 'passes requiredFeatures: requiredFeaturesFor(...) in each query',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'RQ4',
    why: 'CAP-04 (47-18). As RQ2, at the demo page\'s call, which serves a visitor\'s own record.',
    file: 'packages/browser/demo/main.ts',
    find: '        requiredFeatures: requiredFeaturesFor(record),',
    replace: '        requiredFeaturesX: requiredFeaturesFor(record),',
    caughtBy: ['packages/node/src/reach-feature-callers.node.test.ts'],
    // Observed 2026-11-22: EXIT=1, `Tests  1 failed | 3 passed (4)`. Restored; `cmp` exit 0.
    // The title is a template over the file; its literal tail is the checkable half.
    signature: 'passes requiredFeatures: requiredFeaturesFor(...) in each query',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'RG1',
    why:
      'CAP-02/CAP-04 (47-18). The reach-grants file must parse each link with the wire\'s own ' +
      '`parseDelegation`, or the file and an exec frame disagree about what a reach link is: a ' +
      'link the wire refuses (an unsorted host list) would be admitted from the file.',
    file: 'packages/net/src/protocol.ts',
    find: '      const parsedLink = parseDelegation(value as CanonicalValue)',
    replace: '      const parsedLink = value as Delegation | null',
    caughtBy: ['packages/net/src/protocol.test.ts'],
    // Observed 2026-11-22: EXIT=1, `Tests  2 failed | 39 passed (41)`,
    // `expected 'hosts unsorted: file admitted' to be 'hosts unsorted: file refused'`.
    // Restored; `cmp` exit 0.
    signature: 'agrees with the wire about every link edit: refused in a frame exactly when refused in the file',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'RG2',
    why:
      'CAP-04 (47-18), o2 #63. The decoded grants must reach `FabricNode.start`. Dropping the spread ' +
      'leaves `reachGrants: configured` on the start report while the node builds no fetch service.',
    file: 'packages/node/src/bin/agent.ts',
    find: '  ...(reachGrants === undefined ? {} : { reachGrants }),',
    replace: '  ...(true ? {} : { reachGrants }),',
    caughtBy: ['packages/node/src/agent-handshake.node.test.ts'],
    // Observed 2026-11-22: EXIT=1, `Tests  1 failed | 2 passed | 4 skipped (7)`,
    // `expected false to be true`. Restored; `cmp` exit 0.
    signature: 'hands a valid file to the node: an enrolled agent with grants offers network reach, and without them does not',
    signatureSource: 'test-title',
    project: 'agents',
  },
  {
    id: 'RG3',
    why:
      'CAP-04 (47-18), o2 #63. The node builds its address pinner only when it holds a certificate, ' +
      'so the agent checks the listing before start. Without the check an unenrolled agent with a ' +
      'malformed listing starts and says nothing.',
    file: 'packages/node/src/bin/agent.ts',
    find: '      createAddressPinner({ addresses: decoded.grants.addresses })',
    replace: '      void createAddressPinner',
    caughtBy: ['packages/node/src/agent-handshake.node.test.ts'],
    // Observed 2026-11-22: EXIT=1, `Tests  1 failed | 2 passed | 4 skipped (7)`,
    // `expected 'started' to match /exited early with 2/`. Restored; `cmp` exit 0.
    signature: 'exits 2 naming --reach-grants and the first bad field for a malformed file',
    signatureSource: 'test-title',
    project: 'agents',
  },
  // ── CL1, RETIRED 2026-08-24 ───────────────────────────────────────────────────────────
  //
  // It planted `export { Subject } from './cert-lifecycle.ts'` onto `@o2/core`'s barrel and was
  // caught by the reachability guard — 4 of 24 red at once, observed 2026-08-11.
  //
  // **The defect it planted can no longer exist.** The entry held an owner NON-decision: a
  // 775-line module with no consumer, where a single re-export line would have made its seven
  // facades part of the package's surface silently, because the module reached no barrel and
  // every reachability case passed with it present or absent alike. On 2026-08-24 the owner
  // decided — one certificate system, not two — and `cert-lifecycle.ts` was deleted. There is
  // no file left to re-export from, so the plant would now be a compile error rather than the
  // reading this entry recorded.
  //
  // Retired rather than edited, which is the opposite call from the `browser-node.ts` entry a
  // few hundred lines above: that one was re-indented because its defect and its reading were
  // unchanged. Here both are gone. Recorded in place rather than dropped, because a ledger
  // entry that vanishes on a refactor is exactly what the drift check exists to make
  // impossible — and a reader who finds the guard block it points at needs to know why no
  // entry names it any more.
  // 2026-11-22 (47-19): APP-02's fetch op through the node's one fetch service. Each plant was taken
  // by hand first, restored by its surgical inverse and checked with `cmp`.
  {
    id: 'AS1',
    why: "APP-02 / CAP-04 (47-19). An app session is built only over a record the node's own resolver accepted. Skipping the acceptance decides a grant from an unverified record: a record no pinned anchor signed opens a session, and a rollback below a version a task already showed is accepted.",
    file: 'packages/core/src/executor/reach-grant.ts',
    find: "  if (!accepted.ok) return refuse('provenance'",
    replace: "  if (accepted.ok === null) return refuse('provenance'",
    caughtBy: ['packages/node/src/reach-fetch.node.test.ts'],
    // Observed 2026-11-22: EXIT=1, `Tests  2 failed | 9 passed | 52 skipped (63)`, the provenance and rollback cases, `expected { ok: true, session: { …(1) } } to deeply equal { ok: false, …(2) }`. Restored by the surgical inverse; `cmp` exit 0.
    signature: "opens no session for a record no pinned anchor signed: refused naming provenance, the log says why",
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'AS2',
    why: "APP-02 (47-19). A record that declares no network reach has nothing to grant, and is refused by that name. Without the check it falls through to the grant, which refuses it as not-granted: the page reads the wrong reason and the log blames a chain.",
    file: 'packages/core/src/executor/reach-grant.ts',
    find: "  if (record.wantsNetworkReach !== true) {\n    return refuse('declares-no-reach'",
    replace: "  if (record.wantsNetworkReach === null) {\n    return refuse('declares-no-reach'",
    caughtBy: ['packages/node/src/reach-fetch.node.test.ts'],
    // Observed 2026-11-22: EXIT=1, `Tests  1 failed | 10 passed | 52 skipped (63)`. Restored; `cmp` exit 0.
    signature: "opens no session for a record that declares no network reach: refused naming that",
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'AS3',
    why: "APP-02 (47-19). A session outlives a task, so the record's own expiry is re-read at every request. Without it an expired record keeps fetching until the grant expires.",
    file: 'packages/core/src/executor/reach-grant.ts',
    find: "        if (at >= record.expiresAt) return stepRefused",
    replace: "        if (at < 0) return stepRefused",
    caughtBy: ['packages/node/src/reach-fetch.node.test.ts'],
    // Observed 2026-11-22: EXIT=1, `Tests  1 failed | 10 passed | 52 skipped (63)`, `a request reached the hermetic server: expected 5 to be 4`. Restored; `cmp` exit 0.
    signature: "stops a session at its record expiry: the first fetch lands, the one after the record expired leaves nothing",
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'AS4',
    why: "APP-02 (47-19). A held session must send nothing once its node has begun to stop. Without the per-request liveness read, page code holding a session sends HTTPS from a stopped node, recorded in a manifest nobody reads.",
    file: 'packages/core/src/executor/reach-grant.ts',
    find: "        if (!live()) return stepRefused",
    replace: "        if (live() === null) return stepRefused",
    caughtBy: ['packages/node/src/reach-fetch.node.test.ts'],
    // Observed 2026-11-22: EXIT=1, `Tests  1 failed | 10 passed | 52 skipped (63)`, `expected { Object (kind, response) } to deeply equal { kind: 'refused', …(1) }`. Restored; `cmp` exit 0.
    signature: "sends nothing for a session once its node has stopped, and opens none on a stopping node",
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'AS5',
    why: "CAP-04 (47-19), success criterion 4: one FetchService per node. An app session whose fetcher is a second service over a second egress guard fetches fine and leaves no trace in the node's manifest: the second fetch path the plan prohibits.",
    file: 'packages/node/src/fabric-node.ts',
    find: "        offer: reachOffer,\n        nodeKey: audience,\n        log: writeReach,",
    replace: "        offer: reachOffer.offered && reach !== undefined ? { ...reachOffer, fetcher: ((second: FetchService) => (r: Parameters<FetchService['fetch']>[0], sc: Parameters<FetchService['fetch']>[1]) => second.fetch(r, sc))(new FetchService({ egress: new EgressGuard(transport, sovereignty.ownerId), port: reach.port ?? createPinnedHttpsPort(), pin: createAddressPinner({ ...(reach.addresses === undefined ? {} : { addresses: reach.addresses }), ...(reach.resolve === undefined ? {} : { resolve: reach.resolve }) }), now: () => Date.now(), logLimit: REACH_LOG_LIMIT })) } : reachOffer,\n        nodeKey: audience,\n        log: writeReach,",
    caughtBy: ['packages/node/src/reach-fetch.node.test.ts'],
    // Observed 2026-11-22: EXIT=1, `Tests  2 failed | 9 passed | 52 skipped (63)`, `expected FetchService{} to be FetchService{}` (two instances) and `expected 1 to be 2` (the reach log saw one host-not-granted line). Restored; `cmp` exit 0.
    signature: "serves a guest fetch and a runtime fetch through the one FetchService the node built, both in its one manifest",
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'AS6',
    why: "APP-02 (47-19), T-47-46. A runtime never chooses its label: the codec refuses any field the fetch op does not define. Admitting `label` lets a runtime message carry one.",
    file: 'packages/net/src/host-runtime-protocol.ts',
    find: "  fetch: ['request'],",
    replace: "  fetch: ['request', 'label'],",
    caughtBy: ['packages/node/src/reach-fetch.node.test.ts', 'packages/net/src/host-runtime-protocol.test.ts'],
    // Observed 2026-11-22: node lane EXIT=1 on each file: reach-fetch `Tests  1 failed | 10 passed | 52 skipped (63)`, the codec spec `Tests  1 failed | 23 passed (24)`. Restored; `cmp` exit 0.
    signature: "refuses a runtime fetch that carries a label as malformed, at the codec, and sends nothing",
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'AS7',
    why: "APP-02 (47-19). Without a session page code attached, a runtime's fetch is refused as not granted. Answering it ok instead tells a runtime its request was served.",
    file: 'packages/net/src/host-runtime.ts',
    find: "        if (session === undefined) {\n          return { ok: false, refusal: 'refused-by-node'",
    replace: "        if (session === undefined) {\n          return { ok: true, fields: {} }\n          return { ok: false, refusal: 'refused-by-node'",
    caughtBy: ['packages/node/src/reach-fetch.node.test.ts'],
    // Observed 2026-11-22: EXIT=1, `Tests  1 failed | 10 passed | 52 skipped (63)`, `expected { v: 1, id: 1, ok: true } to deeply equal { v: 1, id: 1, ok: false, …(2) }`. Restored; `cmp` exit 0.
    signature: "refuses every fetch of a runtime whose page attached no record, in the one not-granted text",
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'AS8',
    why: "CAP-04 / 47-GAPS B12 (47-19). A runtime refused for a host reads byte for byte the text a guest's task outcome carries for it. A host-runtime sentence of its own in front of the detail makes the two texts differ.",
    file: 'packages/net/src/host-runtime-protocol.ts',
    find: "      return 'refused-by-node'\n",
    replace: "      return 'the node refused this fetch'\n",
    caughtBy: ['packages/node/src/reach-fetch.node.test.ts'],
    // Observed 2026-11-22: EXIT=1, `Tests  3 failed | 8 passed | 52 skipped (63)`, `expected 'the node refused this fetch: network …' to be 'refused-by-node: network reach not gr…'`. Restored; `cmp` exit 0.
    signature: "refuses a runtime fetch to a declared but ungranted host with the text a guest gets for it, before anything leaves",
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'AS5b',
    why: "AS5's tab half, read the other way: a tab whose app session is not given the tab's offer never fetches for an app at all.",
    file: 'packages/browser/src/browser-node.ts',
    find: "        offer: reachOffer,\n        nodeKey: audience,\n        log: writeReach,",
    replace: "        offer: { offered: false, why: 'no-reach-grants' },\n        nodeKey: audience,\n        log: writeReach,",
    caughtBy: ['packages/browser/src/host-runtime.browser.test.ts'],
    // Observed by hand 2026-11-22: EXIT=1, `Tests  3 failed | 9 passed (12)`, the fetch case on chromium, firefox and webkit, `reach-not-offered: network reach refused on <peer>`. Restored; `cmp` exit 0.
    signature: "fetches through the session page code opened from the app record: the port records one request and the manifest has it",
    signatureSource: 'test-title',
    project: 'browser',
  },
  {
    id: 'AS4b',
    why: "AS4 on the tab tier: `BrowserNode.openReachSession` reads the tab's own stopping flag.",
    file: 'packages/browser/src/browser-node.ts',
    // `find` re-cut 2026-11-23 (47-REVIEW WR-03): `#stopping` became the shared lifecycle cell.
    // Re-observed: EXIT=1, `Tests  3 failed`, this title once per engine. Restored; `cmp` 0.
    find: "      live: () => !this.#lifecycle.stopping,",
    replace: "      live: () => true,",
    caughtBy: ['packages/browser/src/host-runtime.browser.test.ts'],
    // Observed by hand 2026-11-22: EXIT=1, `Tests  3 failed | 12 passed (15)`, the stop case on each engine. Restored; `cmp` exit 0.
    signature: "sends nothing for a session once the tab has stopped, and opens none on a stopping tab",
    signatureSource: 'test-title',
    project: 'browser',
  },
  {
    id: 'AS1b',
    why: "AS1 on the tab tier, at the wiring: `BrowserNode.openReachSession` accepts an app record through the tab's own resolver. An accept that always succeeds decides a tab's grant from an unverified (or expired) record.",
    file: 'packages/browser/src/browser-node.ts',
    find: "        accept: (record, now) => resolver.accept(record, now),",
    replace: "        accept: (record) => ({ ok: true, cid: record.cid }),",
    caughtBy: ['packages/browser/src/host-runtime.browser.test.ts'],
    // Observed by hand 2026-11-22: EXIT=1, `Tests  3 failed | 15 passed (18)`, the refusal case on each engine, `expected { ok: true, session: { …(1) } } to deeply equal { ok: false, …(2) }`. Restored; `cmp` exit 0.
    signature: "opens no session for a record the tab must refuse: provenance, no declared reach, no covering chain, and an expired record",
    signatureSource: 'test-title',
    project: 'browser',
  },
  // ── 47-22: APP-01 (o2 #60) and APP-02 (o2 #61) guards ─────────────────────────────────
  //
  // Each plant below was made by hand first on 2026-11-22: a snapshot copy, one exact-once
  // substitution, the named spec run, EXIT read on the next line, then the substitution swapped
  // back and `cmp` against the snapshot (exit 0 every time). Before adding them, the ledger was
  // searched for `openAppEndpoint`, `AppProtocolRefusedError`, `admitsInbound`, `egress.tap`,
  // `'/o2/'`, `HOST_RUNTIME_PROTOCOL_VERSION` and the StackBlitz family: no entry plants any of
  // these lines (AR*, SD* and HC1 plant the release, stop and close paths of the same feature).
  // AE2 and AE5 share a `find`, and so do AE1 and AE5b (the NR7/NR10 precedent).
  {
    id: 'AE1',
    why:
      "o2 #60's own named plant, on a BrowserNode: make `openAppEndpoint` hand back the node's " +
      "fabric `rpc`. An app that then calls `serve` on it replaces the fabric's handler, so the tab " +
      'silently stops serving exec, block fetch and enrolment to every peer, and nothing in the app ' +
      'can tell. The e2e case dispatches a real fabric exec from a second tab after the app endpoint ' +
      'is open, and reads its reply.',
    file: 'packages/browser/src/browser-node.ts',
    find: '      const rpc = new RpcEndpoint(this.egress.tap(admitted), options)',
    replace: '      const rpc = this.rpc',
    caughtBy: ['packages/node/src/app-endpoint-webrtc.e2e.test.ts'],
    // Observed by hand 2026-11-22: EXIT=1, `Tests  1 failed (1)`, two errors in the one case:
    // the soft `isFabricRpc` check (`expected true to be false`) and the exec half, B's exec to A
    // answered by the app's echo handler: `expected { kind: null, ok: false, …(1) } to deeply
    // equal { Object (kind, ok, ...) }`. The exec half is the signature: the file has one `it`,
    // so its title would accept any red in it, and this text needs the fabric reply gone.
    signature: 'expected { kind: null, ok: false',
    signatureSource: 'rendered-at-runtime',
    project: 'e2e',
  },
  {
    id: 'AE2',
    why:
      "AE1 at a FabricNode: o2 #60's plant on the Node tier. An app endpoint that is the node's own " +
      '`rpc` lets an app take over the fabric protocol, and the node stops answering exec beside it.',
    file: 'packages/node/src/fabric-node.ts',
    find: '      const rpc = new RpcEndpoint(this.egress.tap(admitted), options)',
    replace: '      const rpc = this.rpc',
    caughtBy: ['packages/node/src/app-endpoint.node.test.ts'],
    // Observed by hand 2026-11-22: EXIT=1, `Tests  8 failed | 7 passed (15)`, the fabric-exec case
    // first: `expected RpcEndpoint{} not to be RpcEndpoint{}`.
    signature: 'carries one app request on its own protocol id, and the fabric still executes beside it',
    signatureSource: 'test-title',
  },
  {
    id: 'AE3',
    why:
      'o2 #60: an app may not open an id in the fabric namespace. Without the `/o2/` refusal an ' +
      "app's `openAppEndpoint('/o2/...')` reaches libp2p: on the fabric's own id it fails with " +
      "libp2p's duplicate-handler error instead of a named refusal, and on any other `/o2/` id it " +
      'registers a handler the fabric may later need.',
    file: 'packages/node/src/fabric-node.ts',
    find: "    if (protocol.startsWith('/o2/')) throw",
    replace: "    if (false as boolean && protocol.startsWith('/o2/')) throw",
    caughtBy: ['packages/node/src/app-endpoint.node.test.ts'],
    // Observed by hand 2026-11-22 (the case alone, `-t`): EXIT=1, `expected
    // DuplicateProtocolHandlerError: Handler al… to be an instance of AppProtocolRefusedError`.
    signature: 'refuses any /o2/ protocol id by name, before a transport is started for it',
    signatureSource: 'test-title',
  },
  {
    id: 'AE4',
    why:
      "o2 #60: an app endpoint uses the fabric's admission. If the decorator treats every peer as " +
      'admitted, a peer the pinned issuer never certified can call the app, and so can one whose ' +
      'certificate lapsed after it was admitted.',
    file: 'packages/node/src/fabric-node.ts',
    find: '        (peer) => this.#verifier.admitsInbound(peer),',
    replace: '        (_peer) => Promise.resolve(true),',
    caughtBy: ['packages/node/src/app-endpoint.node.test.ts'],
    // Observed by hand 2026-11-22: EXIT=1, `Tests  3 failed | 12 passed (15)`: this case, A5 and A6.
    signature: 'delivers to a peer the pinned issuer certified, waiting for its verdict, and never to one it did not',
    signatureSource: 'test-title',
  },
  {
    id: 'AE5',
    why:
      "o2 #61's own named plant: bypass the egress tap. An app endpoint built over the admitted " +
      'transport instead of `this.egress.tap(...)` sends app and host-runtime frames that the one ' +
      'egress manifest never records, so the sovereignty claim misses every byte an app sends.',
    file: 'packages/node/src/fabric-node.ts',
    find: '      const rpc = new RpcEndpoint(this.egress.tap(admitted), options)',
    replace: '      const rpc = new RpcEndpoint(admitted, options)',
    caughtBy: ['packages/node/src/app-endpoint.node.test.ts', 'packages/node/src/host-runtime.node.test.ts'],
    // Observed by hand 2026-11-22: EXIT=1, `Tests  3 failed | 19 passed (22)`: in
    // host-runtime.node the #61 case (`expected [] to deep equally contain { …(2) }`), in
    // app-endpoint.node the fabric-exec case's app-frame-in-the-manifest assertion and the B10
    // in-flight release case.
    signature: 'carries app request and response both ways through the port, and the runtime frame is in the manifest',
    signatureSource: 'test-title',
  },
  {
    id: 'AE3b',
    why: 'AE3 on the tab tier: `BrowserNode.openAppEndpoint` refuses an id in the `/o2/` namespace by name.',
    file: 'packages/browser/src/browser-node.ts',
    find: "    if (protocol.startsWith('/o2/')) throw",
    replace: "    if (false as boolean && protocol.startsWith('/o2/')) throw",
    caughtBy: ['packages/browser/src/app-endpoint.browser.test.ts'],
    // Observed by hand 2026-11-22 (with host-runtime.browser in the same run): EXIT=1,
    // `Tests  3 failed | 42 passed (45)`, this case on each engine, `expected
    // DuplicateProtocolHandlerError: Handler al… to be an instance of AppProtocolRefusedError`.
    signature: 'refuses any /o2/ protocol id by name, and registers nothing for it',
    signatureSource: 'test-title',
    project: 'browser',
  },
  {
    id: 'AE4b',
    why: "AE4 on the tab tier: a tab's app endpoint delivers only from a peer its verifier admits.",
    file: 'packages/browser/src/browser-node.ts',
    find: '        (peer) => this.#verifier.admitsInbound(peer),',
    replace: '        (_peer) => Promise.resolve(true),',
    caughtBy: ['packages/browser/src/app-endpoint.browser.test.ts'],
    // Observed by hand 2026-11-22: EXIT=1, `Tests  3 failed | 42 passed (45)`, this case on each
    // engine, `expected { Object (answered, reply) } to deeply equal { answered: false, kind: 'timeout' }`.
    signature: '[47-GAPS A4] delivers an app request from a peer the pinned issuer certified, and drops one from a peer it did not',
    signatureSource: 'test-title',
    project: 'browser',
  },
  {
    id: 'AE5b',
    why:
      'AE5 on the tab tier: a tab whose app endpoint bypasses the egress tap sends app frames its ' +
      'manifest never records. No browser-lane spec sees this (planted, app-endpoint.browser and ' +
      'host-runtime.browser stayed green, 45 of 45); the e2e case reads the app reply in the ' +
      "answering tab's manifest.",
    file: 'packages/browser/src/browser-node.ts',
    find: '      const rpc = new RpcEndpoint(this.egress.tap(admitted), options)',
    replace: '      const rpc = new RpcEndpoint(admitted, options)',
    caughtBy: ['packages/node/src/app-endpoint-webrtc.e2e.test.ts'],
    // Observed by hand 2026-11-22: EXIT=1, `Tests  1 failed (1)`, `expected 7 to be greater than
    // 7` at `entries.length > entriesBefore`: the app exchange added no manifest entry. The count
    // is the number of frames A sent before the exchange.
    // AMENDED 2026-11-24: that count varies from run to run (the 47 re-observation printed
    // `expected 6 to be greater than 6` and was filed wrong-signature), so the signature is now
    // the assertion's own source line, which vitest prints in the failure's code frame
    // (`398|     expect(entries.length).toBeGreaterThan(entriesBefore)`). It is verbatim in the
    // spec once, so it is the checked arm.
    signature: 'expect(entries.length).toBeGreaterThan(entriesBefore)',
    signatureSource: 'test-title',
    project: 'e2e',
  },
  {
    id: 'HR1',
    why:
      'o2 #61: the host-runtime protocol is versioned and closed. Without the version check a ' +
      'provider speaking another version is answered as if it spoke this one, so a breaking change ' +
      'reads as a defect in the app rather than as a version the host does not speak.',
    file: 'packages/net/src/host-runtime-protocol.ts',
    find: '  if (v !== HOST_RUNTIME_PROTOCOL_VERSION) return refuse(',
    replace: '  if (false as boolean && v !== HOST_RUNTIME_PROTOCOL_VERSION) return refuse(',
    caughtBy: ['packages/net/src/host-runtime-protocol.test.ts'],
    // Observed by hand 2026-11-22: EXIT=1, `Tests  2 failed | 22 passed (24)`: this case
    // (`expected 'accepted' to be 'unsupported-version'`) and the precedence case.
    signature: '[probe APP-02/boundary, precision] takes v exactly 1, and refuses 2, 1.5, a string and an absent v',
    signatureSource: 'test-title',
  },
  {
    id: 'STB1',
    why:
      'o2 #61: no code of the StackBlitz family is imported under packages/, so the licence track ' +
      'stays clear; the provider that wraps it lives in its own repository. The plant adds one ' +
      'static import of the family to a real source file. The specifier is assembled from parts ' +
      'here, because this file is under packages/ and the guard scans it too.',
    file: 'packages/net/src/host-runtime.ts',
    find: "import type { RpcEndpoint } from './rpc.ts'",
    replace:
      "import type { RpcEndpoint } from './rpc.ts'\nimport { WebContainer } from '" +
      ['@', 'web', 'container', '/api'].join('') +
      "'",
    caughtBy: ['packages/node/src/purity.node.test.ts'],
    // Observed by hand 2026-11-22: EXIT=1, `Tests  1 failed | 55 passed (56)`, the tree case
    // naming `packages/net/src/host-runtime.ts:28`.
    signature: 'finds no family specifier in any tracked source file under packages/',
    signatureSource: 'test-title',
  },
  {
    id: 'RQ4e',
    why:
      '47-GAPS B14: RQ4 read by behaviour, not by source. Without `requiredFeatures` in the demo ' +
      "page's lookup, a declaring record's discovered pool keeps a tab that does not advertise " +
      '`network-reach`; the job is then offered to a tab that will refuse every shard as a ' +
      'capability mismatch, and the page reports that tab as a qualified candidate.',
    file: 'packages/browser/demo/main.ts',
    find: '        requiredFeatures: requiredFeaturesFor(record),',
    replace: '        requiredFeaturesX: requiredFeaturesFor(record),',
    caughtBy: ['packages/node/src/demo-byo.e2e.test.ts'],
    // Observed by hand 2026-11-22 (the case alone, `-t B14`): EXIT=1, `Tests  1 failed | 21
    // skipped (22)`, `expected [ …(2) ] to not include '12D3KooW…'`: both harness tabs qualified,
    // `excluded: []`. Restored; `cmp` exit 0.
    signature: '[47-GAPS B14] drops a tab that does not advertise network reach from the discovered pool, and keeps a granting one',
    signatureSource: 'test-title',
    project: 'e2e',
  },
  {
    id: 'B18a',
    why:
      '47-GAPS B18: a sovereign shard answered `network-attested` (by a node that does not run ' +
      "CAP-01's whole-task refusal) is not landed for its owner under O5, so `complete` must not " +
      'admit it either. Without the clause the job reads `complete: true` beside an owner ' +
      "`missing`, which breaks `JobResult.coverage`'s promise that a complete job is fully covered.",
    file: 'packages/core/src/job/submit.ts',
    // `find` re-cut 2026-11-23 (47-REVIEW WR-04): `submitJob` now refuses this pair before
    // placement, so the clause is defence in depth, moved into the exported `jobCompleteOver`,
    // and its case reads the predicate directly over a real network-attested shard result.
    // Re-observed on the new `find`: EXIT=1, `Tests  1 failed | 125 passed (126)`, `expected
    // true to be false`. Restored by the surgical inverse; `cmp` exit 0.
    find: "          (specShards[s.partitionIndex] as ShardSpec).label !== 'sovereign')) &&",
    replace: '          true)) &&',
    caughtBy: ['packages/core/src/job/submit.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, `Tests  1 failed | 124 passed (125)`,
    // `expected true to be false // Object.is equality` on `reaching.complete`. Restored by
    // the surgical inverse; `cmp` exit 0.
    signature:
      'never reports a job complete while a sovereign owner reads missing, when a node without CAP-01 answers a declaring sovereign shard (47-GAPS B18)',
    signatureSource: 'test-title',
  },
  {
    id: 'CR01c',
    why:
      '47-REVIEW CR-01, the live half: the peer `block` branch also scans its reply against the ' +
      'holds of sovereign tasks running now (`refusedReason`). Without the scan, a runtime reads ' +
      'bytes a running sovereign task holds that are not in the durable set.',
    file: 'packages/net/src/host-runtime.ts',
    find: 'if (bytes !== undefined && node.egress.violationIn(bytes) !== null) {',
    replace: 'if (bytes !== undefined && (false as boolean)) {',
    caughtBy: ['packages/node/src/host-runtime.node.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, `Tests  1 failed | 7 passed (8)`, at :332 `expected
    // { …(4) } to match object { ok: false, …(1) }`. Restored by the surgical inverse; `cmp` 0.
    // (CR01b's reading at :333 predates this case; its line is now later in the same case.)
    signature:
      '[47-REVIEW CR-01] refuses block.get of a sovereign block by name, and of every block on a node that forgets sovereignty',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'WR01a',
    why:
      '47-REVIEW WR-01: a node with no durable sovereign set cannot refuse a sovereign input a ' +
      'requestor relabelled `public`. Offering reach there lets a granted fetch carry the owner\'s ' +
      'bytes to a third-party host, with no hold registered for the egress scan to match.',
    file: 'packages/node/src/fabric-node.ts',
    find: "      sovereignCids !== 'forgets-sovereignty-between-jobs'\n        ? new FetchService({",
    replace: '      true\n        ? new FetchService({',
    caughtBy: ['packages/node/src/reach-fetch.node.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, `Tests  1 failed | 63 passed (64)`, `expected true to
    // be false` on `offersNetworkReach`. Restored by the surgical inverse; `cmp` exit 0.
    signature:
      '[47-REVIEW WR-01] refuses on a node with no blockstoreDir as reach-not-offered (forgets-sovereignty), and advertises no reach',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'WR02a',
    why:
      '47-REVIEW WR-02: the pinner looks a listing up by the canonical host the grant check passed. ' +
      'A key in any other form (a wildcard, an IP literal, a U-label) is never looked up, so the ' +
      'host it meant to pin may resolve to any public address, and the node starts with no word.',
    file: 'packages/net/src/protocol.ts',
    find: "    if (!folded.ok) return refuse({ kind: 'bad-address-host', host, reason: folded.reason })",
    replace: "    if (false as boolean) return refuse({ kind: 'bad-address-host', host, reason: 'x' })",
    caughtBy: ['packages/net/src/protocol.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, `Tests  1 failed | 41 passed (42)`, `expected
    // '*.corp.example: decoded' to be '*.corp.example: bad-address-host'`. The same plant read
    // alone in the agents lane (`agent-handshake.node.test.ts -t "exits 2 naming"`): EXIT=1,
    // `expected 'started' to match /exited early with 2/`. Restored; `cmp` exit 0.
    signature: '[47-REVIEW WR-02] folds each listing key to the form the pinner looks up, and refuses a key no granted host can be',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'WR02b',
    why:
      '47-REVIEW WR-02: a programmatic `reachGrants.addresses` never passes the file decoder. ' +
      'Kept unfolded in the pinner, `API.Corp.Example.` pins nothing and the host resolves to any ' +
      'public address.',
    file: 'packages/node/src/reach-address.ts',
    find: '    const host = folded.host',
    replace: '    const host = key',
    caughtBy: ['packages/node/src/reach-fetch.node.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, `Tests  1 failed | 65 passed (66)`, `expected { ok:
    // true, target: { …(2) } } to strictly equal { ok: false, …(2) }`. Restored; `cmp` exit 0.
    signature: '[47-REVIEW WR-02] folds a programmatic listing key to the host it pins, and refuses one no granted host can be',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'IN04a',
    why:
      '47-REVIEW IN-04: `3fff::/20` is RFC 9637 documentation space, not publicly routable. ' +
      'Missing from the table, an unlisted granted name resolving into it would be connected to.',
    file: 'packages/node/src/reach-address.ts',
    find: "  { cidr: '3fff::/20', name: 'documentation' },\n",
    replace: '',
    caughtBy: ['packages/node/src/reach-fetch.node.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, `Tests  1 failed | 65 passed (66)`, `expected null to
    // be 'documentation 3fff::/20'`. Restored; `cmp` exit 0.
    signature: '[47-REVIEW IN-04] classifies the RFC 9637 documentation range 3fff::/20 as not publicly routable',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'WR05a',
    why:
      '47-REVIEW WR-05: the body read is the second wait on a port. Unraced, a port that ignores ' +
      '`init.signal` and stalls its body holds the fetch with no bound, and a host-runtime session ' +
      'has no task deadline behind it.',
    file: 'packages/net/src/fetch-service.ts',
    find: 'await untilAborted(reader.read(), signal).catch(',
    replace: 'await reader.read().catch(',
    caughtBy: ['packages/net/src/fetch-service.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, `Tests  1 failed | 32 passed (33)`, `Error: Test timed
    // out in 2000ms.` on this case. Restored by the surgical inverse; `cmp` exit 0.
    signature: '[47-REVIEW WR-05] a port whose body stalls and ignores the signal still cannot hold the task past its timeout',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'WR04a',
    why:
      '47-REVIEW WR-04: the requestor knows before placement that the module reaches and that a ' +
      'shard is sovereign. Without this refusal the shard is dispatched, and an executor that ' +
      'lacks CAP-01\'s guard runs a reaching module over the owner\'s data.',
    file: 'packages/core/src/job/submit.ts',
    find: "    if (networkReaching && shard.label === 'sovereign') {",
    replace: "    if (false && shard.label === 'sovereign') {",
    caughtBy: ['packages/core/src/job/submit.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, `Tests  1 failed | 125 passed (126)`, `expected { ok:
    // true, job: { …(18) } } to strictly equal { ok: false, error: { …(3) } }`. Restored by the
    // surgical inverse; `cmp` exit 0.
    signature: '[47-REVIEW WR-04] refuses a declaring job with a sovereign shard before placement, by name, and calls no executor',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'WR03a',
    why:
      '47-REVIEW WR-03: during `stop()`\'s app drain the fabric endpoint still answers. Without ' +
      'this refusal a new `exec` starts, may fetch, and its reply is dropped by the close that ' +
      'follows, so the requestor waits out its whole timeout and re-dispatches work already done.',
    file: 'packages/net/src/agent.ts',
    find: '      if (!live()) return Promise.resolve({ ok: false, reason: stoppingRefusal(inner.nodeId) })',
    replace: '      if (false as boolean) return Promise.resolve({ ok: false, reason: stoppingRefusal(inner.nodeId) })',
    caughtBy: ['packages/node/src/app-endpoint.node.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, `Tests  1 failed | 15 passed (16)`, `expected { kind:
    // 'exec', …(1) } to strictly equal { kind: 'exec', …(1) }` (the exec ran and answered ok).
    // Restored by the surgical inverse; `cmp` exit 0.
    signature: '[47-REVIEW WR-03] an exec that arrives while stop drains is refused by name at once, and runs nothing',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'WR03b',
    why:
      '47-REVIEW WR-03: a task\'s fetch session outlives the operator\'s stop request. Unchecked, ' +
      'a reaching task still running after `stop()` began goes on fetching from the network.',
    file: 'packages/core/src/executor/reach-grant.ts',
    find: '          if (!live()) {\n            log(',
    replace: '          if (false as boolean) {\n            log(',
    caughtBy: ['packages/core/src/executor/network-reach-guard.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, `Tests  1 failed | 16 passed (17)`, `expected [ {
    // kind: 'refused', …(1) }, …(1) ] to deeply equal [ … ]` (the second fetch reached the
    // fetcher). Restored by the surgical inverse; `cmp` exit 0.
    signature: '[47-REVIEW WR-03] a task session sends nothing once the node is stopping, with the one not-granted text',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'WR03c',
    why:
      '47-REVIEW WR-03: the Node tier\'s wiring. A thunk that never reads the stopping cell ' +
      'composes the refusal and never fires it.',
    file: 'packages/node/src/fabric-node.ts',
    find: 'refusesWhileStopping(executor, () => !lifecycle.stopping)',
    replace: 'refusesWhileStopping(executor, () => true)',
    caughtBy: ['packages/node/src/app-endpoint.node.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, `Tests  1 failed | 15 passed (16)`, `expected { kind:
    // 'exec', …(1) } to strictly equal { kind: 'exec', …(1) }`. Restored; `cmp` exit 0.
    signature: '[47-REVIEW WR-03] an exec that arrives while stop drains is refused by name at once, and runs nothing',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'WR03d',
    why: "47-REVIEW WR-03: the tab tier's wiring, as WR03c is the Node tier's.",
    file: 'packages/browser/src/browser-node.ts',
    find: 'refusesWhileStopping(executor, () => !lifecycle.stopping)',
    replace: 'refusesWhileStopping(executor, () => true)',
    caughtBy: ['packages/browser/src/app-endpoint.browser.test.ts'],
    // Observed by hand 2026-11-23 (`-t WR-03`): EXIT=1, `Tests  3 failed`, one per engine,
    // `expected { ok: false, …(1) } to strictly equal { ok: false, …(1) }`. Restored; `cmp` 0.
    signature: '[47-REVIEW WR-03] a task that reaches the signing executor after stop began is refused by name, on the tab tier',
    signatureSource: 'test-title',
    project: 'browser',
  },
  {
    id: 'CR01a',
    why:
      '47-REVIEW CR-01: a host runtime that can `block.get` a sovereign CID reads the owner\'s ' +
      'plaintext and can send it out through its `fetch` op, where no hold matches it. The ' +
      'peer-facing `block` branch refuses the same CID; without this check the runtime does not.',
    file: 'packages/net/src/host-runtime.ts',
    find: "|| node.sovereignCids.has(cid)) {",
    replace: '|| false) {',
    caughtBy: ['packages/node/src/host-runtime.node.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, `Tests  1 failed | 7 passed (8)`, at :317 `expected
    // { …(4) } to match object { ok: false, …(1) }` (the reply read `ok: true`). Restored by the
    // surgical inverse; `cmp` exit 0.
    signature:
      '[47-REVIEW CR-01] refuses block.get of a sovereign block by name, and of every block on a node that forgets sovereignty',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'CR01b',
    why:
      '47-REVIEW CR-01: a node with no durable sovereign set cannot tell a sovereign block from ' +
      'another, so `block.get` must refuse every block there. Read as "not sovereign", it serves ' +
      'the owner\'s bytes to a runtime once the job that held them has ended.',
    file: 'packages/net/src/host-runtime.ts',
    find: "        if (node.sovereignCids === 'forgets-sovereignty-between-jobs' || ",
    replace: "        if (node.sovereignCids !== 'forgets-sovereignty-between-jobs' && ",
    caughtBy: ['packages/node/src/host-runtime.node.test.ts'],
    // Observed by hand 2026-11-23 (the plant was the whole condition line; this `find` is its
    // prefix): EXIT=1, `Tests  1 failed | 7 passed (8)`, at :333 `expected { …(4) } to match
    // object { ok: false, …(1) }` (`"ok": true`). Restored by the surgical inverse; `cmp` exit 0.
    signature:
      '[47-REVIEW CR-01] refuses block.get of a sovereign block by name, and of every block on a node that forgets sovereignty',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'B22a',
    why:
      '47-GAPS B22 (47-REVIEW WR-02, second half): a listed host no configured chain could grant ' +
      'is never looked up, so the host the operator meant (a typo away) may resolve to any public ' +
      'address. Without this refusal the file decodes and the agent starts with a listing that pins nothing.',
    file: 'packages/net/src/protocol.ts',
    find: '    if (folded.ok && listedHostGrantRefusal(folded.host, chains) !== null) {',
    replace: '    if (false as boolean) {',
    caughtBy: ['packages/net/src/protocol.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, `Tests  1 failed | 42 passed (43)`, `expected [
    // 'api.crop.example' ] to strictly equal { Object (kind, host, ...) }`. Restored by the
    // surgical inverse; `cmp` exit 0.
    signature: '[47-GAPS B22] refuses, by name, a listed host no configured chain could grant, and keeps one some chain grants',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'B22b',
    why:
      "47-GAPS B22: B22a's rule at the agent. Without the decoder's refusal the agent does not exit 2 " +
      'naming the field; the node start refuses it instead (B22c), with no operator-facing name.',
    file: 'packages/net/src/protocol.ts',
    find: '    if (folded.ok && listedHostGrantRefusal(folded.host, chains) !== null) {',
    replace: '    if (false as boolean) {',
    caughtBy: ['packages/node/src/agent-handshake.node.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, `Tests  1 failed | 6 passed (7)`, `expected 'the
    // agent exited early with 1: agent.…' to match /exited early with 2/`. Restored; `cmp` 0.
    signature: 'exits 2 naming --reach-grants and the first bad field for a malformed file',
    signatureSource: 'test-title',
    project: 'agents',
  },
  {
    id: 'B22c',
    why:
      '47-GAPS B22: a programmatic `reachGrants.addresses` never passes the file decoder, and a ' +
      'node with no certificate never builds a pinner. Without the start check such a node starts ' +
      'with a listing that pins nothing.',
    file: 'packages/node/src/fabric-node.ts',
    find: '    if (listing !== undefined) refuseUngrantedListing(',
    replace: '    if (false as boolean) refuseUngrantedListing(',
    caughtBy: ['packages/node/src/reach-fetch.node.test.ts'],
    // Observed by hand 2026-11-23 (`-t B22`): EXIT=1, `Tests  1 failed | 66 skipped (67)`, the
    // start resolved where a rejection was expected. Restored by the surgical inverse; `cmp` 0.
    signature: '[47-GAPS B22] refuses to start, by name, with a listed host no configured chain could grant, enrolled or not',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'WR03e',
    why:
      '47-REVIEW WR-03, its stated limit: the `live:` thunk the Node factory passes to ' +
      '`grantNetworkReach`. A thunk that never reads the stopping cell leaves a reaching task ' +
      'still running after `stop()` began fetching from the network, and `live` is required, so ' +
      'only a plant can tell a constant from the real read.',
    file: 'packages/node/src/fabric-node.ts',
    find: '                live: () => !lifecycle.stopping,',
    replace: '                live: () => true,',
    caughtBy: ['packages/node/src/reach-fetch.node.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, `Tests  1 failed | 67 passed (68)`, `expected {
    // Object (ok, output, ...) } to strictly equal { ok: false, …(1) }` (the WASI guest's
    // fetch reached the port). Restored by the surgical inverse; `cmp` exit 0.
    signature: '[47-REVIEW WR-03] a task session on a stopping node sends nothing: the live thunk the factory passes is read',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'WR03f',
    why: "47-REVIEW WR-03, its stated limit: the tab factory's `live:` thunk, as WR03e is the Node tier's.",
    file: 'packages/browser/src/browser-node.ts',
    find: '                live: () => !lifecycle.stopping,',
    replace: '                live: () => true,',
    caughtBy: ['packages/browser/src/network-reach-composition.browser.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, `Tests  3 failed | 60 passed (63)`, one per engine,
    // `expected { Object (ok, output, ...) } to strictly equal { ok: false, …(1) }`. Restored by
    // the surgical inverse; `cmp` exit 0.
    signature: '[47-REVIEW WR-03] a task session on a stopping tab sends nothing: the live thunk the factory passes is read',
    signatureSource: 'test-title',
    project: 'browser',
  },
  {
    id: 'HR3a',
    why:
      "#61 rule 3: a runtime provider identifies itself, and its name and version go into the node. " +
      'Without this call the host keeps the `hello` on itself only, and the node it runs on has no ' +
      'record of what its runtimes were.',
    file: 'packages/net/src/host-runtime.ts',
    find: '        node.hostedRuntimes.record(this.#provider)\n',
    replace: '',
    caughtBy: ['packages/node/src/host-runtime.node.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, `Tests  1 failed | 7 passed (8)`, `expected [] to
    // deeply equal [ { name: 'o2-node-lane', …(1) } ]`. Restored by the surgical inverse; `cmp` 0.
    signature: 'answers hello and then whoami with the node identity, and records the provider',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'HR3b',
    why: "#61 rule 3 on the tab tier, as HR3a is the Node tier's: the same call, read through a real tab.",
    file: 'packages/net/src/host-runtime.ts',
    find: '        node.hostedRuntimes.record(this.#provider)\n',
    replace: '',
    caughtBy: ['packages/browser/src/host-runtime.browser.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, `Tests  3 failed`, one per engine, `expected [] to
    // deeply equal [ { name: 'o2-reference', …(1) } ]`. Restored by the surgical inverse; `cmp` 0.
    signature:
      'says hello first, then learns who the node is, and the host reports the provider before it answers anything else',
    signatureSource: 'test-title',
    project: 'browser',
  },
  {
    id: 'B24a',
    why:
      '47-GAPS B24, owner ruling 2026-11-23: the Node factory installs the fabric DHT certificate ' +
      'gate. Without it every DHT responder, the gated relay too, names a peer the relay refused ' +
      'with its direct address, and a third node dials it about 1 s after it starts.',
    file: 'packages/node/src/fabric-node.ts',
    find: '    const dhtGate =\n      dhtIssuers === null\n',
    replace: '    const dhtGate =\n      (true as boolean)\n',
    caughtBy: ['packages/node/src/admission-agents.node.test.ts'],
    // Observed by hand 2026-11-23 (`-t "clause 3"`): EXIT=1, `DHT responders named the unadmitted
    // arm in their replies (relay …, member …): expected [ …(5) ] to strictly equal []`, all
    // five responders. Restored by the surgical inverse; `cmp` exit 0.
    signature: 'clause 3 — a third node given only what the relay advertises derives no address for the unadmitted arm, and one for the enrolled arm',
    signatureSource: 'test-title',
    project: 'agents',
  },
  {
    id: 'B24b',
    why:
      '47-GAPS B24: a node whose only pin is `relayAdmission` gates its DHT. B24 was that relay: ' +
      'it pinned no `trustedIssuers`, so a gate keyed on the verifier alone left it open.',
    file: 'packages/node/src/fabric-node.ts',
    find: '      : new Set([...(options.relayAdmission as ReadonlySet<PublicKeyHex>), ...(options.trustedIssuers ?? [])])\n',
    replace: '      : null\n',
    caughtBy: ['packages/node/src/fabric-dht-gate.node.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, `Tests  1 failed (1)`, `expected [ Array(1) ] to not
    // include '12D3KooW…'` (the admitting node named the stranger). Restored; `cmp` exit 0.
    signature: 'names an unverified peer from an open node, and from neither a trusting nor an admitting one',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'B24c',
    why: "47-GAPS B24 on the tab tier: the tab factory installs the gate when the tab pins an issuer.",
    file: 'packages/browser/src/browser-node.ts',
    find: '      (options.trustedIssuers ?? []).length === 0\n        ? null\n        : FabricDhtGate.install(',
    replace: '      (true as boolean)\n        ? null\n        : FabricDhtGate.install(',
    caughtBy: ['packages/browser/src/fabric-dht-gate.browser.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, three failed, one per engine, `expected [ Array(1) ] to
    // not include '12D3KooW…'`. Restored by the surgical inverse; `cmp` exit 0.
    signature: 'leaves a peer it has not verified out of a pinning tab’s DHT replies, and an open tab names it',
    signatureSource: 'test-title',
    project: 'browser',
  },
  {
    id: 'B24d',
    why:
      '47-GAPS B24: what a DHT reply names. Without the filter a gated node names refused and ' +
      'unverified peers in FIND_NODE, GET_VALUE and GET_PROVIDERS answers.',
    file: 'packages/libp2p/src/fabric-dht-gate.ts',
    find: "      return standing === 'admitted'\n",
    replace: '      return true\n',
    caughtBy: ['packages/libp2p/src/fabric-dht-gate.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, three failed, `expected [ 'member', 'stranger', …(2) ]
    // to strictly equal [ 'member', 'self-peer' ]`. Restored by the surgical inverse; `cmp` 0.
    signature: 'names admitted peers and itself, and leaves out refused and unverified ones',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'B24e',
    why:
      '47-GAPS B24: routing-table admission. Without it every peer that connects or answers a ' +
      'query enters the table, certified or not.',
    file: 'packages/libp2p/src/fabric-dht-gate.ts',
    find: "    if (membership.standing(id) === 'admitted') {\n      await this.#add(peerId, addOptions)",
    replace: '    if (true as boolean) {\n      await this.#add(peerId, addOptions)',
    caughtBy: ['packages/libp2p/src/fabric-dht-gate.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, four failed, `expected [ 'member', 'stranger',
    // 'unverified' ] to strictly equal [ 'member' ]`. Restored by the surgical inverse; `cmp` 0.
    signature: 'adds an admitted peer, and never adds a refused or unverified one',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'B24f',
    why:
      '47-GAPS B24: a peer refused at connect time (it connects before it holds a certificate) ' +
      'is asked again while connected. Without the re-ask it waits out a destroyed first ask, ' +
      'measured at about 35 s before the gated relay named the enrolled member.',
    file: 'packages/libp2p/src/fabric-dht-gate.ts',
    // Re-pointed 2026-11-23 with the owner's re-ask ruling: the fixed 5 s cycle became a
    // backoff, and the re-ask now sits beside the doubling.
    find: '    membership.reask(id)\n    schedule.delay = Math.min(schedule.delay * 2, this.#retryCapMs)\n',
    replace: '    schedule.delay = Math.min(schedule.delay * 2, this.#retryCapMs)\n',
    caughtBy: ['packages/libp2p/src/fabric-dht-gate.test.ts'],
    // Observed by hand 2026-11-23 on the backoff: EXIT=1, `Tests  3 failed | 12 passed (15)`,
    // `timed out waiting for the late-certified peer to be added`. Restored; `cmp` exit 0.
    signature: 'adds a peer whose certificate is learnt after it connects, once the acceptance lands',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'B24g',
    why: "47-GAPS B24: `PeerVerifier.reask` does not wait for an ask already in flight.",
    file: 'packages/libp2p/src/peer-verifier.ts',
    find: '    if (last !== undefined && this.#now() - last.at < this.#retryFloorMs) return\n    this.#inFlight.delete(peerId)\n',
    replace: '    if (last !== undefined && this.#now() - last.at < this.#retryFloorMs) return\n',
    caughtBy: ['packages/node/src/peer-verifier.node.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, `Tests  1 failed | 30 passed (31)`, `timed out waiting
    // for the re-ask to admit`. Restored by the surgical inverse; `cmp` exit 0.
    signature: 'asks again while the first ask is parked, and the parked answer landing second writes nothing',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'B24h',
    why:
      "47-GAPS B24: `PeerVerifier.standing` reads the clock, so a lapsed acceptance is out of " +
      'every DHT reply before anything demotes it.',
    file: 'packages/libp2p/src/peer-verifier.ts',
    find: "    return settled.certificate.expiresAt > this.#now() ? 'admitted' : 'refused'\n",
    replace: "    return 'admitted'\n",
    caughtBy: ['packages/node/src/peer-verifier.node.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, `Tests  1 failed | 30 passed (31)`, `expected 'admitted'
    // to be 'refused'`. Restored by the surgical inverse; `cmp` exit 0.
    signature: 'reads a lapsed acceptance as refused, and writes nothing while reading it',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'B24i',
    why:
      '47-GAPS B24, owner ruling 2026-11-23 (relays hold certificates): `bin/seed.ts` hands its ' +
      'own enrolment to the seed server. Without it `--provider-addr --user-key` are read and ' +
      'dropped, the seed holds no certificate, and every tab that pins an issuer keeps it out of ' +
      'its fabric DHT.',
    file: 'packages/node/src/bin/seed.ts',
    find: '  ...(enrollment === undefined ? {} : { enrollment }),\n',
    replace: '  ...(enrollment === undefined ? {} : {}),\n',
    caughtBy: ['packages/node/src/seed-enrolment.node.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, `Tests  1 failed | 1 passed (2)`, `expected 'certified
    // no — this seed holds no ce…' to contain 'certified  by e592…'`. Restored; `cmp` exit 0.
    signature: 'enrols through --provider-addr --user-key and names the issuer on its banner, and says so when it holds none',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'B24j',
    why:
      '47-GAPS B24: `SeedServer` passes a seed\'s own enrolment to `FabricNode`. Without it the ' +
      'option is accepted and ignored, which is the same uncertified seed by a second route.',
    file: 'packages/node/src/seed-server.ts',
    find: '      ...(options.enrollment === undefined ? {} : { enrollment: options.enrollment }),\n',
    replace: '      ...(options.enrollment === undefined ? {} : {}),\n',
    caughtBy: ['packages/node/src/seed-enrolment.node.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, `Tests  1 failed | 1 passed (2)`, `expected 'certified
    // no — this seed holds no ce…' to contain 'certified  by afca…'`. Restored; `cmp` exit 0.
    signature: 'enrols through --provider-addr --user-key and names the issuer on its banner, and says so when it holds none',
    signatureSource: 'test-title',
    project: 'node',
  },  {
    id: 'B24k',
    why:
      '47-GAPS B24 re-ask ruling, 2026-11-23: a definite refusal (no, invalid or untrusted certificate) is ' +
      'final for its connection. Without it a peer that answered no is asked again for ever.',
    file: 'packages/libp2p/src/fabric-dht-gate.ts',
    find: '    if (verdict.kind === \'refused\' && verdict.definite && schedule.asking === 0) {\n',
    replace: '    if (false as boolean) {\n',
    caughtBy: ['packages/libp2p/src/fabric-dht-gate.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, `Tests  3 failed | 12 passed (15)`, `expected [ 'stranger', 'stranger', …(15) ] to strictly equal [ 'stranger' ]`. Restored by the surgical inverse; `cmp` exit 0.
    signature: 'asks a definitely refused peer exactly once over an hour while it stays connected',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'B24l',
    why:
      '47-GAPS B24 re-ask ruling: silence is re-asked with backoff, 5 s doubling. Without the doubling a ' +
      'silent peer costs one records request per 5 s for as long as it stays connected.',
    file: 'packages/libp2p/src/fabric-dht-gate.ts',
    find: '    schedule.delay = Math.min(schedule.delay * 2, this.#retryCapMs)\n',
    replace: '    schedule.delay = Math.min(schedule.delay, this.#retryCapMs)\n',
    caughtBy: ['packages/libp2p/src/fabric-dht-gate.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, `Tests  2 failed | 13 passed (15)`, `expected [ 5000, 10000, 15000, 20000, …(196) ] to strictly equal [ 5000, 15000, 35000, 75000, …(4) ]`. Restored by the surgical inverse; `cmp` exit 0.
    signature: 'asks a silent peer again at 5 s, doubling to the cap',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'B24m',
    why:
      '47-GAPS B24 re-ask ruling: the backoff stops at about 5 minutes. Without the cap a peer silent for ' +
      'an hour is next asked hours later.',
    file: 'packages/libp2p/src/fabric-dht-gate.ts',
    find: '    schedule.delay = Math.min(schedule.delay * 2, this.#retryCapMs)\n',
    replace: '    schedule.delay = Math.min(schedule.delay * 2, Number.POSITIVE_INFINITY)\n',
    caughtBy: ['packages/libp2p/src/fabric-dht-gate.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, `Tests  1 failed | 14 passed (15)`, `expected [ 5000, 15000, 35000, 75000, …(3) ] to strictly equal [ 5000, 15000, 35000, 75000, …(4) ]`. Restored by the surgical inverse; `cmp` exit 0.
    signature: 'asks a silent peer again at 5 s, doubling to the cap',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'B24n',
    why:
      '47-GAPS B24 re-ask ruling: an identify change from a definitely refused peer (it enrolled) brings ' +
      'one new ask. Without it the peer stays out of the DHT until it reconnects.',
    file: 'packages/libp2p/src/fabric-dht-gate.ts',
    find: '    if (!schedule.final) return\n    schedule.final = false\n',
    replace: '    if (true as boolean) return\n    schedule.final = false\n',
    caughtBy: ['packages/libp2p/src/fabric-dht-gate.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, `Tests  1 failed | 14 passed (15)`, `expected [] to strictly equal [ 'joiner' ]`. Restored by the surgical inverse; `cmp` exit 0.
    signature: 'asks a definitely refused peer once more on an identify change, and not on the first identify of a connection',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'B24o',
    why:
      '47-GAPS B24 re-ask ruling: the first identify on a connection is not a change. Without the ' +
      'filter every connection costs a definitely refused peer a second ask.',
    file: 'packages/libp2p/src/fabric-dht-gate.ts',
    find: '    if (connectionId !== undefined && schedule.fresh.delete(connectionId)) return\n',
    replace: '    if (connectionId !== undefined && false && schedule.fresh.delete(connectionId)) return\n',
    caughtBy: ['packages/libp2p/src/fabric-dht-gate.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, `Tests  1 failed | 14 passed (15)`, `expected [ 'joiner', 'joiner' ] to strictly equal [ 'joiner' ]`. Restored by the surgical inverse; `cmp` exit 0.
    signature: 'asks a definitely refused peer once more on an identify change, and not on the first identify of a connection',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'B24p',
    why:
      '47-GAPS B24 re-ask ruling: expiry is re-checked when the certificate stops being valid, on one ' +
      'timer from `expiresAt`. Without it a lapsed peer stays in the routing table until a sweep.',
    file: 'packages/libp2p/src/fabric-dht-gate.ts',
    find: '    schedule.expiry = setTimeout(() => this.#expired(schedule, verdict.until), wait)\n',
    replace: '    schedule.expiry = setTimeout(() => {}, wait)\n',
    caughtBy: ['packages/libp2p/src/fabric-dht-gate.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, `Tests  1 failed | 14 passed (15)`, `expected [] to strictly equal [ 60000 ]`. Restored by the surgical inverse; `cmp` exit 0.
    signature: 'takes an admitted peer out of the routing table at the expiresAt of its certificate, and asks it once',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'B24q',
    why:
      '47-GAPS B24 re-ask ruling: a new connection to a refused peer resets the refusal and asks once, ' +
      'past `FINAL`. Without it the verifier, which keeps its verdict across a second connection, never asks.',
    file: 'packages/libp2p/src/fabric-dht-gate.ts',
    find: '    if (verdict !== \'refused\') return\n    membership.reconsider(id)\n',
    replace: '    if (true as boolean) return\n    membership.reconsider(id)\n',
    caughtBy: ['packages/libp2p/src/fabric-dht-gate.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, `Tests  1 failed | 14 passed (15)`, `expected [] to strictly equal [ 'stranger' ]`. Restored by the surgical inverse; `cmp` exit 0.
    signature: 'asks a definitely refused peer once more when a further connection to it opens',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'B24r',
    why:
      '47-GAPS B24 re-ask ruling on the Node tier: the factory hands the gate its libp2p events. Without ' +
      'them a definite refusal stands for the life of the gate, whatever connects.',
    file: 'packages/node/src/fabric-node.ts',
    find: '            events: libp2p,\n',
    replace: '            events: undefined,\n',
    caughtBy: ['packages/node/src/fabric-dht-gate.node.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, `Tests  1 failed | 1 passed (2)`, `no new ask after a second connection opened: expected { ok: false, … } not to be { ok: false, … }`. Restored by the surgical inverse; `cmp` exit 0.
    signature: 'asks a definitely refused peer once more when a further connection to it opens, and not before',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'B24s',
    why:
      '47-GAPS B24 re-ask ruling on the tab tier: the factory hands the gate its libp2p events.',
    file: 'packages/browser/src/browser-node.ts',
    find: '            events: libp2p,\n',
    replace: '            events: undefined,\n',
    caughtBy: ['packages/browser/src/fabric-dht-gate.browser.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, three failed, one per engine, `expected +0 to be 1`. Restored by the surgical inverse; `cmp` exit 0.
    signature: 'hands the gate the tab’s connection, disconnect and identify events, and an open tab has no gate to hand them to',
    signatureSource: 'test-title',
    project: 'browser',
  },
  {
    id: 'B24t',
    why:
      '47-GAPS B24 re-ask ruling: `PeerVerifier.dhtVerdict` reads silence (`unreachable`) and a clock ' +
      '(`expired`, `not-yet-valid`) as not definite. Without it one destroyed first ask is held final.',
    file: 'packages/libp2p/src/peer-verifier.ts',
    find: '    return { kind: \'refused\', definite: !NOT_DEFINITE.has(settled.failure.kind) }\n',
    replace: '    return { kind: \'refused\', definite: true }\n',
    caughtBy: ['packages/node/src/peer-verifier.node.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, `Tests  1 failed | 32 passed (33)`, `expected { kind: 'refused', definite: true } to strictly equal { kind: 'refused', definite: false }`. Restored by the surgical inverse; `cmp` exit 0.
    signature: 'reads no certificate as definite, a timed-out ask as not, and an acceptance with its expiresAt',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'B24u',
    why:
      '47-GAPS B24 re-ask ruling: `PeerVerifier.reconsider` asks past `FINAL` and the floor. Routed ' +
      'through `reask` instead, a definite refusal can never be asked again on any event.',
    file: 'packages/libp2p/src/peer-verifier.ts',
    find: '    if (this.#stopped || this.#trustedIssuers.size === 0) return\n    this.#inFlight.delete(peerId)\n    void this.verify(peerId)\n',
    replace: '    if (this.#stopped || this.#trustedIssuers.size === 0) return\n    this.reask(peerId)\n',
    caughtBy: ['packages/node/src/peer-verifier.node.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, `Tests  1 failed | 32 passed (33)`, `timed out waiting for the reconsidered ask`. Restored by the surgical inverse; `cmp` exit 0.
    signature: 'asks a peer whose refusal cannot change again when reconsidered, once per call, and no more',
    signatureSource: 'test-title',
    project: 'node',
  },
  // 47-GAPS B25: a visitor enrolling while the tab is slow. Each plant observed by hand
  // 2026-11-23 with the planted text shown, EXIT=1; restored by the surgical inverse, `cmp` 0.
  {
    id: 'B25a',
    why:
      '47-GAPS B25: `#enrol` waits for the start in flight and restarts on `appliedToRunningNode`. ' +
      'Reading only `activity()`, a start that read the old decision comes up unenrolled and is ' +
      'never restarted, so the tab holds no certificate.',
    file: 'packages/browser/demo/index.html',
    find:
      '          if (startInFlight !== null) await startInFlight\n' +
      '          if (window.o2.activity() !== null\n' +
      '            && !(await window.o2.enrolmentOffer()).appliedToRunningNode) {\n',
    replace: '          if (window.o2.activity() !== null) {\n',
    caughtBy: ['packages/node/src/visitor-enrolment.e2e.test.ts'],
    // Observed: `Tests  1 failed | 12 skipped (13)`, `expected undefined to be '8452c7ea…'`
    // after `Matcher did not succeed in time`.
    signature: 'enrols a tab whose start was still in flight when #enrol was pressed',
    signatureSource: 'test-title',
    project: 'e2e',
  },
  {
    id: 'B25b',
    why:
      '47-GAPS B25: a tab asks its relays again after `serveAgent`. Without it, a gated relay that ' +
      'refused the RESERVE sent before the tab could answer `records` never holds the tab.',
    file: 'packages/browser/src/browser-node.ts',
    find: '    if (certificate !== null && relayPeerIds.length > 0) {\n      void relayReask.reask(',
    replace: '    if (relayPeerIds.length < 0) {\n      void relayReask.reask(',
    caughtBy: ['packages/node/src/visitor-enrolment.e2e.test.ts'],
    // Observed: `Tests  1 failed | 12 skipped (13)`, `timed out waiting for the --admit-issuer
    // seed to advertise the enrolled tab 12D3KooW…`.
    signature: 'admits a tab whose enrolment outlasted the relay admission deadline',
    signatureSource: 'test-title',
    project: 'e2e',
  },
  {
    id: 'B25c',
    why:
      '47-GAPS B25: when another relay took the one discovered slot, the re-ask asks as ' +
      '`configured`. Without it the relay the tab was told to use never holds it.',
    file: 'packages/libp2p/src/relay-reask.ts',
    find: '        if (first.name === HAD_ENOUGH) return configured()\n',
    replace: '',
    caughtBy: ['packages/libp2p/src/relay-reask.test.ts'],
    // Observed: `Tests  1 failed | 6 passed (7)`, `expected 'held-on-second-ask' to be 'held-as-configured'`.
    signature: 'asks as configured when another relay took the one discovered slot',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'B25d',
    why:
      '47-GAPS B25: each re-ask is bounded. Unbounded, an ask queued behind a reservation that ' +
      'filled the last slot never settles (`reserveQueue.clear()` drops it unsettled), and the ' +
      'relay is never asked as `configured`.',
    file: 'packages/libp2p/src/relay-reask.ts',
    find: '      bound,\n    ])',
    replace: '    ])',
    caughtBy: ['packages/libp2p/src/relay-reask.test.ts'],
    // Observed: `Tests  1 failed | 6 passed (7)`, `Error: Test timed out in 5000ms.`
    signature: 'gives up on an ask that never settles, and goes on',
    signatureSource: 'test-title',
    project: 'node',
  },
  // 47-GAPS B26: a Node joiner whose enrolment outlasted a gated relay's deadline. Each plant
  // observed by hand 2026-11-23 with the planted text shown, EXIT=1; restored by the surgical
  // inverse, `cmp` 0.
  {
    id: 'B26a',
    why:
      '47-GAPS B26: `FabricNode.start` asks its relays again after `serveAgent`. Without it, a ' +
      'gated relay that refused the RESERVE sent before enrolment finished never holds the joiner.',
    file: 'packages/node/src/fabric-node.ts',
    find: '    if (certificate !== null && relayPeerIds.length > 0) {\n      void relayReask.reask(',
    replace: '    if (certificate !== null && relayPeerIds.length < 0) {\n      void relayReask.reask(',
    caughtBy: ['packages/node/src/enrol-through-a-closed-door.node.test.ts'],
    // Observed: `Tests  2 failed | 1 passed | 4 skipped (7)`, `timed out waiting for the gated
    // relay to hold the enrolled joiner; observed {"reserved":[],...}`.
    signature: 'reserves the joiner on the gated relay once it holds a certificate',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'B26b',
    why:
      '47-GAPS B26: the re-ask runs only with a certificate held. Without the guard, a node that ' +
      'has nothing new to show sends a gated relay another RESERVE.',
    file: 'packages/node/src/fabric-node.ts',
    find: '    if (certificate !== null && relayPeerIds.length > 0) {\n      void relayReask.reask(',
    replace: '    if (relayPeerIds.length > 0) {\n      void relayReask.reask(',
    caughtBy: ['packages/node/src/enrol-through-a-closed-door.node.test.ts'],
    // Observed: `Tests  1 failed | 1 passed | 5 skipped (7)`, `the gate being asked about the
    // uncertified joiner only once stopped holding after 0ms`.
    signature: 'does not ask a refusing relay again for a joiner that holds no certificate',
    signatureSource: 'test-title',
    project: 'node',
  },
  // 47-GAPS B28: the browser lane's cold worker start inside the task deadline. Observed by
  // hand 2026-11-24 with the planted text shown, EXIT=1; restored by the surgical inverse,
  // `cmp` 0.
  {
    id: 'B28a',
    why:
      '47-GAPS B28: this file\'s tabs run under a deadline above a worker\'s start-up, which the ' +
      'deadline counts. Below it, a worker that starts slowly under load gets the task refused ' +
      'as `execution exceeded`, and a case about network reach reads a timeout.',
    file: 'packages/browser/src/network-reach-composition.browser.test.ts',
    find: 'const WORKER_START_TOLERANT_DEADLINE_MS = 45_000\n',
    replace: 'const WORKER_START_TOLERANT_DEADLINE_MS = 600\n',
    caughtBy: ['packages/browser/src/network-reach-composition.browser.test.ts'],
    // Observed: `Tests  3 failed | 69 skipped (72)`, `refused: execution exceeded 600ms on
    // 12D3KooW…: expected false to be true`, on each of the three engines. Re-run 2026-11-24
    // after 47-GAPS B32 named the reason: `Tests  3 failed | 69 passed (72)`, `refused: worker
    // did not start within 600ms on 12D3KooW…`, caught.
    signature: 'allows for a slow worker start: the deadline counts it, and the file deadline covers it',
    signatureSource: 'test-title',
    project: 'browser',
  },
  // 47-GAPS B29: one refused RESERVE recorded once. Observed by hand 2026-11-24 with the
  // planted text shown, EXIT=1; restored by the surgical inverse, `cmp` 0.
  {
    id: 'B29a',
    why:
      '47-GAPS B29: `ReservationWatcher` records a failure only from the line libp2p logs where ' +
      'it throws it. Classifying every line counts the same Error again at each catch on the way ' +
      'up: three refusals for one refused RESERVE.',
    file: 'packages/node/src/reservation-watch.ts',
    find: '      const failure = classifyReservationFailure(formatter)\n',
    replace: '      const failure = classifyReservationFailure(message)\n',
    caughtBy: ['packages/node/src/enrol-through-a-closed-door.node.test.ts'],
    // Observed: `Tests  1 failed | 7 skipped (8)`, `one refusal recorded per RESERVE the gate
    // refused: expected { refusals: 3, consulted: 1 } to deeply equal { refusals: 1, consulted: 1 }`.
    signature: 'does not ask a refusing relay again for a joiner that holds no certificate',
    signatureSource: 'test-title',
    project: 'node',
  },
  // 47-GAPS B30: a node stopped while its relay re-ask was in flight. Each plant observed by
  // hand 2026-11-24 with the planted text shown, EXIT=1; restored by the surgical inverse,
  // `cmp` 0. The browser tier's matching call (`browser-node.ts` `stop`) has no entry: with it
  // removed the whole `browser` lane stayed green (`Tests  8343 passed`), because no browser
  // spec holds a live relay. Recorded in 47-GAPS B30.
  {
    id: 'B30a',
    why:
      '47-GAPS B30: `FabricNode.stop` stops the relay re-ask first. Without it, an ask queued ' +
      'behind another relay\'s RESERVE is dropped unsettled by the transport\'s stop and holds ' +
      'its 10 s timer past the stop, keeping a Node process alive.',
    file: 'packages/node/src/fabric-node.ts',
    // Re-anchored 2026-11-24: 47-GAPS B34 put its release loop between these two lines.
    find: '    this.#relayReask.stop()\n    // 47-GAPS B34: what the start armed last',
    replace: '    // 47-GAPS B34: what the start armed last',
    caughtBy: ['packages/node/src/enrol-through-a-closed-door.node.test.ts'],
    // Observed: `Tests  1 failed | 7 skipped (8)`, `the stopped node still holds re-ask timers:
    // expected { liveReaskTimers: 1, …(1) } to deeply equal { liveReaskTimers: +0, …(1) }`.
    signature: 'releases every re-ask timer when it stops',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'B30b',
    why:
      '47-GAPS B30: `RelayReask.stop` settles an ask still pending. Without it the ask waits ' +
      'out its bound, and its timer, after the node stopped.',
    file: 'packages/libp2p/src/relay-reask.ts',
    find: '    onStop = () => {\n      resolve(stopped)\n    }\n',
    replace: '    onStop = () => {\n      void stopped\n    }\n',
    caughtBy: ['packages/libp2p/src/relay-reask.test.ts', 'packages/node/src/enrol-through-a-closed-door.node.test.ts'],
    // Observed: `Tests  2 failed | 2 passed | 13 skipped (17)`, `Error: Test timed out in
    // 5000ms.` (the unit case) and `liveReaskTimers: 1` (the node case).
    signature: 'settles an ask still pending when stopped, and asks nothing more',
    signatureSource: 'test-title',
    project: 'node',
  },
  // 47-GAPS B32, orchestrator ruling delegated by the owner 2026-11-24: a task whose thread did
  // not start before the deadline is refused with its own reason, not as `execution exceeded`.
  // Each plant observed by hand 2026-11-24 with the planted text shown, EXIT=1; restored by the
  // surgical inverse, `cmp` 0.
  {
    id: 'B32a',
    why:
      '47-GAPS B32: at the deadline the executor reads whether the thread started. Without it a ' +
      'worker that never started is refused as `execution exceeded`, the reason a guest that ' +
      'overran gets, and a requestor reads the module as at fault for a slow start-up.',
    file: 'packages/core/src/executor/worker-executor.ts',
    find: '    const started = this.#startedThreads.has(thread)\n',
    replace: '    const started = true\n',
    caughtBy: ['packages/core/src/executor/worker-executor.test.ts', 'packages/node/src/execution-deadline.node.test.ts'],
    // Observed: `Tests  2 failed | 29 passed (31)`, `+   "reason": "execution exceeded 40ms on
    // server-7"` (the unit case) and `"execution exceeded 300ms on node"` (the real thread).
    signature: 'refuses a task whose thread never said it started, with its own reason',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'B32b',
    why:
      '47-GAPS B32: the tab\'s thread adapter routes the worker\'s start report to `onStart`. ' +
      'Without it every tab thread counts as started when posted to, and a worker that never ' +
      'started is refused as an overrun again.',
    file: 'packages/browser/src/dom-thread.ts',
    find: '    onStart: (handler: () => void) => {\n',
    replace: '    onStartDropped: (handler: () => void) => {\n',
    caughtBy: ['packages/browser/src/network-reach-composition.browser.test.ts'],
    // Observed: `Tests  3 failed | 99 passed (102)`, `+   "reason": "execution exceeded 300ms on
    // 12D3KooW…"` on each of the three engines.
    signature: 'allows for a slow worker start: the deadline counts it, and the file deadline covers it',
    signatureSource: 'test-title',
    project: 'browser',
  },
  {
    id: 'B32c',
    why:
      '47-GAPS B32: the Node thread entry reports its start before it can run a guest. Without ' +
      'the report a guest that spins on a fresh thread reads as a thread that never started, ' +
      'and a looping module escapes the reason that names it.',
    file: 'packages/node/src/task-executor.worker-thread.ts',
    find: '  port.postMessage(THREAD_STARTED)\n',
    replace: '',
    caughtBy: ['packages/node/src/execution-deadline.node.test.ts'],
    // Observed: `Tests  1 failed | 3 passed (4)`, `+   "reason": "worker did not start within
    // 3000ms on node"` on the first control. Re-pointed 2026-11-24 to a control with no
    // deadline: `Tests  1 failed | 3 passed (4)`, `the thread never reported its start while its
    // guest spun: expected false to be true`.
    signature: 'reports its start on a cold thread whose guest spins',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'B32d',
    why:
      '47-GAPS B32: the tab\'s thread entry reports its start before it can run a guest. Without ' +
      'the report a guest that spins on a fresh worker reads as a worker that never started, ' +
      'and a looping module escapes the reason that names it.',
    file: 'packages/browser/src/task-executor.worker.ts',
    find: '  self.postMessage(THREAD_STARTED)\n',
    replace: '',
    caughtBy: ['packages/browser/src/worker-executor.browser.test.ts'],
    // Observed: `Tests  3 failed`, `expected 'worker did not start within 600ms on …' to match
    // /exceeded \d+ms/`, on each of the three engines. Re-pointed 2026-11-24 (47-GAPS B33): the
    // spin case now starts its worker before the clock, so it would read this plant only by its
    // own timeout (observed: `Test timed out in 60000ms`). Re-pointed again the same day to the
    // cold-worker spin control, which holds what the spin case no longer does: observed `the
    // worker never reported its start while its guest spun: expected false to be true`, and
    // `expected [ 'answer true' ] to strictly equal [ 'started', 'answer true' ]` beside it, on
    // each of the three engines.
    signature: 'reports its start on a cold worker whose guest spins',
    signatureSource: 'test-title',
    project: 'browser',
  },
  // 47-GAPS B34: `stop()` releases what `start` armed after it built the node. Each plant
  // observed by hand 2026-11-24 with the planted text shown, EXIT=1; restored by the surgical
  // inverse, `cmp` 0.
  {
    id: 'B34a',
    why:
      '47-GAPS B34: `FabricNode.stop` runs the releases `start` armed last. Without it a stopped ' +
      'node keeps its certificate renewal timer, which fires later and renews over a stopped ' +
      'endpoint, and its `peer:identify` listeners.',
    file: 'packages/node/src/fabric-node.ts',
    find: '    for (const release of this.#armedByStart.splice(0)) release()\n',
    replace: '    void this.#armedByStart\n',
    caughtBy: ['packages/node/src/enrol-through-a-closed-door.node.test.ts'],
    // Observed: `Tests  1 failed | 8 skipped (9)`, `before stop {"renewalTimers":1,"joiner":3,
    // "door":2}: expected { Object (renewalTimers, joiner, ...) } to deeply equal`.
    signature: 'holds no renewal timer and no peer-arrival listener after stop',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'B34b',
    why:
      '47-GAPS B34: `BrowserNode.stop` runs the releases `start` armed last. Without it a stopped ' +
      'tab keeps its certificate renewal timer and its `peer:identify` listeners.',
    file: 'packages/browser/src/browser-node.ts',
    find: '    for (const release of this.#armedByStart.splice(0)) release()\n',
    replace: '    void this.#armedByStart\n',
    caughtBy: ['packages/browser/src/network-reach-composition.browser.test.ts'],
    // Observed: `Tests  3 failed`, `before stop {"renewalTimers":1,"listeners":3}: expected {
    // renewalTimers: 1, listeners: 3 } to deeply equal { renewalTimers: +0, listeners: +0 }`, on
    // each of the three engines.
    signature: 'holds no renewal timer and no peer-arrival listener after stop',
    signatureSource: 'test-title',
    project: 'browser',
  },
  // 47-GAPS B33: the spin case's worker started before the deadline's clock. Observed by hand
  // 2026-11-24 with the planted text shown, EXIT=1; restored by the surgical inverse, `cmp` 0.
  {
    id: 'B33a',
    why:
      '47-GAPS B33: the spin case hands the executor a worker that has started, with its start ' +
      'report replayed. Without the replay the executor reads the thread as never started and ' +
      'the case cannot say whether a spinning guest was killed by the deadline.',
    file: 'packages/browser/src/worker-executor.browser.test.ts',
    find: "      if (type === 'message') queueMicrotask(() => listener(new MessageEvent('message', { data: THREAD_STARTED })))\n",
    replace: '      void THREAD_STARTED\n',
    caughtBy: ['packages/browser/src/worker-executor.browser.test.ts'],
    // Observed: `Tests  3 failed | 27 passed (30)`, `expected 'worker did not start within 600ms
    // on …' to match /exceeded \d+ms/`, on each of the three engines.
    signature: 'fails a real spinning guest on time and computes again on the replacement thread',
    signatureSource: 'test-title',
    project: 'browser',
  },
  // 47-GAPS B36: a task that waited in the queue past its deadline, its guest never run, is
  // refused as `queued past deadline <n>ms`, not as an overrun. Each plant observed by hand
  // 2026-11-24 with the planted text shown, EXIT=1; restored by the surgical inverse, `cmp` 0.
  {
    id: 'B36a',
    why:
      '47-GAPS B36: a task that could not get a thread is marked as having waited. Without the ' +
      'mark the tail drained at the head\'s expiry reads `worker did not start`, and nothing says ' +
      'its budget went on the queue.',
    file: 'packages/core/src/executor/worker-executor.ts',
    find: '      if (waiting !== undefined) waiting.queued = true\n',
    replace: '      void waiting\n',
    caughtBy: ['packages/core/src/executor/worker-executor.test.ts', 'packages/node/src/execution-deadline.node.test.ts'],
    // Observed: `Tests  2 failed | 32 passed (34)`, `+   "reason": "worker did not start within
    // 40ms on server-7"` (the unit case) and `"worker did not start within 300ms on node"`.
    signature: 'refuses a queued task whose thread never started as queued, not as an overrun',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'B36b',
    why:
      '47-GAPS B36: at the deadline the executor reads the mark for a task whose thread did not ' +
      'start. Without the read a waited task gets the start reason, on a real thread too.',
    file: 'packages/core/src/executor/worker-executor.ts',
    find: '        : waiting.queued\n',
    replace: '        : false\n',
    caughtBy: ['packages/node/src/execution-deadline.node.test.ts', 'packages/core/src/executor/worker-executor.test.ts'],
    // Observed: `Tests  2 failed | 32 passed (34)`, `+   "reason": "worker did not start within
    // 300ms on node"` (the real thread) and the same text at 40ms on the unit case.
    signature: 'refuses a task that waited for the only thread past its deadline as queued (47-GAPS B36)',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'B36c',
    why:
      '47-GAPS B36: a task that waited and whose thread started ran its guest, so it is still an ' +
      'overrun. Without the started read first, a guest that spun after a wait gets the ' +
      'non-blaming queued reason.',
    file: 'packages/core/src/executor/worker-executor.ts',
    find: '      reason: started\n',
    replace: '      reason: started && !waiting.queued\n',
    caughtBy: ['packages/core/src/executor/worker-executor.test.ts'],
    // Observed: `Tests  2 failed | 27 passed (29)`, `+   "reason": "queued past deadline 40ms on
    // server-7"`, on the control and on the pool's queued-budget case.
    signature: 'still refuses a queued task whose thread started as an overrun',
    signatureSource: 'test-title',
    project: 'node',
  },
  // 47-GAPS B35: the two Stop cases run on a worker that has started, so the guest spins when
  // Stop lands. One plant, a Stop that kills only threads which have not started, signed once
  // per case. Observed by hand 2026-11-24, EXIT=1; restored by the surgical inverse, `cmp` 0.
  // On the cases before B35 the same plant left `leaves the main thread responsive throughout`
  // green on all three engines (it asserted nothing after Stop), and the first case caught it
  // only because its cold worker started inside 250 ms on a quiet host.
  {
    id: 'B35a',
    why:
      '47-GAPS B35: Stop takes away a thread whose guest is running. Without it the spinning ' +
      'thread stays live after Stop, which a case on a cold worker cannot see.',
    file: 'packages/core/src/executor/worker-executor.ts',
    find: "    for (const thread of [...this.#live]) this.#discardThread(thread, 'executor stopped')\n",
    replace: "    for (const thread of [...this.#live]) if (!this.#startedThreads.has(thread)) this.#discardThread(thread, 'executor stopped')\n",
    caughtBy: ['packages/browser/src/worker-executor.browser.test.ts'],
    // Observed: `Tests  9 failed | 27 passed (36)`, `expected true to be false` on
    // `threadAlive`, three cases on each of the three engines.
    signature: 'ends a task that would otherwise never end',
    signatureSource: 'test-title',
    project: 'browser',
  },
  {
    id: 'B35b',
    why:
      '47-GAPS B35: the same plant, read by the responsiveness case, which now asserts the ' +
      'outcome and the thread after Stop.',
    file: 'packages/core/src/executor/worker-executor.ts',
    find: "    for (const thread of [...this.#live]) this.#discardThread(thread, 'executor stopped')\n",
    replace: "    for (const thread of [...this.#live]) if (!this.#startedThreads.has(thread)) this.#discardThread(thread, 'executor stopped')\n",
    caughtBy: ['packages/browser/src/worker-executor.browser.test.ts'],
    // Observed: `Stop must take the spinning thread away: expected true to be false`, on each
    // of the three engines.
    signature: 'leaves the main thread responsive throughout',
    signatureSource: 'test-title',
    project: 'browser',
  },
  // 47-GAPS B23, owner ruling 2026-11-23: the hosted runtime's name and version in the usage
  // telemetry, length-capped, with the disclosure updated. Each plant observed by hand
  // 2026-11-23 with the planted text shown, EXIT=1; restored by the surgical inverse, `cmp` true.
  {
    id: 'B23a',
    why:
      '47-GAPS B23: the funnel carries a runtime name cut to 15 characters. Without the cut the ' +
      'sender sends up to the 128 that hello admits, and the collector refuses the whole report, ' +
      'so a long-named runtime is never counted.',
    file: 'packages/net/src/funnel-schema.ts',
    find: 'const runtimeName = provider.name.slice(0, FUNNEL_RUNTIME_NAME_MAX_CHARS)',
    replace: 'const runtimeName = provider.name',
    caughtBy: ['packages/net/src/funnel-schema.test.ts'],
    // Observed: `Tests  1 failed | 26 passed (27)`, `expected 'nnnn…' to be 'nnnn…'`.
    signature: 'cuts an over-long name and version to exactly the cap',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'B23b',
    why: '47-GAPS B23: the same cut for the runtime version, at 15 characters.',
    file: 'packages/net/src/funnel-schema.ts',
    find: 'const runtimeVersion = provider.version.slice(0, FUNNEL_RUNTIME_VERSION_MAX_CHARS)',
    replace: 'const runtimeVersion = provider.version',
    caughtBy: ['packages/net/src/funnel-schema.test.ts'],
    // Observed: `Tests  1 failed | 26 passed (27)`, `expected 'vvvv…' to be 'vvvvvvvvvvvvvvv'`.
    signature: 'cuts an over-long name and version to exactly the cap',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'B23c',
    why:
      '47-GAPS B23: the runtime report carries the name and version. Without them the report ' +
      'says a runtime was hosted and not which, and the collector refuses it.',
    file: 'packages/browser/src/funnel-reporter.ts',
    find: "return this.#offer({ kind: 'runtime', population: this.#population, ...label })",
    replace: "return this.#offer({ kind: 'runtime', population: this.#population } as FunnelReport)",
    caughtBy: ['packages/browser/src/funnel-reporter.test.ts'],
    // Observed: `Tests  2 failed`, `expected [ { kind: 'runtime', …(1) } ] to deeply equal
    // [ { kind: 'runtime', …(3) } ]`.
    signature: 'sends a runtime report with exactly the four fields, and no stage, hour or class',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'B23d',
    why:
      '47-GAPS B23: a runtime recorded after the page wired its telemetry reaches the observer. ' +
      'Without this loop only the replay runs, and every runtime that says hello later is missing ' +
      'from the funnel.',
    file: 'packages/net/src/host-runtime.ts',
    find: '    for (const observer of this.#observers) observer({ name: provider.name, version: provider.version })\n',
    replace: '',
    caughtBy: ['packages/net/src/host-runtime-protocol.test.ts'],
    // Observed: `Tests  1 failed | 25 passed (26)`, `expected [ 'early@1' ] to deeply equal
    // [ 'early@1', 'late@2' ]`.
    signature: 'tells an observer the providers already recorded, then each new one once (47-GAPS B23)',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'B23e',
    why: "47-GAPS B23 on the tab tier, as B23d is the unit's: a real hello through a real tab reaches the reporter's send port.",
    file: 'packages/net/src/host-runtime.ts',
    find: '    for (const observer of this.#observers) observer({ name: provider.name, version: provider.version })\n',
    replace: '',
    caughtBy: ['packages/browser/src/host-runtime.browser.test.ts'],
    // Observed: `Tests  3 failed`, one per engine, `expected [] to deeply equal
    // [ { kind: 'runtime', …(3) } ]`.
    signature: '47-GAPS B23 - the hello name and version reach the funnel, capped, as the demo wires them',
    signatureSource: 'test-title',
    project: 'browser',
  },
  {
    id: 'B23f',
    why:
      '47-GAPS B23: runtime names are not a closed list, so byRuntime is bounded by a cap. Without ' +
      'the cap the map grows with every new name, and the record ceiling stops being a bound.',
    file: 'packages/cloudflare/src/funnel-journal.ts',
    find: 'const key = pair in byRuntime || distinct < FUNNEL_RUNTIME_KEYS_MAX ? pair : FUNNEL_RUNTIME_OVERFLOW_KEY',
    replace: 'const key = pair in byRuntime || distinct >= 0 ? pair : FUNNEL_RUNTIME_OVERFLOW_KEY',
    caughtBy: ['packages/cloudflare/src/funnel-journal.test.ts'],
    // Observed: `Tests  1 failed | 18 passed (19)`, `expected 1 to be undefined`.
    signature: 'folds a new pair past the cap into the overflow cell, and never evicts',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'B23g',
    why:
      '47-GAPS B23: the collector refuses a runtime label over its cap. Without the length check ' +
      'a sender that does not cut can bank a label of any length.',
    file: 'packages/net/src/funnel-schema.ts',
    find: "return typeof value === 'string' && value.length <= max && RUNTIME_LABEL_PATTERN.test(value)",
    replace: "return typeof value === 'string' && max > 0 && RUNTIME_LABEL_PATTERN.test(value)",
    caughtBy: ['packages/net/src/funnel-schema.test.ts'],
    // Observed: `Tests  1 failed | 26 passed (27)`, `expected { kind: 'runtime', …(3) } to be null`.
    signature: 'the collector refuses a runtime report over the cap, outside the alphabet, or incomplete',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'B23h',
    why:
      '47-GAPS B23: the disclosure names the runtime name and its cap. Without the cap a visitor ' +
      'is not told how much of a self-declared name leaves the device.',
    file: 'packages/browser/src/disclosure.ts',
    find: '`the runtime name, cut to ${String(FUNNEL_RUNTIME_NAME_MAX_CHARS)} characters, and the ` +',
    replace: '`the runtime name, and the ` +',
    caughtBy: ['packages/node/src/disclosure-four-elements.node.test.ts'],
    // Observed: `Tests  1 failed | 8 passed (9)`, `expected 'Six named steps …' to contain
    // 'the runtime name, cut to 15 characters'` (observed at the first cap, 32; re-run at 15).
    signature: 'RUN-04: the counted record is enumerated, closed, and says what it does not hold',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'B23i',
    why:
      '47-GAPS B23: the deployed object holds a record banked before byRuntime existed. Without ' +
      'this default the next deploy throws on that record and the funnel stops banking.',
    file: 'packages/cloudflare/src/funnel-journal.ts',
    find: "byRuntime: source['byRuntime'] === undefined ? {} : readCells(source, 'byRuntime'),",
    replace: "byRuntime: readCells(source, 'byRuntime'),",
    caughtBy: ['packages/cloudflare/src/funnel-journal.test.ts'],
    // Observed: `Tests  1 failed | 18 passed (19)`, MalformedFunnelJournalError.
    signature: 'reads a record banked before 2026-11-23, which has no byRuntime map, and banks onto it',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'B23j',
    why:
      '47-GAPS B23: the caps are 15 so that no admissible runtime label is identifier-shaped by ' +
      "the store's own scan (16 hex or 22 base64url). At 16 a runtime can name its version with " +
      "a 16-hex handle, it is banked, and the disclosure's no-identifier claim is false.",
    file: 'packages/net/src/funnel-schema.ts',
    find: 'export const FUNNEL_RUNTIME_VERSION_MAX_CHARS = 15',
    replace: 'export const FUNNEL_RUNTIME_VERSION_MAX_CHARS = 16',
    caughtBy: ['packages/cloudflare/src/funnel-collector.e2e.test.ts'],
    // Observed by hand 2026-11-23: EXIT=1, `Tests  1 failed | 6 passed (7)`, `an identifier-shaped
    // run is in the funnel record … expected '0123456789abcdef' to be null`. Restored by the
    // surgical inverse; `cmp` true.
    signature: 'holds no IP address and no cross-session identifier — every key, every byte',
    signatureSource: 'test-title',
    project: 'e2e',
  },
  {
    id: 'PSL1',
    why:
      '47-GAPS B2: an exception rule (`!www.ck`) is what keeps a name under a wildcard rule registrable. Without it the check refuses `www.ck`, a grant the operator\'s list allows.',
    file: 'packages/core/src/public-suffix.ts',
    find: '    if (rules.exception.has(labels.slice(i).join(\'.\')))',
    replace: '    if (false as boolean)',
    caughtBy: ['packages/core/src/public-suffix.test.ts'],
    // Observed by hand 2026-11-23 EXIT=1, `Tests  2 failed | 5 passed (7)`, `expected 'www.ck' to be 'ck'`. Restored by the surgical inverse; `cmp` 0.
    signature: 'reads wildcard and exception rules: *.ck makes foo.ck a suffix, !www.ck makes www.ck registrable',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'PSL2',
    why:
      '47-GAPS B2: a wildcard rule (`*.ck`) makes every name one label under it a public suffix. Without it `foo.ck` reads as registrable, and a grant of it, which spans every `*.foo.ck` registrant, is accepted.',
    file: 'packages/core/src/public-suffix.ts',
    find: 'if (i + 1 < labels.length && rules.wildcard.has(',
    replace: 'if (false as boolean && rules.wildcard.has(',
    caughtBy: ['packages/core/src/public-suffix.test.ts'],
    // Observed by hand 2026-11-23 EXIT=1, `Tests  2 failed | 5 passed (7)`, `expected 'ck' to be 'foo.ck'`. Restored by the surgical inverse; `cmp` 0.
    signature: 'reads wildcard and exception rules: *.ck makes foo.ck a suffix, !www.ck makes www.ck registrable',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'PSL3',
    why:
      '47-GAPS B2: the case the gap names. Without this branch a grant of `*.co.uk` (every registrable domain under `co.uk`) is accepted with the check on.',
    file: 'packages/core/src/public-suffix.ts',
    find: '  if (publicSuffixOf(rules, base) === base) {',
    replace: '  if (false as boolean) {',
    caughtBy: ['packages/core/src/public-suffix.test.ts'],
    // Observed by hand 2026-11-23 EXIT=1, `Tests  3 failed | 4 passed (7)`, `expected null to be 'spans every registrable domain under …'`. Restored by the surgical inverse; `cmp` 0.
    signature: 'refuses a public suffix and a wildcard over one, and accepts a registrable domain and a wildcard under it',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'PSL4',
    why:
      '47-GAPS B2: an exact grant of a public suffix (`co.uk`, `github.io`). Without it the check accepts a grant naming a suffix itself.',
    file: 'packages/core/src/public-suffix.ts',
    find: '    return publicSuffixOf(rules, pattern) === pattern ?',
    replace: '    return (false as boolean) ?',
    caughtBy: ['packages/core/src/public-suffix.test.ts'],
    // Observed by hand 2026-11-23 EXIT=1, `Tests  4 failed | 3 passed (7)`, `expected null to be 'is a public suffix in the operator\'s…'`. Restored by the surgical inverse; `cmp` 0.
    signature: 'refuses a public suffix and a wildcard over one, and accepts a registrable domain and a wildcard under it',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'PSL5',
    why:
      '47-GAPS B2: a wildcard over a registrable name with a listed suffix under it (`*.hosting.example` beside `user.hosting.example`) spans more than one registrable domain. Without this scan it is accepted.',
    file: 'packages/core/src/public-suffix.ts',
    find: '    if (name.endsWith(under)) {',
    replace: '    if (false as boolean) {',
    caughtBy: ['packages/core/src/public-suffix.test.ts'],
    // Observed by hand 2026-11-23 EXIT=1, `Tests  1 failed | 6 passed (7)`, `expected null to be 'spans more than one registrable domai…'`. Restored by the surgical inverse; `cmp` 0.
    signature: 'refuses a wildcard with a listed suffix under it, a U-label rule by its A-label, and a single label',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'PSL6',
    why:
      '47-GAPS B2: a list with no rule (an empty file, a page of comments) would check only the implicit `*` rule while the operator believes the list is in force. Without this refusal it parses.',
    file: 'packages/core/src/public-suffix.ts',
    find: '  if (normal.size + wildcard.size + exception.size === 0) {',
    replace: '  if (false as boolean) {',
    caughtBy: ['packages/core/src/public-suffix.test.ts'],
    // Observed by hand 2026-11-23 EXIT=1, `Tests  2 failed | 5 passed (7)`, `expected { ok: true, …(1) } to deeply equal { ok: false, line: +0, …(1) }`. Restored by the surgical inverse; `cmp` 0.
    signature: 'refuses a malformed list by line, and a list with no rule, never reading either as off',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'PSL7',
    why:
      '47-GAPS B2: the grant is the intersection over a chain\'s links. Reading link 0 alone refuses a chain whose onward link narrows `*.co.uk` to `example.co.uk`, which grants one registrable domain.',
    file: 'packages/core/src/public-suffix.ts',
    find: 'onward.reduce((set, link) => intersectHostPatterns(set, link.hosts ?? []), first?.hosts ?? [])',
    replace: '(first?.hosts ?? [])',
    caughtBy: ['packages/core/src/public-suffix.test.ts'],
    // Observed by hand 2026-11-23 EXIT=1, `Tests  1 failed | 6 passed (7)`, `expected { chain: +0, pattern: '*.co.uk', …(1) } to be null`. Restored by the surgical inverse; `cmp` 0.
    signature: 'checks each chain\'s granted set, the intersection over its links, and names the chain',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'PSL8',
    why:
      '47-GAPS B2: a real list holds U-label rules and grants hold A-labels. Without the conversion a U-label rule fails the canonical form and the operator\'s whole list is refused.',
    file: 'packages/core/src/public-suffix.ts',
    find: '    .map(aLabelOf)',
    replace: '    .map((label) => label)',
    caughtBy: ['packages/core/src/public-suffix.test.ts'],
    // Observed by hand 2026-11-23 EXIT=1, 6 of 7 failed, `fixture did not parse: "公司.cn" is not a rule: host "公司.cn" is not lower-case ASCII`. Restored by the surgical inverse; `cmp` 0.
    signature: 'reads every rule kind, both sections, U-labels as A-labels, and only up to the first whitespace',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'PSL9',
    why:
      '47-GAPS B2: the Node tier\'s start check. Without it a programmatic `reachGrants.publicSuffixList` is never read, and a node given a list starts with a `*.co.uk` grant.',
    file: 'packages/node/src/fabric-node.ts',
    find: '    if (suffixList !== undefined) refusePublicSuffixGrants(',
    replace: '    if (false as boolean) refusePublicSuffixGrants(',
    caughtBy: ['packages/node/src/reach-fetch.node.test.ts'],
    // Observed by hand 2026-11-23 (`-t "B2\\]"`): EXIT=1, `Tests  2 failed | 1 passed | 68 skipped (71)`, the start resolved where a rejection was expected (vitest printed `PrettyFormatPluginError` formatting the node). Restored by the surgical inverse; `cmp` 0.
    signature: '[47-GAPS B2] with a public-suffix list, refuses to start by name with a suffix grant and starts with a registrable domain',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'PSL10',
    why:
      '47-GAPS B2, the owner\'s "off by default": with no list the start must be the old start. Run unconditionally on a node with grants, the check refuses every such node.',
    file: 'packages/node/src/fabric-node.ts',
    find: '    if (suffixList !== undefined) refusePublicSuffixGrants(suffixList,',
    replace: '    if (options.reachGrants !== undefined) refusePublicSuffixGrants(suffixList ?? \'\',',
    caughtBy: ['packages/node/src/reach-fetch.node.test.ts'],
    // Observed by hand 2026-11-23 (`-t "B2\\]"`): EXIT=1, `Tests  1 failed | 2 passed | 68 skipped (71)`, `ReachSuffixConfigError: reachGrants.publicSuffixList holds no rule`. A first plant that ran it on every node failed the provider in `beforeAll` and named no case. Restored by the surgical inverse; `cmp` 0.
    signature: '[47-GAPS B2] off by default: with no public-suffix list a *.co.uk grant starts and offers reach as before',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'PSL11',
    why:
      '47-GAPS B2: the tab\'s start check, PSL9\'s rule. Without it a tab given a list starts with a `*.co.uk` grant.',
    file: 'packages/browser/src/browser-node.ts',
    find: '    if (suffixList !== undefined) refusePublicSuffixGrants(',
    replace: '    if (false as boolean) refusePublicSuffixGrants(',
    caughtBy: ['packages/browser/src/network-reach-composition.browser.test.ts'],
    // Observed by hand 2026-11-23 (`-t "B2\\]"`): EXIT=1, `Tests  3 failed | 3 passed | 63 skipped (69)`, one per engine, the start resolved. Restored by the surgical inverse; `cmp` 0.
    signature: '[47-GAPS B2] with a public-suffix list a tab refuses a suffix grant and a bad list by name, and starts with a registrable domain',
    signatureSource: 'test-title',
    project: 'browser',
  },
  {
    id: 'PSL12',
    why:
      '47-GAPS B2, "off by default" on the tab: PSL10\'s rule.',
    file: 'packages/browser/src/browser-node.ts',
    find: '    if (suffixList !== undefined) refusePublicSuffixGrants(suffixList,',
    replace: '    if (options.reachGrants !== undefined) refusePublicSuffixGrants(suffixList ?? \'\',',
    caughtBy: ['packages/browser/src/network-reach-composition.browser.test.ts'],
    // Observed by hand 2026-11-23 (`-t "B2\\]"`): EXIT=1, `Tests  3 failed | 3 passed | 63 skipped (69)`, `ReachSuffixConfigError: reachGrants.publicSuffixList holds no rule` on all three engines. Restored by the surgical inverse; `cmp` 0.
    signature: '[47-GAPS B2] off by default: a tab with a *.co.uk grant and no public-suffix list offers reach as before',
    signatureSource: 'test-title',
    project: 'browser',
  },
  {
    id: 'PSL13',
    why:
      '47-GAPS B2: the agent\'s refusal names the flags and exits 2. Without it the node start refuses the grant instead (exit 1, no flag named).',
    file: 'packages/node/src/bin/agent.ts',
    find: '  if (wide !== null) refuse(',
    replace: '  if (false as boolean) refuse(',
    caughtBy: ['packages/node/src/agent-handshake.node.test.ts'],
    // Observed by hand 2026-11-23 (`-t "B2\\]"`): EXIT=1, `Tests  1 failed | 7 skipped (8)`, `expected 'the agent exited early with 1: agent.…' to match /exited early with 2/`. Restored by the surgical inverse; `cmp` 0.
    signature: '[47-GAPS B2] --public-suffix-list is off by default, refuses a suffix grant and a bad list by name, and passes a registrable domain',
    signatureSource: 'test-title',
    project: 'agents',
  },
  {
    id: 'PSL14',
    why:
      '47-GAPS B2, "off by default" at the agent: without `--public-suffix-list` the grants go to the node as they are. Read unconditionally, an agent with `--reach-grants` alone exits 2.',
    file: 'packages/node/src/bin/agent.ts',
    find: '  if (suffixPath === undefined) return decoded.grants',
    replace: '  if (false as boolean) return decoded.grants',
    caughtBy: ['packages/node/src/agent-handshake.node.test.ts'],
    // Observed by hand 2026-11-23 (`-t "B2\\]"`): EXIT=1, `Tests  1 failed | 7 skipped (8)`, `expected 'the agent exited early with 2: agent.…' to be 'started configured'`. Restored by the surgical inverse; `cmp` 0.
    signature: '[47-GAPS B2] --public-suffix-list is off by default, refuses a suffix grant and a bad list by name, and passes a registrable domain',
    signatureSource: 'test-title',
    project: 'agents',
  },
  {
    id: 'PSL15',
    why:
      '47-GAPS B2: a list with no grants to check checks nothing. Without this refusal `--public-suffix-list` alone starts an agent that checks nothing.',
    file: 'packages/node/src/bin/agent.ts',
    find: '    if (suffixPath !== undefined) refuse(',
    replace: '    if (false as boolean) refuse(',
    caughtBy: ['packages/node/src/agent-handshake.node.test.ts'],
    // Observed by hand 2026-11-23 (`-t "B2\\]"`): EXIT=1, `Tests  1 failed | 7 skipped (8)`, `expected 'started none' to match /exited early with 2[\\s\\S]*--public-su…/`. Restored by the surgical inverse; `cmp` 0.
    signature: '[47-GAPS B2] --public-suffix-list is off by default, refuses a suffix grant and a bad list by name, and passes a registrable domain',
    signatureSource: 'test-title',
    project: 'agents',
  },
  {
    id: 'PSL16',
    why:
      '47-GAPS B2: a malformed list must stop the agent by name. Without this refusal the agent crashes on the unparsed list (exit 1, no line named).',
    file: 'packages/node/src/bin/agent.ts',
    find: '  if (!suffixes.ok) refuse(',
    replace: '  if (false as boolean) refuse(',
    caughtBy: ['packages/node/src/agent-handshake.node.test.ts'],
    // Observed by hand 2026-11-23 (`-t "B2\\]"`): EXIT=1, `Tests  1 failed | 7 skipped (8)`, `expected 'the agent exited early with 1: agent.…' to match /exited early with 2[\\s\\S]*--public-su…/` (`TypeError: … reading 'exception'`). Restored by the surgical inverse; `cmp` 0.
    signature: '[47-GAPS B2] --public-suffix-list is off by default, refuses a suffix grant and a bad list by name, and passes a registrable domain',
    signatureSource: 'test-title',
    project: 'agents',
  },
  {
    id: 'TDC1',
    why:
      '47.1 G3(a), 47.2-02, 2026-11-26: the e2e TURN harness spawns the turnserver that ' +
      'scripts/build-coturn.sh built into <repo>/.cache/coturn before it falls back to PATH. Without ' +
      'the existence branch a fresh clone that ran the script still fails both TURN specs.',
    file: 'packages/node/src/e2e-browser-launch.ts',
    find: "existsSync(built) ? built : 'turnserver'",
    replace: "false ? built : 'turnserver'",
    caughtBy: ['packages/node/src/hermetic-fixtures.node.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  1 failed | 6 passed (7)`, `expected 'turnserver' to be '/var/folders/…/o2-coturn-prefix-…/.cache/coturn/bin/turnserver'`. Restored by the surgical inverse; `cmp` 0.
    signature: 'answers the repo prefix’s turnserver when the script has built one',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDC2',
    why:
      '47.1 G3(a), 47.2-02, 2026-11-26: the refusal on a missing turnserver names the repo script, ' +
      'so a developer is told the one command that fixes it with no system install.',
    file: 'packages/node/src/e2e-browser-launch.ts',
    find: '`  bash scripts/build-coturn.sh\\n` +',
    replace: '`  bash scripts\\n` +',
    caughtBy: ['packages/node/src/hermetic-fixtures.node.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  1 failed | 6 passed (7)`, `expected 'could not start \'turnserver\': Error…' to contain 'scripts/build-coturn.sh'`. Restored by the surgical inverse; `cmp` 0.
    signature: 'names the build script in its refusal',
    signatureSource: 'test-title',
    project: 'node',
  },
  // 47-GAPS B37, 47.2-03: the failure kind WorkerExecutor sets on each site the plan's table
  // classifies (TDK1-TDK8), and one site it leaves absent (TDK9). Each plant swaps the kind
  // for the other value; run alone, sequentially, on a host with other projects' jobs.
  {
    id: 'TDK1',
    why:
      '47-GAPS B37, 47.2-03, 2026-11-26: a guest failure the thread reports is filed as the task\'s. Swapped to \'node\', a module that traps reads as the node\'s fault and escapes the kind a classifier holds against the task.',
    file: 'packages/core/src/executor/worker-executor.ts',
    find: '        failure: response.failure === \'node\' ? \'node\' : \'task\',\n',
    replace: '        failure: response.failure === \'node\' ? \'node\' : \'node\',\n',
    caughtBy: ['packages/core/src/executor/worker-executor.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  2 failed | 40 passed (42)`, `-   "failure": "task"` / `+   "failure": "node"` on the B37 case and on the B32 answered-thread case. Restored by the surgical inverse; `cmp` 0.
    // Re-anchored 2026-11-26 by 47.2-04: the line became the ternary that reads the thread's own `failure` (47.2-04 ruling); the plant keeps its meaning, the absent arm swapped to 'node'. Re-observed by the mutation runner in 47.2-04.
    signature: 'files a guest failure the thread reports against the task',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDK2',
    why:
      '47-GAPS B37, 47.2-03, 2026-11-26: an output that does not decode is filed as the task\'s: the guest ran and its output is what failed. Swapped to \'node\', a guest returning garbage blames the node that ran it.',
    file: 'packages/core/src/executor/worker-executor.ts',
    find: 'the output it returned is what failed.\n          failure: \'task\',\n',
    replace: 'the output it returned is what failed.\n          failure: \'node\',\n',
    caughtBy: ['packages/core/src/executor/worker-executor.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  1 failed | 41 passed (42)`, `expected 'node' to be 'task'`. Restored by the surgical inverse; `cmp` 0.
    signature: 'files an output that does not decode against the task',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDK3',
    why:
      '47-GAPS B37, 47.2-03, 2026-11-26: the started half of the #expire ternary: a guest that overran on a started thread is the task\'s. Swapped to \'node\', a looping module reads as a node condition, the misfiling the overrun reason was written to prevent.',
    file: 'packages/core/src/executor/worker-executor.ts',
    find: '      failure: started ? \'task\' : \'node\',\n',
    replace: '      failure: started ? \'node\' : \'node\',\n',
    caughtBy: ['packages/core/src/executor/worker-executor.test.ts', 'packages/node/src/execution-deadline.node.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  6 failed | 36 passed (42)`, `-   "failure": "task"` / `+   "failure": "node"`, including the real-thread case in execution-deadline. On the browser lane the same plant read `Tests  3 failed | 36 passed (39)`, `expected 'node' to be 'task'` on the spin case, on each of the three engines. Restored by the surgical inverse; `cmp` 0.
    signature: 'refuses a task whose thread started and then never answered as an overrun, as before',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDK4',
    why:
      '47-GAPS B37, 47.2-03, 2026-11-26: the not-started half of the same ternary: a thread that never started ran no guest, waited or not (B32, B36). Swapped to \'task\', a slow start-up or a long queue blames the module.',
    file: 'packages/core/src/executor/worker-executor.ts',
    find: '      failure: started ? \'task\' : \'node\',\n',
    replace: '      failure: started ? \'task\' : \'task\',\n',
    caughtBy: ['packages/core/src/executor/worker-executor.test.ts', 'packages/node/src/execution-deadline.node.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  5 failed | 37 passed (42)`, `-   "failure": "node"` / `+   "failure": "task"`, on the unit B32 and B36 cases and both real-thread cases. Restored by the surgical inverse; `cmp` 0.
    signature: 'refuses a task whose thread never said it started, with its own reason',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDK5',
    why:
      '47-GAPS B37, 47.2-03, 2026-11-26: the no-thread queued arm of #expire: a task that never got a thread ran no guest. Swapped to \'task\', a node that cannot build a thread blames the module that waited.',
    file: 'packages/core/src/executor/worker-executor.ts',
    find: '        reason: queuedReason,\n        failure: \'node\',\n',
    replace: '        reason: queuedReason,\n        failure: \'task\',\n',
    caughtBy: ['packages/core/src/executor/worker-executor.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  1 failed | 41 passed (42)`, `-   "failure": "node"` / `+   "failure": "task"`. Restored by the surgical inverse; `cmp` 0.
    signature: 'files a queued task that never got a thread against the node',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDK6',
    why:
      '47-GAPS B37, 47.2-03, 2026-11-26: execute on a stopped executor, the first return: a stopped node runs no guest. Swapped to \'task\', a visitor\'s Stop blames every module offered after it.',
    file: 'packages/core/src/executor/worker-executor.ts',
    find: 'a stopped node runs no guest.\n    if (this.#terminated) {\n      return {\n        ok: false,\n        reason: \'executor stopped\',\n        failure: \'node\',\n',
    replace: 'a stopped node runs no guest.\n    if (this.#terminated) {\n      return {\n        ok: false,\n        reason: \'executor stopped\',\n        failure: \'task\',\n',
    caughtBy: ['packages/core/src/executor/worker-executor.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  1 failed | 41 passed (42)`, `-   "failure": "node"` / `+   "failure": "task"`. On the browser lane `Tests  3 failed | 36 passed (39)`, `expected 'task' to be 'node'` on `refuses further work once stopped, and stays stopped`, on each of the three engines. Restored by the surgical inverse; `cmp` 0.
    signature: 'files a task offered to a stopped executor against the node',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDK7',
    why:
      '47-GAPS B37, 47.2-03, 2026-11-26: terminate() settles what is still pending, the tasks that were queued and never ran, as the node\'s. Swapped to \'task\', Stop blames the modules it kept from running.',
    file: 'packages/core/src/executor/worker-executor.ts',
    find: '        reason: \'executor stopped\',\n        failure: \'node\',\n      })\n    }\n',
    replace: '        reason: \'executor stopped\',\n        failure: \'task\',\n      })\n    }\n',
    caughtBy: ['packages/core/src/executor/worker-executor.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  1 failed | 41 passed (42)`, `-   "failure": "node"` / `+   "failure": "task"`. On the browser lane `Tests  3 failed | 36 passed (39)` on the B37 queued-at-Stop case, on each of the three engines. Restored by the surgical inverse; `cmp` 0.
    signature: 'files a queued task at Stop against the node, and leaves the running one unclassified',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDK8',
    why:
      '47-GAPS B37, 47.2-03, 2026-11-26: execute\'s second stopped return, after the block reads: Stop landed while the blocks were read, and no guest ran. Swapped to \'task\', a Stop during a slow read blames the module.',
    file: 'packages/core/src/executor/worker-executor.ts',
    find: 'it was pressed to prevent.\n    if (this.#terminated) {\n      return {\n        ok: false,\n        reason: \'executor stopped\',\n        failure: \'node\',\n',
    replace: 'it was pressed to prevent.\n    if (this.#terminated) {\n      return {\n        ok: false,\n        reason: \'executor stopped\',\n        failure: \'task\',\n',
    caughtBy: ['packages/core/src/executor/worker-executor.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  1 failed | 41 passed (42)`, `-   "failure": "node"` / `+   "failure": "task"`. Restored by the surgical inverse; `cmp` 0.
    signature: 'files a task whose blocks were still being read when Stop landed against the node',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDK9',
    why:
      '47-GAPS B37, 47.2-03, 2026-11-26: a task settled by #discardThread (a thread\'s onError, or a guest running at Stop) carries no kind: the table classifies neither. A kind set there would file a dead thread or a stopped guest as the node\'s with no ruling behind it.',
    file: 'packages/core/src/executor/worker-executor.ts',
    find: '      this.#running.delete(id)\n      this.#settle(id, { ok: false, reason })\n',
    replace: '      this.#running.delete(id)\n      this.#settle(id, { ok: false, reason, failure: \'node\' })\n',
    caughtBy: ['packages/core/src/executor/worker-executor.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  2 failed | 40 passed (42)`, `+   "failure": "node"` on the onError head and on the task running at Stop. On the browser lane `Tests  6 failed | 33 passed (39)`, `expected true to be false` on `'failure' in outcome`, two cases on each of the three engines. Restored by the surgical inverse; `cmp` 0.
    signature: 'files a queued task at Stop against the node, and leaves the running one unclassified',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDW1',
    why:
      '47-GAPS B37, 47.2-04, 2026-11-26: the exec failure arm of encodeResponse puts `failure` on the wire when the outcome has one. Dropped, a node-filed failure leaves the executing node as a bare reason and the requestor files it as the task.',
    file: 'packages/net/src/protocol.ts',
    find: '            // 47-GAPS B37: on the wire only when the outcome has one, never as `undefined`.\n            ...(response.outcome.failure === undefined ? {} : { failure: response.outcome.failure }),\n',
    replace: '            // 47-GAPS B37: on the wire only when the outcome has one, never as `undefined`.\n',
    caughtBy: ['packages/net/src/churn.test.ts', 'packages/net/src/protocol.test.ts', 'packages/net/src/sovereign-execution.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  5 failed | 96 passed (101)`. Restored by the surgical inverse; `cmp` 0.
    signature: 'round-trips an exec failure filed against the node',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDW2',
    why:
      '47-GAPS B37, 47.2-04, 2026-11-26: the exec failure arm of parseResponse reads `failure`. Dropped, every frame decodes as a peer built before the key and remoteDispatch files a node condition as the task.',
    file: 'packages/net/src/protocol.ts',
    find: '      const failure = parseFailureKind(record[\'failure\'])\n',
    replace: '      const failure = parseFailureKind(undefined)\n',
    caughtBy: ['packages/net/src/churn.test.ts', 'packages/net/src/protocol.test.ts', 'packages/net/src/sovereign-execution.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  6 failed | 95 passed (101)`. Restored by the surgical inverse; `cmp` 0.
    signature: 'files a raw frame that says node as node',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDW3',
    why:
      '47-GAPS B37, 47.2-04, 2026-11-26: the decode rule reads only the exact strings task and node. Read as given, a peer can put any string in the field and a value no build knows reaches the classifier as a kind.',
    file: 'packages/net/src/protocol.ts',
    find: '  return value === \'task\' || value === \'node\' ? value : undefined\n',
    replace: '  return typeof value === \'string\' ? (value as ExecutionFailureKind) : undefined\n',
    caughtBy: ['packages/net/src/commit-reveal-wire.test.ts', 'packages/net/src/protocol.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  2 failed | 99 passed (101)`. Restored by the surgical inverse; `cmp` 0.
    signature: 'reads an unrecognised exec failure kind as absent, never refused and never as node',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDW4',
    why:
      '47-GAPS B37, 47.2-04, 2026-11-26: an absent key reads as absent (R5). Read as node, every peer built before the key is filed as blaming nobody, and the old frames stop decoding as they did.',
    file: 'packages/net/src/protocol.ts',
    find: '  return value === \'task\' || value === \'node\' ? value : undefined\n',
    replace: '  return value === \'task\' || value === \'node\' ? value : value === undefined ? \'node\' : undefined\n',
    caughtBy: ['packages/net/src/churn.test.ts', 'packages/net/src/commit-reveal-wire.test.ts', 'packages/net/src/protocol.test.ts', 'packages/net/src/sovereign-execution.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  7 failed | 94 passed (101)`. Restored by the surgical inverse; `cmp` 0.
    signature: 'decodes an exec failure frame with no failure key to the reason alone',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDW5',
    why:
      '47-GAPS B37, 47.2-04, 2026-11-26: the commit failure arm of encodeResponse carries `failure` (R4). Dropped, a commit refusal loses the kind the executor gave it.',
    file: 'packages/net/src/protocol.ts',
    find: '            // 47-GAPS B37: the commit refusal\'s kind, under the exec arm\'s rule.\n            ...(response.outcome.failure === undefined ? {} : { failure: response.outcome.failure }),\n',
    replace: '            // 47-GAPS B37: the commit refusal\'s kind, under the exec arm\'s rule.\n',
    caughtBy: ['packages/net/src/commit-reveal-wire.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  2 failed | 99 passed (101)`. Restored by the surgical inverse; `cmp` 0.
    signature: 'carries the failure kind of an executor that failed into the commit reply',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDW6',
    why:
      '47-GAPS B37, 47.2-04, 2026-11-26: the commit failure arm of parseResponse reads `failure` (R4). Dropped, the commit refusal arrives with no kind.',
    file: 'packages/net/src/protocol.ts',
    find: '      const commitFailure = parseFailureKind(record[\'failure\'])\n',
    replace: '      const commitFailure = parseFailureKind(undefined)\n',
    caughtBy: ['packages/net/src/commit-reveal-wire.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  2 failed | 99 passed (101)`. Restored by the surgical inverse; `cmp` 0.
    signature: 'round-trips a commit failure filed against the node, and encodes no key when it has none',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDW7',
    why:
      '47-GAPS B37, 47.2-04, 2026-11-26: agent.ts carries the executor failure kind into the commit refusal (R4, the :1667 site). Removed, a commit over a node-filed failure goes out with no kind.',
    file: 'packages/net/src/agent.ts',
    find: '              reason: outcome.reason,\n              ...(outcome.failure === undefined ? {} : { failure: outcome.failure }),\n',
    replace: '              reason: outcome.reason,\n',
    caughtBy: ['packages/net/src/commit-reveal-wire.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  1 failed | 100 passed (101)`. Restored by the surgical inverse; `cmp` 0.
    signature: 'carries the failure kind of an executor that failed into the commit reply',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDW8',
    why:
      '47-GAPS B37, 47.2-04, 2026-11-26: agent.ts carries a replaced failure kind through the NET-10 egress replacement (R4, the :1710 site). Removed, a node-filed failure whose reason held the payload goes out with no kind.',
    file: 'packages/net/src/agent.ts',
    find: '      const replacedKind = outcome.ok ? undefined : outcome.failure\n',
    replace: '      const replacedKind = outcome.ok ? undefined : undefined\n',
    caughtBy: ['packages/net/src/sovereign-execution.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  1 failed | 100 passed (101)`. Restored by the surgical inverse; `cmp` 0.
    signature: 'replaces a failure filed against the node that carried the payload with a refusal that keeps the kind',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDW9',
    why:
      '47-GAPS B37, 47.2-04, 2026-11-26: remoteDispatch files failure node as DispatchOutcome kind node (R3), from the key. Reverted to task for every failure, the B37 complaint returns: worker did not start is filed against the task.',
    file: 'packages/net/src/churn.ts',
    find: '      const kind = response.outcome.failure === \'node\' ? \'node\' : \'task\'\n',
    replace: '      const kind = response.outcome.failure === \'node\' ? \'task\' : \'task\'\n',
    caughtBy: ['packages/net/src/churn.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  3 failed | 98 passed (101)`. Restored by the surgical inverse; `cmp` 0.
    signature: 'files a worker that did not start as node, from the executor through the agent to remoteDispatch',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDW10',
    why:
      '47-GAPS B37, 47.2-04 (orchestrator ruling 2026-11-26), 2026-11-26: orchestrator ruling (a): the thread files a cached module lost on replay as node, because the guest did not cause it. Dropped, the lost cache entry reads as the task.',
    file: 'packages/core/src/executor/task-run.ts',
    find: '        // 47.2-04 ruling: the guest did not cause a lost cache entry.\n        failure: \'node\',\n',
    replace: '        // 47.2-04 ruling: the guest did not cause a lost cache entry.\n',
    caughtBy: ['packages/core/src/executor/task-run.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  1 failed | 47 passed (48)`. Restored by the surgical inverse; `cmp` 0.
    signature: 'refuses by name a re-post whose Module this thread no longer holds (47-GAPS A18)',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDW11',
    why:
      '47-GAPS B37, 47.2-04 (orchestrator ruling 2026-11-26), 2026-11-26: orchestrator ruling (c): the thread files a reply it cannot post back as node, because the guest did not cause it. Dropped, an unsendable reply reads as the task.',
    file: 'packages/core/src/executor/task-run.ts',
    find: '      // 47.2-04 ruling: the guest did not cause a reply that cannot be sent back.\n      failure: \'node\',\n',
    replace: '      // 47.2-04 ruling: the guest did not cause a reply that cannot be sent back.\n',
    caughtBy: ['packages/core/src/executor/task-run.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  2 failed | 46 passed (48)`. Restored by the surgical inverse; `cmp` 0.
    signature: 'answers with the failure arm, naming what the post refused',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDW12',
    why:
      '47-GAPS B37, 47.2-04 (orchestrator ruling 2026-11-26), 2026-11-26: WorkerExecutor reads the thread reply failure node (orchestrator ruling). Ignored, rulings (a) and (c) are set by the thread and lost at the executor.',
    file: 'packages/core/src/executor/worker-executor.ts',
    find: '        failure: response.failure === \'node\' ? \'node\' : \'task\',\n',
    replace: '        failure: response.failure === \'node\' ? \'task\' : \'task\',\n',
    caughtBy: ['packages/core/src/executor/worker-executor.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  1 failed | 47 passed (48)`. Restored by the surgical inverse; `cmp` 0.
    signature: 'files a thread refusal the thread filed against the node as the node',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDW13',
    why:
      '47-GAPS B37, 47.2-04, 2026-11-26: the egress replacement of a SUCCESS carries no kind: a successful output refused by the scan is a task condition (R4, agent.ts:732-734). A kind there would set a key on a refusal no executor classified.',
    file: 'packages/net/src/agent.ts',
    find: '      const replacedKind = outcome.ok ? undefined : outcome.failure\n',
    replace: '      const replacedKind = outcome.ok ? \'task\' : outcome.failure\n',
    caughtBy: ['packages/net/src/sovereign-execution.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  1 failed | 100 passed (101)`. Restored by the surgical inverse; `cmp` 0.
    signature: 'replaces a success that carried the payload with a refusal that has no failure key',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDW14',
    why:
      '47-GAPS B37, 47.2-04, 2026-11-26: attestResults hands a failure back as the very object its inner executor returned, so the failure kind passes through the production signing wrapper and nothing is signed over a failure. Rebuilt from the reason alone, the wrapper drops the kind on every signing node.',
    file: 'packages/core/src/executor/attesting-executor.ts',
    find: '      if (!outcome.ok) return outcome\n',
    replace: '      if (!outcome.ok) return { ok: false, reason: outcome.reason }\n',
    caughtBy: ['packages/core/src/executor/attesting-executor.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  1 failed | 9 passed (10), expected { ok: false, …(1) } to be { ok: false, …(2) }`. Restored by the surgical inverse; `cmp` 0.
    signature: 'returns a failure filed against the node by identity and signs nothing',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDW15',
    why:
      '47-GAPS B37, 47.2-04, 2026-11-26: remoteDispatch files only the exact node as kind node (R3). Filed node for any present kind, a failure the executor filed against the task escapes the task classification.',
    file: 'packages/net/src/churn.ts',
    find: '      const kind = response.outcome.failure === \'node\' ? \'node\' : \'task\'\n',
    replace: '      const kind = response.outcome.failure !== undefined ? \'node\' : \'task\'\n',
    caughtBy: ['packages/net/src/churn.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  1 failed | 12 passed (13)`. Restored by the surgical inverse; `cmp` 0.
    signature: 'files an exec failure filed against the task as task',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDW16',
    why:
      '47-GAPS B37, 47.2-04 (orchestrator ruling 2026-11-26), 2026-11-26: a guest failure the thread reports carries no failure key, so WorkerExecutor reads it as the task. Set to node there, every trapping module blames the node that ran it.',
    file: 'packages/core/src/executor/task-run.ts',
    find: '  if (!outcome.ok) return { id, ok: false, reason: outcome.reason }\n',
    replace: '  if (!outcome.ok) return { id, ok: false, reason: outcome.reason, failure: \'node\' }\n',
    caughtBy: ['packages/core/src/executor/task-run.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  2 failed | 9 passed (11), expected true to be false`. Restored by the surgical inverse; `cmp` 0.
    signature: 'files a module that does not compile with no failure key, so the caller reads it as the task',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDR1',
    why:
      '47-GAPS B23 limit (3), 47.2-05, 2026-11-26: the demo page is the one production caller of FunnelReporter.hostedRuntime. Without its observe line a runtime the running node hosts is never sent to the funnel, and byRuntime stays empty.',
    file: 'packages/browser/demo/main.ts',
    find: '    node.hostedRuntimes.observe((provider) => funnel.hostedRuntime(provider))\n',
    replace: '',
    caughtBy: ['packages/node/src/funnel-live.e2e.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  1 failed | 2 passed (3)`, `expected {} to deeply equal { 'o2-fixture|1.0.0': 1 }`. Restored by the surgical inverse; `cmp` 0.
    signature: 'records a runtime on the running node and reads exactly its cell over GET /funnel',
    signatureSource: 'test-title',
    project: 'e2e',
  },
  // 47-GAPS B21, 47.2-06b, orchestrator ruling 2026-11-26 under owner delegation: a re-ask
  // dropped by the reservation store's clear() is not a refusal. Each plant observed by hand
  // 2026-11-26, unloaded; restored by the surgical inverse, `cmp` 0.
  {
    id: 'TDF1',
    why:
      '47-GAPS B21, 47.2-06b, 2026-11-26: a second ask dropped by the store clear() (another relay filled the last slot) goes to `configured`. Without it the dropped ask reads as refused and the door is never asked again, the order seen in 47.2-06 catch-r5.',
    file: 'packages/libp2p/src/relay-reask.ts',
    find: '        if (second.name === DROPPED) return configured()\n',
    replace: '',
    caughtBy: ['packages/libp2p/src/relay-reask.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  1 failed | 12 passed (13)`, `expected 'refused' to be 'held-as-configured'`. Restored by the surgical inverse; `cmp` 0.
    signature: 'asks as configured when the store cleared its queue with the second ask in it',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDF2',
    why:
      '47-GAPS B21, 47.2-06b, 2026-11-26: each ask reads the store relay:found-enough-relays event. Without it a dropped ask ends only on its bound, and the unit case (bound 60 s) times out.',
    file: 'packages/libp2p/src/relay-reask.ts',
    find: '        resolve({ ok: false, name: DROPPED, message: \'the reservation queue was cleared with the ask in it\' })\n',
    replace: '        void DROPPED\n',
    caughtBy: ['packages/libp2p/src/relay-reask.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  2 failed | 11 passed (13)`, `Error: Test timed out in 5000ms.` (both cleared-queue cases). Restored by the surgical inverse; `cmp` 0.
    signature: 'asks as configured when the store cleared its queue with the second ask in it',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDF3',
    why:
      '47-GAPS B21, 47.2-06b, 2026-11-26: a first ask dropped by the store clear() goes to `configured`, not to a second `discovered` ask that the full store would refuse.',
    file: 'packages/libp2p/src/relay-reask.ts',
    find: '        if (first.name === DROPPED) return configured()\n',
    replace: '',
    caughtBy: ['packages/libp2p/src/relay-reask.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  1 failed | 12 passed (13)`, `expected 'held-on-second-ask' to be 'held-as-configured'`. Restored by the surgical inverse; `cmp` 0.
    signature: 'asks as configured when the store cleared its queue with the first ask in it',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDF4',
    why:
      '47-GAPS B21, 47.2-06b, 2026-11-26: the event is ignored when this node holds the relay, because its own job filled the slot. Without the hasReservation check a granted ask is read as dropped.',
    file: 'packages/libp2p/src/relay-reask.ts',
    find: '      if (!asker.hasReservation(peerId)) {\n        resolve(',
    replace: '      if (true) {\n        resolve(',
    caughtBy: ['packages/libp2p/src/relay-reask.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  1 failed | 12 passed (13)`, `expected 'refused' to be 'held'`. Restored by the surgical inverse; `cmp` 0.
    signature: 'reads the event as its own when this node holds the relay that filled the slot',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDF5',
    why:
      '47-GAPS B21, 47.2-06b, 2026-11-26: a second ask that ends on its bound got no door answer, so it goes to `configured`. Without it the bound reads as a refusal, as at HEAD before this plan.',
    file: 'packages/libp2p/src/relay-reask.ts',
    find: '        if (second.name === BOUND) return configured()\n',
    replace: '',
    caughtBy: ['packages/libp2p/src/relay-reask.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  1 failed | 12 passed (13)`, `expected 'refused' to be 'held-as-configured'`. Restored by the surgical inverse; `cmp` 0.
    signature: 'asks as configured when the second ask got no answer within its bound',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDF6',
    why:
      '47-GAPS B21, 47.2-06b, 2026-11-26: a store without addEventListener leaves RelayReask not ready. Without the check the re-ask runs deaf to the event and a dropped ask is read only on its bound.',
    file: 'packages/libp2p/src/relay-reask.ts',
    find: '  if (typeof addEventListener !== \'function\' || typeof removeEventListener !== \'function\') return null\n',
    replace: '',
    caughtBy: ['packages/libp2p/src/relay-reask.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  1 failed | 12 passed (13)`, `expected true to be false` (the deaf store). Restored by the surgical inverse; `cmp` 0.
    signature: 'says so when no transport was wrapped, or the one wrapped has no reservation store',
    signatureSource: 'test-title',
    project: 'node',
  },
  // 47.2-06c (47.2-GAPS G7, G8), 2026-11-26: spec-side fixes. Each plant observed by hand,
  // restored by the surgical inverse, `cmp` 0.
  {
    id: 'TDG1',
    why:
      '47.2-GAPS G7, 47.2-06c, 2026-11-26: the residual case waits for the door decision that read the outsider certificate, not for its first one. Without it the wait returns on the out-of-budget refusal from before the outsider served records, and the wrong-issuer assertion reads that text, the red seen in the lane at 16e1d898.',
    file: 'packages/node/src/enrolment-residual.node.test.ts',
    find: '  return decision !== undefined && !OUT_OF_BUDGET.some((pattern) => pattern.test(decision.reason))\n',
    replace: '  return decision !== undefined\n',
    caughtBy: ['packages/node/src/enrolment-residual.node.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  1 failed | 4 skipped (5)`, `expected '12D3KooWAnCx5Lgr2no5JDP7iTJhbucYV4qbj…' to contain 'which is not a pinned provider'`. Restored by the surgical inverse; `cmp` 0.
    signature: 'reads the wrong-issuer reason from the decision that read the certificate, when the first one was out of budget',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDG2',
    why:
      '47.2-GAPS G8, 47.2-06c, 2026-11-26: the B26 provider holds its rpc until the gate refused, not for a fixed time and not at the dial. Released at once, the joiner answers the gate before its deadline, the first RESERVE is not refused, and the case reads a premise it does not have.',
    file: 'packages/node/src/enrol-through-a-closed-door.node.test.ts',
    find: '    const hold = await holdingRpc(provider, () => relay.admissionDecisions.some((d) => !d.admitted))\n',
    replace: '    const hold = await holdingRpc(provider, () => true)\n',
    caughtBy: ['packages/node/src/enrol-through-a-closed-door.node.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  1 failed | 8 skipped (9)`, `AssertionError: expected null not to be null` (nothing was held). Restored by the surgical inverse; `cmp` 0.
    signature: 'reserves the joiner on the gated relay once it holds a certificate',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDG3',
    why:
      '47.2-GAPS G3, 47.2-06d, 2026-11-26: stop drains the fabric endpoint before it closes it. Closed at once, a fabric handler still running got no reply and its sender waited out its 30 s timeout, and a request sent next got no named refusal.',
    file: 'packages/node/src/fabric-node.ts',
    find: '    await this.rpc.drain({ refusal: stoppingRefusal(this.peerId), withinMs: APP_STOP_DRAIN_WITHIN_MS })\n    this.rpc.close()\n',
    replace: '    this.rpc.close()\n',
    caughtBy: ['packages/node/src/app-endpoint.node.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  1 failed | 16 skipped (17)`, `AssertionError: expected { slow: 'silent', …(2) } to deeply equal { slow: null, …(2) }` (slow and stuck silent past the 10 s local bound; late `send-failed`). Restored by the surgical inverse; `cmp` 0.
    signature: 'stop sends the reply to a fabric request in flight, and answers one past its bound and one that arrives meanwhile by name',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDG4',
    why:
      '47.2-GAPS G10, 47.2-06e, 2026-11-26: a reply whose send failed for any reason but this node\'s own refusal is sent once more. The requester holds no read that could see the failure, because a reply travels on a stream the responder opens, so without the second send a reply lost to an aborted connection costs the requester its whole 30 s timeout (16 `commit` replies in traced lane 6 at c54d99de).',
    file: 'packages/net/src/rpc.ts',
    find: '    if (this.#closed) throw cause\n',
    replace: '    throw cause\n',
    caughtBy: ['packages/net/src/rpc.test.ts', 'packages/node/src/app-endpoint.node.test.ts'],
    // Observed by hand 2026-11-26: rpc.test.ts EXIT=1, `Tests  3 failed | 11 passed (14)`, `expected 'silent' to deeply equal { answered: 'commit' }`; app-endpoint.node.test.ts -t "[G10]" EXIT=1, `Tests  1 failed | 17 skipped (18)`, responder side `silent` with 1 rpc dial. Restored by the surgical inverse; `cmp` 0. Re-indented 2026-11-26 when the second send moved to `#sendAgain` (G12); re-run by `npm run test:mutations -- --only=TDG4`.
    signature: '[G10] answers the requester when the first reply send fails with a reset, not at its timeout',
    signatureSource: 'test-title',
    project: 'node',
  },
  // 47.2-GAPS G13, 47.2-10, orchestrator ruling 2026-11-26 (option b) under the owner's
  // delegation: a door that read this node's certificate and refused it is not asked again.
  // Each plant observed by hand 2026-11-26; restored by the surgical inverse, `cmp` 0.
  {
    id: 'TDG13',
    why:
      '47.2-GAPS G13, 47.2-10, 2026-11-26: a first ask the door refused with PERMISSION_DENIED, after this node answered its records request, is final. Without it the second ask is dropped when another relay fills the slot, the configured ask sends a third RESERVE, and the door refuses a certificate it already read a second time (admission-agents wrong-issuer arm: two refusal lines against the stranger one).',
    file: 'packages/libp2p/src/relay-reask.ts',
    find: "        if (first.message.includes(DENIED) && answered(peerId)) return { relay, kind: 'refused', reason: first.message }\n",
    replace: '',
    caughtBy: ['packages/libp2p/src/relay-reask.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  1 failed | 15 passed (16)`, `expected [ 'discovered', 'discovered', …(1) ] to deeply equal [ 'discovered' ]`. Restored by the surgical inverse; `cmp` 0.
    signature: '[G13] sends nothing more when the door refused after it asked this node for its records',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDG13b',
    why:
      '47.2-GAPS G13, 47.2-10, 2026-11-26: RpcEndpoint.onRequest reports each request the served handler takes. Without the dispatch no tier learns which relay asked for records, so every refusal reads as made before the node could answer and the door is asked again.',
    file: 'packages/net/src/rpc.ts',
    find: '    if (this.#draining === null) for (const listener of this.#requestListeners) listener(from, body)\n',
    replace: '    void this.#requestListeners\n',
    caughtBy: ['packages/net/src/rpc.test.ts'],
    // Observed by hand 2026-11-26: EXIT=1, `Tests  1 failed | 14 passed (15)`, `expected [] to deeply equal [ 'relay {"kind":"records"}' ]`. Restored by the surgical inverse; `cmp` 0.
    signature: '[G13] reports a request the served handler takes, and not one that came before serve',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDG13c',
    why:
      '47.2-GAPS G13, 47.2-10, 2026-11-26: FabricNode passes RelayReask the relays whose records request it answered. Without it the agent tier never reads a refusal as final, and the wrong-issuer outsider prints two refusal lines against the stranger one.',
    file: 'packages/node/src/fabric-node.ts',
    find: '        (relay) => answeredRecords.has(relay.toString()),\n',
    replace: '        () => answeredRecords.size < 0,\n',
    caughtBy: ['packages/node/src/admission-agents.node.test.ts'],
    // Observed by hand 2026-11-26: the whole file, EXIT=1, `Tests  1 failed | 5 passed (6)`, `expected [ …(2) ] to strictly equal [ Array(1) ]` at :1062, real 57.59. Restored by the surgical inverse; `cmp` 0.
    signature: 'refuses a certificate from an unpinned issuer, and the joiner is told the same thing as one holding no certificate at all',
    signatureSource: 'test-title',
    project: 'agents',
  },
  {
    id: 'TDG13d',
    why:
      '47.2-GAPS G13, 47.2-10, 2026-11-26: the other direction of TDG13c. A refusal the door made without this node having answered its records request must still be asked again (B25/B26, and B21 rides on it). A predicate that is always true makes every first refusal final, and the joiner whose enrolment outlasted the gate is never asked again.',
    file: 'packages/node/src/fabric-node.ts',
    find: '        (relay) => answeredRecords.has(relay.toString()),\n',
    replace: '        () => answeredRecords.size >= 0,\n',
    caughtBy: ['packages/node/src/enrol-through-a-closed-door.node.test.ts'],
    // Observed by hand 2026-11-26 with enrolment-residual beside it: EXIT=1, `Tests  1 failed | 13 passed (14)`, `timed out waiting for the node’s own two re-asks after enrolment, both refused; observed {"failures":[{"kind":"refused","status":"PERMISSION_DENIED"},{"kind":"refused","status":"PERMISSION_DENIED"}]…` (enrolment-residual stayed green, so it does not carry this direction). Restored by the surgical inverse; `cmp` 0.
    signature: 'does not retry a refused reservation on its own, and reconnecting is what gets the peer in',
    signatureSource: 'test-title',
    project: 'node',
  },
  // 47.2-GAPS G13 (1'), 47.2-12, owner ruling 2026-11-27 ("Door says 'undecided'"): a door whose
  // budget ran out before it decided answers RESOURCE_LIMIT_EXCEEDED, and the member asks again.
  // TDG13e (47.2-11's "exactly once" key) is retired: RecordsAsks counts "at least once" again,
  // so its anchor line no longer exists. Each plant observed by hand 2026-11-27; restored by the
  // surgical inverse, `cmp` 0.
  {
    id: 'TDG13f',
    why:
      "47.2-GAPS G13 (1'), 47.2-12, owner ruling 2026-11-27: the gate marks an out-of-budget refusal so the relay answers RESOURCE_LIMIT_EXCEEDED. Without the mark the door answers PERMISSION_DENIED on the undecided path, a member that took the door's records asks reads it as final, and it is never reserved (the B21 symptom).",
    file: 'packages/node/src/fabric-node.ts',
    find: '      options.onUndecided?.(peerId)\n',
    replace: '',
    caughtBy: ['packages/node/src/enrolment-residual.node.test.ts'],
    // Observed by hand 2026-11-27, on the case as committed (hold released on a heard undecided answer): `-t "G13f"` EXIT=1, `timed out waiting for the held member to be reserved after the door said it did not decide; observed {"decisions":[{…"admitted":false,…"did not answer a records request within 700ms","attempts":5,"ms":4039}],…"failures":[{"kind":"refused","status":"PERMISSION_DENIED"}],"heldMs":null,"reserved":[]}`. Restored by the surgical inverse; `cmp` 0.
    signature: '[G13f] tells a member it did not hear in time that it did not decide, and the member asks again and is reserved',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDG13g',
    why:
      "47.2-GAPS G13 (1'), 47.2-12, owner ruling 2026-11-27: an undecided first ask is not a refusal and goes on to the second ask. Planted as final, a member whose answers reached the door late is never asked again.",
    file: 'packages/libp2p/src/relay-reask.ts',
    find: "        if (first.message.includes(DENIED) && answered(peerId)) return { relay, kind: 'refused', reason: first.message }\n",
    replace:
      "        if (first.message.includes(RELAY_UNDECIDED_STATUS)) return { relay, kind: 'refused', reason: first.message }\n        if (first.message.includes(DENIED) && answered(peerId)) return { relay, kind: 'refused', reason: first.message }\n",
    caughtBy: ['packages/libp2p/src/relay-reask.test.ts', 'packages/node/src/enrolment-residual.node.test.ts'],
    // Observed by hand 2026-11-27: relay-reask.test.ts EXIT=1, `Tests  2 failed | 18 passed (20)`, `expected [ { …(3) } ] to deeply equal [ { …(2) } ]` and `expected 'refused' to be 'held-as-configured'`; enrolment-residual `-t "G13f"` EXIT=1 (case as committed), `timed out waiting for the held member to be reserved …"failures":[{"kind":"undecided","status":"RESOURCE_LIMIT_EXCEEDED"}],"heldMs":3958,"reserved":[]}`. Restored by the surgical inverse; `cmp` 0.
    signature: '[G13f] asks again, and ends held, when the door said it did not decide, though it asked this node',
    signatureSource: 'test-title',
    project: 'node',
  },
  {
    id: 'TDG13h',
    why:
      "47.2-GAPS G13 (1'), 47.2-12, owner ruling 2026-11-27: an undecided second ask goes to `configured`, as a bound does. Without it the second undecided answer reads as a refusal and the third ask is never sent.",
    file: 'packages/libp2p/src/relay-reask.ts',
    find: '        if (second.message.includes(RELAY_UNDECIDED_STATUS)) return configured()\n',
    replace: '',
    caughtBy: ['packages/libp2p/src/relay-reask.test.ts'],
    // Observed by hand 2026-11-27: EXIT=1, `Tests  1 failed | 19 passed (20)`, `expected 'refused' to be 'held-as-configured'`. Restored by the surgical inverse; `cmp` 0.
    signature: '[G13f] asks as configured when the second ask is undecided too, and stops at three asks',
    signatureSource: 'test-title',
    project: 'node',
  },
  // 47.2-GAPS G2, 47.2-10, 2026-11-26: a lift killed from outside removes its container.
  // Observed by hand 2026-11-26; restored by the surgical inverse, `cmp` 0.
  {
    id: 'TDG2s',
    why:
      '47.2-GAPS G2, 47.2-10, 2026-11-26: cli.ts removes the container it started when it is sent SIGTERM, SIGINT or SIGHUP. Without it a lift killed by spawnSync timeout or a caller kill() leaves its o2-lift-* container running (10-24 min seen after aot-dispatch, loading the VM until docker image inspect stopped answering).',
    file: 'tools/aot/cli.ts',
    find: '    const removed = name === null ? Promise.resolve() : removeContainer(docker, name)\n',
    replace: '    const removed = Promise.resolve(name)\n',
    caughtBy: ['tools/aot/cli.node.test.ts'],
    // Observed by hand 2026-11-26: `-t "G2"` EXIT=1, `Tests  2 failed | 35 skipped (37)`; stub case `expected [ …(2) ] to include 'rm --force o2-lift-…'`; real-docker case `expected 'o2-lift-… Up Less than a second' to be ''` (that container removed by hand by its name). Restored by the surgical inverse; `cmp` 0.
    signature: '[G2] removes the container it started when it is sent SIGTERM, and exits 143',
    signatureSource: 'test-title',
    project: 'aot',
  },
  // 47.2-GAPS G16, 47.2-11, 2026-11-26: an in-process lift whose process dies removes its
  // container. Observed by hand; restored by the surgical inverse, `cmp` 0.
  {
    id: 'TDG16',
    why:
      '47.2-GAPS G16, 47.2-11, 2026-11-26: liftElf tracks the container of a caller that did not take its name, and removes it on SIGTERM, SIGINT, SIGHUP or exit. Without it an in-process lift killed by GNU timeout (which signals the whole process group) leaves its o2-lift-* container running: seen 14 and 2 minutes after lift.node.test.ts was killed in 47.2-10.',
    file: 'tools/aot/lift.ts',
    find: '    if (options.onContainer === undefined) trackContainer(containerName, docker)\n',
    replace: '',
    caughtBy: ['tools/aot/cli.node.test.ts'],
    // Observed by hand 2026-11-26: `-t "G16|G2"` EXIT=1, `Tests  2 failed | 2 passed | 35 skipped (39)`; both [G16] cases red, `expected [] to have a length of 1` (no `rm --force o2-lift-…` invocation), the two G2 cases green. Restored by the surgical inverse; `cmp` 0.
    signature: '[G16] removes the container when its process group is sent SIGTERM, as GNU timeout does',
    signatureSource: 'test-title',
    project: 'aot',
  },
  {
    id: 'TDL1',
    why:
      '47.2-08, 2026-11-26: the NET-17 case reads one `@libp2p/utils` across the lock. Every family member the 2026-11-23 patch releases move asks for `@libp2p/utils ^7.4.6`, so a bump that leaves the two exact 7.4.5 pins behind nests a second copy, and two copies of one type vocabulary is the failure CLAUDE.md records for `@libp2p/interface`. The plant puts a nested 7.4.4 entry in the lock.',
    file: 'package-lock.json',
    find: '    "node_modules/@libp2p/utils": {\n',
    replace:
      '    "node_modules/@libp2p/zz/node_modules/@libp2p/utils": {\n      "version": "7.4.4"\n    },\n    "node_modules/@libp2p/utils": {\n',
    caughtBy: ['packages/node/src/transport-bounds.node.test.ts'],
    // Observed by hand 2026-11-26 on the 3.5.1 family: `-t "NET-17"` EXIT=1, `Tests  1 failed | 38 skipped (39)`, `AssertionError: expected [ '7.4.4', '7.4.5' ] to have a length of 1 but got 2` at the utils line. Restored by the surgical inverse; `cmp` 0.
    signature: 'resolves one @libp2p/interface and one @libp2p/crypto, at 5.2.0 or later, across the whole install',
    signatureSource: 'test-title',
    project: 'node',
  },
]

/**
 * How many entries declare a signature the cheap layer can check — **derived, never
 * transcribed.**
 *
 * This constant exists because the sentence it replaces expired three times in one file.
 * The header above read *"26 of the 40"*, then *"48 of the 72"* — already stale by eight
 * when it was written — then *"60 of the 82"*, which was stale by three the day after. Each
 * time the paragraph warning that a transcribed count expires was itself the paragraph that
 * had expired. The file's own diagnosis was that *"the right fix is a derived count, not a
 * third transcription"*, and this is that fix: prose now names these symbols, and
 * `mutation-guard.node.test.ts` reads them instead of a number somebody typed.
 */
export const TITLE_SIGNATURE_COUNT: number = MUTATIONS.filter(
  (entry) => entry.signatureSource === 'test-title',
).length

/**
 * The complement of {@link TITLE_SIGNATURE_COUNT} — entries whose signature is produced
 * while the test runs, about which {@link problemsWith} checks nothing at all.
 */
export const RENDERED_SIGNATURE_COUNT: number = MUTATIONS.length - TITLE_SIGNATURE_COUNT

/** Literal occurrences of `needle` in `text`. `needle` must be non-empty. */
export function occurrences(text: string, needle: string): number {
  if (needle.length === 0) return 0
  return text.split(needle).length - 1
}

/**
 * Vitest joins a nested title with this when it prints a FAIL line, so a signature
 * copied off a `describe > it` run is two source strings, not one.
 */
const TITLE_SEPARATOR = ' > '

/**
 * Whether a `test-title` signature is still findable in the tests that catch it.
 *
 * ## What this catches
 *
 * A test renamed while the ledger's signature stayed behind — `B1`/`B2` sat at
 * `five sentinels twice` for four commits after the test became `six`, and the only
 * thing that noticed was a full `npm run test:mutations`. That is now a red in the
 * ordinary suite, on the same run that would have introduced it.
 *
 * ## What this does not catch, and must not be read as catching
 *
 * - **The whole `rendered-at-runtime` arm** — {@link RENDERED_SIGNATURE_COUNT} entries
 *   carrying assertion or runner output, which exists in no file. Nothing here reads them;
 *   only a planted run can.
 * - **A title that is present but not running.** `it.skip`, a `describe` that no
 *   longer wraps it, a title sitting in a comment — all contain the substring. This
 *   is a text search, not a collection of the suite.
 * - **Whether the mutation actually makes *that* test fail.** A signature can name a
 *   live, passing test in the right file and still be the wrong test for this defect.
 *   That is exactly what layer 2 establishes, and this does not replace it.
 * - **A signature short enough to match by accident.** Length is checked against zero
 *   and nothing else, so a three-character signature would pass here and be worthless.
 *
 * The first bullet is the one worth restating: this check is silent on
 * {@link RENDERED_SIGNATURE_COUNT} of {@link MUTATIONS}`.length` entries by construction —
 * the `rendered-at-runtime` half. (It read *"24 of the 72"*, then *"22 of the 82"*, each
 * wrong within a day of being written; see the header for why both numbers are now derived
 * rather than transcribed a fourth time.) A guard that appears to cover a population it
 * cannot is the defect this function exists to close, so its scope is written down rather
 * than left to be inferred from the fact that it passes.
 */
function signatureProblems(entry: Mutation, caughtByContent: readonly (string | null)[]): string[] {
  // Both already produce their own, more specific problem above. Reporting a second
  // one here would name a cause that is not the cause.
  if (entry.signature.length === 0) return []
  const texts = caughtByContent.filter((text) => text !== null)
  if (texts.length === 0) return []

  const somewhere = (needle: string): boolean => texts.some((text) => text.includes(needle))
  const where = entry.caughtBy.join(', ')

  if (entry.signatureSource === 'rendered-at-runtime') {
    // The reverse reading, and it costs nothing. An entry that says "no literal
    // exists" while the literal is right there is a false statement in the ledger,
    // and it is also the shape a copied entry leaves behind — the stronger arm was
    // available and was not taken.
    if (somewhere(entry.signature)) {
      return [
        `${entry.id}: declares its signature rendered-at-runtime, but ${JSON.stringify(entry.signature)} ` +
          `appears verbatim in ${where} — say 'test-title' instead, which is the arm that is checked`,
      ]
    }
    return []
  }

  if (somewhere(entry.signature)) return []

  // A compound `describe > it` signature is never one literal, because the two
  // titles are two string literals in the source. Split, and require every half —
  // requiring only one would let the `it` half drift while the `describe` half held
  // the check up, which is the same hole one level down.
  const parts = entry.signature.split(TITLE_SEPARATOR).filter((part) => part.length > 0)
  const split = parts.filter((part) => !somewhere(part))
  if (parts.length > 1 && split.length === 0) return []
  // A signature that is nothing but separators splits to no parts at all, and an
  // empty `missing` list would report a drift while naming nothing drifted.
  const missing = split.length > 0 ? split : [entry.signature]

  return [
    `${entry.id}: declares a test-title signature that ${where} no longer contains. ` +
      `A signature that names no test cannot prove a guard fired, and the full planted ` +
      `run is the only thing that would have noticed. Missing: ${missing.map((part) => JSON.stringify(part)).join(', ')}`,
  ]
}

/**
 * Everything wrong with one entry, as human-readable lines. Empty means healthy.
 *
 * A pure function of the entry and the file's current text, so the ordinary test can
 * run it over the real tree *and* over synthetic content that proves it can fail —
 * which is the only way to know an empty result means "healthy" rather than "not
 * looking".
 *
 * `content` is `null` when the file is not on disk at all; that is a distinct
 * failure from a `find` that no longer matches, and it is reported as one.
 *
 * `caughtByContent` carries the *text* of each `caughtBy` file, in the order they are
 * named, with `null` for one that is not on disk. It used to be a `boolean[]` of
 * presence, which was the whole of the D20 hole: presence answers "is the file still
 * there", and nothing answered "does the file still contain the test this entry says
 * catches it". See {@link signatureProblems} for what the answer covers and, more
 * importantly, what it does not.
 */
export function problemsWith(
  entry: Mutation,
  content: string | null,
  caughtByContent: readonly (string | null)[],
): string[] {
  const problems: string[] = []
  if (entry.id.length === 0) problems.push('has no id')
  if (entry.why.length < 40) {
    problems.push(`${entry.id}: the reason is too short to be a reason — write why the line matters`)
  }
  if (entry.signature.length === 0) {
    problems.push(
      `${entry.id}: declares no failure signature, so a non-zero exit from an unrelated ` +
        'flake would be accepted as proof the guard fired',
    )
  }
  if (entry.caughtBy.length === 0) {
    problems.push(`${entry.id}: names no test that catches it, so the script would run nothing`)
  }
  if (entry.find === entry.replace) {
    problems.push(`${entry.id}: find and replace are identical, so nothing is mutated`)
  }
  if (content === null) {
    problems.push(`${entry.id}: ${entry.file} is not on disk`)
  } else {
    const count = occurrences(content, entry.find)
    if (count === 0) {
      problems.push(
        `${entry.id}: ${entry.file} no longer contains its find text — this mutation has ` +
          'stopped applying, and a mutation that cannot be planted guards nothing. ' +
          `Was: ${JSON.stringify(entry.find)}`,
      )
    } else if (count > 1) {
      problems.push(
        `${entry.id}: ${entry.file} contains its find text ${count} times, so the mutation ` +
          'is ambiguous — narrow it until it names one site',
      )
    }
  }
  for (const [index, text] of caughtByContent.entries()) {
    if (text === null) problems.push(`${entry.id}: caughtBy names ${entry.caughtBy[index]}, which is not on disk`)
  }
  problems.push(...signatureProblems(entry, caughtByContent))
  return problems
}
