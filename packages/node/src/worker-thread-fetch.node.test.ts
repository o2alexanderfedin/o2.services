/**
 * CAP-04 on a real `node:worker_threads` thread — 47-GAPS A17 and A18.
 *
 * 47-10 ran the trap-and-replay loop on a real thread in the browser lane only. On Node it
 * rested on the in-process stand-in in `worker-executor.test.ts`, which runs the same `runTask`
 * across `structuredClone` but never leaves the realm. This file drives `workerThread()` — the
 * thread `FabricNode` builds — through `needs-fetch`, the session's answer and the re-post.
 *
 * **What the parent can and cannot see.** The thread is another realm: its compiled-Module cache
 * (`cachedReplayCount`) and any `WebAssembly` spy installed here are not the thread's. So the
 * readings are taken at the port: a wrapper around `workerThread()` records every request posted
 * and every response received. A plant on the thread's side (`task-run.ts`) going red here is
 * what shows the Worker runs this tree's source: Node loads `@o2/core` for it from
 * `packages/core/src`, with no build step between.
 *
 * **A18: what a re-post carries.** Before A18 every re-post sent the whole module again, to a
 * thread that already held the compiled Module and did not read the bytes. The size of each post
 * is asserted, because it is exact. The time is recorded and not asserted: it is measured in one
 * run against the pre-A18 posting shape, reproduced by a wrapper that puts the bytes back on each
 * re-post, so the two arms share the host, the load and the module.
 */
import { describe, expect, it } from 'vitest'
// Test-only relative imports, as `sovereign-at-rest.node.test.ts` does for the fixtures.
import { MemoryBlockstore } from '../../core/src/blockstore/memory.ts'
import { MODULE_FETCHES_ONCE, MODULE_FETCHES_TWICE } from '../../core/src/executor/fixtures.ts'
import { FetchSessions } from '../../core/src/executor/guest-fetch.ts'
import type { FetchSession, GuestFetchRequest, GuestFetchResponse } from '../../core/src/executor/guest-fetch.ts'
import type { WorkerTaskRequest, WorkerTaskResponse } from '../../core/src/executor/task-run.ts'
import { WorkerExecutor } from '../../core/src/executor/worker-executor.ts'
import type { ComputeThread, Task } from '../../core/src/ports.ts'
import { workerThread } from './worker-thread.ts'

const responseOf = (text: string): GuestFetchResponse => ({
  status: 200,
  headers: { 'content-type': 'text/plain' },
  body: new TextEncoder().encode(text),
})

interface Recorded {
  readonly requests: WorkerTaskRequest[]
  readonly responses: WorkerTaskResponse['ok'][]
  /** Milliseconds spent inside each `post`, which is where `postMessage` clones the request. */
  readonly postMs: number[]
}

/**
 * `workerThread()`, with every post and response recorded. `rewrite`, when given, changes a
 * request before it is posted; the A18 arm uses it to put the module bytes back on a re-post.
 */
function recordedThread(
  recorded: Recorded,
  rewrite?: (request: WorkerTaskRequest) => WorkerTaskRequest,
): () => ComputeThread {
  return () => {
    const thread = workerThread()
    return {
      post: (request) => {
        const sent = rewrite === undefined ? request : rewrite(request)
        recorded.requests.push(sent)
        const started = performance.now()
        thread.post(sent)
        recorded.postMs.push(performance.now() - started)
      },
      onResponse: (handler) => {
        thread.onResponse((response) => {
          recorded.responses.push(response.ok)
          handler(response)
        })
      },
      onError: (handler) => thread.onError(handler),
      kill: () => thread.kill(),
    }
  }
}

async function seeded(moduleBytes: Uint8Array<ArrayBuffer>): Promise<{ blockstore: MemoryBlockstore; task: Task }> {
  const blockstore = new MemoryBlockstore()
  const moduleCid = await blockstore.put(moduleBytes)
  const inputCid = await blockstore.put(new Uint8Array([0xa0]) as Uint8Array<ArrayBuffer>)
  return { blockstore, task: { moduleCid, inputCid, partitionIndex: 0, partitionCount: 1 } }
}

function answering(answer: (request: GuestFetchRequest) => GuestFetchResponse): {
  readonly session: FetchSession
  readonly asked: GuestFetchRequest[]
} {
  const asked: GuestFetchRequest[] = []
  return {
    asked,
    session: {
      fetch: async (request) => {
        asked.push(request)
        return { kind: 'response', response: answer(request) }
      },
    },
  }
}

/**
 * The module with a custom section appended, so it is `size` bytes long. A custom section is
 * ignored by the engine, so the guest runs exactly as before and only the bytes grow.
 */
function padded(module: Uint8Array<ArrayBuffer>, size: number): Uint8Array<ArrayBuffer> {
  const leb = (value: number): number[] => {
    const out: number[] = []
    let rest = value
    do {
      let byte = rest & 0x7f
      rest >>>= 7
      if (rest !== 0) byte |= 0x80
      out.push(byte)
    } while (rest !== 0)
    return out
  }
  const name = [...new TextEncoder().encode('o2-a18-padding')]
  // Section header and name take a few bytes; solve for the payload that lands on `size`.
  let payload = size - module.length - 1 - name.length - 1 - 5
  for (;;) {
    const body = [...leb(name.length), ...name]
    const total = 1 + leb(body.length + payload).length + body.length + payload
    if (module.length + total === size) break
    payload += size - (module.length + total)
  }
  const body = [...leb(name.length), ...name]
  const section = [0, ...leb(body.length + payload), ...body]
  const out = new Uint8Array(module.length + section.length + payload)
  out.set(module, 0)
  out.set(section, module.length)
  return out
}

describe('47-GAPS A17 - a guest on a real node:worker_threads thread fetches by replay', () => {
  it('runs needs-fetch, the session answer and the re-post, on one thread', async () => {
    const { blockstore, task } = await seeded(MODULE_FETCHES_ONCE)
    const sessions = new FetchSessions()
    const { session, asked } = answering(() => responseOf('one'))
    sessions.open(task, session)
    const recorded: Recorded = { requests: [], responses: [], postMs: [] }
    let built = 0
    const createThread = recordedThread(recorded)
    const executor = new WorkerExecutor({
      nodeId: 'node',
      blockstore,
      maxThreads: 1,
      createThread: () => {
        built += 1
        return createThread()
      },
      fetchSessions: sessions,
    })
    try {
      const outcome = await executor.execute(task)
      expect(outcome.ok, outcome.ok ? '' : outcome.reason).toBe(true)
      if (!outcome.ok) return
      expect(outcome.output).toStrictEqual(responseOf('one'))
      // The thread unwound at the fetch and said so; the calling thread asked the session once
      // and posted again to the same thread, which ran over the logged answer.
      expect(recorded.responses).toStrictEqual(['needs-fetch', true])
      expect(asked.map((request) => request.url)).toStrictEqual(['https://reach.o2.test/one'])
      expect(built).toBe(1)
      expect(recorded.requests.map((request) => request.fetchLog?.length)).toStrictEqual([0, 1])
      expect(new Set(recorded.requests.map((request) => request.replay)).size).toBe(1)
      // A18: the re-post references the compiled Module and carries no bytes.
      expect(recorded.requests.map((request) => [request.moduleBytes.byteLength, request.reuseModule])).toStrictEqual([
        [MODULE_FETCHES_ONCE.byteLength, undefined],
        [0, true],
      ])
    } finally {
      executor.terminate()
    }
  }, 30_000)

  it('[A18] posts the module once per task, and records what that saves against the pre-A18 shape', async () => {
    // 47-15's Javy figure: a 1.43 MB guest. Two fetches, so two re-posts.
    const big = padded(MODULE_FETCHES_TWICE, 1_430_000)
    expect(big.byteLength).toBe(1_430_000)

    const run = async (
      arm: string,
      rewrite?: (request: WorkerTaskRequest) => WorkerTaskRequest,
    ): Promise<{ readonly recorded: Recorded; readonly totalMs: number }> => {
      const { blockstore, task } = await seeded(big)
      const sessions = new FetchSessions()
      sessions.open(task, answering((request) => responseOf(request.url)).session)
      const recorded: Recorded = { requests: [], responses: [], postMs: [] }
      const executor = new WorkerExecutor({
        nodeId: arm,
        blockstore,
        maxThreads: 1,
        createThread: recordedThread(recorded, rewrite),
        fetchSessions: sessions,
      })
      try {
        const started = performance.now()
        const outcome = await executor.execute(task)
        const totalMs = performance.now() - started
        expect(outcome.ok, outcome.ok ? '' : outcome.reason).toBe(true)
        if (outcome.ok) expect(outcome.output).toStrictEqual(responseOf('https://reach.o2.test/two'))
        expect(recorded.responses).toStrictEqual(['needs-fetch', 'needs-fetch', true])
        return { recorded, totalMs }
      } finally {
        executor.terminate()
      }
    }

    // The pre-A18 shape: every re-post carries the bytes again. The thread still finds its
    // Module cached, as it did then, so only the posting differs between the two arms.
    const before = await run('before-a18', (request) => {
      if (request.reuseModule !== true) return request
      const { reuseModule: _reference, ...rest } = request
      return { ...rest, moduleBytes: big }
    })
    const after = await run('after-a18')

    const bytesOf = (recorded: Recorded): number[] => recorded.requests.map((request) => request.moduleBytes.byteLength)
    expect(bytesOf(before.recorded)).toStrictEqual([1_430_000, 1_430_000, 1_430_000])
    expect(bytesOf(after.recorded)).toStrictEqual([1_430_000, 0, 0])

    const fmt = (values: readonly number[]): string => values.map((value) => value.toFixed(3)).join(', ')
    console.log(
      `[A18] module ${big.byteLength} B, 3 posts per task. ` +
        `before: module bytes posted ${bytesOf(before.recorded).reduce((a, b) => a + b, 0)}, post ms [${fmt(before.recorded.postMs)}], task ${before.totalMs.toFixed(1)} ms; ` +
        `after: module bytes posted ${bytesOf(after.recorded).reduce((a, b) => a + b, 0)}, post ms [${fmt(after.recorded.postMs)}], task ${after.totalMs.toFixed(1)} ms`,
    )
  }, 60_000)
})
