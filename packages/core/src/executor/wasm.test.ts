import { describe, expect, it, vi } from 'vitest'
import { MemoryBlockstore } from '../blockstore/memory.ts'
import { decodeCanonical, encodeCanonical } from '../canonical/encode.ts'
import type { Task } from '../ports.ts'
import { submitJob } from '../job/submit.ts'
import { publicNodes } from '../sovereignty.ts'
import {
  MODULE_ECHOES_INPUT,
  MODULE_FETCHES_ONCE,
  MODULE_FETCH_SWALLOWS,
  MODULE_FETCHES_TWICE,
  MODULE_IMPORTS_FETCH_NO_CALL,
  MODULE_IMPORTS_CLOCK,
  MODULE_METERED,
  MODULE_NO_OUTPUT,
  MODULE_OUTPUT_NEGATIVE_LENGTH,
  MODULE_OUTPUT_OVER_CAP,
  MODULE_OUTPUT_THEN_OVER_CAP,
  MODULE_OVER_CAP_THEN_OUTPUT,
  MODULE_TRAPS,
  MODULE_COUNTS_INPUT_BYTES,
  MODULE_WRITES_PARTITION,
  moduleEchoImportingMemory,
  moduleEchoWithMemory,
  fetchRequestBytes,
  moduleFetching,
} from './fixtures.ts'
import {
  FetchSessions,
  MAX_FETCHES_PER_TASK,
  MAX_FETCH_LOG_BYTES,
  MAX_FETCH_REQUEST_BYTES,
  appendFetchLog,
  buildFetchImports,
  describeGuestFetchRefusal,
  encodeGuestFetchResponse,
  fetchLogBytes,
  fetchRunVerdict,
} from './guest-fetch.ts'
import type {
  FetchLogEntry,
  FetchSession,
  FetchStep,
  GuestFetchRefusal,
  GuestFetchRequest,
  GuestFetchResponse,
} from './guest-fetch.ts'
import { WasmExecutor } from './wasm.ts'

/** The fixture emits its partition index as a 4-byte little-endian byte string. */
function partitionOf(output: unknown): number {
  const p = (output as { p?: unknown }).p
  if (!(p instanceof Uint8Array) || p.length !== 4) {
    throw new Error(`expected a 4-byte partition field, got ${JSON.stringify(output)}`)
  }
  return new DataView(p.buffer, p.byteOffset, 4).getUint32(0, true)
}

/** Store a module and an input, ready to execute. */
async function setup(moduleBytes: Uint8Array<ArrayBuffer>, input: unknown = {}) {
  const store = new MemoryBlockstore()
  const moduleCid = await store.put(moduleBytes)
  const encoded = encodeCanonical(input as never)
  if (!encoded.ok) throw new Error('encode failed')
  const inputCid = await store.put(encoded.bytes)
  return { store, moduleCid, inputCid }
}

describe('fixtures are genuinely valid WASM', () => {
  // Proves the hand-assembly is correct according to V8.
  it.each([
    ['writes-partition', MODULE_WRITES_PARTITION],
    ['counts-input-bytes', MODULE_COUNTS_INPUT_BYTES],
    ['echoes-input', MODULE_ECHOES_INPUT],
    ['no-output', MODULE_NO_OUTPUT],
    ['traps', MODULE_TRAPS],
    ['imports-clock', MODULE_IMPORTS_CLOCK],
    ['metered', MODULE_METERED],
    ['fetches-once', MODULE_FETCHES_ONCE],
    ['fetches-twice', MODULE_FETCHES_TWICE],
    ['fetch-swallows', MODULE_FETCH_SWALLOWS],
    ['imports-fetch-no-call', MODULE_IMPORTS_FETCH_NO_CALL],
  ])('%s validates', (_name, bytes) => {
    expect(WebAssembly.validate(bytes)).toBe(true)
  })
})

describe('WasmExecutor — the four-function host ABI (DET-06)', () => {
  it('runs a module and decodes its declared output', async () => {
    const { store, moduleCid, inputCid } = await setup(MODULE_WRITES_PARTITION)
    const exec = new WasmExecutor({ nodeId: 'n1', blockstore: store })
    const out = await exec.execute({ moduleCid, inputCid, partitionIndex: 3, partitionCount: 8 })
    expect(out.ok).toBe(true)
    if (out.ok) expect(partitionOf(out.output)).toBe(3)
  })

  it('reports the guest’s run time off the injected clock, read once either side of it', async () => {
    // A fake clock: 1000 before the guest, 1250 after. The executor reports 250 ms and
    // reads the clock exactly twice — not around compilation, not around decoding.
    const { store, moduleCid, inputCid } = await setup(MODULE_WRITES_PARTITION)
    const readings = [1000, 1250]
    const exec = new WasmExecutor({
      nodeId: 'n1',
      blockstore: store,
      now: () => readings.shift() ?? Number.NaN,
    })
    const out = await exec.execute({ moduleCid, inputCid, partitionIndex: 3, partitionCount: 8 })
    expect(out.ok).toBe(true)
    if (out.ok) expect(out.execMs).toBe(250)
    expect(readings).toStrictEqual([])
  })

  it('counts every host call and reads the memory the guest ended with — 7 calls, 3 pages', async () => {
    // Counted by hand from the fixture: input_len x2, partition x3, input_read x1,
    // output_write x1. A counter that skipped any one import reports a different total.
    // Memory is declared at 1 page and grown by 2 during the run, so a reading taken
    // before the run would say 1.
    const { store, moduleCid, inputCid } = await setup(MODULE_METERED)
    const exec = new WasmExecutor({ nodeId: 'n1', blockstore: store })
    const out = await exec.execute({ moduleCid, inputCid, partitionIndex: 0, partitionCount: 1 })
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.output).toBe(0)
    expect(out.hostCalls).toBe(7)
    expect(out.peakMemoryPages).toBe(3)
  })

  it('reports the same counts on every run of the same guest — they are a property of the program', async () => {
    // MODULE_WRITES_PARTITION calls partition() once and output_write once, in 1 page.
    const { store, moduleCid, inputCid } = await setup(MODULE_WRITES_PARTITION)
    const exec = new WasmExecutor({ nodeId: 'n1', blockstore: store })
    for (const index of [0, 7]) {
      const out = await exec.execute({ moduleCid, inputCid, partitionIndex: index, partitionCount: 8 })
      expect(out.ok).toBe(true)
      if (!out.ok) return
      expect(out.hostCalls).toBe(2)
      expect(out.peakMemoryPages).toBe(1)
    }
  })

  it('passes the partition index through to the guest for every shard', async () => {
    const { store, moduleCid, inputCid } = await setup(MODULE_WRITES_PARTITION)
    const exec = new WasmExecutor({ nodeId: 'n1', blockstore: store })
    for (const index of [0, 1, 5, 200]) {
      const out = await exec.execute({ moduleCid, inputCid, partitionIndex: index, partitionCount: 256 })
      expect(out.ok).toBe(true)
      if (out.ok) expect(partitionOf(out.output)).toBe(index)
    }
  })

  it('round-trips input through input_len + input_read', async () => {
    const value = { hello: 'world', n: 42 }
    const { store, moduleCid, inputCid } = await setup(MODULE_ECHOES_INPUT, value)
    const exec = new WasmExecutor({ nodeId: 'n1', blockstore: store })
    const out = await exec.execute({ moduleCid, inputCid, partitionIndex: 0, partitionCount: 1 })
    expect(out.ok).toBe(true)
    if (out.ok) expect(out.output).toEqual(value)
  })
})

describe('WasmExecutor — the import object is the sandbox', () => {
  it('refuses a module importing a clock, with no allow-list code involved', async () => {
    // The host supplies four functions. Anything else fails at instantiation,
    // enforced by the runtime rather than by a hand-written scanner.
    const { store, moduleCid, inputCid } = await setup(MODULE_IMPORTS_CLOCK)
    const exec = new WasmExecutor({ nodeId: 'n1', blockstore: store })
    const out = await exec.execute({ moduleCid, inputCid, partitionIndex: 0, partitionCount: 1 })
    expect(out.ok).toBe(false)
    if (!out.ok) {
      expect(out.reason).toContain('instantiation failed')
      // The runtime names the offending import for us.
      expect(out.reason).toContain('env')
    }
  })
})

/**
 * A refused write is an event the host must report, not one it may forget.
 *
 * The refusals all sat as bare `return`s leaving the output slot untouched, so a
 * module that wrote nothing the host would take was reported as one that never
 * wrote at all — and, worse, a module that wrote something acceptable and then
 * something refused had the earlier value returned as its answer.
 *
 * The red-maker for this block is the single `if (sink.state === 'refused') return`
 * guard in `output_write`: without it the mirror case below returns `ok: true` with
 * the small write laundering the refusal. That substitutes for the brief's proposed
 * `sink.bytes = null` red-maker, which no longer exists because the field it named
 * is gone.
 *
 * `CAP` is 8 rather than the shipped 1 MiB so the fixtures stay inside their single
 * 64 KiB page: past that the host's *bounds* check refuses first, which is a
 * different branch and would make these cases prove the wrong thing.
 */
describe('WasmExecutor — a refused output is reported as refused', () => {
  const CAP = 8

  /** Run `bytes` against an executor whose output cap is `CAP`. */
  async function runCapped(bytes: Uint8Array<ArrayBuffer>) {
    const { store, moduleCid, inputCid } = await setup(bytes)
    const exec = new WasmExecutor({ nodeId: 'n1', blockstore: store, maxOutputBytes: CAP })
    return await exec.execute({ moduleCid, inputCid, partitionIndex: 0, partitionCount: 1 })
  }

  it('reports an over-cap-only write as over-cap, naming the cap and the length', async () => {
    const out = await runCapped(MODULE_OUTPUT_OVER_CAP)
    expect(out.ok).toBe(false)
    if (!out.ok) {
      expect(out.reason).toContain('64')
      expect(out.reason).toContain(`${CAP}-byte cap`)
      // The false report this replaces. The module wrote; the host refused.
      expect(out.reason).not.toBe('module produced no output')
    }
  })

  it('never returns a stale earlier write once a later one is refused', async () => {
    const out = await runCapped(MODULE_OUTPUT_THEN_OVER_CAP)
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.reason).toContain(`${CAP}-byte cap`)
  })

  it('cannot have a refusal laundered by a smaller write that follows it', async () => {
    const out = await runCapped(MODULE_OVER_CAP_THEN_OUTPUT)
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.reason).toContain('output-too-large')
  })

  it('tells a malformed negative length apart from the policy bound', async () => {
    const out = await runCapped(MODULE_OUTPUT_NEGATIVE_LENGTH)
    expect(out.ok).toBe(false)
    if (!out.ok) {
      expect(out.reason).toContain('-1')
      expect(out.reason).not.toContain('output-too-large')
    }
  })

  it('shares the sibling executor’s term, so one grep finds both', async () => {
    // `packages/aot/src/wasi-executor.ts` reports `output-too-large` for the same
    // condition. The term is shared deliberately; the code is not, because the two
    // executors have different ABIs and different failure types.
    const out = await runCapped(MODULE_OUTPUT_OVER_CAP)
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.reason).toContain('output-too-large')
  })
})

describe('WasmExecutor — a declared maximum above the cap is refused before it runs', () => {
  // Each module here is the echo guest, which runs fine when its memory is declared
  // `1 1`. So a refusal is the cap and nothing else: without the check every one of
  // these would come back `ok: true` (or, for an imported memory, as a link error).
  async function run(moduleBytes: Uint8Array<ArrayBuffer>, maxMemoryPages?: number) {
    const { store, moduleCid, inputCid } = await setup(moduleBytes, { v: 1 })
    const exec = new WasmExecutor({
      nodeId: 'n1',
      blockstore: store,
      ...(maxMemoryPages === undefined ? {} : { maxMemoryPages }),
    })
    return exec.execute({ moduleCid, inputCid, partitionIndex: 0, partitionCount: 1 })
  }

  it('runs a module whose memory declares no maximum, as it did before the cap (#47)', async () => {
    // Every elfconv lift declares no maximum. Refusing them stopped every translated
    // program on every node; until a node can state its own memory (#46) they run as
    // they did before the cap, and only a declared maximum is held to it.
    const out = await run(moduleEchoWithMemory(1, null))
    expect(out.ok ? out.output : out.reason).toEqual({ v: 1 })
  })

  it('refuses a module whose maximum is one page above the default 256 MiB cap', async () => {
    const out = await run(moduleEchoWithMemory(1, 4097))
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.reason).toMatch(/^memory-over-cap: .*4097 pages.*cap of 4096 pages/)
  })

  it('runs a module whose maximum is exactly the cap', async () => {
    const out = await run(moduleEchoWithMemory(1, 4096))
    expect(out.ok).toBe(true)
    if (out.ok) expect(out.output).toEqual({ v: 1 })
  })

  it('holds a configured cap, not only the default — at it runs, one page under it is refused', async () => {
    // MODULE_METERED declares a maximum of 3 and grows to it.
    const at = await run(MODULE_METERED, 3)
    expect(at.ok).toBe(true)
    const under = await run(MODULE_METERED, 2)
    expect(under.ok).toBe(false)
    if (!under.ok) expect(under.reason).toMatch(/^memory-over-cap: .*maximum of 3 pages.*cap of 2 pages/)
  })

  it('supplies no memory to a guest that imports one with no maximum — it fails to link, not to the cap', async () => {
    const out = await run(moduleEchoImportingMemory(1, null))
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.reason).toContain('instantiation failed')
  })

  it('still supplies no memory to a guest that imports a capped one — it fails to link, as before', async () => {
    const out = await run(moduleEchoImportingMemory(1, 2))
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.reason).toContain('instantiation failed')
  })

  it('refuses a cap that is not a page count at construction', () => {
    for (const maxMemoryPages of [0, 1.5, 65537]) {
      expect(() => new WasmExecutor({ nodeId: 'n1', blockstore: new MemoryBlockstore(), maxMemoryPages })).toThrow(
        RangeError,
      )
    }
  })
})

describe('WasmExecutor — failure modes are reported, never thrown', () => {
  it('reports a module that writes no output', async () => {
    const { store, moduleCid, inputCid } = await setup(MODULE_NO_OUTPUT)
    const exec = new WasmExecutor({ nodeId: 'n1', blockstore: store })
    const out = await exec.execute({ moduleCid, inputCid, partitionIndex: 0, partitionCount: 1 })
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.reason).toBe('module produced no output')
  })

  it('reports a trap instead of propagating it', async () => {
    const { store, moduleCid, inputCid } = await setup(MODULE_TRAPS)
    const exec = new WasmExecutor({ nodeId: 'n1', blockstore: store })
    const out = await exec.execute({ moduleCid, inputCid, partitionIndex: 0, partitionCount: 1 })
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.reason).toContain('trap')
  })

  it('reports garbage bytes as a failed instantiation rather than crashing', async () => {
    const store = new MemoryBlockstore()
    const moduleCid = await store.put(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))
    const encoded = encodeCanonical({})
    if (!encoded.ok) throw new Error('encode failed')
    const inputCid = await store.put(encoded.bytes)
    const exec = new WasmExecutor({ nodeId: 'n1', blockstore: store })
    const out = await exec.execute({ moduleCid, inputCid, partitionIndex: 0, partitionCount: 1 })
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.reason).toContain('instantiation failed')
  })

  it('reports a missing module block', async () => {
    const { store, inputCid } = await setup(MODULE_NO_OUTPUT)
    const absent = await new MemoryBlockstore().put(new Uint8Array([9, 9, 9]))
    const exec = new WasmExecutor({ nodeId: 'n1', blockstore: store })
    const out = await exec.execute({ moduleCid: absent, inputCid, partitionIndex: 0, partitionCount: 1 })
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.reason).toContain('module block missing')
  })

  it('refuses a partition count beyond the packed ABI range', async () => {
    const { store, moduleCid, inputCid } = await setup(MODULE_NO_OUTPUT)
    const exec = new WasmExecutor({ nodeId: 'n1', blockstore: store })
    const out = await exec.execute({ moduleCid, inputCid, partitionIndex: 0, partitionCount: 70000 })
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.reason).toContain('partitionCount exceeds')
  })
})

describe('end to end — a real WASM job at R=2', () => {
  it('shards, executes redundantly, verifies, and returns result CIDs', async () => {
    const store = new MemoryBlockstore()
    const moduleCid = await store.put(MODULE_WRITES_PARTITION)

    const executors = [
      new WasmExecutor({ nodeId: 'n1', blockstore: store }),
      new WasmExecutor({ nodeId: 'n2', blockstore: store }),
      new WasmExecutor({ nodeId: 'n3', blockstore: store }),
    ]
    const r = await submitJob(
      {
        moduleCid,
        shards: [{ a: 1 }, { a: 2 }, { a: 3 }, { a: 4 }].map((value) => ({ value, label: 'public' as const })),
        executors,
        nodes: publicNodes(executors),
        redundancy: 2,
        onQuorumShortfall: 'runs-at-available-redundancy',
      },
      store,
      // CHURN-03 — this test asserts nothing about checkpointing.
      { checkpoints: 'checkpoints-nothing' },
    )

    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.job.complete).toBe(true)
    expect(r.job.verificationMultiplier).toBe(2)

    for (const [i, shard] of r.job.shards.entries()) {
      expect(shard.verification.status).toBe('agreed')
      if (shard.verification.status === 'agreed') {
        expect(shard.verification.replicas).toBe(2)
        expect(partitionOf(shard.verification.output)).toBe(i)
        expect(await store.has(shard.verification.resultCid)).toBe(true)
      }
    }
  })
})

/** A session that answers every request with `answer(request, i)` and keeps what it was asked. */
function recordingSession(answer: (request: GuestFetchRequest, i: number) => FetchStep): {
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

const responseOf = (text: string): GuestFetchResponse => ({
  status: 200,
  headers: { 'content-type': 'text/plain' },
  body: new TextEncoder().encode(text),
})

/** `execute` with `compile` and `instantiate` counted, restored whatever the run does. */
async function countingEngine<T>(run: () => Promise<T>): Promise<{ result: T; compiles: number; instantiates: number }> {
  const compile = vi.spyOn(WebAssembly, 'compile')
  const instantiate = vi.spyOn(WebAssembly, 'instantiate')
  try {
    const result = await run()
    return { result, compiles: compile.mock.calls.length, instantiates: instantiate.mock.calls.length }
  } finally {
    compile.mockRestore()
    instantiate.mockRestore()
  }
}

describe('CAP-04 - a guest fetches through trap-and-replay', () => {
  it('holds the encoded request its data segment sends', () => {
    // The fixture's bytes, read back: the segment is the canonical encoding of the request.
    const request = fetchRequestBytes('https://reach.o2.test/one')
    const bytes = MODULE_FETCHES_ONCE
    const at = bytes.findIndex((_, i) => request.every((b, j) => bytes[i + j] === b))
    expect(at).toBeGreaterThan(0)
    expect(decodeCanonical(request)).toStrictEqual({
      url: 'https://reach.o2.test/one',
      method: 'GET',
      headers: {},
      body: new Uint8Array(0),
    })
  })

  it('fetches once through a session, replays from the one compiled Module, and outputs the response', async () => {
    const { store, moduleCid, inputCid } = await setup(MODULE_FETCHES_ONCE)
    const task: Task = { moduleCid, inputCid, partitionIndex: 0, partitionCount: 1 }
    const sessions = new FetchSessions()
    const { session, asked } = recordingSession(() => ({ kind: 'response', response: responseOf('one') }))
    sessions.open(task, session)
    const exec = new WasmExecutor({ nodeId: 'n1', blockstore: store, fetchSessions: sessions })

    const { result: out, compiles, instantiates } = await countingEngine(() => exec.execute(task))

    expect(out.ok, out.ok ? '' : out.reason).toBe(true)
    if (!out.ok) return
    expect(out.output).toStrictEqual(responseOf('one'))
    expect(asked).toStrictEqual([
      { url: 'https://reach.o2.test/one', method: 'GET', headers: {}, body: new Uint8Array(0) },
    ])
    // Compiled once, instantiated twice: the first run unwound at the fetch, the second ran
    // over the logged response. A replay that recompiled would read 2 here.
    expect(compiles).toBe(1)
    expect(instantiates).toBe(2)
    // The final run's calls, the fetch among them: fetch, fetch_read, output_write.
    expect(out.hostCalls).toBe(3)
  })

  it('sums the guest time of every run and leaves the fetch wait out', async () => {
    // Run 1 reads 0 and 10, the session is awaited between them and run 2, which reads 100
    // and 103. Guest time is 10 + 3; the 90 spent waiting on the fetch is not the guest's.
    const { store, moduleCid, inputCid } = await setup(MODULE_FETCHES_ONCE)
    const task: Task = { moduleCid, inputCid, partitionIndex: 0, partitionCount: 1 }
    const sessions = new FetchSessions()
    sessions.open(task, recordingSession(() => ({ kind: 'response', response: responseOf('one') })).session)
    const readings = [0, 10, 100, 103]
    const exec = new WasmExecutor({
      nodeId: 'n1',
      blockstore: store,
      fetchSessions: sessions,
      now: () => readings.shift() ?? Number.NaN,
    })
    const out = await exec.execute(task)
    expect(out.ok, out.ok ? '' : out.reason).toBe(true)
    if (out.ok) expect(out.execMs).toBe(13)
    expect(readings).toStrictEqual([])
  })

  it('refuses at instantiation, naming fetch, a module whose task has no session', async () => {
    // Default deny: the imports exist only for a task object a session was opened on. A task
    // equal field for field, but a different object, has none.
    const { store, moduleCid, inputCid } = await setup(MODULE_FETCHES_ONCE)
    const sessions = new FetchSessions()
    sessions.open(
      { moduleCid, inputCid, partitionIndex: 0, partitionCount: 1 },
      recordingSession(() => ({ kind: 'response', response: responseOf('one') })).session,
    )
    for (const exec of [
      new WasmExecutor({ nodeId: 'n1', blockstore: store }),
      new WasmExecutor({ nodeId: 'n1', blockstore: store, fetchSessions: sessions }),
    ]) {
      const out = await exec.execute({ moduleCid, inputCid, partitionIndex: 0, partitionCount: 1 })
      expect(out.ok).toBe(false)
      if (out.ok) return
      expect(out.reason).toContain('instantiation failed')
      expect(out.reason).toContain('fetch')
    }
  })
})

/** Runs `moduleBytes` for one fresh task with `session` open on it, engine calls counted. */
async function runFetching(
  moduleBytes: Uint8Array<ArrayBuffer>,
  session: FetchSession,
  options: { readonly maxOutputBytes?: number } = {},
) {
  const { store, moduleCid, inputCid } = await setup(moduleBytes)
  const task: Task = { moduleCid, inputCid, partitionIndex: 0, partitionCount: 1 }
  const sessions = new FetchSessions()
  sessions.open(task, session)
  const exec = new WasmExecutor({ nodeId: 'n1', blockstore: store, fetchSessions: sessions, ...options })
  return countingEngine(() => exec.execute(task))
}

/** A valid request of exactly `total` encoded bytes: the body is sized to fit. */
function requestOfLength(total: number): Uint8Array<ArrayBuffer> {
  let bodyLength = Math.max(0, total - 64)
  for (let attempt = 0; attempt < 4; attempt++) {
    const bytes = fetchRequestBytes('https://reach.o2.test/big', bodyLength)
    if (bytes.length === total) return bytes
    bodyLength += total - bytes.length
  }
  throw new Error(`no request encodes to exactly ${total} bytes`)
}

/** A response whose encoding is exactly `total` bytes. */
function responseOfLength(total: number): GuestFetchResponse {
  let bodyLength = Math.max(0, total - 64)
  for (let attempt = 0; attempt < 4; attempt++) {
    const response = { status: 200, headers: {}, body: new Uint8Array(bodyLength) }
    const length = encodeGuestFetchResponse(response).length
    if (length === total) return response
    bodyLength += total - length
  }
  throw new Error(`no response encodes to exactly ${total} bytes`)
}

/** One run's imports over a two-page memory holding `bytes` at 0, and the fetch call's fate. */
function callFetchOnce(bytes: Uint8Array, log: readonly FetchLogEntry[] = [], len = bytes.length) {
  const memory = new WebAssembly.Memory({ initial: 3, maximum: 3 })
  new Uint8Array(memory.buffer).set(bytes, 0)
  const built = buildFetchImports(log, () => memory)
  let returned: number | null = null
  let threw = false
  try {
    returned = built.imports.fetch(0, len)
  } catch {
    threw = true
  }
  return { ...built, memory, returned, threw }
}

const encodeValue = (value: Parameters<typeof encodeCanonical>[0]): Uint8Array<ArrayBuffer> => {
  const encoded = encodeCanonical(value)
  if (!encoded.ok) throw new Error('encode failed')
  return encoded.bytes
}

describe('CAP-04 - completeness, refusal and remote outcomes, decided by the host', () => {
  it('returns the logged response to a guest that swallows the sentinel, never its catch value', async () => {
    // Pitfall 6a. The first run's catch_all catches the sentinel and the guest returns
    // normally with output 7. The host discards that run from its own state and replays.
    const { session, asked } = recordingSession(() => ({ kind: 'response', response: responseOf('one') }))
    const { result: out, compiles, instantiates } = await runFetching(MODULE_FETCH_SWALLOWS, session)
    expect(out.ok, out.ok ? '' : out.reason).toBe(true)
    if (!out.ok) return
    expect(out.output).not.toBe(7)
    expect(out.output).toStrictEqual(responseOf('one'))
    expect(asked).toHaveLength(1)
    expect(compiles).toBe(1)
    expect(instantiates).toBe(2)
  })

  it('fetches twice in call order, from one compile and three instantiations, counting every fetch', async () => {
    const { session, asked } = recordingSession((request) => ({
      kind: 'response',
      response: responseOf(request.url.slice(-3)),
    }))
    const { result: out, compiles, instantiates } = await runFetching(MODULE_FETCHES_TWICE, session)
    expect(out.ok, out.ok ? '' : out.reason).toBe(true)
    if (!out.ok) return
    expect(asked.map((r) => r.url)).toStrictEqual(['https://reach.o2.test/one', 'https://reach.o2.test/two'])
    // The output is the second response: request 1 was answered by log entry 1, not 0.
    expect(out.output).toStrictEqual(responseOf('two'))
    expect(compiles).toBe(1)
    expect(instantiates).toBe(3)
    // fetch, fetch, fetch_read, output_write - the final run's calls, both fetches counted.
    expect(out.hostCalls).toBe(4)
  })

  it('ends the task on a session refusal with its reason, and never runs the guest again', async () => {
    const reason = 'not granted on n1'
    for (const moduleBytes of [MODULE_FETCHES_ONCE, MODULE_FETCH_SWALLOWS]) {
      const { session, asked } = recordingSession(() => ({ kind: 'refused', reason }))
      const { result: out, instantiates } = await runFetching(moduleBytes, session)
      expect(out.ok).toBe(false)
      if (out.ok) return
      expect(out.reason).toContain(reason)
      expect(out.reason).toContain('refused-by-node')
      expect(asked).toHaveLength(1)
      // One run: the one that asked. The swallowing guest returned 7 from it, and that is
      // not a result either.
      expect(instantiates).toBe(1)
    }
  })

  it.each([
    ['a timeout', { error: 'timeout' }],
    ['a network failure', { error: 'network' }],
    ['an HTTP 404', { status: 404, headers: {}, body: new Uint8Array([0x6e, 0x6f]) }],
  ] satisfies [string, GuestFetchResponse][])('hands %s to the guest as data, and the task completes', async (_name, response) => {
    const { session } = recordingSession(() => ({ kind: 'response', response }))
    const { result: out } = await runFetching(MODULE_FETCHES_ONCE, session)
    expect(out.ok, out.ok ? '' : out.reason).toBe(true)
    if (out.ok) expect(out.output).toStrictEqual(response)
  })

  it('ends the task request-malformed when the guest sends bytes that are not DAG-CBOR', async () => {
    const { session, asked } = recordingSession(() => ({ kind: 'response', response: responseOf('x') }))
    const { result: out } = await runFetching(moduleFetching([new Uint8Array([0xff, 0x00])]), session)
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.reason).toMatch(/^request-malformed: /)
    expect(asked).toHaveLength(0)
  })

  it.each([
    ['not DAG-CBOR', new Uint8Array([0xff])],
    ['not a map', encodeValue(['https://reach.o2.test/'])],
    ['missing url', encodeValue({ method: 'GET', headers: {}, body: new Uint8Array(0) })],
    ['an extra key', encodeValue({ url: 'https://x.o2.test/', method: 'GET', headers: {}, body: new Uint8Array(0), extra: 1 })],
    ['url not text', encodeValue({ url: 7, method: 'GET', headers: {}, body: new Uint8Array(0) })],
    ['an empty method', encodeValue({ url: 'https://x.o2.test/', method: '', headers: {}, body: new Uint8Array(0) })],
    ['a header not text', encodeValue({ url: 'https://x.o2.test/', method: 'GET', headers: { a: 1 }, body: new Uint8Array(0) })],
    ['body not bytes', encodeValue({ url: 'https://x.o2.test/', method: 'GET', headers: {}, body: 'text' })],
  ])('refuses a request that is %s as request-malformed, recording nothing pending', (_name, bytes) => {
    const run = callFetchOnce(bytes)
    expect(run.threw).toBe(true)
    expect(run.state.pending).toBeNull()
    expect(run.state.refusal?.kind).toBe('request-malformed')
    expect(fetchRunVerdict(run.state).kind).toBe('refused')
  })

  it('[probe CAP-04/boundary] serves the 16th fetch in a task and refuses a 17th fetch-limit', async () => {
    expect(MAX_FETCHES_PER_TASK).toBe(16)
    const request = fetchRequestBytes('https://reach.o2.test/one')
    const at = recordingSession((_r, i) => ({ kind: 'response', response: responseOf(`r${i}`) }))
    const { result: served } = await runFetching(moduleFetching(Array(16).fill(request)), at.session)
    expect(served.ok, served.ok ? '' : served.reason).toBe(true)
    if (served.ok) expect(served.output).toStrictEqual(responseOf('r15'))
    expect(at.asked).toHaveLength(16)

    const past = recordingSession((_r, i) => ({ kind: 'response', response: responseOf(`r${i}`) }))
    const { result: refused } = await runFetching(moduleFetching(Array(17).fill(request)), past.session)
    expect(refused.ok).toBe(false)
    if (!refused.ok) expect(refused.reason).toMatch(/^fetch-limit: /)
    // Sixteen answered, and the seventeenth refused by the host before the session saw it.
    expect(past.asked).toHaveLength(16)
  })

  it('[probe CAP-04/boundary] accepts a request of MAX_FETCH_REQUEST_BYTES and refuses one byte more', async () => {
    expect(MAX_FETCH_REQUEST_BYTES).toBe(65_536)
    const atCap = requestOfLength(MAX_FETCH_REQUEST_BYTES)
    const overCap = requestOfLength(MAX_FETCH_REQUEST_BYTES + 1)
    expect([atCap.length, overCap.length]).toStrictEqual([65_536, 65_537])

    // At the imports, over a memory with room for both: the cap, not the bounds, decides.
    expect(callFetchOnce(atCap).state.pending?.bytes.length).toBe(65_536)
    expect(callFetchOnce(overCap).state.refusal).toStrictEqual({
      kind: 'request-too-large',
      bytes: 65_537,
      limit: 65_536,
    })

    // And through the executor, from a guest whose memory holds either.
    const ok = recordingSession(() => ({ kind: 'response', response: responseOf('big') }))
    const { result: accepted } = await runFetching(moduleFetching([atCap], 3), ok.session)
    expect(accepted.ok, accepted.ok ? '' : accepted.reason).toBe(true)
    expect(ok.asked).toHaveLength(1)
    const no = recordingSession(() => ({ kind: 'response', response: responseOf('big') }))
    const { result: refused } = await runFetching(moduleFetching([overCap], 3), no.session)
    expect(refused.ok).toBe(false)
    if (!refused.ok) expect(refused.reason).toMatch(/^request-too-large: /)
    expect(no.asked).toHaveLength(0)
  })

  it('[probe CAP-04/boundary] accepts a log of MAX_FETCH_LOG_BYTES and refuses one byte more', async () => {
    // Log bytes: every logged request plus every encoded response, as `fetchLogBytes` sums.
    expect(MAX_FETCH_LOG_BYTES).toBe(4_194_304)
    const request = fetchRequestBytes('https://reach.o2.test/one')
    const fill = (total: number): FetchLogEntry => ({
      request,
      response: encodeGuestFetchResponse(responseOfLength(total - request.length)),
    })
    const log: FetchLogEntry[] = []
    expect(appendFetchLog(log, fill(MAX_FETCH_LOG_BYTES))).toBeNull()
    expect(fetchLogBytes(log)).toBe(MAX_FETCH_LOG_BYTES)
    const full: FetchLogEntry[] = []
    expect(appendFetchLog(full, fill(MAX_FETCH_LOG_BYTES + 1))).toStrictEqual({
      kind: 'log-too-large',
      bytes: MAX_FETCH_LOG_BYTES + 1,
      limit: MAX_FETCH_LOG_BYTES,
    })
    expect(full).toHaveLength(0)

    // Through the executor: a guest with 66 pages reads the whole response and writes it out.
    const roomy = moduleFetching([request], 66)
    const atCap = responseOfLength(MAX_FETCH_LOG_BYTES - request.length)
    const { result: accepted } = await runFetching(
      roomy,
      recordingSession(() => ({ kind: 'response', response: atCap })).session,
      { maxOutputBytes: MAX_FETCH_LOG_BYTES },
    )
    expect(accepted.ok, accepted.ok ? '' : accepted.reason).toBe(true)
    // Compared by its encoding: a deep equality over four million elements takes seconds.
    if (accepted.ok) {
      const written = encodeValue(accepted.output)
      const expected = encodeGuestFetchResponse(atCap)
      expect(written.length).toBe(expected.length)
      expect(written.every((b, i) => b === expected[i])).toBe(true)
    }
    const overCap = responseOfLength(MAX_FETCH_LOG_BYTES - request.length + 1)
    const { result: refused, instantiates } = await runFetching(
      roomy,
      recordingSession(() => ({ kind: 'response', response: overCap })).session,
      { maxOutputBytes: MAX_FETCH_LOG_BYTES },
    )
    expect(refused.ok).toBe(false)
    if (!refused.ok) expect(refused.reason).toMatch(/^log-too-large: /)
    expect(instantiates).toBe(1)
  })

  it('[probe CAP-04/adjacency] answers a byte-equal replayed request from the log, and refuses one differing in a byte', () => {
    const request = fetchRequestBytes('https://reach.o2.test/one')
    const response = encodeGuestFetchResponse(responseOf('one'))

    const same = callFetchOnce(request, [{ request, response }])
    expect(same.threw).toBe(false)
    expect(same.returned).toBe(response.length)
    expect(fetchRunVerdict(same.state)).toStrictEqual({ kind: 'complete' })
    // The staged response is what fetch_read copies.
    expect(same.imports.fetch_read(70_000, response.length)).toBe(response.length)
    expect(new Uint8Array(same.memory.buffer, 70_000, response.length)).toStrictEqual(response)

    const differs = request.slice()
    differs[differs.length - 1] = differs[differs.length - 1]! ^ 0x01
    const diverged = callFetchOnce(request, [{ request: differs, response }])
    expect(diverged.threw).toBe(true)
    // Recorded, then decided after the run: nothing pending, nothing refused, an index.
    expect(diverged.state.divergedAt).toBe(0)
    expect(diverged.state.pending).toBeNull()
    expect(fetchRunVerdict(diverged.state)).toStrictEqual({
      kind: 'refused',
      refusal: { kind: 'not-replay-stable', at: 0 },
    })
    expect(describeGuestFetchRefusal({ kind: 'not-replay-stable', at: 0 })).toMatch(/^not-replay-stable: /)
  })

  it('[probe CAP-04/ordering] holds one fetch pending per run, and every later call throws unrecorded', () => {
    const first = fetchRequestBytes('https://reach.o2.test/one')
    const second = fetchRequestBytes('https://reach.o2.test/two')
    const memory = new WebAssembly.Memory({ initial: 1, maximum: 1 })
    new Uint8Array(memory.buffer).set(first, 0)
    new Uint8Array(memory.buffer).set(second, 1000)
    const { imports, state } = buildFetchImports([], () => memory)
    expect(() => imports.fetch(0, first.length)).toThrow()
    // A guest that swallowed the first sentinel asks again, for something else.
    expect(() => imports.fetch(1000, second.length)).toThrow()
    expect(() => imports.fetch(1000, 1)).toThrow()
    expect(state.calls).toBe(1)
    expect(state.pending?.request.url).toBe('https://reach.o2.test/one')
    expect(state.refusal).toBeNull()
    // Nothing staged for the void run to read.
    expect(imports.fetch_read(2000, 10)).toBe(0)
  })

  it('names every refusal in ASCII only, so the egress tap cannot rewrite it', () => {
    const all: GuestFetchRefusal[] = [
      { kind: 'fetch-limit', limit: 16 },
      { kind: 'request-too-large', bytes: 65_537, limit: 65_536 },
      { kind: 'request-malformed', detail: 'the fetch request is not a map' },
      { kind: 'log-too-large', bytes: 4_194_305, limit: 4_194_304 },
      { kind: 'not-replay-stable', at: 3 },
      { kind: 'refused-by-node', reason: 'not granted on n1' },
    ]
    for (const refusal of all) {
      const text = describeGuestFetchRefusal(refusal)
      expect(text.startsWith(`${refusal.kind}: `)).toBe(true)
      expect(text).toMatch(/^[\x20-\x7e]+$/)
    }
  })

  it('keeps a malformed request\'s refusal ASCII when the guest chose non-ASCII text', () => {
    // The detail quotes the header name, and the guest picked it.
    const run = callFetchOnce(
      encodeValue({ url: 'https://x.o2.test/', method: 'GET', headers: { '\u00e9\u2014': 1 }, body: new Uint8Array(0) }),
    )
    expect(run.state.refusal?.kind).toBe('request-malformed')
    if (run.state.refusal === null) return
    const text = describeGuestFetchRefusal(run.state.refusal)
    expect(text).toMatch(/^request-malformed: /)
    expect(text).toMatch(/^[\x20-\x7e]+$/)
  })

  it('runs a module that imports the fetch pair and never calls it, once', async () => {
    const { session, asked } = recordingSession(() => ({ kind: 'response', response: responseOf('x') }))
    const { result: out, instantiates } = await runFetching(MODULE_IMPORTS_FETCH_NO_CALL, session)
    expect(out.ok, out.ok ? '' : out.reason).toBe(true)
    if (out.ok) expect(partitionOf(out.output)).toBe(0)
    expect(asked).toHaveLength(0)
    expect(instantiates).toBe(1)
  })

  it('reports a session that rejects as the task failing, and does not throw', async () => {
    const session: FetchSession = { fetch: () => Promise.reject(new Error('socket gone')) }
    const { result: out } = await runFetching(MODULE_FETCHES_ONCE, session)
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.reason).toBe('fetch session failed: socket gone')
  })
})
