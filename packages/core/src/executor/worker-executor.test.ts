import { describe, expect, it, vi } from 'vitest'
import { MemoryBlockstore } from '../blockstore/memory.ts'
import { encodeCanonical } from '../canonical/encode.ts'
import type { ComputeThread, Task } from '../ports.ts'
import { hostCoreCount } from './core-count.ts'
import { MODULE_FETCHES_ONCE, MODULE_FETCHES_TWICE } from './fixtures.ts'
import { FetchSessions } from './guest-fetch.ts'
import type { FetchSession, FetchStep, GuestFetchRequest, GuestFetchResponse } from './guest-fetch.ts'
import { DEFAULT_TASK_DEADLINE_MS, WorkerExecutor } from './worker-executor.ts'
import { cachedReplayCount, MAX_CACHED_REPLAYS, runTask } from './task-run.ts'
import type { WorkerTaskRequest, WorkerTaskResponse } from './task-run.ts'

/**
 * SCHED-06 / BROW-04 — the wall-clock bound on an untrusted guest.
 *
 * The bound is one decision in one file because both tiers need it: a browser node
 * that killed a runaway at one number while a server node never killed it at all is
 * exactly the branch-on-node-kind this project deleted a class over. These cases
 * drive it through a fake `ComputeThread`, which is the level the *mechanism* lives
 * at — whether the timer is armed, whether a kill retires the executor, what a
 * co-resident is told. The claims that need a real thread, because only killing one
 * ends a real spin, are `worker-executor.browser.test.ts` and
 * `execution-deadline.node.test.ts`.
 */

/** A thread the test drives: it answers when told to, and never on its own. */
function fakeThread(): ComputeThread & {
  readonly posted: readonly WorkerTaskRequest[]
  kills: number
  answer(response: WorkerTaskResponse): void
  /** Kill this thread from the outside, the way a real worker's `error` event does. */
  die(reason: string): void
} {
  const posted: WorkerTaskRequest[] = []
  let onResponse: ((response: WorkerTaskResponse) => void) | null = null
  let onError: ((reason: string) => void) | null = null
  return {
    posted,
    kills: 0,
    post: (request) => {
      posted.push(request)
    },
    onResponse: (handler) => {
      onResponse = handler
    },
    onError: (handler) => {
      onError = handler
    },
    die: (reason) => {
      onError?.(reason)
    },
    kill(): void {
      this.kills += 1
    },
    answer: (response) => {
      onResponse?.(response)
    },
  }
}

/**
 * Wait for a state this executor can be ASKED about, not for a number of milliseconds.
 *
 * **Replaces `await new Promise(r => setTimeout(r, 10))` throughout, 2026-08-29.** Those
 * sleeps were sequencing devices — "let the block reads settle so the next task is really
 * queued" — and a sequencing device written as an absolute span is exactly what this
 * repository's conventions warn against: it encodes the machine it was written on. It held on
 * a quiet laptop and lost twice in twelve full-lane runs inside a Linux container, in webkit
 * and in chromium, on a case whose subject is not timing at all.
 *
 * A predicate over `queued`/`threadCount` is the same intent stated as a condition, so a slow
 * host waits longer and a fast one waits less. The 2 s ceiling is a stuck-test guard rather
 * than a timing assertion: it fails saying what it was waiting for, instead of failing on an
 * assertion about a state the executor never reached.
 */
async function until(what: string, holds: () => boolean): Promise<void> {
  const deadline = Date.now() + 2_000
  while (!holds()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
}

/**
 * Wait for a state that is reached through MICROTASKS ONLY — and never yield to a timer.
 *
 * `until` above spends wall clock by construction: its poll is `setTimeout(…, 1)`, so every
 * turn of it gives the event loop a chance to run a timer. That is right for a state a timer
 * produces and **wrong for a state a timer can destroy**, which is what reddened the queued-
 * task case on webkit CI 2026-08-31 — `deadlineMs` is 50, an absolute budget, and the head
 * died inside the poll, so the tail found a free thread and was never queued.
 *
 * Spinning the microtask queue instead closes that by construction rather than by margin: a
 * task deadline is a `setTimeout`, and no `setTimeout` callback can run while this loop keeps
 * handing control back to the microtask queue. The budget is a tick count and not a duration,
 * so it encodes no machine — a slow host takes longer in seconds and the same number of ticks.
 */
async function settled(what: string, holds: () => boolean, ticks = 1_000): Promise<void> {
  for (let tick = 0; tick < ticks; tick++) {
    if (holds()) return
    await Promise.resolve()
  }
  throw new Error(`did not settle within ${ticks} microtask ticks: ${what}`)
}

const TASK: Omit<Task, 'moduleCid' | 'inputCid'> = { partitionIndex: 0, partitionCount: 1 }

async function seeded(): Promise<{
  readonly blockstore: MemoryBlockstore
  readonly task: Task
}> {
  const blockstore = new MemoryBlockstore()
  const moduleCid = await blockstore.put(new Uint8Array([1, 2, 3]) as Uint8Array<ArrayBuffer>)
  const inputCid = await blockstore.put(new Uint8Array([4, 5, 6]) as Uint8Array<ArrayBuffer>)
  return { blockstore, task: { ...TASK, moduleCid, inputCid } }
}

describe('SCHED-06 — a task that will not come back is bounded by wall clock', () => {
  it('fails a task whose thread never answers, naming the node and the bound', async () => {
    const { blockstore, task } = await seeded()
    const thread = fakeThread()
    const executor = new WorkerExecutor({
      nodeId: 'server-7',
      blockstore,
      createThread: () => thread,
      deadlineMs: 40,
    })

    const outcome = await executor.execute(task)
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.reason).toMatch(/exceeded 40ms/)
    // Attribution: `RemoteExecutor` passes an exec outcome through verbatim, so a
    // reason that does not name the node loses which machine refused.
    expect(outcome.reason).toContain('server-7')
    expect(thread.kills).toBe(1)
  })

  it('replaces the thread rather than retiring the executor', async () => {
    // The mistake this exists to catch: latching `terminated` on a deadline. That
    // flag means the visitor stopped the node, and setting it here would turn one
    // bounded incident into permanent refusal for the rest of the page's life — a
    // worse denial of service than the bug being fixed.
    const { blockstore, task } = await seeded()
    const threads = [fakeThread(), fakeThread()]
    let built = 0
    const executor = new WorkerExecutor({
      nodeId: 'tab',
      blockstore,
      createThread: () => threads[built++] as ComputeThread,
      deadlineMs: 40,
    })

    expect((await executor.execute(task)).ok).toBe(false)
    expect(executor.terminated).toBe(false)
    expect(executor.threadAlive).toBe(false)

    const second = executor.execute(task)
    // `execute` resolves both blocks before it touches a thread, so the thread does
    // not exist until those awaits have run.
    await new Promise((resolve) => setTimeout(resolve, 0))
    // A fresh thread was built, and the task really landed on it.
    expect(built).toBe(2)
    const request = threads[1]?.posted[0]
    expect(request).toBeDefined()
    if (request === undefined) return
    const output = encodeCanonical(42)
    expect(output.ok).toBe(true)
    if (!output.ok) return
    threads[1]?.answer({ id: request.id, ok: true, outputBytes: output.bytes, fuelUsed: 3, execMs: 0, hostCalls: 0, peakMemoryPages: 0 })

    const outcome = await second
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.output).toBe(42)
  })

  /**
   * **This case asserted the opposite until 2026-08-28, and the change is the point.**
   *
   * It read *"tells a co-resident task what happened to it, in its own words"*, and it
   * was right about the tree it was written against: every task went to one shared
   * thread, so a runaway aborted its thread-mates and the most that could be asked was
   * that each be told why. The class docblock stated that cost openly and named the
   * remedy it did not have — *"closing that means a thread pool or one thread per task,
   * and neither is built here."*
   *
   * Both are built now. A task holds a thread alone, so **there are no co-residents to
   * abort**: work behind a runaway waits in a queue this executor owns rather than in
   * the worker's message queue where it was invisible. The old assertion cannot be
   * kept — it describes a state the pool makes unreachable — so it is replaced by the
   * narrower claim, and the old one is quoted here rather than deleted so that a reader
   * who finds the docblock's warning in an older commit knows what happened to it.
   */
  it('takes nothing but itself down — the task queued behind a runaway still runs', async () => {
    const { blockstore, task } = await seeded()
    const threads = [fakeThread(), fakeThread()]
    let built = 0
    const executor = new WorkerExecutor({
      nodeId: 'tab',
      blockstore,
      // One thread, so the second task is genuinely behind the first rather than
      // beside it. At the default pool size this scenario cannot be constructed.
      maxThreads: 1,
      createThread: () => threads[built++] as ComputeThread,
      // Far out of the way. **The head's thread is killed as an EVENT below, not by this
      // deadline**, and that is the whole difference between this case and the one it
      // replaced on 2026-08-29. Driven by the deadline, both tasks armed timers within
      // microseconds of each other and the head's expiry raced the tail's — a coin flip
      // that the old version won only because an absolute 10 ms sleep separated the two
      // submissions. It lost that flip twice in twelve container runs. What this case is
      // about is a thread DYING under a queued task, and a worker `error` says so with no
      // clock in it at all.
      deadlineMs: 60_000,
    })

    const first = executor.execute(task)
    await until('the first task to hold the only thread', () => executor.threadCount === 1)
    const second = executor.execute(task)
    // Waited for as a STATE, not as a span: how long the block reads take is the host's
    // business, and the case only needs the tail to really be in the queue.
    await until('the second task to be queued behind it', () => executor.queued === 1)
    expect(built).toBe(1)

    threads[0]?.die('the worker crashed')

    const a = await first
    expect(a.ok).toBe(false)
    if (a.ok) return
    expect(a.reason).toMatch(/worker error: the worker crashed/)
    expect(threads[0]?.kills).toBe(1)

    // The queued task was not failed by its neighbour's death. It was dispatched to a
    // replacement thread and is waiting for an answer, which it now gets.
    await until('the queued task to reach a replacement thread', () => built === 2)
    expect(built).toBe(2)
    const request = threads[1]?.posted[0]
    expect(request).toBeDefined()
    if (request === undefined) return
    const output = encodeCanonical(7)
    expect(output.ok).toBe(true)
    if (!output.ok) return
    threads[1]?.answer({ id: request.id, ok: true, outputBytes: output.bytes, fuelUsed: 1, execMs: 0, hostCalls: 0, peakMemoryPages: 0 })

    const b = await second
    expect(b.ok, 'a queued task must survive the death of the thread it was waiting on').toBe(true)
    if (!b.ok) return
    expect(b.output).toBe(7)
    expect(threads[1]?.kills).toBe(0)
  })

  it('stops taking work once the visitor stops it, deadline or no deadline', async () => {
    const { blockstore, task } = await seeded()
    const executor = new WorkerExecutor({
      nodeId: 'tab',
      blockstore,
      createThread: fakeThread,
      deadlineMs: 5_000,
    })
    const running = executor.execute(task)
    await until('the task to reach a thread', () => executor.threadCount === 1)
    executor.terminate()

    const outcome = await running
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.reason).toBe('executor stopped')
    expect(executor.terminated).toBe(true)
    expect((await executor.execute(task)).ok).toBe(false)
  })

  it('defaults to a bound a page can actually live with', () => {
    // Not an arbitrary number: it has to be long enough that a backgrounded tab's
    // duty cycle cannot trip it, and the upper bound is asserted where both
    // constants are in scope — see execution-deadline.node.test.ts.
    expect(DEFAULT_TASK_DEADLINE_MS).toBeGreaterThan(1_000)
  })
})

/**
 * **47-GAPS B32 — a thread that never said it started is not a guest that overran.**
 *
 * The deadline counts a thread's own start-up, by design. What a requestor is told at the
 * deadline must still say which of the two it was: a worker that has not started has run no
 * guest, so refusing its task as `execution exceeded` reads as the module's fault. A thread
 * reports its start through the port's optional `onStart`; these fakes say when.
 */
function startableThread(): ReturnType<typeof fakeThread> & {
  onStart(handler: () => void): void
  start(): void
} {
  const thread = fakeThread()
  let onStart: (() => void) | null = null
  return Object.assign(thread, {
    onStart: (handler: () => void) => {
      onStart = handler
    },
    start: () => {
      onStart?.()
    },
  })
}

describe('47-GAPS B32 — a thread that did not start is refused by name, not as an overrun', () => {
  it('refuses a task whose thread never said it started, with its own reason', async () => {
    const { blockstore, task } = await seeded()
    const thread = startableThread()
    const executor = new WorkerExecutor({ nodeId: 'server-7', blockstore, createThread: () => thread, deadlineMs: 40 })

    const outcome = await executor.execute(task)
    expect(outcome).toStrictEqual({ ok: false, reason: 'worker did not start within 40ms on server-7', failure: 'node' })
    // Still discarded: the task was posted to it, and killing it is the only way to take that back.
    expect(thread.kills).toBe(1)
    expect(executor.threadCount).toBe(0)
  })

  it('refuses a task whose thread started and then never answered as an overrun, as before', async () => {
    const { blockstore, task } = await seeded()
    const thread = startableThread()
    const executor = new WorkerExecutor({ nodeId: 'server-7', blockstore, createThread: () => thread, deadlineMs: 40 })

    const pending = executor.execute(task)
    await settled('the task to be posted', () => thread.posted.length === 1)
    thread.start()
    expect(await pending).toStrictEqual({ ok: false, reason: 'execution exceeded 40ms on server-7', failure: 'task' })
    expect(thread.kills).toBe(1)
  })

  it('counts a thread that answered as started, even one that never reported its start', async () => {
    // A thread that answers a task has plainly started, so its next task's overrun is the guest's.
    const { blockstore, task } = await seeded()
    const thread = startableThread()
    const executor = new WorkerExecutor({ nodeId: 'server-7', blockstore, createThread: () => thread, deadlineMs: 40 })

    const first = executor.execute(task)
    await settled('the first task to be posted', () => thread.posted.length === 1)
    thread.answer({ id: thread.posted[0]!.id, ok: false, reason: 'trapped' })
    expect(await first).toStrictEqual({ ok: false, reason: 'trapped', failure: 'task' })

    expect(await executor.execute(task)).toStrictEqual({ ok: false, reason: 'execution exceeded 40ms on server-7', failure: 'task' })
  })
})

/**
 * **47-GAPS B36 — a task that spent its budget waiting for a thread is not a guest that
 * overran.**
 *
 * `#expire`'s queued arm (a task with no thread at its deadline) is not reachable through
 * `execute()`: one deadline and FIFO dispatch mean the head always expires first and its
 * thread's discard drains the tail onto a fresh one. Probed 2026-11-24 with a marker reason on
 * that branch, three tasks at `maxThreads: 1`, gaps 0/10/25 ms, started and unstarted threads,
 * plus this whole file: the marker never appeared. What is reachable is that drained tail: it
 * lands on a thread built at the head's expiry and expires almost at once, its guest never run.
 * It read `worker did not start within 40ms` before this fix. Its reason now says it waited.
 * *(AMENDED 2026-11-26, 47-GAPS B37: the queued arm is reachable when the drain cannot build a
 * thread; the B37 cases below reach it with a factory that throws after the head's thread dies.)*
 */
describe('47-GAPS B36 — a task that waited in the queue past its deadline is refused by name', () => {
  function startablePool(): {
    readonly threads: ReturnType<typeof startableThread>[]
    create: () => ComputeThread
  } {
    const threads: ReturnType<typeof startableThread>[] = []
    return {
      threads,
      create: () => {
        const thread = startableThread()
        threads.push(thread)
        return thread
      },
    }
  }

  it('refuses a queued task whose thread never started as queued, not as an overrun', async () => {
    const { blockstore, task } = await seeded()
    const built = startablePool()
    const executor = new WorkerExecutor({ nodeId: 'server-7', blockstore, maxThreads: 1, createThread: built.create, deadlineMs: 40 })

    // Same tick, so the head takes the only thread and the tail can only queue (see the pool's
    // queued-budget case below for why this needs no poll).
    const head = executor.execute(task)
    const tail = executor.execute(task)
    await settled('the head on the only thread and the tail queued behind it', () => executor.queued === 1)

    expect(await head).toStrictEqual({ ok: false, reason: 'worker did not start within 40ms on server-7', failure: 'node' })
    expect(await tail).toStrictEqual({ ok: false, reason: 'queued past deadline 40ms on server-7', failure: 'node' })
    // The tail did come off the queue: a second thread exists only once the first was killed.
    expect(built.threads.length).toBe(2)
    expect(built.threads[1]?.posted.length).toBe(1)
    expect(built.threads[1]?.kills).toBe(1)
  })

  it('still refuses a queued task whose thread started as an overrun', async () => {
    // The control: once its thread has started, a task that waited ran its guest, and the
    // deadline counts the wait by design, so its overrun is the guest's.
    const { blockstore, task } = await seeded()
    const built = startablePool()
    const executor = new WorkerExecutor({ nodeId: 'server-7', blockstore, maxThreads: 1, createThread: built.create, deadlineMs: 40 })

    const head = executor.execute(task)
    await settled('the head to be posted', () => built.threads[0]?.posted.length === 1)
    await new Promise((resolve) => setTimeout(resolve, 20))
    const tail = executor.execute(task)
    await settled('the tail to be queued', () => executor.queued === 1)

    expect(await head).toStrictEqual({ ok: false, reason: 'worker did not start within 40ms on server-7', failure: 'node' })
    await settled('the tail to reach a fresh thread', () => built.threads[1]?.posted.length === 1)
    built.threads[1]?.start()
    expect(await tail).toStrictEqual({ ok: false, reason: 'execution exceeded 40ms on server-7', failure: 'task' })
  })
})

/**
 * **47-GAPS B37 — a failure says whose condition ended it, as a kind and never as text.**
 *
 * `'task'`: the guest ran and failed, overran, or returned an output that does not decode.
 * `'node'`: the guest never ran because of this node (a thread that never started, a wait
 * past the deadline, a stopped node). Every other failure leaves the key out, and these
 * cases read its absence with `'failure' in outcome`, because `toEqual` would pass on a key
 * set to `undefined`, which the canonical encoder refuses.
 */
describe('47-GAPS B37 — a failure names whose condition ended it', () => {
  it('files a guest failure the thread reports against the task', async () => {
    const { blockstore, task } = await seeded()
    const thread = fakeThread()
    const executor = new WorkerExecutor({ nodeId: 'server-7', blockstore, createThread: () => thread, deadlineMs: 5_000 })

    const pending = executor.execute(task)
    await settled('the task to be posted', () => thread.posted.length === 1)
    thread.answer({ id: thread.posted[0]!.id, ok: false, reason: 'the guest trapped' })
    expect(await pending).toStrictEqual({ ok: false, reason: 'the guest trapped', failure: 'task' })
  })

  it('files a thread refusal the thread filed against the node as the node', async () => {
    // 47.2-04 ruling (2026-11-26): a cached module lost on replay, or a reply that could not
    // be sent back, is the thread's own condition, and the reply says so in `failure`.
    const { blockstore, task } = await seeded()
    const thread = fakeThread()
    const executor = new WorkerExecutor({ nodeId: 'server-7', blockstore, createThread: () => thread, deadlineMs: 5_000 })

    const pending = executor.execute(task)
    await settled('the task to be posted', () => thread.posted.length === 1)
    thread.answer({ id: thread.posted[0]!.id, ok: false, reason: 'lost on replay', failure: 'node' })
    expect(await pending).toStrictEqual({ ok: false, reason: 'lost on replay', failure: 'node' })
  })

  it('files an output that does not decode against the task', async () => {
    const { blockstore, task } = await seeded()
    const thread = fakeThread()
    const executor = new WorkerExecutor({ nodeId: 'server-7', blockstore, createThread: () => thread, deadlineMs: 5_000 })

    const pending = executor.execute(task)
    await settled('the task to be posted', () => thread.posted.length === 1)
    thread.answer({
      id: thread.posted[0]!.id,
      ok: true,
      // A CBOR major type 7 byte no canonical value uses.
      outputBytes: new Uint8Array([0xff]) as Uint8Array<ArrayBuffer>,
      fuelUsed: 0,
      execMs: 0,
      hostCalls: 0,
      peakMemoryPages: 0,
    })
    const outcome = await pending
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.reason.startsWith('worker output did not decode: ')).toBe(true)
    expect(outcome.failure).toBe('task')
  })

  it('files a queued task that never got a thread against the node', async () => {
    // The no-thread arm of `#expire`: the head's thread dies, the factory cannot build its
    // replacement, so the tail is still in the queue at its own deadline.
    const { blockstore, task } = await seeded()
    const threads: ReturnType<typeof fakeThread>[] = []
    const executor = new WorkerExecutor({
      nodeId: 'server-7',
      blockstore,
      maxThreads: 1,
      deadlineMs: 40,
      createThread: () => {
        if (threads.length > 0) throw new Error('no thread can be built')
        const thread = fakeThread()
        threads.push(thread)
        return thread
      },
    })

    const head = executor.execute(task)
    const tail = executor.execute(task)
    await settled('the head on the only thread and the tail queued behind it', () => executor.queued === 1)
    expect(() => threads[0]!.die('gone')).toThrow('no thread can be built')

    // The thread's death is not classified: it may be the guest's or the node's.
    const dead = await head
    expect(dead).toStrictEqual({ ok: false, reason: 'worker error: gone' })
    expect('failure' in dead).toBe(false)
    expect(await tail).toStrictEqual({ ok: false, reason: 'queued past deadline 40ms on server-7', failure: 'node' })
  })

  it('files a task offered to a stopped executor against the node', async () => {
    const { blockstore, task } = await seeded()
    const executor = new WorkerExecutor({ nodeId: 'tab', blockstore, createThread: fakeThread, deadlineMs: 5_000 })
    executor.terminate()
    expect(await executor.execute(task)).toStrictEqual({ ok: false, reason: 'executor stopped', failure: 'node' })
    expect(executor.started).toBe(0)
  })

  it('files a task whose blocks were still being read when Stop landed against the node', async () => {
    const { task } = await seeded()
    let open!: () => void
    const gate = new Promise<void>((resolve) => {
      open = resolve
    })
    class GatedBlockstore extends MemoryBlockstore {
      override async get(cid: Parameters<MemoryBlockstore['get']>[0]): ReturnType<MemoryBlockstore['get']> {
        await gate
        return super.get(cid)
      }
    }
    const blockstore = new GatedBlockstore()
    await blockstore.put(new Uint8Array([1, 2, 3]) as Uint8Array<ArrayBuffer>)
    await blockstore.put(new Uint8Array([4, 5, 6]) as Uint8Array<ArrayBuffer>)
    const executor = new WorkerExecutor({ nodeId: 'tab', blockstore, createThread: fakeThread, deadlineMs: 5_000 })

    const pending = executor.execute(task)
    executor.terminate()
    open()
    expect(await pending).toStrictEqual({ ok: false, reason: 'executor stopped', failure: 'node' })
    expect(executor.started).toBe(0)
    expect(executor.threadCount).toBe(0)
  })

  it('files a queued task at Stop against the node, and leaves the running one unclassified', async () => {
    const { blockstore, task } = await seeded()
    const executor = new WorkerExecutor({ nodeId: 'tab', blockstore, maxThreads: 1, createThread: fakeThread, deadlineMs: 5_000 })

    const running = executor.execute(task)
    const queued = executor.execute(task)
    await settled('one running and one queued', () => executor.threadCount === 1 && executor.queued === 1)
    executor.terminate()

    // The running guest was stopped mid-run: neither "ran and failed" nor "never ran".
    const stopped = await running
    expect(stopped).toStrictEqual({ ok: false, reason: 'executor stopped' })
    expect('failure' in stopped).toBe(false)
    expect(await queued).toStrictEqual({ ok: false, reason: 'executor stopped', failure: 'node' })
  })

  it('leaves a missing block unclassified', async () => {
    const { task } = await seeded()
    const executor = new WorkerExecutor({ nodeId: 'tab', blockstore: new MemoryBlockstore(), createThread: fakeThread })
    const outcome = await executor.execute(task)
    expect(outcome).toStrictEqual({ ok: false, reason: `module block missing: ${task.moduleCid.toString()}` })
    expect('failure' in outcome).toBe(false)
  })
})

/**
 * The pool — the owner's ask of 2026-08-28, in his words: *"ограничивать число
 * одновременно исполняемых задач количеством ядер CPU. Ну и выполнять задачи в
 * WebWorkers."*
 *
 * **What was actually there before this, measured rather than assumed**, because the
 * first answer given to him was wrong in both directions. Execution was already off the
 * main thread — `WorkerExecutor` has posted to a real worker since BROW-04 — but it
 * posted to exactly **one**, so a node used one core no matter how many it had. And
 * there *was* a concurrency bound, `LocalCapacity`'s `DEFAULT_MAX_CONCURRENT_TASKS` of
 * 64, which is an **admission** bound on work peers send and deliberately not a core
 * count: `placement.ts` records that lowering it turns a slow job into a failed one,
 * since `submitJob` calls `executeVerified` once with no re-pick. So the two numbers
 * answer different questions and only this one is about cores.
 *
 * These cases drive a fake `ComputeThread`, at the level the *mechanism* lives: how
 * many threads exist, what queues, and what a death takes with it.
 */
describe('the pool runs as many tasks at once as the host has cores, and no more', () => {
  /** A factory handing out distinct fakes, so "which thread" is a question with an answer. */
  function pool(): {
    readonly threads: readonly ReturnType<typeof fakeThread>[]
    create: () => ComputeThread
  } {
    const threads: ReturnType<typeof fakeThread>[] = []
    return {
      threads,
      create: () => {
        const thread = fakeThread()
        threads.push(thread)
        return thread
      },
    }
  }

  /** Every task posted so far, paired with the thread it landed on. */
  function landings(threads: readonly { readonly posted: readonly WorkerTaskRequest[] }[]): number {
    return threads.reduce((total, thread) => total + thread.posted.length, 0)
  }

  it('builds no thread at all until it is asked to compute', async () => {
    const { blockstore } = await seeded()
    const built = pool()
    const executor = new WorkerExecutor({
      nodeId: 'tab',
      blockstore,
      maxThreads: 4,
      createThread: built.create,
    })

    expect(built.threads.length).toBe(0)
    expect(executor.threadCount).toBe(0)
    expect(executor.threadAlive).toBe(false)
  })

  it('gives each concurrent task its own thread, up to the bound', async () => {
    const { blockstore, task } = await seeded()
    const built = pool()
    const executor = new WorkerExecutor({
      nodeId: 'tab',
      blockstore,
      maxThreads: 3,
      createThread: built.create,
      deadlineMs: 5_000,
    })

    const running = [executor.execute(task), executor.execute(task), executor.execute(task)]
    await until('all three tasks to be dispatched', () => executor.threadCount === 3)

    // Three is a literal, not `running.length` — an assertion that reuses the value it
    // tests goes green when both sides move together.
    expect(executor.threadCount).toBe(3)
    expect(built.threads.length).toBe(3)
    expect(landings(built.threads)).toBe(3)
    // One task each, so a runaway has no thread-mates to take with it.
    for (const thread of built.threads) expect(thread.posted.length).toBe(1)
    expect(executor.queued).toBe(0)

    executor.terminate()
    await Promise.all(running)
  })

  it('queues the work above the bound instead of building a fourth thread', async () => {
    const { blockstore, task } = await seeded()
    const built = pool()
    const executor = new WorkerExecutor({
      nodeId: 'tab',
      blockstore,
      maxThreads: 2,
      createThread: built.create,
      deadlineMs: 5_000,
    })

    const running = [executor.execute(task), executor.execute(task), executor.execute(task)]
    await until('the pool to fill and the third task to queue', () => executor.queued === 1)

    expect(executor.threadCount).toBe(2)
    expect(built.threads.length).toBe(2)
    expect(landings(built.threads)).toBe(2)
    expect(executor.queued).toBe(1)

    executor.terminate()
    await Promise.all(running)
  })

  it('hands a freed thread to the queue rather than letting it idle', async () => {
    const { blockstore, task } = await seeded()
    const built = pool()
    const executor = new WorkerExecutor({
      nodeId: 'tab',
      blockstore,
      maxThreads: 1,
      createThread: built.create,
      deadlineMs: 5_000,
    })

    const first = executor.execute(task)
    const second = executor.execute(task)
    await until('the second task to be queued', () => executor.queued === 1)
    expect(executor.queued).toBe(1)

    const output = encodeCanonical(11)
    expect(output.ok).toBe(true)
    if (!output.ok) return
    const thread = built.threads[0]
    expect(thread).toBeDefined()
    if (thread === undefined) return
    const firstRequest = thread.posted[0]
    expect(firstRequest).toBeDefined()
    if (firstRequest === undefined) return
    thread.answer({ id: firstRequest.id, ok: true, outputBytes: output.bytes, fuelUsed: 1, execMs: 0, hostCalls: 0, peakMemoryPages: 0 })
    expect((await first).ok).toBe(true)

    // The SAME thread took the queued task — the pool reuses rather than rebuilding.
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(built.threads.length).toBe(1)
    expect(thread.posted.length).toBe(2)
    expect(executor.queued).toBe(0)
    const secondRequest = thread.posted[1]
    expect(secondRequest).toBeDefined()
    if (secondRequest === undefined) return
    thread.answer({ id: secondRequest.id, ok: true, outputBytes: output.bytes, fuelUsed: 1, execMs: 0, hostCalls: 0, peakMemoryPages: 0 })
    expect((await second).ok).toBe(true)
  })

  /**
   * The deadline is armed at **submission** and covers the queue wait, deliberately: it
   * must stay strictly below `DEFAULT_RPC_TIMEOUT_MS` so the requestor is told a named
   * reason rather than sitting out its whole budget. A clock started at dispatch would
   * let a queued task blow that budget silently — NET-10's argument applied to time,
   * and the relation is asserted in `execution-deadline.node.test.ts`.
   *
   * ## The arm this case does NOT drive, named rather than left as a green
   *
   * `#expire` forks: a **running** task loses its thread, a **queued** one does not.
   * The queued fork is written and is **not reachable from outside this class**, and
   * saying so is worth more than a case that pretends otherwise. The reason is
   * arithmetic over the two properties above it: one deadline value for the whole
   * executor, and FIFO dispatch. A task queued at time *t* expires at *t + d*; the head
   * it is waiting behind was submitted earlier, so the head expires first, frees a
   * thread, and `#drain` dispatches the queued task **before** its own deadline can
   * fire. There is no submission order that inverts this.
   *
   * So the fork is defensive, and it is kept for the case a per-task deadline or a
   * priority queue would create — either of which makes it live the day it lands. What
   * is asserted here is the reachable consequence, which is the one that matters to a
   * requestor: **the head expiring releases the queue rather than failing it.**
   */
  it('spends a queued task’s budget on waiting, and releases it when the head dies', async () => {
    const { blockstore, task } = await seeded()
    const built = pool()
    const executor = new WorkerExecutor({
      nodeId: 'edge-2',
      blockstore,
      maxThreads: 1,
      createThread: built.create,
      deadlineMs: 50,
    })

    // **Both submitted in the same tick, and the two `until` calls that used to sit between
    // them are gone rather than widened.** They raced the fixture: `deadlineMs` is 50, an
    // absolute wall-clock budget, and on a loaded runner the head's 50 ms expired *inside*
    // the polling loop — so the thread was already free when the tail arrived, the tail was
    // never queued, and the case failed on the observation rather than on the property:
    //
    // > `Error: timed out waiting for: the tail to be queued behind it`
    //
    // Webkit on CI, 2026-08-31, one run in two, and it had been read as engine flakiness.
    // Reproduced deterministically by inserting an 80 ms sleep at exactly this point, which
    // reddened all three engines with that same sentence — so the cause is the gap, not the
    // engine. Restored by the surgical inverse, `cmp` clean.
    //
    // Order does not need the poll. `maxThreads` is 1 and `execute` reaches `#dispatch`
    // through two blockstore reads that resolve as microtasks in call order, so the head
    // takes the only thread and the tail can do nothing but queue.
    const running = executor.execute(task)
    const waiting = executor.execute(task)
    await settled(
      'the head on the only thread and the tail queued behind it',
      () => executor.threadCount === 1 && executor.queued === 1,
    )
    expect(executor.queued).toBe(1)
    expect(built.threads.length).toBe(1)

    const head = await running
    expect(head.ok).toBe(false)
    if (head.ok) return
    expect(head.reason).toMatch(/exceeded 50ms/)
    expect(head.reason).toContain('edge-2')
    expect(built.threads[0]?.kills).toBe(1)

    // The queued task was dispatched by the head's death rather than failed by it — a
    // replacement thread, and the queue empty.
    //
    // **These three lines are what carries the "it was queued" claim now, and they carry it
    // more strongly than the transient reading above them did.** `maxThreads` is 1, and
    // `#takeThread` returns null while `#live` holds one — so a SECOND thread can exist at
    // all only after the first left `#live` by being killed, and `threads[1].posted.length`
    // being 1 says the tail is what was posted to it. A tail that had found room immediately
    // would have run on `threads[0]` and this count would read 1. So the terminal state is
    // reachable through the queue and through nothing else, which is why dropping the
    // transient `expect(executor.queued).toBe(1)` costs the case no coverage: that assertion
    // stated a step on the only path to an end state already asserted here.
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(executor.queued).toBe(0)
    expect(built.threads.length).toBe(2)
    expect(built.threads[1]?.posted.length).toBe(1)

    // It then spends what is left of its own budget on that thread and expires there,
    // which is the running fork and is where its thread does get taken.
    const tail = await waiting
    expect(tail.ok).toBe(false)
    if (tail.ok) return
    expect(tail.reason).toMatch(/exceeded 50ms/)
    expect(built.threads[1]?.kills).toBe(1)
  })

  it('stops every thread and every queued task when the visitor stops the node', async () => {
    const { blockstore, task } = await seeded()
    const built = pool()
    const executor = new WorkerExecutor({
      nodeId: 'tab',
      blockstore,
      maxThreads: 2,
      createThread: built.create,
      deadlineMs: 5_000,
    })

    const outcomes = Promise.all([executor.execute(task), executor.execute(task), executor.execute(task)])
    await until('two running and one queued', () => executor.threadCount === 2 && executor.queued === 1)
    expect(executor.threadCount).toBe(2)
    expect(executor.queued).toBe(1)

    executor.terminate()

    // BROW-04: Stop drops CPU to zero, and a pool must not turn that into "zero on the
    // threads it happened to remember". Three tasks, three refusals, both threads killed.
    const settled = await outcomes
    expect(settled.length).toBe(3)
    for (const outcome of settled) {
      expect(outcome.ok).toBe(false)
      if (outcome.ok) continue
      expect(outcome.reason).toBe('executor stopped')
    }
    for (const thread of built.threads) expect(thread.kills).toBe(1)
    expect(executor.threadCount).toBe(0)
    expect(executor.queued).toBe(0)
  })

  it('passes on the time the thread measured, without measuring anything itself', async () => {
    // The thread's clock is the executing one; the calling thread only forwards what the
    // response says. 12 ms in, 12 ms out.
    const { blockstore, task } = await seeded()
    const thread = fakeThread()
    const executor = new WorkerExecutor({ nodeId: 'tab', blockstore, createThread: () => thread })
    const pending = executor.execute(task)
    await until('the task to reach the thread', () => thread.posted.length === 1)
    const request = thread.posted[0]
    if (request === undefined) return
    const output = encodeCanonical(42)
    if (!output.ok) throw new Error('fixture output will not canonicalise')
    thread.answer({ id: request.id, ok: true, outputBytes: output.bytes, fuelUsed: 3, execMs: 12, hostCalls: 0, peakMemoryPages: 0 })
    const outcome = await pending
    expect(outcome.ok).toBe(true)
    if (outcome.ok) expect(outcome.execMs).toBe(12)
  })

  it('passes on the host calls and memory the thread counted, unchanged', async () => {
    // Counted where the guest ran; this side forwards them. 9 calls and 4 pages in, the
    // same out — neither is re-derived here, and nothing here could re-derive them.
    const { blockstore, task } = await seeded()
    const thread = fakeThread()
    const executor = new WorkerExecutor({ nodeId: 'tab', blockstore, createThread: () => thread })
    const pending = executor.execute(task)
    await until('the task to reach the thread', () => thread.posted.length === 1)
    const request = thread.posted[0]
    if (request === undefined) return
    const output = encodeCanonical(42)
    if (!output.ok) throw new Error('fixture output will not canonicalise')
    thread.answer({ id: request.id, ok: true, outputBytes: output.bytes, fuelUsed: 3, execMs: 0, hostCalls: 9, peakMemoryPages: 4 })
    const outcome = await pending
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.hostCalls).toBe(9)
    expect(outcome.peakMemoryPages).toBe(4)
  })

  it('sends the memory cap it was configured with to the thread that runs the guest', async () => {
    // The thread builds its own `WasmExecutor`, so a cap set here and not posted would
    // quietly become the default there.
    const { blockstore, task } = await seeded()
    const thread = fakeThread()
    const executor = new WorkerExecutor({ nodeId: 'tab', blockstore, createThread: () => thread, maxMemoryPages: 7 })
    void executor.execute(task)
    await until('the task to reach the thread', () => thread.posted.length === 1)
    expect(thread.posted[0]?.maxMemoryPages).toBe(7)
    executor.terminate()
  })

  it('refuses a bound that is not a number of threads', () => {
    // The same guard `LocalCapacity` applies to `maxConcurrent`, and for the same
    // reason: a pool of zero accepts no work at all, which is a node that has left the
    // fabric rather than one going slowly.
    for (const maxThreads of [0, -1, 2.5, Number.NaN]) {
      expect(
        () =>
          new WorkerExecutor({
            nodeId: 'tab',
            blockstore: new MemoryBlockstore(),
            maxThreads,
            createThread: fakeThread,
          }),
      ).toThrow(RangeError)
    }
  })

  it('sizes itself from the host when nobody says otherwise', async () => {
    const { blockstore } = await seeded()
    const executor = new WorkerExecutor({ nodeId: 'tab', blockstore, createThread: fakeThread })

    // Read against `hostCoreCount` rather than against a literal: the number is the
    // machine's and a literal would pin this suite to whatever ran it. What is asserted
    // is the WIRING — that the default comes from the host reading and not from a
    // constant somebody typed.
    expect(executor.maxThreads).toBe(hostCoreCount())
    expect(executor.maxThreads).toBeGreaterThanOrEqual(1)
  })
})

/**
 * A thread that runs `runTask` in this process, across a structured clone each way, so the
 * request and the response cross the same kind of boundary a real worker's do. It answers on
 * its own, and a killed thread stays silent, as a terminated worker does.
 */
function inProcessThread(now?: () => number): ComputeThread & {
  readonly posted: readonly WorkerTaskRequest[]
  readonly answered: readonly WorkerTaskResponse[]
  kills: number
} {
  const posted: WorkerTaskRequest[] = []
  const answered: WorkerTaskResponse[] = []
  let onResponse: ((response: WorkerTaskResponse) => void) | null = null
  let killed = false
  return {
    posted,
    answered,
    kills: 0,
    post: (request) => {
      posted.push(request)
      void runTask(structuredClone(request), now).then((response) => {
        if (killed) return
        answered.push(response)
        onResponse?.(structuredClone(response))
      })
    },
    onResponse: (handler) => {
      onResponse = handler
    },
    onError: () => {},
    kill(): void {
      killed = true
      this.kills += 1
    },
  }
}

const responseOf = (text: string): GuestFetchResponse => ({
  status: 200,
  headers: { 'content-type': 'text/plain' },
  body: new TextEncoder().encode(text),
})

/** A session that answers with `answer(request, i)` and keeps what it was asked. */
function recordingSession(answer: (request: GuestFetchRequest, i: number) => FetchStep | Promise<FetchStep>): {
  readonly session: FetchSession
  readonly asked: GuestFetchRequest[]
} {
  const asked: GuestFetchRequest[] = []
  return {
    asked,
    session: {
      fetch: async (request) => {
        asked.push(request)
        return answer(request, asked.length - 1)
      },
    },
  }
}

/** A task whose module block is a real guest, stored where `WorkerExecutor` reads it. */
async function seededGuest(moduleBytes: Uint8Array<ArrayBuffer>, partitionIndex = 0): Promise<{
  readonly blockstore: MemoryBlockstore
  readonly task: Task
}> {
  const blockstore = new MemoryBlockstore()
  const moduleCid = await blockstore.put(moduleBytes)
  const inputCid = await blockstore.put(new Uint8Array([0xa0]) as Uint8Array<ArrayBuffer>)
  return { blockstore, task: { moduleCid, inputCid, partitionIndex, partitionCount: 4 } }
}

describe('CAP-04 - a guest on a compute thread fetches by replay', () => {
  it('fetches once through the calling thread’s session, in two posts to one thread', async () => {
    const { blockstore, task } = await seededGuest(MODULE_FETCHES_ONCE)
    const thread = inProcessThread()
    const sessions = new FetchSessions()
    const { session, asked } = recordingSession(() => ({ kind: 'response', response: responseOf('one') }))
    sessions.open(task, session)
    const executor = new WorkerExecutor({ nodeId: 'tab', blockstore, createThread: () => thread, fetchSessions: sessions })

    const outcome = await executor.execute(task)

    expect(outcome.ok, outcome.ok ? '' : outcome.reason).toBe(true)
    if (!outcome.ok) return
    expect(outcome.output).toStrictEqual(responseOf('one'))
    // The first post unwound at the fetch and came back `needs-fetch`; the second ran over
    // the logged response. ComputeThread stayed one request, one response per post.
    expect(thread.posted.length).toBe(2)
    expect(thread.answered.map((r) => r.ok)).toStrictEqual(['needs-fetch', true])
    expect(thread.posted[0]?.fetchLog).toStrictEqual([])
    expect(thread.posted[1]?.fetchLog?.length).toBe(1)
    expect(asked).toStrictEqual([
      { url: 'https://reach.o2.test/one', method: 'GET', headers: {}, body: new Uint8Array(0) },
    ])
    expect(executor.started).toBe(1)
  })

  it('refuses the same module at instantiation, naming the import, when the task has no session', async () => {
    const { blockstore, task } = await seededGuest(MODULE_FETCHES_ONCE)
    const sessions = new FetchSessions()
    // Opened on an equal task that is a different object: not this task's session.
    sessions.open({ ...task }, recordingSession(() => ({ kind: 'response', response: responseOf('one') })).session)
    for (const fetchSessions of [undefined, sessions]) {
      const thread = inProcessThread()
      const executor = new WorkerExecutor({
        nodeId: 'tab',
        blockstore,
        createThread: () => thread,
        ...(fetchSessions === undefined ? {} : { fetchSessions }),
      })
      const outcome = await executor.execute(task)
      expect(outcome.ok).toBe(false)
      if (outcome.ok) return
      expect(outcome.reason).toMatch(/^instantiation failed: .*fetch/)
      // No log was posted, so the guest was offered the four-function ABI alone.
      expect(thread.posted.length).toBe(1)
      expect(thread.posted[0]?.fetchLog).toBeUndefined()
    }
  })

  it('compiles once on the thread that runs the replays, and instantiates once per run', async () => {
    const { blockstore, task } = await seededGuest(MODULE_FETCHES_TWICE)
    const built: ReturnType<typeof inProcessThread>[] = []
    const sessions = new FetchSessions()
    const { session, asked } = recordingSession((request) => ({ kind: 'response', response: responseOf(request.url) }))
    sessions.open(task, session)
    const executor = new WorkerExecutor({
      nodeId: 'tab',
      blockstore,
      maxThreads: 4,
      createThread: () => {
        const thread = inProcessThread()
        built.push(thread)
        return thread
      },
      fetchSessions: sessions,
    })
    const compile = vi.spyOn(WebAssembly, 'compile')
    const instantiate = vi.spyOn(WebAssembly, 'instantiate')
    let outcome
    let compiles = 0
    let instantiates = 0
    try {
      outcome = await executor.execute(task)
      // Read before the restore, which clears what the spies recorded.
      compiles = compile.mock.calls.length
      instantiates = instantiate.mock.calls.length
    } finally {
      compile.mockRestore()
      instantiate.mockRestore()
    }
    expect(outcome.ok, outcome.ok ? '' : outcome.reason).toBe(true)
    if (!outcome.ok) return
    expect(outcome.output).toStrictEqual(responseOf('https://reach.o2.test/two'))
    expect(asked.map((r) => r.url)).toStrictEqual(['https://reach.o2.test/one', 'https://reach.o2.test/two'])
    // Three runs - unwound at /one, unwound at /two, complete - from one compiled Module,
    // every post on the one thread that compiled it. A replay that recompiled reads 3 here.
    expect(compiles).toBe(1)
    expect(instantiates).toBe(3)
    expect(built.length).toBe(1)
    expect(built[0]?.posted.length).toBe(3)
    expect(new Set(built[0]?.posted.map((r) => r.replay)).size).toBe(1)
    // 47-GAPS A18: the module bytes go with the first post only. Each re-post references the
    // Module the thread compiled, so it carries no bytes.
    expect(built[0]?.posted.map((r) => [r.moduleBytes.byteLength, r.reuseModule])).toStrictEqual([
      [MODULE_FETCHES_TWICE.byteLength, undefined],
      [0, true],
      [0, true],
    ])
    // The final response retired the cache entry.
    expect(cachedReplayCount()).toBe(0)
  })

  it('bounds the whole task by one deadline, armed once, when the session is slower than the bound', async () => {
    const { blockstore, task } = await seededGuest(MODULE_FETCHES_ONCE)
    const thread = inProcessThread()
    const sessions = new FetchSessions()
    let answered: Promise<void> = Promise.resolve()
    sessions.open(task, {
      fetch: () => {
        const step = new Promise<FetchStep>((resolve) => {
          setTimeout(() => resolve({ kind: 'response', response: responseOf('late') }), 300)
        })
        answered = step.then(() => {})
        return step
      },
    })
    const executor = new WorkerExecutor({
      nodeId: 'tab',
      blockstore,
      deadlineMs: 200,
      createThread: () => thread,
      fetchSessions: sessions,
    })
    const timers = vi.spyOn(globalThis, 'setTimeout')
    let outcome
    let armed = 0
    try {
      outcome = await executor.execute(task)
      // Read before the restore, which clears what the spy recorded.
      armed = timers.mock.calls.filter(([, ms]) => ms === 200).length
    } finally {
      timers.mockRestore()
    }
    expect(outcome).toStrictEqual({ ok: false, reason: 'execution exceeded 200ms on tab', failure: 'task' })
    // Armed once for the task: the one 200 ms timer, beside the session's own 300 ms one.
    expect(armed).toBe(1)
    expect(thread.kills).toBe(1)
    expect(executor.threadCount).toBe(0)
    // The late answer, once it lands, posts nothing: the task is gone.
    await answered
    await settled('the late answer to be dropped', () => true)
    expect(thread.posted.length).toBe(1)
  })

  it('keeps the one deadline across re-posts, so two fetches that each fit cannot outlive it together', async () => {
    // 120 ms per fetch against a 200 ms bound: each wait fits on its own and the two do not.
    // A deadline re-armed per post would restart at the first answer and let the task finish.
    const { blockstore, task } = await seededGuest(MODULE_FETCHES_TWICE)
    const thread = inProcessThread()
    const sessions = new FetchSessions()
    sessions.open(
      task,
      recordingSession(
        () =>
          new Promise<FetchStep>((resolve) => {
            setTimeout(() => resolve({ kind: 'response', response: responseOf('slow') }), 120)
          }),
      ).session,
    )
    const executor = new WorkerExecutor({
      nodeId: 'tab',
      blockstore,
      deadlineMs: 200,
      createThread: () => thread,
      fetchSessions: sessions,
    })
    const timers = vi.spyOn(globalThis, 'setTimeout')
    let outcome
    let armed = 0
    try {
      outcome = await executor.execute(task)
      armed = timers.mock.calls.filter(([, ms]) => ms === 200).length
    } finally {
      timers.mockRestore()
    }
    expect(outcome).toStrictEqual({ ok: false, reason: 'execution exceeded 200ms on tab', failure: 'task' })
    expect(armed).toBe(1)
    expect(thread.kills).toBe(1)
  })

  it('reports the sum of the guest time of every run, and leaves the session’s wait out', async () => {
    const { blockstore, task } = await seededGuest(MODULE_FETCHES_ONCE)
    // Two runs, two readings each: 3 ms for the discarded run, 7 for the final one.
    const readings = [10, 13, 50, 57]
    const thread = inProcessThread(() => readings.shift() ?? Number.NaN)
    const sessions = new FetchSessions()
    sessions.open(
      task,
      recordingSession(
        () =>
          new Promise<FetchStep>((resolve) => {
            setTimeout(() => resolve({ kind: 'response', response: responseOf('one') }), 20)
          }),
      ).session,
    )
    const executor = new WorkerExecutor({ nodeId: 'tab', blockstore, createThread: () => thread, fetchSessions: sessions })
    const outcome = await executor.execute(task)
    expect(outcome.ok, outcome.ok ? '' : outcome.reason).toBe(true)
    if (!outcome.ok) return
    const reported = thread.answered.map((r) => (r.ok === false ? Number.NaN : r.execMs))
    expect(reported).toStrictEqual([3, 7])
    expect(outcome.execMs).toBe(3 + 7)
    expect(readings).toStrictEqual([])
  })

  it('[probe CAP-04/concurrency] gives two tasks fetching at once on two threads only their own session’s responses', async () => {
    const blockstore = new MemoryBlockstore()
    const moduleCid = await blockstore.put(MODULE_FETCHES_TWICE)
    const inputCid = await blockstore.put(new Uint8Array([0xa0]) as Uint8Array<ArrayBuffer>)
    const taskA: Task = { moduleCid, inputCid, partitionIndex: 0, partitionCount: 2 }
    const taskB: Task = { moduleCid, inputCid, partitionIndex: 1, partitionCount: 2 }
    const built: ReturnType<typeof inProcessThread>[] = []
    const sessions = new FetchSessions()

    // Each session answers only when the test says so, and counts its fetches in flight.
    function heldSession(tag: string) {
      const held: (() => void)[] = []
      const state = { inFlight: 0, maxInFlight: 0, asked: 0, held }
      const session: FetchSession = {
        fetch: (request) => {
          state.asked += 1
          state.inFlight += 1
          state.maxInFlight = Math.max(state.maxInFlight, state.inFlight)
          return new Promise<FetchStep>((resolve) => {
            held.push(() => {
              state.inFlight -= 1
              resolve({ kind: 'response', response: responseOf(`${tag} ${request.url}`) })
            })
          })
        },
      }
      return { session, state }
    }
    const a = heldSession('A')
    const b = heldSession('B')
    sessions.open(taskA, a.session)
    sessions.open(taskB, b.session)
    const executor = new WorkerExecutor({
      nodeId: 'tab',
      blockstore,
      maxThreads: 2,
      createThread: () => {
        const thread = inProcessThread()
        built.push(thread)
        return thread
      },
      fetchSessions: sessions,
    })

    const outcomes = Promise.all([executor.execute(taskA), executor.execute(taskB)])
    // Both tasks hold a fetch at once, each on its own thread; then B is answered first.
    for (const step of [1, 2]) {
      await until(`both sessions asked ${step}`, () => a.state.asked === step && b.state.asked === step)
      b.state.held.shift()?.()
      a.state.held.shift()?.()
    }
    const [outA, outB] = await outcomes

    expect(outA.ok && outA.output).toStrictEqual(responseOf('A https://reach.o2.test/two'))
    expect(outB.ok && outB.output).toStrictEqual(responseOf('B https://reach.o2.test/two'))
    expect(built.length).toBe(2)
    // Within one task, at most one fetch was pending at a time.
    expect(a.state.maxInFlight).toBe(1)
    expect(b.state.maxInFlight).toBe(1)
  })

  it('ends a task its session refuses, gives the thread back, and the thread’s Module cache stays bounded', async () => {
    const { blockstore, task: first } = await seededGuest(MODULE_FETCHES_ONCE)
    const thread = inProcessThread()
    const sessions = new FetchSessions()
    const executor = new WorkerExecutor({
      nodeId: 'tab',
      blockstore,
      maxThreads: 1,
      createThread: () => thread,
      fetchSessions: sessions,
    })
    const refused: FetchSession = { fetch: async () => ({ kind: 'refused', reason: 'not granted' }) }
    // Each refusal ends its task on this side, so the thread never posts a final run for it
    // and its compiled Module stays cached until eviction takes the oldest.
    for (let k = 0; k < MAX_CACHED_REPLAYS + 2; k++) {
      const task: Task = { ...first, partitionIndex: k }
      sessions.open(task, refused)
      expect(await executor.execute(task)).toStrictEqual({ ok: false, reason: 'refused-by-node: not granted' })
      // Earlier cases in this file can leave entries too (a task killed mid-replay), so the
      // reading is the bound, not a count of this case's own entries.
      expect(cachedReplayCount()).toBeLessThanOrEqual(MAX_CACHED_REPLAYS)
    }
    expect(cachedReplayCount()).toBe(MAX_CACHED_REPLAYS)
    // One thread throughout: each refusal handed it back rather than leaking it.
    expect(executor.threadCount).toBe(1)
    expect(thread.kills).toBe(0)
    expect(thread.posted.length).toBe(MAX_CACHED_REPLAYS + 2)
  })
})
