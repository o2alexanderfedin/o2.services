/**
 * One task, executed on whatever thread this module was loaded into.
 *
 * This is the cross-thread ABI, and it lives in the kernel because both tiers speak
 * it: a DOM `Worker` in a browser tab and a `node:worker_threads` `Worker` on a
 * server run the identical function over the identical message shapes. Writing it
 * twice would be writing the *sandbox boundary* twice, which is the one seam where
 * two implementations drifting apart is a correctness problem rather than an
 * inconvenience.
 *
 * Deliberately platform-free — no `self`, no `node:*`. The thread entry points that
 * wrap it are two files, one per tier, and each is a handful of lines.
 *
 * ## Why bytes cross the boundary rather than a blockstore
 *
 * The calling thread already has storage and a network fallback wired up. Handing
 * the executing thread a second blockstore would duplicate that machinery and give a
 * task two possible views of the same CID. Instead the caller resolves both blocks
 * and posts the bytes; this side puts them into a `MemoryBlockstore`, which is
 * content-addressed, so the CIDs it derives are the same ones the caller asked for. A
 * mismatch is impossible rather than merely unlikely.
 *
 * ## Why the output travels as bytes
 *
 * `structuredClone` turns class instances into plain objects. A `CID` inside a task
 * output would arrive stripped of its methods and stop comparing equal, which
 * verification would then report as a disagreement between two nodes that in fact
 * agreed. Re-encoding to canonical bytes and decoding on the other side is exact by
 * construction — and canonical encoding is what verification compares anyway.
 */

import { encodeCanonical } from '../canonical/encode.ts'
import { MemoryBlockstore } from '../blockstore/memory.ts'
import type { ExecutionFailureKind, ExecutionOutcome } from '../ports.ts'
import type { FetchLogEntry } from './guest-fetch.ts'
import { WasmExecutor } from './wasm.ts'

export interface WorkerTaskRequest {
  readonly id: number
  readonly moduleBytes: Uint8Array<ArrayBuffer>
  readonly inputBytes: Uint8Array<ArrayBuffer>
  readonly partitionIndex: number
  readonly partitionCount: number
  readonly maxOutputBytes?: number
  /** The node's memory cap in pages — `WasmExecutorOptions.maxMemoryPages`. Absent means the default. */
  readonly maxMemoryPages?: number
  /**
   * CAP-04: every fetch this task's guest has had answered so far, in call order. Present
   * only for a task the calling thread holds a fetch session for, and then present from the
   * first post on, empty at first: its presence, not its length, is what offers the guest
   * `o2.fetch` / `o2.fetch_read`. Absent, the guest sees the four-function ABI alone and a
   * module importing the fetch pair fails to link, exactly as it does inline.
   */
  readonly fetchLog?: readonly FetchLogEntry[]
  /**
   * Which replay sequence this post belongs to: the key of this thread's compiled-Module
   * cache (see {@link runTask}). The calling thread sends the same number on every post of
   * one task and a different number for every task, so a replay never recompiles and never
   * runs another task's Module.
   */
  readonly replay?: number
  /**
   * CAP-04, 47-GAPS A18: a re-post of a replay sequence, sent with empty `moduleBytes`. The
   * thread compiled this task's Module on the first post and keeps it under `replay`, so the
   * bytes are not posted again: for a 1.43 MB guest (47-15's Javy figure) each re-post cloned
   * a module-sized buffer the thread never read. A thread that no longer holds the Module
   * refuses the post by name rather than compiling the empty bytes.
   */
  readonly reuseModule?: true
}

/**
 * The cross-thread answer. Deliberately **carries no attestation** — VER-08/09/10.
 *
 * A thread has no identity. It holds bytes and a partition index, never a seed and never
 * a certificate, and the `WasmExecutor` it builds below reports `'signed-by-nobody'` for
 * exactly that reason. Widening this ABI to carry a signature would mean posting a
 * node's signing material across a `postMessage` boundary to a context that has no
 * business holding it.
 *
 * So `WorkerExecutor` reconstructs an `ExecutionOutcome` on the calling thread with the
 * sentinel, and signing — if this node signs at all — happens outside both, in the
 * wrapper composed at the node's construction (`executor/attesting-executor.ts`).
 */
export type WorkerTaskResponse =
  | {
      readonly id: number
      readonly ok: true
      readonly outputBytes: Uint8Array<ArrayBuffer>
      readonly fuelUsed: number
      /**
       * The guest's run time as THIS thread measured it — see `ExecutionOutcome.execMs`.
       * Measured here and not on the calling thread, because only this side can put the
       * two readings around the guest call and nothing else; the caller's clock would add
       * the queue wait and the `postMessage` round trip.
       */
      readonly execMs: number
      /** Host calls the guest made — `ExecutionOutcome.hostCalls`, counted on this thread. */
      readonly hostCalls: number
      /** The guest's memory at the end, in 64 KiB pages — `ExecutionOutcome.peakMemoryPages`. */
      readonly peakMemoryPages: number
    }
  | {
      readonly id: number
      readonly ok: false
      readonly reason: string
      /**
       * Set only to `'node'`, and only where this thread failed for a reason the guest did
       * not cause: a cached Module lost on replay, and a reply that could not be posted back
       * (47.2-04 ruling, 2026-11-26, 47-GAPS B37). Omitted otherwise, and the calling thread
       * reads an absent key as `'task'`. A string, so the arm stays cloneable.
       */
      readonly failure?: ExecutionFailureKind
    }
  | {
      readonly id: number
      /**
       * CAP-04: this run asked for a fetch the posted log could not answer, so it was
       * discarded. The calling thread sends `request` through the task's session, appends
       * the answer to the log and posts the task again, to this same thread. One request,
       * one response per post: there is no mid-task message pair.
       */
      readonly ok: 'needs-fetch'
      /** The guest's request bytes, guest-shaped: the calling thread parses them as untrusted input. */
      readonly request: Uint8Array<ArrayBuffer>
      /** The discarded run's guest time, which the calling thread adds to the task's. */
      readonly execMs: number
    }

/**
 * At most this many compiled Modules wait on one thread for their task's next post.
 *
 * A thread runs one task at a time, and a task's entry is deleted when its replay sequence
 * produces a final response, so in steady state the cache holds one entry or none. The
 * bound exists for safety, not for capacity: a task the calling thread ends on its side - a
 * session refusal, the deadline, the log cap - never posts its final run here, and its entry
 * would otherwise stay for the thread's life. The oldest entry is evicted first.
 */
export const MAX_CACHED_REPLAYS = 4

/**
 * What a thread entry posts once it has loaded and can take a task — 47-GAPS B32.
 *
 * Not a {@link WorkerTaskResponse}: it answers no task, so it carries no id, and the thread
 * adapters (`dom-thread.ts`, `worker-thread.ts`) route it to `ComputeThread.onStart` rather
 * than to `onResponse`. Posted by the entry right after it starts listening, which is before
 * it can run any guest: a guest's spin is synchronous and would otherwise hold the report
 * back, so a looping module on a fresh thread would read as a thread that never started.
 */
export const THREAD_STARTED = { o2ThreadStarted: true } as const

/** True for {@link THREAD_STARTED} as it arrives on the calling thread, after a structured clone. */
export function isThreadStarted(message: unknown): boolean {
  return (
    typeof message === 'object' &&
    message !== null &&
    (message as { readonly o2ThreadStarted?: unknown }).o2ThreadStarted === true
  )
}

/** Replay id → the Module compiled for it. Insertion order is age, which is what eviction reads. */
const compiledForReplay = new Map<number, WebAssembly.Module>()

/** Compiled Modules this thread holds for replays still in flight. Read by specs. */
export function cachedReplayCount(): number {
  return compiledForReplay.size
}

/**
 * Run one task in this thread's own blockstore.
 *
 * Exported so it can be exercised without a thread at all — the interesting failures
 * here are ABI-shaped, not thread-shaped, and a test that needs a real thread to
 * check them is a slower test that proves less.
 *
 * **With a `fetchLog`, this is exactly one run of a replay sequence (CAP-04).** The guest
 * runs once against the posted log, through the same `WasmExecutor.runOnce` the inline
 * executor loops over, and a run that leaves a fetch pending - decided from host state, not
 * from how the guest ended - is answered `needs-fetch`. The Module is compiled on the first
 * post and kept in this thread's cache under `replay`, so the posts after it re-instantiate
 * and never recompile; the calling thread keeps every post of a task on the thread that
 * compiled it.
 */
export async function runTask(
  request: WorkerTaskRequest,
  now?: () => number,
): Promise<WorkerTaskResponse> {
  if (request.fetchLog !== undefined) return runReplay(request, request.fetchLog, now)
  try {
    const store = new MemoryBlockstore()
    const moduleCid = await store.put(request.moduleBytes)
    const inputCid = await store.put(request.inputBytes)
    const executor = executorFor(request, store, now)

    const outcome = await executor.execute({
      moduleCid,
      inputCid,
      partitionIndex: request.partitionIndex,
      partitionCount: request.partitionCount,
    })
    return toResponse(request.id, outcome)
  } catch (cause) {
    return failure(request.id, cause)
  }
}

function executorFor(request: WorkerTaskRequest, store: MemoryBlockstore, now?: () => number): WasmExecutor {
  return new WasmExecutor({
    nodeId: 'worker',
    blockstore: store,
    ...(request.maxOutputBytes === undefined ? {} : { maxOutputBytes: request.maxOutputBytes }),
    ...(request.maxMemoryPages === undefined ? {} : { maxMemoryPages: request.maxMemoryPages }),
    // `WasmExecutor`'s own monotonic default unless a test states the time.
    ...(now === undefined ? {} : { now }),
  })
}

/** One post of a replay sequence: one run, from the Module this thread compiled for it. */
async function runReplay(
  request: WorkerTaskRequest,
  log: readonly FetchLogEntry[],
  now?: () => number,
): Promise<WorkerTaskResponse> {
  // Absent only from a caller that is not `WorkerExecutor`; such a post shares no cache entry.
  const replay = request.replay
  try {
    const executor = executorFor(request, new MemoryBlockstore(), now)
    let module = replay === undefined ? undefined : compiledForReplay.get(replay)
    if (module === undefined && request.reuseModule === true) {
      return {
        id: request.id,
        ok: false,
        reason:
          `the compute thread no longer holds the compiled module for replay ${String(replay)}, ` +
          'and a re-post carries no module bytes to compile it from again',
        // 47.2-04 ruling: the guest did not cause a lost cache entry.
        failure: 'node',
      }
    }
    if (module === undefined) {
      const prepared = await executor.prepare(request.moduleBytes)
      if (!prepared.ok) return { id: request.id, ok: false, reason: prepared.reason }
      module = prepared.module
      if (replay !== undefined) {
        compiledForReplay.set(replay, module)
        while (compiledForReplay.size > MAX_CACHED_REPLAYS) {
          const oldest = compiledForReplay.keys().next().value
          if (oldest === undefined) break
          compiledForReplay.delete(oldest)
        }
      }
    }
    const run = await executor.runOnce(module, request.inputBytes, request, log)
    if (run.kind === 'needs-fetch') {
      return { id: request.id, ok: 'needs-fetch', request: run.bytes, execMs: run.execMs }
    }
    if (replay !== undefined) compiledForReplay.delete(replay)
    return toResponse(request.id, run.outcome)
  } catch (cause) {
    if (replay !== undefined) compiledForReplay.delete(replay)
    return failure(request.id, cause)
  }
}

function toResponse(id: number, outcome: ExecutionOutcome): WorkerTaskResponse {
  if (!outcome.ok) return { id, ok: false, reason: outcome.reason }

  const encoded = encodeCanonical(outcome.output)
  if (!encoded.ok) {
    // The executor already decoded these bytes from the guest, so a failure here
    // means the canonical codec disagrees with itself — worth surfacing loudly
    // rather than papering over.
    return {
      id,
      ok: false,
      reason: `output could not be re-encoded: ${JSON.stringify(encoded.error)}`,
    }
  }
  return {
    id,
    ok: true,
    outputBytes: encoded.bytes,
    fuelUsed: outcome.fuelUsed,
    execMs: outcome.execMs,
    hostCalls: outcome.hostCalls,
    peakMemoryPages: outcome.peakMemoryPages,
  }
}

function failure(id: number, cause: unknown): WorkerTaskResponse {
  return { id, ok: false, reason: cause instanceof Error ? cause.message : String(cause) }
}

/**
 * Run one task and hand the answer to `post`, reporting a failed post as a result.
 *
 * The thread entries used to be `void runTask(request).then((r) => post(r))`, and
 * that `.then` had no `.catch`. `runTask` never rejects — every path above is inside
 * the one `try` — so the only rejection there was `post` itself throwing, which is
 * what `postMessage` does on a response the structured-clone algorithm will not take.
 * It became an unhandled rejection, the parent's pending entry expired, and the task
 * was recorded as a thread that never answered. A `DataCloneError` reported as a
 * missing worker: the same misattribution as a peer that answered being reported as
 * a peer that is gone.
 *
 * So a post that throws is answered with a post, not a silence. The substitute is the
 * `ok: false` arm of the response the caller is already waiting on, carrying the
 * reason, and it holds nothing but a number, a boolean and a string — so whatever the
 * first response contained that could not cross, this one does not.
 *
 * **Rejects only if the substitute cannot be posted either.** That is a thread with
 * no channel left to its parent, and there is nothing this side can do about it but
 * say so; the entry points record why they leave that one unhandled.
 */
export async function runTaskAndPost(
  request: WorkerTaskRequest,
  post: (response: WorkerTaskResponse) => void,
): Promise<void> {
  const response = await runTask(request)
  try {
    post(response)
  } catch (cause) {
    post({
      id: request.id,
      ok: false,
      reason: `the result could not be posted back to the calling thread: ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
      // 47.2-04 ruling: the guest did not cause a reply that cannot be sent back.
      failure: 'node',
    })
  }
}
