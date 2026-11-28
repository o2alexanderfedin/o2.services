import { describe, expect, it, vi } from 'vitest'
import { MemoryBlockstore } from '../blockstore/memory.ts'
import { encodeCanonical } from '../canonical/encode.ts'
import type { Task } from '../ports.ts'
import { MODULE_FETCHES_ONCE, MODULE_FETCHES_TWICE, MODULE_WRITES_PARTITION } from './fixtures.ts'
import { FetchSessions } from './guest-fetch.ts'
import type { FetchSession } from './guest-fetch.ts'
import { WasmExecutor } from './wasm.ts'

/**
 * One replay's cost on a **native** guest - CAP-04, the figure the owner asked for when trap-
 * and-replay was chosen over JSPI (47-CONTEXT.md "Plan-time decisions"). The Javy figure is
 * 47-15's, and it is not this one: a 1.43 MB QuickJS module re-runs its start-up on every
 * replay, which a hand-assembled guest does not have.
 *
 * **Comparative, within one run.** The calibration is `MODULE_WRITES_PARTITION`: one compile,
 * one instantiate, one run, through the same `WasmExecutor`. The fetching guests do the same
 * plus k replays, each a re-instantiation of the already-compiled `Module`, a re-run and an
 * await of a session that answers at once. So (fetching median - calibration median) / k is
 * one replay's cost on this host, and the three workloads are interleaved task by task so
 * load drifting during the run lands on all three alike.
 *
 * Nothing here asserts on a time: only the structural facts that make the subtraction mean
 * what it says - one compile per task, k+1 instantiations. The figures are printed for the
 * record and written, with their conditions, into `guest-fetch.ts`'s docblock.
 */

const N = 200
const WARMUP = 20

const answering: FetchSession = {
  fetch: async () => ({
    kind: 'response',
    response: { status: 200, headers: {}, body: new Uint8Array([0x6f, 0x6b]) },
  }),
}

interface Workload {
  readonly name: string
  readonly replays: number
  readonly execute: () => Promise<boolean>
}

async function workload(name: string, moduleBytes: Uint8Array<ArrayBuffer>, replays: number): Promise<Workload> {
  const store = new MemoryBlockstore()
  const moduleCid = await store.put(moduleBytes)
  const encoded = encodeCanonical({})
  if (!encoded.ok) throw new Error('encode failed')
  const inputCid = await store.put(encoded.bytes)
  const sessions = new FetchSessions()
  const exec = new WasmExecutor({ nodeId: 'perf', blockstore: store, fetchSessions: sessions })
  return {
    name,
    replays,
    execute: async () => {
      // A fresh task object per task, as the grant adapter will create one.
      const task: Task = { moduleCid, inputCid, partitionIndex: 0, partitionCount: 1 }
      if (replays > 0) sessions.open(task, answering)
      const out = await exec.execute(task)
      sessions.close(task)
      return out.ok
    },
  }
}

const quantile = (sorted: readonly number[], q: number): number =>
  sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!

describe('CAP-04 - one replay on a native guest, against a calibration in the same run', () => {
  it('compiles once per task and instantiates k+1 times, which is what the subtraction assumes', async () => {
    for (const [bytes, k] of [
      [MODULE_WRITES_PARTITION, 0],
      [MODULE_FETCHES_ONCE, 1],
      [MODULE_FETCHES_TWICE, 2],
    ] as const) {
      const w = await workload('structural', bytes, k)
      const compile = vi.spyOn(WebAssembly, 'compile')
      const instantiate = vi.spyOn(WebAssembly, 'instantiate')
      try {
        for (let i = 0; i < 5; i++) expect(await w.execute()).toBe(true)
        expect(compile.mock.calls.length).toBe(5)
        expect(instantiate.mock.calls.length).toBe(5 * (k + 1))
      } finally {
        compile.mockRestore()
        instantiate.mockRestore()
      }
    }
  })

  it('prints the median and p95 per task of each workload, and the per-replay increment', async () => {
    const workloads = [
      await workload('calibration (MODULE_WRITES_PARTITION)', MODULE_WRITES_PARTITION, 0),
      await workload('k=1 (MODULE_FETCHES_ONCE)', MODULE_FETCHES_ONCE, 1),
      await workload('k=2 (MODULE_FETCHES_TWICE)', MODULE_FETCHES_TWICE, 2),
    ]
    for (let i = 0; i < WARMUP; i++) for (const w of workloads) expect(await w.execute()).toBe(true)

    const samples = workloads.map(() => [] as number[])
    for (let i = 0; i < N; i++) {
      for (const [j, w] of workloads.entries()) {
        const started = performance.now()
        const ok = await w.execute()
        samples[j]!.push(performance.now() - started)
        expect(ok).toBe(true)
      }
    }

    const medians: number[] = []
    for (const [j, w] of workloads.entries()) {
      const sorted = [...samples[j]!].sort((a, b) => a - b)
      const median = quantile(sorted, 0.5)
      medians.push(median)
      console.log(
        `[replay-cost] ${w.name}: median ${median.toFixed(4)} ms, p95 ${quantile(sorted, 0.95).toFixed(4)} ms, N=${N}`,
      )
    }
    const calibration = medians[0]!
    for (const [j, w] of workloads.entries()) {
      if (w.replays === 0) continue
      const increment = (medians[j]! - calibration) / w.replays
      console.log(
        `[replay-cost] ${w.name}: per-replay increment ${increment.toFixed(4)} ms, ` +
          `${(medians[j]! / calibration).toFixed(2)}x the calibration median`,
      )
    }
    console.log(`[replay-cost] node ${typeof process === 'undefined' ? 'n/a' : process.version}`)
    expect(medians.every((m) => Number.isFinite(m) && m > 0)).toBe(true)
  }, 120_000)
})
