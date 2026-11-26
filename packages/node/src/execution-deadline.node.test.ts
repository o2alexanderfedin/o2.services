import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_TASK_DEADLINE_MS, MemoryBlockstore, WorkerExecutor } from '@o2/core'
import type { ComputeThread, Task } from '@o2/core'
import { DEFAULT_RPC_TIMEOUT_MS, RpcEndpoint, encodeRequest, parseResponse } from '@o2/net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
// Test-only relative import — see the note in packages/net/src/distributed.test.ts.
import { MODULE_ECHOES_INPUT, MODULE_NEVER_RETURNS } from '../../core/src/executor/fixtures.ts'
import { FabricNode } from './fabric-node.ts'
import { workerThread } from './worker-thread.ts'

/**
 * SCHED-06 — a peer's module cannot hold this node's event loop.
 *
 * `FabricNode.start` serves `authorize: 'serves-unauthenticated'`, so anyone who can
 * dial `/o2/rpc/1.0.0` reaches `executor.execute`. A guest `run()` is a synchronous
 * call and V8 has no fuel, so a 52-byte looping module used to wedge the process
 * outright: the admission slot's `finally` sat around an `await` that never settled,
 * and the RPC timeout's own `setTimeout` could not even fire. Reproduced by killing
 * the process at 15 s.
 *
 * What this file asserts is the whole claim and nothing softer: the module's
 * requestor is told, in a named outcome, inside the deadline; the node answers the
 * *next* request, which is the event loop being alive; and the slot comes back.
 *
 * Before the fix this hangs and fails on its own timeout, which is the right shape of
 * failure — there is no assertion a wedged node can reach.
 */

/**
 * The band the deadline's slope must fall in — 47-GAPS A23, owner ruling 2026-11-22: a
 * comparative reading, not a raised threshold. See the promptness assertion for what is
 * compared. Measured 2026-11-22, warmed fixture, `slope` as printed:
 *
 * | conditions | 1500 ms arm over | 4500 ms arm over | slope |
 * |------------|------------------|------------------|-------|
 * | alone, load about 20 (2 runs) | 18.6 to 21.9 ms | 35.0 to 42.9 ms | 1.005 to 1.007 |
 * | alone, 128 CPU burners, load 49 to 144 (3 runs) | 58.2 to 164.3 ms | 41.0 to 124.1 ms | 0.959 to 1.022 |
 * | deadline planted at twice its value, alone | 1518.7 ms | 4610.8 ms | **2.031**, red |
 * | the same plant, 128 CPU burners (2 runs) | 1564.0 to 1805.6 ms | 4614.7 to 4709.5 ms | **1.968 to 2.017**, red |
 *
 * A correct deadline reads 1 and a doubled one reads 2, so the band is centred on 1 and
 * stops half-way to 2. Under 32 disk writers the case does not reach this line: node start-up
 * outruns the 30 s case budget, the stated limit of 47-GAPS A14.
 */
const SLOPE_BAND = [0.5, 1.5] as const

let workdir: string
const running: FabricNode[] = []

beforeEach(async () => {
  workdir = await mkdtemp(join(tmpdir(), 'o2-execution-deadline-'))
})

afterEach(async () => {
  await Promise.all(running.splice(0).map((node) => node.stop().catch(() => {})))
  await rm(workdir, { recursive: true, force: true })
})

async function startNode(name: string, extra: Record<string, unknown> = {}): Promise<FabricNode> {
  const node = await FabricNode.start({
    relayAdmission: 'admits-any-peer',
    startReporting: 'reports-its-own-start',
    blockstoreDir: join(workdir, name),
    // Port 0: the OS picks a free port, so concurrent runs cannot collide.
    listen: ['/ip4/127.0.0.1/tcp/0'],
    // DET-03: this file's subject is the task deadline — a module that must actually
    // run and then be killed. A provenance refusal would return before the module ran
    // at all, so the opt-out is what keeps this file measuring its own subject. Stated
    // rather than defaulted, which is the point of the field being required.
    trustAnchors: 'runs-unsigned-artifacts',
    ...extra,
  })
  running.push(node)
  return node
}

it('SCHED-06 — a module that never returns is failed by the deadline, and the node keeps serving', async () => {
  // Short enough that the whole case fits a test budget, and it is *injected* rather
  // than defaulted so the number this asserts against is the one under test. Two servers,
  // the second with three times the deadline: the comparison is between them (A23).
  const deadlineMs = 1_500
  const longDeadlineMs = 4_500
  const [server, slow, client] = await Promise.all([
    startNode('server', { taskDeadlineMs: deadlineMs }),
    startNode('slow', { taskDeadlineMs: longDeadlineMs }),
    startNode('client'),
  ])
  await client.dial(server.multiaddrs[0]!)
  await client.dial(slow.multiaddrs[0]!)

  const rpc: RpcEndpoint = client.rpc
  /**
   * One exec of the looping module on `to`. Only the client holds the blocks, so the server
   * pulls both over the wire — the same route any peer's module arrives by.
   */
  const execOnce = async (
    to: FabricNode,
    moduleBytes: Uint8Array<ArrayBuffer> = MODULE_NEVER_RETURNS,
  ): Promise<{ reply: ReturnType<typeof parseResponse>; ms: number }> => {
    const moduleCid = await client.store.put(moduleBytes)
    const inputCid = await client.store.put(new Uint8Array([0x0a]))
    const at = performance.now()
    const reply = parseResponse(
      await rpc.request(
        to.peerId,
        encodeRequest({
          kind: 'exec',
          task: { moduleCid, inputCid, partitionIndex: 0, partitionCount: 1, label: 'public' },
        }),
      ),
    )
    return { reply, ms: performance.now() - at }
  }

  // Warm both servers first: one exec of a module that returns at once, on each. The first
  // exec on a fresh node pays for its compute thread and the first block pulls, which
  // measured 240 ms to 1.6 s (2026-11-22) against about 20 ms for the next; paid inside one
  // arm only, that cost is what a slope reads. Planted at twice the deadline under 128 CPU
  // burners, an unwarmed fixture read slope 1.449, green: the first arm carried 1.8 s of it.
  for (const to of [server, slow]) {
    const warm = await execOnce(to, MODULE_ECHOES_INPUT)
    expect(warm.reply?.kind === 'exec' && warm.reply.outcome.ok, 'the warm-up exec did not succeed').toBe(true)
  }

  // One after the other, never at once, so neither arm loads the other.
  const { reply, ms: elapsed } = await execOnce(server)
  const { reply: longReply, ms: longElapsed } = await execOnce(slow)

  // (a) A named outcome, not a timeout. `exec ok:false` and not `{kind:'error'}`:
  // churn.ts files `error` as a NODE condition, and a hostile module is a TASK one.
  for (const [r, by] of [
    [reply, server],
    [longReply, slow],
  ] as const) {
    expect(r?.kind).toBe('exec')
    if (r?.kind !== 'exec') return
    expect(r.outcome.ok).toBe(false)
    if (r.outcome.ok) return
    expect(r.outcome.reason).toMatch(/exceeded \d+ms/)
    expect(r.outcome.reason).toContain(by.peerId)
  }
  // Promptness, and the only claim here the assertions above do not already carry.
  // That the RPC budget was not what ended this is settled causally — a timeout
  // rejects `rpc.request` and there would be no `reply` to parse — so what is left
  // for a clock is whether the deadline is enforced *near* its configured value or
  // merely eventually.
  //
  // **A comparative reading since 2026-11-22 (47-GAPS A23).** This line read
  // `expect(elapsed).toBeLessThan(2_500)`, an absolute sited on 2026-08-01 (22 runs,
  // 1517.8 to 1534.7 ms). It went red in 2 of 3 node lanes on 2026-11-22 at
  // `2570.03` and `3509.25`, green alone each time: the lane's load lengthens the round
  // trip around the deadline, and a fixed 1 s of headroom encodes the host of the day.
  //
  // A first comparative version held the lateness to 4 no-op exec round trips taken just
  // before. It went red in a node lane at ratio 6.68: the calibration was taken in a quiet
  // moment and the deadline in a loaded one. So the comparison is now arm against arm of
  // one fixture: the same module, the same route, on a server whose deadline is three times
  // longer. Everything around the deadline (the block pulls, the thread, the reply) is in
  // both elapsed times and cancels in their difference, which leaves the deadline itself:
  // `slope = (longElapsed - elapsed) / (longDeadlineMs - deadlineMs)` is 1 when each
  // deadline fires at its own value. A deadline enforced at twice its value reads 2; one
  // that ignores its value reads 0. The band is `SLOPE_BAND`.
  const slope = (longElapsed - elapsed) / (longDeadlineMs - deadlineMs)
  process.stdout.write(
    `[SCHED-06 / deadline] ${deadlineMs}ms arm ${elapsed.toFixed(1)}ms (over ${(elapsed - deadlineMs).toFixed(1)}), ` +
      `${longDeadlineMs}ms arm ${longElapsed.toFixed(1)}ms (over ${(longElapsed - longDeadlineMs).toFixed(1)}); ` +
      `slope ${slope.toFixed(3)}\n`,
  )
  expect(elapsed).toBeGreaterThanOrEqual(deadlineMs)
  expect(longElapsed).toBeGreaterThanOrEqual(longDeadlineMs)
  expect(
    slope >= SLOPE_BAND[0] && slope <= SLOPE_BAND[1],
    `the two deadlines answered ${elapsed.toFixed(1)} ms and ${longElapsed.toFixed(1)} ms for ${deadlineMs} ms ` +
      `and ${longDeadlineMs} ms: slope ${slope.toFixed(3)}, outside [${SLOPE_BAND.join(', ')}]`,
  ).toBe(true)

  // (b) The event loop is alive. This is the claim; everything above is how it is
  // reported. A wedged node cannot answer at all.
  const second = parseResponse(
    await rpc.request(server.peerId, encodeRequest({ kind: 'offer', shardId: 'after-the-deadline' })),
  )
  expect(second?.kind).toBe('offer')

  // (c) The admission slot came back — `serveAgent`'s `finally` really ran, rather
  // than sitting around an await that never settled.
  expect(server.admission.inFlight).toBe(0)
  expect(slow.admission.inFlight).toBe(0)
}, 30_000)

it('SCHED-06 — the task deadline sits inside the RPC budget, so the requestor is told', () => {
  // NET-10's argument applied to time. If a node could take longer to give up on a
  // task than its requestor takes to give up on the node, the requestor would sit
  // out its whole budget and learn only that nothing came back — unable to tell
  // "your module never returned" from "that node is gone".
  //
  // A tracked relation rather than a comment, and asserted here because this is the
  // package that can see both constants: `@o2/core` must not depend on `@o2/net`.
  expect(DEFAULT_TASK_DEADLINE_MS).toBeLessThan(DEFAULT_RPC_TIMEOUT_MS)
})

/**
 * **47-GAPS B32 — on a real `node:worker_threads` thread, a worker that did not start is
 * refused by name, and a guest that spins on a cold thread is still an overrun.**
 *
 * The first arm holds a real thread's messages, its start report included, past the deadline:
 * a stand-in for a worker whose start-up is slow. The second is the control the start report
 * must not break: a looping module on a thread built for it, so the report has to leave the
 * thread before the guest's synchronous spin takes it (read as an order, with no deadline).
 */
describe('47-GAPS B32 — a worker that did not start, on a real thread', () => {
  async function seeded(moduleBytes: Uint8Array<ArrayBuffer>): Promise<{ blockstore: MemoryBlockstore; task: Task }> {
    const blockstore = new MemoryBlockstore()
    const moduleCid = await blockstore.put(moduleBytes)
    const inputCid = await blockstore.put(new Uint8Array([0x0a]) as Uint8Array<ArrayBuffer>)
    return { blockstore, task: { moduleCid, inputCid, partitionIndex: 0, partitionCount: 1 } }
  }

  /** `workerThread()`, with everything it reports held `delayMs` from its creation. */
  function slowStartingThread(delayMs: number): () => ComputeThread {
    return () => {
      const inner = workerThread()
      const ready = new Promise<void>((resolve) => setTimeout(resolve, delayMs))
      return {
        post: (request) => inner.post(request),
        onResponse: (handler) => inner.onResponse((response) => void ready.then(() => handler(response))),
        onError: (handler) => inner.onError(handler),
        ...(inner.onStart === undefined
          ? {}
          : { onStart: (handler: () => void) => inner.onStart?.(() => void ready.then(handler)) }),
        kill: () => inner.kill(),
      }
    }
  }

  it('refuses a task whose thread did not start before the deadline, with its own reason', async () => {
    const { blockstore, task } = await seeded(MODULE_ECHOES_INPUT)
    const executor = new WorkerExecutor({ nodeId: 'node', blockstore, createThread: slowStartingThread(900), deadlineMs: 300 })
    try {
      expect(await executor.execute(task)).toStrictEqual({ ok: false, reason: 'worker did not start within 300ms on node', failure: 'node' })
    } finally {
      executor.terminate()
    }
  }, 30_000)

  it('refuses a task that waited for the only thread past its deadline as queued (47-GAPS B36)', async () => {
    // At `maxThreads: 1` the tail queues behind the head; the head's expiry kills its thread and
    // drains the tail onto a fresh one, which cannot start before the tail's own deadline.
    const { blockstore, task } = await seeded(MODULE_ECHOES_INPUT)
    const executor = new WorkerExecutor({ nodeId: 'node', blockstore, maxThreads: 1, createThread: slowStartingThread(900), deadlineMs: 300 })
    try {
      const head = executor.execute(task)
      const tail = executor.execute(task)
      expect(await head).toStrictEqual({ ok: false, reason: 'worker did not start within 300ms on node', failure: 'node' })
      expect(await tail).toStrictEqual({ ok: false, reason: 'queued past deadline 300ms on node', failure: 'node' })
    } finally {
      executor.terminate()
    }
  }, 30_000)

  it('files a guest that spins on a started thread as an overrun, the task\'s (47-GAPS B37)', async () => {
    // The thread is started before the executor holds it, and its start is replayed to the
    // executor, so the 300 ms are the guest's and the outcome is the overrun arm.
    const { blockstore, task } = await seeded(MODULE_NEVER_RETURNS)
    const inner = workerThread()
    await new Promise<void>((resolve) => inner.onStart?.(resolve))
    const started: ComputeThread = {
      post: (request) => inner.post(request),
      onResponse: (handler) => inner.onResponse(handler),
      onError: (handler) => inner.onError(handler),
      onStart: (handler) => queueMicrotask(handler),
      kill: () => inner.kill(),
    }
    const executor = new WorkerExecutor({ nodeId: 'node', blockstore, createThread: () => started, deadlineMs: 300 })
    try {
      expect(await executor.execute(task)).toStrictEqual({ ok: false, reason: 'execution exceeded 300ms on node', failure: 'task' })
    } finally {
      executor.terminate()
    }
  }, 30_000)

  it('reports its start on a cold thread whose guest spins', async () => {
    // No deadline: a cold thread's start-up has no measured bound in this lane, so the claim is
    // read as an order, not a race against a number. The task is posted the moment the thread
    // exists, so the guest's `loop br 0` holds the thread from its first task on; the start
    // report has to have left before that, or it never does.
    const thread = workerThread()
    const started = new Promise<true>((resolve) => thread.onStart?.(() => resolve(true)))
    try {
      thread.post({ id: 1, moduleBytes: MODULE_NEVER_RETURNS, inputBytes: new Uint8Array([0x0a]), partitionIndex: 0, partitionCount: 1 })
      const reported = await Promise.race([started, new Promise<false>((resolve) => setTimeout(() => resolve(false), 20_000))])
      expect(reported, 'the thread never reported its start while its guest spun').toBe(true)
    } finally {
      thread.kill()
    }
  }, 30_000)
})
