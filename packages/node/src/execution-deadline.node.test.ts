import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_TASK_DEADLINE_MS } from '@o2/core'
import { DEFAULT_RPC_TIMEOUT_MS, RpcEndpoint, encodeRequest, parseResponse } from '@o2/net'
import { afterEach, beforeEach, expect, it } from 'vitest'
// Test-only relative import — see the note in packages/net/src/distributed.test.ts.
import { MODULE_ECHOES_INPUT, MODULE_NEVER_RETURNS } from '../../core/src/executor/fixtures.ts'
import { FabricNode } from './fabric-node.ts'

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
 * How many no-op exec round trips the deadline may answer late by — 47-GAPS A23, measured
 * 2026-11-22 as the ratio `(elapsed - deadline) / median no-op round trip`, both in one run:
 *
 * | conditions | over the deadline | no-op median | ratio |
 * |------------|-------------------|--------------|-------|
 * | alone, load about 20 (3 runs) | 27.8 to 37.5 ms | 18.8 to 26.7 ms | 1.40 to 1.49 |
 * | alone, 128 CPU burners, load 39 to 80 (3 runs) | 226.4 to 260.5 ms | 158.7 to 265.6 ms | 0.98 to 1.43 |
 *
 * The overhead and the round trip grow together under load, which is why the ratio holds
 * where the old fixed 2500 ms did not. 4 is 2.7 times the worst green ratio. A deadline
 * enforced at twice its value (the plant in 47-GAPS-4-REPORT.md, A23) read ratio 78.93 alone
 * and 21.87 at 128 burners, red both times. Under 32 disk writers the case does not reach
 * this line: node start-up outruns the 30 s case budget, the stated limit of 47-GAPS A14.
 */
const OVERHEAD_FACTOR = 4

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
  // than defaulted so the number this asserts against is the one under test.
  const deadlineMs = 1_500
  const [server, client] = await Promise.all([
    startNode('server', { taskDeadlineMs: deadlineMs }),
    startNode('client'),
  ])
  await client.dial(server.multiaddrs[0]!)

  const rpc: RpcEndpoint = client.rpc
  /**
   * One exec round trip over these two nodes. Only the client holds the blocks, so the
   * server pulls both over the wire — the same route any peer's module arrives by.
   */
  const execOnce = async (
    moduleBytes: Uint8Array<ArrayBuffer>,
    inputBytes: Uint8Array<ArrayBuffer>,
  ): Promise<{ reply: ReturnType<typeof parseResponse>; ms: number }> => {
    const moduleCid = await client.store.put(moduleBytes)
    const inputCid = await client.store.put(inputBytes)
    const at = performance.now()
    const reply = parseResponse(
      await rpc.request(
        server.peerId,
        encodeRequest({
          kind: 'exec',
          task: { moduleCid, inputCid, partitionIndex: 0, partitionCount: 1, label: 'public' },
        }),
      ),
    )
    return { reply, ms: performance.now() - at }
  }

  // 47-GAPS A23: the calibration, taken in this run over the same two nodes and the same
  // route — a module that echoes its input and returns at once, each with a fresh input so its block is pulled
  // too. Three, and the median, so one slow round trip does not set the allowance.
  const calibrations: number[] = []
  for (const byte of [0x01, 0x02, 0x03]) {
    const noOp = await execOnce(MODULE_ECHOES_INPUT, new Uint8Array([byte]))
    expect(noOp.reply?.kind === 'exec' && noOp.reply.outcome.ok, 'the calibration exec did not succeed').toBe(true)
    calibrations.push(noOp.ms)
  }
  const calibrationMs = [...calibrations].sort((a, b) => a - b)[1] as number

  const { reply, ms: elapsed } = await execOnce(MODULE_NEVER_RETURNS, new Uint8Array([0x0a]))

  // (a) A named outcome, not a timeout. `exec ok:false` and not `{kind:'error'}`:
  // churn.ts files `error` as a NODE condition, and a hostile module is a TASK one.
  expect(reply?.kind).toBe('exec')
  if (reply?.kind !== 'exec') return
  expect(reply.outcome.ok).toBe(false)
  if (reply.outcome.ok) return
  expect(reply.outcome.reason).toMatch(/exceeded \d+ms/)
  expect(reply.outcome.reason).toContain(server.peerId)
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
  // Now the time spent beyond the deadline is compared with a no-op exec over the same
  // two nodes, measured just above. A deadline enforced late by more than
  // `OVERHEAD_FACTOR` no-op round trips is red on any host; the readings that sited the
  // factor are in 47-GAPS-4-REPORT.md, A23.
  const overMs = elapsed - deadlineMs
  process.stdout.write(
    `[SCHED-06 / deadline] elapsed ${elapsed.toFixed(1)}ms, deadline ${deadlineMs}ms, ` +
      `over ${overMs.toFixed(1)}ms; no-op round trips ${calibrations.map((c) => c.toFixed(1)).join(', ')}ms, ` +
      `median ${calibrationMs.toFixed(1)}ms; ratio ${(overMs / calibrationMs).toFixed(2)}\n`,
  )
  expect(elapsed).toBeGreaterThanOrEqual(deadlineMs)
  expect(
    overMs,
    `the deadline answered ${overMs.toFixed(1)} ms after ${deadlineMs} ms, against a no-op round trip of ` +
      `${calibrationMs.toFixed(1)} ms (allowance ${OVERHEAD_FACTOR} of them)`,
  ).toBeLessThan(OVERHEAD_FACTOR * calibrationMs)

  // (b) The event loop is alive. This is the claim; everything above is how it is
  // reported. A wedged node cannot answer at all.
  const second = parseResponse(
    await rpc.request(server.peerId, encodeRequest({ kind: 'offer', shardId: 'after-the-deadline' })),
  )
  expect(second?.kind).toBe('offer')

  // (c) The admission slot came back — `serveAgent`'s `finally` really ran, rather
  // than sitting around an await that never settled.
  expect(server.admission.inFlight).toBe(0)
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
