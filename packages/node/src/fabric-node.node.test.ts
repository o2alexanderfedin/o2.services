import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ed25519 } from '@noble/curves/ed25519.js'
import {
  NETWORK_REACH_FEATURE,
  discoverExecutors,
  publicNodes,
  signName,
  submitJob,
  toHex,
  verifyCapabilityRecord,
} from '@o2/core'
import type { CanonicalValue, NameRecord, NodeRecords, RecordIndex, Task } from '@o2/core'
import { SEED_BYTES, dhtKeyForNodeKey } from '@o2/libp2p'
import { RemoteExecutor, RpcRecordIndex, blockCid, decodeNodeRecords } from '@o2/net'
import type { CID } from 'multiformats/cid'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
// Test-only relative imports — see the note in packages/net/src/distributed.test.ts.
import { wasiEcho } from '../../aot/src/fixtures/wasi-fixtures.ts'
import { MODULE_WRITES_PARTITION } from '../../core/src/executor/fixtures.ts'
import { OWNER_KEY, chainSupplierFor } from './capability-fixture.ts'
import { FabricNode } from './fabric-node.ts'
import type { FabricNodeOptions } from './fabric-node.ts'
import { FsBlockstore } from './fs-blockstore.ts'

/**
 * NET-01 — the same job, over a real transport.
 *
 * These nodes talk TCP, negotiate noise, multiplex with yamux, and exchange blocks
 * over a real socket. The kernel is the same kernel: `submitJob` is called exactly
 * as the loopback tests call it, and the only difference is that the `Executor`
 * instances it receives happen to reach other machines.
 */

let workdir: string
const running: FabricNode[] = []

async function startNode(name: string, extra: Partial<FabricNodeOptions> = {}): Promise<FabricNode> {
  const node = await FabricNode.start({
    relayAdmission: 'admits-any-peer',
    startReporting: 'reports-its-own-start',
    blockstoreDir: join(workdir, name),
    // Port 0: the OS picks a free port, so concurrent test runs cannot collide.
    listen: ['/ip4/127.0.0.1/tcp/0'],
    rpcTimeoutMs: 20_000,
    // Everything above this line predates DET-03 and its subject is the transport,
    // the job path and persistence — not provenance. Stating the opt-out here is what
    // keeps those tests proving exactly what they were written to prove, and it is
    // stated rather than defaulted so a reader counting the literal can see that this
    // file's pre-existing cases do not exercise the signed path. The DET-03 block at
    // the bottom passes real anchors and does not use this helper's default.
    trustAnchors: 'runs-unsigned-artifacts',
    ...extra,
  })
  running.push(node)
  return node
}

/** The `naming.test.ts` fixture pattern — an ephemeral key derived from one byte. */
function keypair(seed: number): { priv: Uint8Array; pub: string } {
  const priv = new Uint8Array(32).fill(seed)
  return { priv, pub: toHex(ed25519.getPublicKey(priv)) }
}

// Seeds distinct from every other fixture key in the repository.
const publisher = keypair(41)
const impostor = keypair(42)

const KERNEL = 'fabric-node-fixture-kernel'

function recordFor(priv: Uint8Array, cid: CID): NameRecord {
  return signName(priv, {
    name: KERNEL,
    cid,
    version: 1,
    // Far enough out that this test never becomes a clock-dependent flake, and read
    // from the real clock rather than a constant because the guard `FabricNode`
    // composes uses `Date.now()` — a fixed epoch would expire on every run.
    expiresAt: Date.now() + 3_600_000,
  })
}

function taskFor(moduleCid: CID, inputCid: CID, record?: NameRecord): Task {
  return {
    moduleCid,
    inputCid,
    partitionIndex: 0,
    partitionCount: 1,
    label: 'public',
    ...(record === undefined ? {} : { moduleRecord: record }),
  }
}

function partitionOf(output: CanonicalValue): number {
  const p = (output as { p?: unknown }).p
  if (!(p instanceof Uint8Array) || p.length !== 4) return -1
  return new DataView(p.buffer, p.byteOffset, 4).getUint32(0, true)
}

beforeEach(async () => {
  workdir = await mkdtemp(join(tmpdir(), 'o2-net-'))
})

afterEach(async () => {
  await Promise.all(running.splice(0).map((n) => n.stop().catch(() => {})))
  await rm(workdir, { recursive: true, force: true })
})

describe('NET-01 — two nodes over TCP', () => {
  it('exchanges a message over the o2 protocol', async () => {
    const [a, b] = await Promise.all([startNode('a'), startNode('b')])
    const remoteId = await a.dial(b.multiaddrs[0]!)

    expect(remoteId).toBe(b.peerId)
    expect(a.transport.peers).toContain(b.peerId)

    // A block request is the simplest round trip that proves the protocol works.
    const bytes = new Uint8Array([1, 2, 3, 4])
    const cid = await b.store.put(bytes)
    const fetched = await a.blockstore.get(cid)
    expect(fetched).toEqual(bytes)
  }, 30_000)

  it('carries a message larger than the wire chunk size', async () => {
    const [a, b] = await Promise.all([startNode('a'), startNode('b')])
    await a.dial(b.multiaddrs[0]!)

    // 100 KiB — many chunks, so the drain/backpressure path and the reassembly
    // path both run. A framing bug shows up as a truncated or corrupted block,
    // which the CID check turns into a hard failure rather than a silent one.
    const big = new Uint8Array(100 * 1024)
    for (let i = 0; i < big.length; i++) big[i] = (i * 31) & 0xff
    const cid = await b.store.put(big)

    const fetched = await a.blockstore.get(cid)
    expect(fetched).toEqual(big)
    expect((await blockCid(fetched!)).equals(cid)).toBe(true)
    expect(a.blockstore.rejected).toBe(0)
  }, 30_000)
})

describe('NET-01 — a redundant job with every execution remote', () => {
  it('completes 4 shards at R=2 across two worker nodes', async () => {
    const [submitter, w1, w2] = await Promise.all([startNode('s'), startNode('w1'), startNode('w2')])
    await Promise.all([submitter.dial(w1.multiaddrs[0]!), submitter.dial(w2.multiaddrs[0]!)])

    // Only the submitter holds the module. The workers have empty stores and must
    // pull it — this is "code moves to data", over a socket.
    const moduleCid = await submitter.store.put(MODULE_WRITES_PARTITION)
    expect(await w1.store.has(moduleCid)).toBe(false)
    expect(await w2.store.has(moduleCid)).toBe(false)

    const executors = [
      new RemoteExecutor(w1.peerId, submitter.rpc, 'dispatches-unauthenticated'),
      new RemoteExecutor(w2.peerId, submitter.rpc, 'dispatches-unauthenticated'),
    ]
    const result = await submitJob(
      {
        moduleCid,
        shards: [{ a: 0 }, { a: 1 }, { a: 2 }, { a: 3 }].map((value) => ({ value, label: 'public' as const })),
        executors,
        nodes: publicNodes(executors),
        redundancy: 2,
        onQuorumShortfall: 'runs-at-available-redundancy',
      },
      submitter.store,
      // CHURN-03 — this test asserts nothing about checkpointing.
      { checkpoints: 'checkpoints-nothing' },
    )

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.job.complete).toBe(true)
    expect(
      result.job.shards.map((s) => (s.verification.status === 'agreed' ? partitionOf(s.verification.output) : -1)),
    ).toEqual([0, 1, 2, 3])

    // Every shard agreed, and the agreeing nodes are the two remote peer ids —
    // proof the work actually happened on the other machines.
    for (const shard of result.job.shards) {
      expect(shard.verification.status).toBe('agreed')
      if (shard.verification.status !== 'agreed') continue
      expect(shard.verification.replicas).toBe(2)
      expect(shard.verification.agreeing.map((e) => e.nodeId).sort()).toEqual([w1.peerId, w2.peerId].sort())
    }

    // R=2 over 4 shards is exactly 2x the useful work.
    expect(result.job.verificationMultiplier).toBeCloseTo(2, 6)

    // Blocks crossed the wire: the module once each despite 4 concurrent shards,
    // plus one input block per shard.
    for (const worker of [w1, w2]) {
      expect(await worker.store.has(moduleCid)).toBe(true)
      expect(worker.blockstore.fetched).toBe(1 + 4)
      expect(worker.blockstore.rejected).toBe(0)
    }
  }, 60_000)

  it('degrades to a reported failure when a worker goes away mid-job', async () => {
    const [submitter, w1, w2] = await Promise.all([startNode('s'), startNode('w1'), startNode('w2')])
    await Promise.all([submitter.dial(w1.multiaddrs[0]!), submitter.dial(w2.multiaddrs[0]!)])
    const moduleCid = await submitter.store.put(MODULE_WRITES_PARTITION)

    // Stop one worker before dispatch. Its replica must fail, and because R=2
    // leaves one surviving execution the shard reports agreement at replicas: 1 —
    // never a thrown job, and never a claim of verification it did not achieve.
    await w2.stop()

    const executors = [
      new RemoteExecutor(w1.peerId, submitter.rpc, 'dispatches-unauthenticated'),
      new RemoteExecutor(w2.peerId, submitter.rpc, 'dispatches-unauthenticated'),
    ]
    const result = await submitJob(
      {
        moduleCid,
        shards: [{ value: { a: 0 }, label: 'public' }],
        executors,
        nodes: publicNodes(executors),
        redundancy: 2,
        onQuorumShortfall: 'runs-at-available-redundancy',
      },
      submitter.store,
      // CHURN-03 — this test asserts nothing about checkpointing.
      { checkpoints: 'checkpoints-nothing' },
    )

    expect(result.ok).toBe(true)
    if (!result.ok) return
    const verification = result.job.shards[0]!.verification
    expect(verification.status).toBe('agreed')
    if (verification.status !== 'agreed') return
    expect(verification.replicas).toBe(1)
    expect(verification.agreeing.map((e) => e.nodeId)).toEqual([w1.peerId])
  }, 60_000)
})

describe('NET-01 — persistence across a restart', () => {
  it('keeps blocks written by one process retrievable by CID after a restart', async () => {
    const [submitter, worker] = await Promise.all([startNode('s'), startNode('w')])
    await submitter.dial(worker.multiaddrs[0]!)

    const moduleCid = await submitter.store.put(MODULE_WRITES_PARTITION)
    const executors = [new RemoteExecutor(worker.peerId, submitter.rpc, 'dispatches-unauthenticated')]
    const result = await submitJob(
      {
        moduleCid,
        shards: [{ a: 0 }, { a: 1 }].map((value) => ({ value, label: 'public' as const })),
        executors,
        nodes: publicNodes(executors),
        redundancy: 1,
        onQuorumShortfall: 'runs-at-available-redundancy',
      },
      submitter.store,
      // CHURN-03 — this test asserts nothing about checkpointing.
      { checkpoints: 'checkpoints-nothing' },
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.job.complete).toBe(true)

    const resultCids = result.job.shards.map((s) =>
      s.verification.status === 'agreed' ? s.verification.resultCid : null,
    )
    expect(resultCids.every((c) => c !== null)).toBe(true)

    // The directory this test handed to `startNode`, not one read back off the node.
    // `FabricNode.store` is typed as the `Blockstore` port, so there is no
    // `.directory` to ask for — which is the point: nothing outside the factory gets
    // to know, or branch on, which adapter is behind it.
    const workerDir = join(workdir, 'w')
    const sizeBeforeRestart = worker.store.size
    expect(sizeBeforeRestart).toBeGreaterThan(0)

    // Full stop, then reopen the same directory — a genuinely new store object
    // with no in-memory state carried over.
    await worker.stop()
    const reopened = await FsBlockstore.open(workerDir)

    expect(reopened.size).toBe(sizeBeforeRestart)
    // The module the worker pulled over the wire is still there, still addressed
    // by the CID the submitter computed.
    const persisted = await reopened.get(moduleCid)
    expect(persisted).toEqual(MODULE_WRITES_PARTITION)

    // And the submitter's own results survived on its side too.
    for (const cid of resultCids) {
      if (cid === null) continue
      expect(await submitter.store.has(cid)).toBe(true)
    }
  }, 60_000)
})

describe("DATA-09 and AUTH-03's serving half — three node shapes, four dispatches", () => {
  /**
   * `startNode` is the same factory call `bin/agent.ts` makes — no test-only bypass,
   * no hand-built fabric. Until Phase 15 this block proved one thing: a node built
   * this way is guarded *before anyone opts in*, and opting in changes the outcome
   * over real RPC. It now has to prove that **and** AUTH-03's serving half, because
   * the two gates are stacked and the outer one hides the inner.
   *
   * The shape of the problem, which is why this is four dispatches over three nodes
   * rather than a two-line edit (15-CONTEXT.md Risk 3). `authorize` runs before
   * `execute`, so on a node with no pinned owner key the capability refusal arrives
   * first and `guardSovereignty` never runs. DATA-09's own refusal is therefore
   * reachable by exactly one node shape: pinned to the owner, given that owner's key,
   * and still not cleared. Without `pinnedNode` below, this phase would quietly delete
   * an existing guarantee's only production-path test while leaving a green suite.
   */
  it('refuses unpinned, refuses uncleared at the sovereignty gate, accepts pinned-and-cleared, refuses that same node with no chain', async () => {
    const [submitter, defaultNode, pinnedNode, clearedNode] = await Promise.all([
      startNode('s3'),
      startNode('default'),
      startNode('pinned', {
        sovereignty: { ownerId: 'alice', ownerKey: OWNER_KEY, canExecuteSovereign: false },
      }),
      startNode('cleared', {
        sovereignty: { ownerId: 'alice', ownerKey: OWNER_KEY, canExecuteSovereign: true },
      }),
    ])
    await Promise.all([
      submitter.dial(defaultNode.multiaddrs[0]!),
      submitter.dial(pinnedNode.multiaddrs[0]!),
      submitter.dial(clearedNode.multiaddrs[0]!),
    ])

    const moduleCid = await submitter.store.put(MODULE_WRITES_PARTITION)
    // AOT-04. The WASI counterpart of the module above, over the identical input:
    // `0x80` is DAG-CBOR for the empty array, and `wasi-echo` copies stdin to stdout,
    // so a run that reaches the executor produces that same value.
    //
    // **Why these dispatches are in this block and not one of their own.** Every
    // pre-existing assertion here is green for a router composed *outside*
    // `guardSovereignty` as well as inside it. `guardSovereignty` returns before
    // `inner.execute` (`sovereignty-guard.ts`), so a mis-composition —
    // `new AbiExecutor({ native: <guarded>, wasi: <unguarded> })` — leaves the native
    // arm guarded, every native case below green, and every sovereign WASI task
    // walking past the gate. 2b is the reading that goes red on that composition, and
    // 3b/3c are its controls: without them, "the WASI task was refused" is equally
    // well explained by a node that cannot run a WASI module at all. The three sit
    // beside their native counterparts so the next reader of this block can see which
    // assertion is carrying which claim.
    const wasiCid = await submitter.store.put(wasiEcho)
    const inputCid = await submitter.store.put(new Uint8Array([0x80]))

    const sovereignTask: Task = {
      moduleCid,
      inputCid,
      partitionIndex: 0,
      partitionCount: 1,
      label: 'sovereign',
      ownerId: 'alice',
    }
    const sovereignWasiTask: Task = { ...sovereignTask, moduleCid: wasiCid }

    // 1. The safe default, observed. A node started with no `sovereignty` option at
    // all refuses even a chain that is entirely valid for it.
    //
    // **The refusal has moved, and the old string is gone.** Before Phase 15 this node
    // refused at `guardSovereignty`, with 'sovereignty' and its own peer id in the
    // reason. It now refuses one step earlier, for want of a pinned owner key. Do not
    // restore the old assertion by rewording the refusal — the point of the pinned
    // node below is that the old refusal still has a test, on the one node shape that
    // can still reach it.
    const unpinned = await new RemoteExecutor(
      defaultNode.peerId,
      submitter.rpc,
      chainSupplierFor(defaultNode.peerId),
    ).execute(sovereignTask)
    expect(unpinned.ok).toBe(false)
    if (unpinned.ok) return
    expect(unpinned.reason).toContain('unauthorized')
    expect(unpinned.reason).toContain('alice')
    // **Which refusal, not merely that one arrived** — and this line is here because
    // the two above did not discriminate. Measured: deleting the no-pinned-key
    // precedence step from `capability-authorizer.ts` left this case **green**. A node
    // with no `sovereignty` option resolves to `ownerId: ''`, so with that step gone it
    // fell through to the next one and answered *"task names owner alice, but this node
    // is pinned to owner "* — which is also prefixed `unauthorized` and also contains
    // `alice`. The plan for this phase predicted this case would go red on that
    // deletion; it did not, and this assertion is what makes the prediction true.
    expect(unpinned.reason).toContain('no pinned owner key')

    // 2. DATA-09's production-path proof, restored. Pinned to alice and holding
    // alice's key, so the chain verifies and `authorize` returns null — and then the
    // sovereignty gate refuses for want of clearance, naming itself.
    const uncleared = await new RemoteExecutor(
      pinnedNode.peerId,
      submitter.rpc,
      chainSupplierFor(pinnedNode.peerId),
    ).execute(sovereignTask)
    expect(uncleared.ok).toBe(false)
    if (uncleared.ok) return
    expect(uncleared.reason).toContain('sovereignty')
    expect(uncleared.reason).toContain(pinnedNode.peerId)

    // 2b. The same refusal for a WASI artifact, from the same line — which is what
    // says the router went *inside* the gate. Byte-identical to the reason above,
    // because a refused clearance never reaches an executor and therefore never
    // reaches the router at all.
    const unclearedWasi = await new RemoteExecutor(
      pinnedNode.peerId,
      submitter.rpc,
      chainSupplierFor(pinnedNode.peerId),
    ).execute(sovereignWasiTask)
    expect(unclearedWasi.ok).toBe(false)
    if (unclearedWasi.ok) return
    expect(unclearedWasi.reason).toBe(uncleared.reason)

    // 3. Pinned, keyed and cleared: the same task with the same chain is accepted.
    const accepted = await new RemoteExecutor(
      clearedNode.peerId,
      submitter.rpc,
      chainSupplierFor(clearedNode.peerId),
    ).execute(sovereignTask)
    expect(accepted.ok).toBe(true)

    // 3b. The control that makes 2b mean something: without it, "the WASI task was
    // refused" is equally well explained by a node that cannot run a WASI module at
    // all, whatever its clearance.
    //
    // **It cannot be the same shape as case 3, and the reason is a measurement rather
    // than a workaround.** `wasi-echo` returns its input, and this task's input is the
    // sovereign payload — so the reply body carries that payload off the node, and
    // DATA-06's egress tap refuses it by name. That is the tap doing exactly its job,
    // and a fixture chosen to slip past it would be a worse test. Measured here rather
    // than asserted from the source: `egress refused: <inputCid> on <peerId>`.
    //
    // And it is a *stronger* reading than `ok: true` would have been. The tap runs on
    // the reply body, after execution. A refusal naming the sovereign input CID means
    // the body contained that value — which it can only do if the WASI module ran and
    // echoed it. A run that had failed at instantiate would have come back
    // `instantiation failed: … wasi_snapshot_preview1 …`, which contains no sovereign
    // byte and would have egressed cleanly.
    const overTheWire = await new RemoteExecutor(
      clearedNode.peerId,
      submitter.rpc,
      chainSupplierFor(clearedNode.peerId),
    ).execute(sovereignWasiTask)
    expect(overTheWire.ok).toBe(false)
    if (overTheWire.ok) return
    expect(overTheWire.reason.startsWith('egress refused: ')).toBe(true)
    expect(overTheWire.reason).toContain(inputCid.toString())
    // The discrimination that carries the whole case: this is **not** the refusal 2b
    // got. Clearance passed on this node, and a different gate answered.
    expect(overTheWire.reason).not.toContain('sovereignty')

    // 3c. And the value itself, read through `clearedNode.executor` — the same object
    // `serveAgent` was handed, so this is the serving path with the wire removed. No
    // reply frame leaves the node, so nothing egresses and the tap has nothing to
    // refuse; what is left is the sovereignty gate and the router beneath it, which is
    // exactly the pair under test.
    const acceptedWasi = await clearedNode.executor.execute(sovereignWasiTask)
    expect(acceptedWasi.ok).toBe(true)
    if (!acceptedWasi.ok) return
    expect(acceptedWasi.output).toEqual([])

    // 4. The control that makes assertion 3 mean something. Same node, same task, one
    // argument changed: no chain. Without this reading, "the cleared node accepts" is
    // equally well explained by an authorizer that accepts everything.
    const unchained = await new RemoteExecutor(
      clearedNode.peerId,
      submitter.rpc,
      'dispatches-unauthenticated',
    ).execute(sovereignTask)
    expect(unchained.ok).toBe(false)
    if (unchained.ok) return
    expect(unchained.reason).toContain('no capability chain supplied')
  }, 60_000)
})

describe('CAP-01 — a real FabricNode refuses a declared module against sovereign data', () => {
  /**
   * **Deliberately mixed dispatch shape.** Case 1, the refusal, goes over real RPC
   * via `RemoteExecutor`, because this is exactly where "readable by the requestor"
   * needs proving at the real RPC boundary. Cases 2 and 3, the accepted controls,
   * read through `node.executor.execute` directly, the same way the `DET-03` block
   * below reads its own dispatches — sidestepping whether that module's output
   * happens to trip the egress tap on a sovereign-labelled reply, a question this
   * plan does not need to answer to prove criteria 3 and 4.
   *
   * **`takeSovereignHold` registers a sovereign task's input bytes before the
   * executor ever runs — refused or not — so "nothing executed" does not mean "the
   * tap has nothing to scan".** Measured directly: the fixture below first used
   * `[0x80]`, the same byte `MODULE_WRITES_PARTITION`'s sibling block above uses, and
   * case 1 failed with the RPC reply rewritten to `egress refused: …`, because
   * `[0x80]` is also the middle byte of the em dash `describeNetworkReachRefusal`'s
   * own prose contains — the egress tap's contiguous-byte scan (`egress.ts`'s
   * `violationIn`) matched CAP-01's own refusal *reason string*, not any executed
   * output. See the fixture's own comment for the byte value that avoids it.
   *
   * Each case starts its own node via `startNode` rather than sharing one across
   * `it`s: this file's `afterEach` stops every node in the module-level `running`
   * array after every test, so a node built in one case would already be stopped by
   * the time the next case ran.
   */
  async function fixture(name: string): Promise<{ node: FabricNode; moduleCid: CID; inputCid: CID }> {
    const node = await startNode(name, {
      sovereignty: { ownerId: 'alice', ownerKey: OWNER_KEY, canExecuteSovereign: true },
    })
    const moduleCid = await node.store.put(MODULE_WRITES_PARTITION)
    // Deliberately NOT `[0x80]`, the byte the DATA-09 block above uses. `0x80` is the
    // DAG-CBOR header for an empty array and also the middle byte of an em dash's
    // UTF-8 encoding (`E2 80 94`) — and `describeNetworkReachRefusal`'s own prose uses
    // one. Registering `[0x80]` as this task's sovereign payload made the egress tap's
    // contiguous-byte scan (`egress.ts#violationIn`) match CAP-01's own refusal
    // *reason string*, over an em dash it never touched, and rewrite it to
    // `egress refused: …` before it reached the RPC boundary — observed directly, not
    // reasoned about: the RPC assertions below failed with exactly that substitute
    // text until this fixture stopped using `0x80`. A four-byte, non-CBOR-header,
    // non-UTF-8-continuation value sidesteps the collision without touching
    // `network-reach-guard.ts`'s wording, which is outside this plan's scope.
    const inputCid = await node.store.put(new Uint8Array([0x11, 0x22, 0x33, 0x44]))
    return { node, moduleCid, inputCid }
  }

  function declaringRecord(moduleCid: CID): NameRecord {
    return signName(publisher.priv, {
      name: 'cap01-reaches',
      cid: moduleCid,
      version: 1,
      expiresAt: Date.now() + 3_600_000,
      wantsNetworkReach: true,
    })
  }

  function nonDeclaringRecord(moduleCid: CID): NameRecord {
    return signName(publisher.priv, {
      name: 'cap01-reaches',
      cid: moduleCid,
      version: 1,
      expiresAt: Date.now() + 3_600_000,
    })
  }

  it('refuses over real RPC, before anything executes, a sovereign task whose module declares network reach', async () => {
    const [submitter, { node, moduleCid, inputCid }] = await Promise.all([
      startNode('s-cap01-refuse'),
      fixture('cap01-refuse'),
    ])
    await submitter.dial(node.multiaddrs[0]!)

    const declaring = declaringRecord(moduleCid)
    const sovereignTask: Task = {
      moduleCid,
      inputCid,
      partitionIndex: 0,
      partitionCount: 1,
      label: 'sovereign',
      ownerId: 'alice',
      moduleRecord: declaring,
    }

    const outcome = await new RemoteExecutor(
      node.peerId,
      submitter.rpc,
      chainSupplierFor(node.peerId),
    ).execute(sovereignTask)
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    // Readable at the RPC boundary — the reason names the node, the module, the
    // label and the mechanism.
    expect(outcome.reason).toContain(node.peerId)
    expect(outcome.reason).toContain(moduleCid.toString())
    expect(outcome.reason).toContain('sovereign')
    expect(outcome.reason).toContain('network reach')
    // The discrimination that carries the case: this is CAP-01's own guard, not the
    // sovereignty gate this node was deliberately cleared past.
    expect(outcome.reason).not.toContain('sovereignty violation')
  }, 60_000)

  /**
   * **Re-cut 2026-11-22 by plan 47-13 (CAP-02).** This case read "runs the identical declaring
   * module as a public task" and asserted `ok: true`: Phase 46 refused only against sovereign
   * data, so a declaring public task ran. Phase 47's locked ruling (47-CONTEXT.md, "Capability
   * mismatch") is that a node without a fetch service refuses every declaring task by name, and
   * this node runs unsigned artifacts, which can never grant. Observed red at 47-13's wiring:
   * `expected false to be true`. The case still discriminates what it was written to: the
   * refusal is CAP-02's `reach-not-offered`, NOT CAP-01's sovereign refusal, so the sovereign
   * case above is still not a fixture that refuses everything. The positive control for a
   * declaring public task now lives where a grant exists: `reach-fetch.node.test.ts`'s
   * "CAP-02 - success criterion 1 at a real FabricNode".
   */
  it('refuses the identical declaring module as a public task on a node that offers no reach, by name and not as the sovereign refusal', async () => {
    const { node, moduleCid, inputCid } = await fixture('cap01-public-control')
    const declaring = declaringRecord(moduleCid)
    const publicTask: Task = {
      moduleCid,
      inputCid,
      partitionIndex: 0,
      partitionCount: 1,
      label: 'public',
      moduleRecord: declaring,
    }

    const outcome = await node.executor.execute(publicTask)
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.reason).toContain(node.peerId)
    expect(outcome.reason).toContain(moduleCid.toString())
    expect(outcome.reason).toContain('does not offer it (unsigned-artifacts: ')
    expect(outcome.reason).toContain('capability mismatch')
    expect(outcome.reason).not.toContain('labelled sovereign')
  }, 60_000)

  it('runs a sovereign task whose module declares nothing, read through node.executor directly', async () => {
    const { node, moduleCid, inputCid } = await fixture('cap01-nondeclaring-control')
    const nonDeclaring = nonDeclaringRecord(moduleCid)
    const sovereignTask: Task = {
      moduleCid,
      inputCid,
      partitionIndex: 0,
      partitionCount: 1,
      label: 'sovereign',
      ownerId: 'alice',
      moduleRecord: nonDeclaring,
    }

    const outcome = await node.executor.execute(sovereignTask)
    expect(outcome.ok).toBe(true)
  }, 60_000)
})

describe('DET-03 — a production node runs only a module a pinned anchor vouched for', () => {
  /**
   * Read through `node.executor` directly, not over RPC, and that is the point rather
   * than a shortcut. The guard is composed once at construction, inside the same
   * expression `serveAgent` is handed — so a caller that bypasses the wire entirely
   * gets the identical refusal a remote dispatch would. That is the property the
   * comment above `guardSovereignty`'s composition already claims for its own subject;
   * these read it for this one. Deleting the composition line in `fabric-node.ts`
   * fails every case below with RPC untouched.
   */
  async function fixture(
    name: string,
    trustAnchors: FabricNodeOptions['trustAnchors'],
  ): Promise<{ node: FabricNode; moduleCid: CID; inputCid: CID }> {
    const node = await startNode(name, { trustAnchors })
    const moduleCid = await node.store.put(MODULE_WRITES_PARTITION)
    const inputCid = await node.store.put(new Uint8Array([0x80]))
    return { node, moduleCid, inputCid }
  }

  it('executes a task the pinned anchor signed, and refuses the same task with the record omitted', async () => {
    const { node, moduleCid, inputCid } = await fixture('anchored', [publisher.pub])

    // The positive control, and it comes first deliberately: without it every refusal
    // below is equally well explained by a node that refuses everything.
    const signed = await node.executor.execute(
      taskFor(moduleCid, inputCid, recordFor(publisher.priv, moduleCid)),
    )
    expect(signed.ok).toBe(true)

    const bare = await node.executor.execute(taskFor(moduleCid, inputCid))
    expect(bare.ok).toBe(false)
    if (bare.ok) return
    expect(bare.reason).toContain('signed name record')
    expect(bare.reason).toContain(moduleCid.toString())
  }, 60_000)

  it('refuses a record signed by a key that was never pinned', async () => {
    const { node, moduleCid, inputCid } = await fixture('impostor', [publisher.pub])

    const outcome = await node.executor.execute(
      taskFor(moduleCid, inputCid, recordFor(impostor.priv, moduleCid)),
    )
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.reason).toContain('not a pinned trust anchor')
    expect(outcome.reason).toContain(impostor.pub)
  }, 60_000)

  it('trusts nobody when the anchor set is empty, and refuses signed and bare alike', async () => {
    // An empty set is a node that has been told to trust nobody. That is the correct
    // reading of an empty set and is deliberately not special-cased into meaning the
    // opt-out. No binary produces this value — it is reachable only from TypeScript —
    // and it is asserted because the type admits it.
    const { node, moduleCid, inputCid } = await fixture('nobody', [])

    const signed = await node.executor.execute(
      taskFor(moduleCid, inputCid, recordFor(publisher.priv, moduleCid)),
    )
    expect(signed.ok).toBe(false)

    const bare = await node.executor.execute(taskFor(moduleCid, inputCid))
    expect(bare.ok).toBe(false)
  }, 60_000)

  it('runs an unsigned task when the call site wrote down that it wants one', async () => {
    // The escape hatch, doing exactly what it says and nothing more. Without this the
    // literal could be a no-op nobody would notice.
    const { node, moduleCid, inputCid } = await fixture('unsigned', 'runs-unsigned-artifacts')

    const outcome = await node.executor.execute(taskFor(moduleCid, inputCid))
    expect(outcome.ok).toBe(true)
  }, 60_000)

  it('answers a remote dispatch the same way it answers a local one', async () => {
    // The guard sits at construction, so the two routes cannot disagree. This is the
    // one case that reads the refusal back over a real socket, which is what says the
    // reason survives the wire rather than only the outcome.
    const [submitter, worker] = await Promise.all([
      startNode('s-det03'),
      startNode('w-det03', { trustAnchors: [publisher.pub] }),
    ])
    await submitter.dial(worker.multiaddrs[0]!)

    const moduleCid = await submitter.store.put(MODULE_WRITES_PARTITION)
    const inputCid = await submitter.store.put(new Uint8Array([0x80]))
    const remote = new RemoteExecutor(worker.peerId, submitter.rpc, 'dispatches-unauthenticated')

    const bare = await remote.execute(taskFor(moduleCid, inputCid))
    expect(bare.ok).toBe(false)
    if (bare.ok) return
    expect(bare.reason).toContain('signed name record')

    const signed = await remote.execute(
      taskFor(moduleCid, inputCid, recordFor(publisher.priv, moduleCid)),
    )
    expect(signed.ok).toBe(true)
  }, 60_000)
})

/**
 * CAP-04 (47-17), success criterion 4's capability clause, read off real nodes' published
 * records. A node publishes `network-reach` in its signed `CapabilityRecord.features` exactly
 * when it built a fetch service, and `discoverExecutors` selects by it. Four shapes in one
 * run, each failing at most one condition of the fetch service's construction rule:
 *
 * - `offers`: `reachGrants`, a pinned anchor, a certificate. Publishes the feature.
 * - `no-grants`: no `reachGrants`. Publishes `[]`.
 * - `unsigned`: runs unsigned artifacts. Publishes `[]`.
 * - `unenrolled`: no certificate, so no records at all (`holds-no-records`).
 *
 * Each shape is also dispatched a declaring public task through `node.executor`, so
 * advertisement and refusal are read off the SAME node: every node that publishes no feature
 * refuses as `reach-not-offered` with its own `why`, and the one that publishes it does not
 * (its grants cover nothing, so it refuses as not-granted, which is a grant decision and not
 * a capability mismatch).
 */
describe('CAP-04 - a node advertises network reach exactly when it offers it', () => {
  const USER_SEED = new Uint8Array(SEED_BYTES).fill(0xd7)
  const REACH_HOST = 'reach.o2.test'
  const grants = { operatorKey: 'ab'.repeat(32), chains: [] }

  /**
   * The record a node's `RecordPublisher` put into the keyspace, read with the DHT's own local
   * read. The RPC reading below covers the serving index's call of `recordsFrom`; this one covers
   * the publisher's, which is a second call site. **It depends on a private member of a pinned
   * library**, `@libp2p/kad-dht`'s `contentFetching.getLocal`, for the reason
   * `reach-advertisement.browser.test.ts` gives; a moved member throws a `TypeError` by name.
   */
  async function keyspaceFeatures(node: FabricNode): Promise<readonly string[]> {
    const reader = (node.dht as unknown as {
      readonly contentFetching: { getLocal(key: Uint8Array): Promise<{ readonly value: Uint8Array }> }
    }).contentFetching
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline) {
      try {
        const records = decodeNodeRecords((await reader.getLocal(dhtKeyForNodeKey(node.nodeKey))).value as Uint8Array<ArrayBuffer>)
        if (records !== null && records.certificate.nodeKey === node.nodeKey) return records.capabilities.features
      } catch {
        // Not written yet: the start path's publish is not awaited.
      }
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    throw new Error(`no keyspace record for ${node.nodeKey} inside 10 s`)
  }

  async function declaringTask(node: FabricNode): Promise<Task> {
    const moduleCid = await node.store.put(MODULE_WRITES_PARTITION)
    const inputCid = await node.store.put(new Uint8Array([0x11, 0x22, 0x33, 0x44]))
    const moduleRecord = signName(publisher.priv, {
      name: 'cap04-advertises',
      cid: moduleCid,
      version: 1,
      expiresAt: Date.now() + 3_600_000,
      wantsNetworkReach: true,
      wantedHosts: [REACH_HOST],
    })
    return { moduleCid, inputCid, partitionIndex: 0, partitionCount: 1, label: 'public', moduleRecord }
  }

  it('publishes network-reach only on the node with a fetch service, and discovery selects it by that feature', async () => {
    const provider = await startNode('cap04-provider', {
      trustAnchors: [publisher.pub],
      issuesCertificates: 'issues-without-an-aggregate-budget',
    })
    const enrolled = { enrollment: { userPrivateKey: USER_SEED, providerAddr: provider.multiaddrs[0] ?? '' } }
    const [offers, noGrants, unsigned, unenrolled] = await Promise.all([
      startNode('cap04-offers', { reachGrants: grants, trustAnchors: [publisher.pub], ...enrolled }),
      startNode('cap04-no-grants', { trustAnchors: [publisher.pub], ...enrolled }),
      startNode('cap04-unsigned', { reachGrants: grants, trustAnchors: 'runs-unsigned-artifacts', ...enrolled }),
      startNode('cap04-unenrolled', { reachGrants: grants, trustAnchors: [publisher.pub] }),
    ])
    expect([offers, noGrants, unsigned].map((node) => node.certificate !== null)).toEqual([true, true, true])
    expect(unenrolled.certificate).toBeNull()
    const shapes = [offers, noGrants, unsigned, unenrolled]
    expect(shapes.map((node) => node.offersNetworkReach)).toEqual([true, false, false, false])

    // The records each node PUBLISHES, read over the wire from that node, never off the object.
    for (const node of shapes) await provider.dial(node.multiaddrs[0]!)
    const servedBy = new Map(shapes.map((node) => [node.nodeKey, node]))
    const recordsFor = async (nodeKey: string): Promise<NodeRecords | undefined> => {
      const node = servedBy.get(nodeKey)
      return node === undefined ? undefined : new RpcRecordIndex(provider.rpc, () => [node.peerId]).recordsFor(nodeKey)
    }
    const [offersRecords, noGrantsRecords, unsignedRecords, unenrolledRecords] = await Promise.all(
      shapes.map((node) => recordsFor(node.nodeKey)),
    )
    expect(offersRecords?.capabilities.features).toStrictEqual([NETWORK_REACH_FEATURE])
    expect(NETWORK_REACH_FEATURE).toBe('network-reach')
    // Additive: a node with no fetch service publishes exactly the `[]` it published before.
    expect(noGrantsRecords?.capabilities.features).toStrictEqual([])
    expect(unsignedRecords?.capabilities.features).toStrictEqual([])
    expect(unenrolledRecords).toBeUndefined()
    for (const records of [offersRecords, noGrantsRecords, unsignedRecords]) {
      expect(verifyCapabilityRecord(records!.capabilities, Date.now())).toBe(true)
    }
    // The same value in the keyspace, written by the publisher's own call.
    expect(await Promise.all([offers, noGrants, unsigned].map(keyspaceFeatures))).toStrictEqual([
      [NETWORK_REACH_FEATURE],
      [],
      [],
    ])

    const index: RecordIndex = {
      providers: async () => shapes.map((node) => node.nodeKey),
      recordsFor,
    }
    const options = { trustedIssuers: new Set([provider.issuerKey as string]), now: Date.now() }
    const inputCid = await blockCid(new Uint8Array([0xc4]))
    const asked = await discoverExecutors({ inputCid, requiredFeatures: [NETWORK_REACH_FEATURE] }, index, options)
    expect(asked.executors.map((executor) => executor.nodeKey)).toEqual([offers.nodeKey])
    const reasons = new Map(asked.excluded.map((exclusion) => [exclusion.reason.nodeKey, exclusion.reason]))
    expect(reasons.get(noGrants.nodeKey)).toEqual({ kind: 'missing-features', nodeKey: noGrants.nodeKey, missing: [NETWORK_REACH_FEATURE] })
    expect(reasons.get(unsigned.nodeKey)).toEqual({ kind: 'missing-features', nodeKey: unsigned.nodeKey, missing: [NETWORK_REACH_FEATURE] })
    expect(reasons.get(unenrolled.nodeKey)).toEqual({ kind: 'no-records', nodeKey: unenrolled.nodeKey })
    // The control: asked for nothing, every enrolled shape qualifies, so the exclusion above is
    // the feature and nothing else.
    const unasked = await discoverExecutors({ inputCid }, index, options)
    expect(unasked.executors.map((executor) => executor.nodeKey).sort()).toEqual(
      [offers.nodeKey, noGrants.nodeKey, unsigned.nodeKey].sort(),
    )

    // Advertisement and refusal agree on the same node.
    const refusals = await Promise.all(
      shapes.map(async (node) => {
        const outcome = await node.executor.execute(await declaringTask(node))
        expect(outcome.ok, node.peerId).toBe(false)
        return outcome.ok ? '' : outcome.reason
      }),
    )
    expect(refusals[0]).not.toContain('does not offer it')
    expect(refusals[0]).toContain(`network reach not granted on ${offers.peerId}`)
    expect(refusals[1]).toContain('does not offer it (no-reach-grants: ')
    expect(refusals[2]).toContain('does not offer it (unsigned-artifacts: ')
    expect(refusals[3]).toContain('does not offer it (holds-no-certificate: ')
    for (const refusal of refusals.slice(1)) expect(refusal).toContain('capability mismatch')
  }, 120_000)
})

describe('AOT-04 — a node from the ordinary factory runs a WASI command module', () => {
  /**
   * The production call site, read through `node.executor`.
   *
   * `node.executor` is the identical object handed to `serveAgent` below its
   * composition in `fabric-node.ts`, so this is the serving path rather than a
   * parallel one — the same argument the DET-03 block above makes for its own subject.
   * `startNode` is the same factory call `bin/agent.ts` makes: no test-only bypass, no
   * hand-built fabric, and **no flag** — this phase adds none, and a node's ability to
   * run a translated artifact is not a property of how it was started.
   *
   * **The single-line deletion that turns this red is the `wasi:` argument of the
   * `new AbiExecutor({ … })` literal in `fabric-node.ts`.** Planted and measured on
   * 2026-08-04, not predicted: pointing that argument at the native arm turns three
   * cases in this file red, and this one comes back
   *
   *   `instantiation failed: WebAssembly.instantiate(): Import #0 "wasi_snapshot_preview1": module is not an object or function`
   *
   * — relayed verbatim from the killable thread, because the native arm does not
   * supply that namespace and `WebAssembly.instantiate` says which one it wanted.
   *
   * **What this does not establish.** `wasi-echo` is a hand-written fixture compiled
   * from `.wat` in this repository, not an artifact `elfconv` produced. So this proves
   * the composition routes and that the WASI arm is real and reachable in production —
   * the claim about a *translated* artifact, across real processes, is Plan 21-05's and
   * needs the container.
   */
  it('executes it through the same executor a remote dispatch reaches', async () => {
    const node = await startNode('aot-wasi')
    const moduleCid = await node.store.put(wasiEcho)
    // DAG-CBOR for the empty array. `wasi-echo` reads stdin to EOF and writes it back,
    // so the output block is the input block and decodes to the same value — which is
    // what makes a WASI shard and a native shard over one input directly comparable.
    const inputCid = await node.store.put(new Uint8Array([0x80]))

    const outcome = await node.executor.execute({
      moduleCid,
      inputCid,
      partitionIndex: 0,
      partitionCount: 1,
      label: 'public',
    })

    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.output).toEqual([])
    // One byte in and one byte out, under the definition both executors share.
    expect(outcome.fuelUsed).toBe(2)
    // Unsigned: this node was never enrolled, and `node.executor` is the layer beneath
    // the signing wrapper on both tiers by construction.
    expect(outcome.attestation).toBe('signed-by-nobody')
  }, 60_000)

  it('still runs a native module from the same node, unchanged', async () => {
    // The control. Without it, "the WASI dispatch succeeded" is equally well explained
    // by a node that routes everything to the WASI arm.
    const node = await startNode('aot-both')
    const wasiModule = await node.store.put(wasiEcho)
    const nativeModule = await node.store.put(MODULE_WRITES_PARTITION)
    const inputCid = await node.store.put(new Uint8Array([0x80]))
    const at = (moduleCid: CID): Task => ({
      moduleCid,
      inputCid,
      partitionIndex: 3,
      partitionCount: 4,
      label: 'public',
    })

    const native = await node.executor.execute(at(nativeModule))
    expect(native.ok).toBe(true)
    if (!native.ok) return
    expect(partitionOf(native.output)).toBe(3)

    const wasi = await node.executor.execute(at(wasiModule))
    expect(wasi.ok).toBe(true)

    // One node, one executor, two ABIs, chosen per artifact. This is the reading that
    // says the choice is not a property of the node.
    expect(node.executor.nodeId).toBe(node.peerId)
  }, 60_000)
})

describe('bin/agent.ts names its anchors on the way in and on the way out', () => {
  const AGENT: string = readFileSync(fileURLToPath(new URL('./bin/agent.ts', import.meta.url)), 'utf8')

  it('offers the flag in its usage line', () => {
    expect(AGENT).toContain('--trust-anchor')
  })

  it('prints the set it actually pinned, not the one the source says it should', () => {
    // An anchor is a public key, so publishing it discloses nothing, and it converts
    // "the default is what the source says" into a reading a parent process can take.
    // Plan 14-05 takes it across a real process boundary; this only asserts the field
    // is in the line, which is the half that can be checked without spawning.
    expect(AGENT).toContain('trustAnchors')
  })
})
