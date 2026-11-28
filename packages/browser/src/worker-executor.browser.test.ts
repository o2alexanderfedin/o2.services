import { isThreadStarted, MemoryBlockstore, THREAD_STARTED, WorkerExecutor } from '@o2/core'
import type { FetchStep, GuestFetchRequest } from '@o2/core'
import { describe, expect, it } from 'vitest'
// Off the barrel until their first production caller (47-05), so read from source, as
// `wasm-probes.ts` reads the core fixtures.
import { MODULE_FETCHES_ONCE } from '../../core/src/executor/fixtures.ts'
import { FetchSessions } from '../../core/src/executor/guest-fetch.ts'
import { domThread } from './dom-thread.ts'
import { browserWorkerExecutor } from './worker-executor.ts'
import { PROBE_EMITS_TEN, PROBE_NEVER_RETURNS } from './wasm-probes.ts'
// Vite's `?worker` suffix bundles the module and its imports into a real Worker.
// Browser project only — see vitest.config.ts.
import TaskExecutorWorker from './task-executor.worker.ts?worker'

/**
 * BROW-04 — "a visitor can see what the node is doing and stop it at any time",
 * and the clause this file exists for: *one click provably drops CPU to zero*.
 *
 * These run against a genuine `Worker`. A fake one resolves on a microtask and is
 * therefore faster than the thing it stands in for, which in this project has
 * already hidden a hang, an unexamined disagreement, and an allocation spin. The
 * spin probe here cannot be faked at all: nothing but killing the thread ends it.
 *
 * ## Two budgets per case, and their order is the rule
 *
 * Every case here arms two timers: the executor's own `deadlineMs`, and vitest's
 * `testTimeout` (the trailing argument to `it`). **The framework's must be the larger
 * one.** Inverted, the executor's timer can never be the one that fires, so a case
 * that means to observe a deadline — or to be immune to one — instead dies with
 * `Test timed out`, which names nothing and asserts nothing.
 *
 * That inversion was live here on 2026-07-31: four cases paired `deadlineMs: 60_000`
 * with `}, 30_000)`. It surfaced only when an unrelated LLVM build pushed this host to
 * a load average of 130 on 8 cores and the work stopped fitting inside 30 s. The pair
 * at the foot of the file had it right all along — a 30 s deadline inside a 60 s
 * framework budget — and the four now follow it at 60 s inside 120 s.
 *
 * `tools/aot/lift.node.test.ts` carries the same rule and the same scars; its header
 * records the measurement behind its numbers.
 */

const CANONICAL_INPUT = new Uint8Array([0x0a]) as Uint8Array<ArrayBuffer>

/**
 * **47-GAPS B33 — a real Worker that has already started, for the cases whose subject is a
 * running guest.**
 *
 * A worker's start-up counts against the task deadline, and in the browser lane it is long:
 * measured 2026-11-24 in one full lane run (load 14 -> 40 on 32 cores), creation to start
 * report in this file 357-8 969 ms over 11 threads, median 1 111. Under the 600 ms deadline of
 * the spin case below that read `worker did not start within 600ms on tab` on chromium and
 * WebKit once 47-GAPS B32 named it, which means the case had been green on a guest that never
 * ran whenever the worker started late. Widening that deadline would make the case spin for the
 * whole of it, so instead the worker is started first, outside the clock, and handed over with
 * its start report replayed to the executor's listeners. Every claim in those cases is unchanged:
 * the guest, the deadline and the thread are the real ones, and only the start-up left them.
 */
async function startedWorker(): Promise<Worker> {
  const worker = new TaskExecutorWorker()
  await new Promise<void>((resolve) => {
    const onMessage = (event: MessageEvent<unknown>): void => {
      if (!isThreadStarted(event.data)) return
      worker.removeEventListener('message', onMessage)
      resolve()
    }
    worker.addEventListener('message', onMessage)
  })
  const facade = {
    postMessage: (message: unknown) => {
      worker.postMessage(message)
    },
    addEventListener: (type: string, listener: (event: Event) => void) => {
      worker.addEventListener(type, listener)
      if (type === 'message') queueMicrotask(() => listener(new MessageEvent('message', { data: THREAD_STARTED })))
    },
    terminate: () => {
      worker.terminate()
    },
  }
  return facade as unknown as Worker
}

async function seeded(module: Uint8Array<ArrayBuffer>): Promise<{
  store: MemoryBlockstore
  moduleCid: Awaited<ReturnType<MemoryBlockstore['put']>>
  inputCid: Awaited<ReturnType<MemoryBlockstore['put']>>
}> {
  const store = new MemoryBlockstore()
  return { store, moduleCid: await store.put(module), inputCid: await store.put(CANONICAL_INPUT) }
}

describe('the probes are real WASM, not bytes we merely believe in', () => {
  it('validates both modules before anything relies on them', () => {
    // Hand-assembled bytes are only trustworthy because the engine agrees.
    expect(WebAssembly.validate(PROBE_EMITS_TEN)).toBe(true)
    expect(WebAssembly.validate(PROBE_NEVER_RETURNS)).toBe(true)
  })
})

describe('a task executes off the main thread', () => {
  it('returns the guest output decoded from canonical bytes', async () => {
    const { store, moduleCid, inputCid } = await seeded(PROBE_EMITS_TEN)
    const executor = browserWorkerExecutor({
      nodeId: 'tab',
      blockstore: store,
      createWorker: () => new TaskExecutorWorker(),
      // Explicit, and generous, because this test is not about the deadline.
      //
      // Left to the default it inherits `DEFAULT_TASK_DEADLINE_MS` (10 s), which
      // turns "does the guest's output decode" into a measurement of how busy the
      // machine is. Observed: with an unrelated LLVM build saturating the host —
      // load average 31 on 8 cores — a guest that emits a single integer took over
      // 10 s of wall clock, the bound fired exactly as designed, and this assertion
      // read `expected false to be true` in Chromium and WebKit. The bound was
      // right and the test was wrong to depend on it.
      //
      // The tests that ARE about the deadline set it deliberately short (600 ms,
      // below) and must keep doing so. This one wants the opposite.
      deadlineMs: 60_000,
    })
    try {
      const outcome = await executor.execute({
        moduleCid,
        inputCid,
        partitionIndex: 0,
        partitionCount: 1,
      })
      expect(outcome.ok).toBe(true)
      if (!outcome.ok) return
      expect(outcome.output).toBe(10)
      expect(executor.started).toBe(1)
      expect(executor.threadAlive).toBe(true)
    } finally {
      executor.terminate()
    }
  }, 120_000)

  it('spawns no thread until it is actually asked to compute', async () => {
    const { store } = await seeded(PROBE_EMITS_TEN)
    const executor = browserWorkerExecutor({
      nodeId: 'tab',
      blockstore: store,
      createWorker: () => new TaskExecutorWorker(),
    })
    expect(executor.threadAlive).toBe(false)
    executor.terminate()
  })

  it('reports a missing block rather than starting a thread for work it cannot do', async () => {
    const { store, moduleCid } = await seeded(PROBE_EMITS_TEN)
    const absent = await new MemoryBlockstore().put(new Uint8Array([0xff]) as Uint8Array<ArrayBuffer>)
    const executor = browserWorkerExecutor({
      nodeId: 'tab',
      blockstore: store,
      createWorker: () => new TaskExecutorWorker(),
    })
    const outcome = await executor.execute({
      moduleCid,
      inputCid: absent,
      partitionIndex: 0,
      partitionCount: 1,
    })
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.reason).toContain('input block missing')
    expect(executor.threadAlive).toBe(false)
    executor.terminate()
  }, 30_000)
})

describe('stopping is termination, not a request to stop', () => {
  it('ends a task that would otherwise never end', async () => {
    // The whole claim in one test. `PROBE_NEVER_RETURNS` is a bare `loop br 0`:
    // no flag, no duty cycle and no governor can reach it, because the guest never
    // yields. If this resolves, the thread was killed.
    const { store, moduleCid, inputCid } = await seeded(PROBE_NEVER_RETURNS)
    // 47-GAPS B35: started before the wait, as B33's spin case is. A cold worker's start-up was
    // measured at up to 8 969 ms in the lane, so 250 ms on a cold worker often stopped a thread
    // that had run no guest, and a Stop that kills only threads which have not started passed.
    const warm = await startedWorker()
    const executor = browserWorkerExecutor({
      nodeId: 'tab',
      blockstore: store,
      createWorker: () => warm,
      // Long, deliberately: this case is about Stop, and a deadline firing first
      // would make it pass for the wrong reason. The deadline has its own case below.
      deadlineMs: 60_000,
    })

    const running = executor.execute({ moduleCid, inputCid, partitionIndex: 0, partitionCount: 1 })
    // Let the worker actually enter the loop before killing it, so this is a
    // termination mid-execution rather than a race with startup. The worker has started, so
    // the task is posted to a thread that is listening and the guest's spin begins at once.
    await new Promise((resolve) => setTimeout(resolve, 250))
    expect(executor.threadAlive).toBe(true)

    executor.terminate()

    const outcome = await running
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.reason).toBe('executor stopped')
    // 47-GAPS B37: a guest stopped mid-run is neither "ran and failed" nor "never ran".
    expect('failure' in outcome).toBe(false)
    expect(executor.threadAlive).toBe(false)
    expect(executor.terminated).toBe(true)
  }, 120_000)

  it('leaves the main thread responsive throughout', async () => {
    // If execution were on the main thread, the spin would block this timer and
    // the assertion below would never run. That it does run is the off-main-thread
    // claim, observed rather than asserted.
    const { store, moduleCid, inputCid } = await seeded(PROBE_NEVER_RETURNS)
    // 47-GAPS B35: started first, so the 300 ms window is spent while the guest spins rather
    // than while a cold worker starts. See the case above.
    const warm = await startedWorker()
    const executor = browserWorkerExecutor({
      nodeId: 'tab',
      blockstore: store,
      createWorker: () => warm,
      // Same reason as above: the subject is the main thread staying responsive, not
      // the deadline, so the deadline is put out of reach of this window.
      deadlineMs: 60_000,
    })
    const running = executor.execute({ moduleCid, inputCid, partitionIndex: 0, partitionCount: 1 })

    let ticks = 0
    const timer = setInterval(() => {
      ticks += 1
    }, 10)
    await new Promise((resolve) => setTimeout(resolve, 300))
    clearInterval(timer)
    expect(ticks).toBeGreaterThan(5)
    expect(executor.threadAlive, 'the spinning guest must still hold its thread before Stop').toBe(true)

    executor.terminate()
    // 47-GAPS B35: read after Stop too, and bounded, so a Stop that leaves the spinning thread
    // fails here by name rather than as the framework's timeout.
    const outcome = await Promise.race([
      running,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 5_000)),
    ])
    expect(outcome, 'Stop did not settle the spinning task within 5 s').not.toBeNull()
    expect(outcome?.ok).toBe(false)
    if (outcome === null || outcome.ok) return
    expect(outcome.reason).toBe('executor stopped')
    expect(executor.threadAlive, 'Stop must take the spinning thread away').toBe(false)
  }, 120_000)

  it('really ends the thread, not merely the promise waiting on it', async () => {
    // The trap this test exists to close: rejecting every pending promise makes a
    // stop *look* instant while the thread keeps burning. Resolving the caller and
    // killing the worker are two different acts, and only one of them is the
    // requirement. So this asks the thread itself, directly, past the executor.
    const { store, moduleCid, inputCid } = await seeded(PROBE_EMITS_TEN)
    const workers: Worker[] = []
    const executor = browserWorkerExecutor({
      nodeId: 'tab',
      blockstore: store,
      createWorker: () => {
        const worker = new TaskExecutorWorker()
        workers.push(worker)
        return worker
      },
      // Generous for the same reason as the decode test above: this asks whether
      // `terminate` really kills the thread, and a starved machine tripping the
      // default 10 s bound first would replace the thread before the question is
      // put.
      deadlineMs: 60_000,
    })

    await executor.execute({ moduleCid, inputCid, partitionIndex: 0, partitionCount: 1 })
    const worker = workers[0]
    expect(worker).toBeDefined()
    if (worker === undefined) return

    const asksAndWaits = async (id: number): Promise<boolean> =>
      new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), 1_000)
        worker.addEventListener('message', () => {
          clearTimeout(timer)
          resolve(true)
        })
        worker.postMessage({
          id,
          moduleBytes: PROBE_EMITS_TEN,
          inputBytes: CANONICAL_INPUT,
          partitionIndex: 0,
          partitionCount: 1,
        })
      })

    // Positive control first, so a "no reply" below cannot be a slow thread or a
    // one-second window that was never long enough.
    expect(await asksAndWaits(101)).toBe(true)

    executor.terminate()

    // `postMessage` to a terminated worker is a no-op and no message event ever
    // fires again. A thread that is merely idle would still answer this.
    expect(await asksAndWaits(102)).toBe(false)
  }, 120_000)

  it('refuses further work once stopped, and stays stopped', async () => {
    const { store, moduleCid, inputCid } = await seeded(PROBE_EMITS_TEN)
    const executor = browserWorkerExecutor({
      nodeId: 'tab',
      blockstore: store,
      createWorker: () => new TaskExecutorWorker(),
    })
    executor.terminate()
    executor.terminate() // idempotent

    const outcome = await executor.execute({
      moduleCid,
      inputCid,
      partitionIndex: 0,
      partitionCount: 1,
    })
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.reason).toBe('executor stopped')
    // 47-GAPS B37: a stopped node ran no guest.
    expect(outcome.failure).toBe('node')
    expect(executor.threadAlive).toBe(false)
    expect(executor.started).toBe(0)
  }, 30_000)

  it('files a task still queued at Stop as the node\'s, and the running one as neither (47-GAPS B37)', async () => {
    const { store, moduleCid, inputCid } = await seeded(PROBE_NEVER_RETURNS)
    // Started first, as the cases above: the running task's guest is spinning when Stop lands.
    const warm = await startedWorker()
    const executor = browserWorkerExecutor({
      nodeId: 'tab',
      blockstore: store,
      createWorker: () => warm,
      maxThreads: 1,
      deadlineMs: 60_000,
    })
    const task = { moduleCid, inputCid, partitionIndex: 0, partitionCount: 1 }
    const running = executor.execute(task)
    const queued = executor.execute(task)
    for (let polls = 0; executor.queued !== 1; polls++) {
      if (polls > 1_000) throw new Error('the second task never queued behind the first')
      await new Promise((resolve) => setTimeout(resolve, 10))
    }

    executor.terminate()

    const stopped = await running
    expect(stopped).toStrictEqual({ ok: false, reason: 'executor stopped' })
    expect('failure' in stopped).toBe(false)
    expect(await queued).toStrictEqual({ ok: false, reason: 'executor stopped', failure: 'node' })
    expect(executor.threadAlive).toBe(false)
  }, 120_000)
})

describe('BROW-04 / SCHED-06 — a runaway guest is killed by the deadline, not only by Stop', () => {
  it('fails a real spinning guest on time and computes again on the replacement thread', async () => {
    // A fake thread cannot prove this. `PROBE_NEVER_RETURNS` is a bare `loop br 0`
    // in a real Worker: no flag, no duty cycle, no governor and no timer inside that
    // thread can reach it, because the guest never yields. If the first outcome
    // arrives at all, the thread was killed — and if the second one succeeds, the
    // executor built a new one rather than retiring itself.
    const deadlineMs = 600
    const spinning = await seeded(PROBE_NEVER_RETURNS)
    // 47-GAPS B33: started before the clock, so the 600 ms are the guest's. See `startedWorker`.
    const warm = await startedWorker()
    const executor = browserWorkerExecutor({
      nodeId: 'tab',
      blockstore: spinning.store,
      createWorker: () => warm,
      deadlineMs,
    })

    try {
      const started = performance.now()
      const outcome = await executor.execute({
        moduleCid: spinning.moduleCid,
        inputCid: spinning.inputCid,
        partitionIndex: 0,
        partitionCount: 1,
      })
      const elapsed = performance.now() - started

      expect(outcome.ok).toBe(false)
      if (outcome.ok) return
      expect(outcome.reason).toMatch(/exceeded \d+ms/)
      // 47-GAPS B37: the guest ran and overran, so the failure is the task's.
      expect(outcome.failure).toBe('task')
      // That the deadline fired at all is already causal: `PROBE_NEVER_RETURNS` is a
      // bare `loop br 0`, so an outcome arriving here at all means the thread was
      // killed, and had the framework budget been what ended it this case would read
      // `Test timed out` instead. What the clock adds is *promptness* — BROW-04's
      // "one click provably drops CPU to zero" is not satisfied by a deadline that
      // fires eventually — so the bound stays, sited on measurement.
      //
      // `deadlineMs * 8` stood here before. Arithmetic on the constant under test is
      // the same number twice: it cannot fail for the reason it claims. Measured
      // instead, 2026-08-01, 24 samples over 8 runs across chromium/firefox/webkit,
      // 1-min load 34.9→60.0 on 8 cores — deliberately taken while three other
      // suites were running, so this is a loaded population, not a quiet one:
      // **600.3–618 ms** against a 600 ms deadline, i.e. 0.3–18 ms of overhead.
      // The other population is the 60 s framework budget on the line below, which
      // is what a guest that outlives its deadline costs. 3 000 is ~166× the worst
      // overhead measured and 20× under that budget.
      expect(elapsed).toBeLessThan(3_000)
      // Stop was never pressed, so the node is still willing to work.
      expect(executor.terminated).toBe(false)

      const ordinary = await seeded(PROBE_EMITS_TEN)
      const next = await browserWorkerExecutor({
        nodeId: 'tab',
        blockstore: ordinary.store,
        createWorker: () => new TaskExecutorWorker(),
        deadlineMs: 30_000,
      }).execute({
        moduleCid: ordinary.moduleCid,
        inputCid: ordinary.inputCid,
        partitionIndex: 0,
        partitionCount: 1,
      })
      expect(next.ok).toBe(true)
      if (!next.ok) return
      expect(next.output).toBe(10)
    } finally {
      executor.terminate()
    }
  }, 60_000)
})

/**
 * **47-GAPS B32 — a real tab worker reports its start, and before it answers anything.** The
 * executor reads that report to tell a worker that never started from a guest that overran, so a
 * worker that did not send it would have every overrun on it read as a start-up that never came.
 */
describe('47-GAPS B32 - a real Worker reports its start', () => {
  it('reports its start before its first answer', async () => {
    const thread = domThread(() => new TaskExecutorWorker())
    const seen: string[] = []
    const answered = new Promise<void>((resolve) => {
      thread.onResponse((response) => {
        seen.push(`answer ${String(response.ok)}`)
        resolve()
      })
    })
    thread.onStart?.(() => seen.push('started'))
    try {
      thread.post({ id: 1, moduleBytes: PROBE_EMITS_TEN, inputBytes: CANONICAL_INPUT, partitionIndex: 0, partitionCount: 1 })
      await answered
      expect(seen).toStrictEqual(['started', 'answer true'])
    } finally {
      thread.kill()
    }
  }, 60_000)

  it('reports its start on a cold worker whose guest spins', async () => {
    // The control B33's pre-started spin case no longer holds: a real cold worker, the looping
    // probe posted the moment it exists, and no deadline (a cold start in this lane measured up
    // to 8 969 ms). The report has to leave before the guest's `loop br 0` holds the thread.
    const thread = domThread(() => new TaskExecutorWorker())
    const started = new Promise<true>((resolve) => thread.onStart?.(() => resolve(true)))
    try {
      thread.post({ id: 1, moduleBytes: PROBE_NEVER_RETURNS, inputBytes: CANONICAL_INPUT, partitionIndex: 0, partitionCount: 1 })
      const reported = await Promise.race([started, new Promise<false>((resolve) => setTimeout(() => resolve(false), 40_000))])
      expect(reported, 'the worker never reported its start while its guest spun').toBe(true)
    } finally {
      thread.kill()
    }
  }, 60_000)
})

describe('CAP-04 - replay in a real Worker', () => {
  it('answers a native guest’s fetch through the page’s session, by replay, without cross-origin isolation', async () => {
    // Nothing in the mechanism needs SharedArrayBuffer or Atomics.wait: the Worker answers
    // `needs-fetch`, this page asks the session and posts again. So it runs on a page that
    // is not cross-origin isolated, which is what GitHub Pages serves.
    expect(globalThis.crossOriginIsolated).toBe(false)

    const { store, moduleCid, inputCid } = await seeded(MODULE_FETCHES_ONCE)
    const task = { moduleCid, inputCid, partitionIndex: 0, partitionCount: 1 }
    const asked: GuestFetchRequest[] = []
    const body = new TextEncoder().encode('from the page')
    const sessions = new FetchSessions()
    sessions.open(task, {
      fetch: async (request): Promise<FetchStep> => {
        asked.push(request)
        return { kind: 'response', response: { status: 200, headers: { 'content-type': 'text/plain' }, body } }
      },
    })
    let posts = 0
    const executor = new WorkerExecutor({
      nodeId: 'tab',
      blockstore: store,
      // A real dedicated Worker running `task-executor.worker.ts`, behind the same adapter
      // `browserWorkerExecutor` uses, with its posts counted.
      createThread: () => {
        const thread = domThread(() => new TaskExecutorWorker())
        return {
          ...thread,
          post: (request) => {
            posts += 1
            thread.post(request)
          },
        }
      },
      fetchSessions: sessions,
      // Generous, because this case is not about the deadline (see the header).
      deadlineMs: 60_000,
    })
    try {
      const outcome = await executor.execute(task)
      expect(outcome.ok, outcome.ok ? '' : outcome.reason).toBe(true)
      if (!outcome.ok) return
      expect(outcome.output).toStrictEqual({ status: 200, headers: { 'content-type': 'text/plain' }, body })
      expect(asked.map((r) => r.url)).toStrictEqual(['https://reach.o2.test/one'])
      // One post that unwound at the fetch, one that ran over the logged response.
      expect(posts).toBe(2)
    } finally {
      executor.terminate()
    }
  }, 120_000)
})
