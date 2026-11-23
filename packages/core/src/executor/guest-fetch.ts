/**
 * A native guest's network reach - CAP-04, the guest half, by trap-and-replay.
 *
 * ## The ABI, a contract with module publishers
 *
 *   o2.fetch(req_ptr, req_len)  -> i32   send the DAG-CBOR request at req_ptr; returns the
 *                                         response's length in bytes
 *   o2.fetch_read(ptr, len)     -> i32   copy the next bytes of the last response into guest
 *                                         memory; returns the count copied
 *
 * The request is DAG-CBOR `{url, method, headers, body}` with exactly those four keys, and
 * the response is DAG-CBOR `{status, headers, body}` or `{error: 'timeout' | 'network'}`.
 * Owner decision 2026-11-20 (47-CONTEXT.md "Plan-time decisions", Guest fetch ABI), and
 * one-way: a field can be added to this later and never taken away, which is why the
 * request is parsed strictly now.
 *
 * ## One mechanism on every engine: trap-and-replay
 *
 * A synchronous guest - a C program lifted by elfconv, QuickJS inside Javy - cannot yield
 * mid-stack, and JSPI is absent on Safari 26.2's engine (measured, 47-RESEARCH.md). Replay
 * needs only "a throw unwinds the guest", measured on V8 and JSC. The first time the guest
 * asks for a response the host does not have, the import records the request and throws a
 * module-private sentinel. The executor awaits the session, appends the answer to a log,
 * and runs the guest again from the **same compiled `WebAssembly.Module`** - re-instantiated,
 * never recompiled - answering request i from log entry i. The owner chose this over JSPI
 * (2026-11-20). A JSPI fast path is a recorded follow-up if the cost below is too high, and
 * it is not a second code path here.
 *
 * ## Completeness is read off the host, never off the sentinel (Pitfall 6a)
 *
 * **Measured on V8 and JSC (47-RESEARCH.md):** a guest that wraps the call in
 * `try ... catch_all` catches the sentinel and returns normally with a fetch still pending.
 * A loop that took "returned normally" as "done" would report a result computed without the
 * response. So every verdict is made from {@link FetchRunState} after the run - pending,
 * diverged, refused - by {@link fetchRunVerdict}, and every fetch call after the first
 * unanswered one throws again **without being recorded**, so a swallowing guest cannot
 * queue a second request behind the first.
 *
 * ## A refusal ends the task; a remote outcome is data
 *
 * A session that refuses (not granted, not HTTPS, outside the hosts) ends the task with its
 * requestor-facing reason. The guest never receives it, so it cannot copy the operator's
 * policy into its output, which goes to the requestor. A remote outcome - any HTTP status,
 * a timeout, a network failure - is a fact about the remote host and reaches the guest as
 * data.
 *
 * ## Why the session is not a `Task` field
 *
 * `Task` is wire-shaped and dispatcher-supplied (`ports.ts`), so a field on it would be a
 * channel any dispatcher could forge. {@link FetchSessions} is a `WeakMap` keyed on the task
 * **object** the grant adapter (47-13) creates fresh, so only the code holding that object
 * can open a session for it. Until 47-13, no production code opens one, so in production the
 * fetch imports are offered to nobody - the default-deny state - and a module importing them
 * fails at instantiation, naming the import.
 *
 * ## What one replay costs on a native guest
 *
 * **Measured 2026-11-20** by `guest-fetch.perf.test.ts`, on this repository's development host
 * (Intel Xeon W-3245, 32 logical cores, macOS), Node `v24.22.0`, `O2_PERF=1 /usr/bin/time -p
 * npx vitest run --project perf`, two runs back to back. N=200 tasks per workload after 20
 * warm-up tasks, the three workloads interleaved task by task, each task timed through
 * `WasmExecutor.execute` with `performance.now()`, and a session that answers at once:
 *
 * | workload | run 1 median / p95 | run 2 median / p95 |
 * |---|---|---|
 * | calibration, `MODULE_WRITES_PARTITION` (no fetch) | 0.1215 / 0.1997 ms | 0.1201 / 0.1723 ms |
 * | k=1, `MODULE_FETCHES_ONCE` | 0.2256 / 0.3330 ms | 0.2154 / 0.3204 ms |
 * | k=2, `MODULE_FETCHES_TWICE` | 0.3013 / 0.4366 ms | 0.2977 / 0.4350 ms |
 *
 * Per-replay increment, (fetching median - calibration median) / k: **0.1041 and 0.0899 ms**
 * in run 1, **0.0953 and 0.0888 ms** in run 2 - about 0.09 to 0.10 ms per replay, and the
 * k=2 task costs about 2.5x the calibration task. The calibration is a different module, so
 * that increment also carries the fetch fixtures' extra first-run work (six imports, a data
 * segment, an encode and decode of the response); the k=2 minus k=1 difference between two
 * fetching guests, 0.0757 and 0.0823 ms, is the cleaner reading of one replay alone.
 * `/usr/bin/time -p` over the whole vitest process: real 1.36 / 1.35 s, user 1.37 / 1.38,
 * sys 0.43 / 0.46, so `(user+sys)/real` 1.32 / 1.36. The repository's host-conditions
 * reporter read load/core 0.37 before and after both runs ("quiet"); `uptime` read machine
 * load averages near 12 at the time, which counts other processes' threads as well.
 *
 * This is a **native** guest of a few hundred bytes, so a replay is a re-instantiation and a
 * re-run of almost nothing; it bounds the mechanism's own overhead and says nothing about a
 * large guest, whose replay re-runs everything up to the fetch. The Javy figure is 47-15's.
 *
 * ## What one replay costs on a Javy guest: the floor, not a fetching guest
 *
 * **Measured 2026-11-22**, same host and Node `v24.22.0`, by a harness kept outside the
 * repository (no binary and no Javy-built module is committed). Javy `v9.1.0`, asset
 * `javy-x86_64-macos-v9.1.0.gz`, SHA-256 checked against the release's published checksum
 * before it ran. The handler `export const handler = async (event) => ({ ok: true })`, built
 * with `-J event-loop=y`, is 1 358 181 bytes and imports 9 functions, all from
 * `wasi_snapshot_preview1`; a second build that also calls it and prints `{"ok":true}` is
 * 1 358 320 bytes. **A stock Javy module has no `o2` import, so it cannot call `o2.fetch`.**
 * One round here is therefore the floor of a replay whose prefix is QuickJS start-up:
 * `WebAssembly.instantiate` of the already-compiled Module plus `_start` run to completion
 * under `@bjorn3/browser_wasi_shim`, timed with `performance.now()`, N=200 after 20 warm-up
 * rounds, interleaved round by round with the in-tree `wasi-echo` fixture (364 bytes):
 *
 * | module | run 1 median / p95 | run 2 | run 3 | compile (run 1 / 2 / 3) |
 * |---|---|---|---|---|
 * | `wasi-echo` (in tree) | 0.0880 / 0.1762 ms | 0.0797 / 0.2051 | 0.0915 / 0.1624 | 1.54 / 1.23 / 1.37 ms |
 * | Javy handler | 0.5679 / 0.9407 ms | 0.5241 / 0.8266 | 0.5978 / 0.9122 | 4.48 / 3.13 / 3.56 ms |
 * | Javy handler, called | 0.6213 / 1.1722 ms | 0.5836 / 1.0937 | 0.6544 / 1.0415 | 4.82 / 3.54 / 3.15 ms |
 *
 * Those are warm readings: 20 rounds were discarded first, and a task runs at most 17. So the
 * same harness was also run **cold**, with no warm-up and 17 rounds, once per module in each
 * of 5 fresh processes. Round 0 there is the task's first run and rounds 1 to 16 are its
 * replays:
 *
 * | module | compile | round 0 (first run) | median of rounds 1 to 16 (replays) |
 * |---|---|---|---|
 * | `wasi-echo` | 1.05 to 1.17 ms | 0.60 to 0.72 ms | 0.056 to 0.092 ms |
 * | Javy handler | 4.27 to 5.12 ms | 7.22 to 9.17 ms | 0.572 to 0.763 ms |
 * | Javy handler, called | 4.80 to 5.19 ms | 8.97 to 11.61 ms | 0.706 to 0.875 ms |
 *
 * So the first run of a Javy task pays a one-off 7 to 12 ms on top of a 4 to 5 ms compile,
 * and **each replay after it costs about 0.57 to 0.87 ms at the median** (warm: 0.52 to
 * 0.65 ms, p95 up to 1.17 ms), about 6.5x to 7.3x the echo fixture in the same run. Why
 * round 0 is slow was not isolated; deferred (lazy) compilation of the functions it first
 * calls is the likely cause and is not measured. Beside it, the native k=2 minus k=1 reading
 * of `guest-fetch.perf.test.ts`, re-run in the same session, was 0.1053 and 0.0869 ms: a
 * Javy replay floor is about 5x to 10x a native replay. `/usr/bin/time -p` over the warm
 * harness: real 0.52 / 0.46 / 0.50 s, user 0.71 / 0.65 / 0.69,
 * sys 0.23 / 0.19 / 0.22, so `(user+sys)/real` 1.81 / 1.83 / 1.82. `uptime` read machine
 * load averages 23.8 to 25.2 (32 cores); the perf spec's host-conditions reporter read
 * load/core 0.74 to 0.77 ("quiet").
 *
 * **What this does not measure:** a Javy guest that calls `o2.fetch` (none can be built
 * without an `o2` import), the JS work a real handler does before its fetch, which a replay
 * re-runs, and the executor's own per-run setup (`WasiExecutor`'s pinned imports and sinks).
 * A real Javy replay is this floor plus that work.
 *
 * Pure: no platform import, so it runs unchanged on every tier.
 */

import { decodeCanonical, encodeCanonical } from '../canonical/encode.ts'
import type { CanonicalValue } from '../canonical/encode.ts'
import type { Task } from '../ports.ts'

/** The import name a guest calls to send a request. */
export const O2_FETCH = 'fetch'

/** The import name a guest calls to copy the response into its memory. */
export const O2_FETCH_READ = 'fetch_read'

/**
 * Fetches one task may make. A configuration choice: enough for a guest that pages through
 * an API a few times, and small enough that the (k+1)-fold replay cost stays bounded.
 */
export const MAX_FETCHES_PER_TASK = 16

/**
 * Bytes in one encoded request. A configuration choice: one WebAssembly page, far above any
 * URL and header set, and a body larger than this is an upload the fabric does not offer.
 */
export const MAX_FETCH_REQUEST_BYTES = 65_536

/**
 * Bytes in one encoded response. A configuration choice, enforced by the fetch service while
 * it reads (47-12) rather than here: it matches the executor's default 1 MiB output cap, so a
 * guest that passes one response through is not refused for it.
 */
export const MAX_FETCH_RESPONSE_BYTES = 1_048_576

/**
 * Bytes in the whole response log, every request and every response encoded. A configuration
 * choice: four full responses, and the bound on what a replay and the deferred integrity lane
 * must hold in memory for one task.
 */
export const MAX_FETCH_LOG_BYTES = 4_194_304

/** What a guest asks for, decoded from its DAG-CBOR request. */
export interface GuestFetchRequest {
  readonly url: string
  readonly method: string
  readonly headers: Readonly<Record<string, string>>
  readonly body: Uint8Array
}

/** What a guest reads back. A remote failure is one of two fixed shapes, never a policy reason. */
export type GuestFetchResponse =
  | {
      readonly status: number
      readonly headers: Readonly<Record<string, string>>
      readonly body: Uint8Array
    }
  | { readonly error: 'timeout' | 'network' }

/** A session's answer to one request. `reason` is already the requestor-facing text. */
export type FetchStep =
  | { readonly kind: 'response'; readonly response: GuestFetchResponse }
  | { readonly kind: 'refused'; readonly reason: string }

/** The node side of a task's fetches: grant-checked and egress-recorded by whoever opens it. */
export interface FetchSession {
  fetch(request: GuestFetchRequest): Promise<FetchStep>
}

/**
 * The open sessions, keyed on the task **object**. A task that is equal field for field but
 * is a different object has no session, which is the property: the channel cannot be forged
 * by building a task.
 */
export class FetchSessions {
  readonly #sessions = new WeakMap<Task, FetchSession>()

  open(task: Task, session: FetchSession): void {
    this.#sessions.set(task, session)
  }

  get(task: Task): FetchSession | undefined {
    return this.#sessions.get(task)
  }

  close(task: Task): void {
    this.#sessions.delete(task)
  }
}

/** Why a fetching task ended without a result. Every arm is named in the refusal text. */
export type GuestFetchRefusal =
  | { readonly kind: 'fetch-limit'; readonly limit: number }
  | { readonly kind: 'request-too-large'; readonly bytes: number; readonly limit: number }
  | { readonly kind: 'request-malformed'; readonly detail: string }
  | { readonly kind: 'log-too-large'; readonly bytes: number; readonly limit: number }
  | { readonly kind: 'not-replay-stable'; readonly at: number }
  | { readonly kind: 'refused-by-node'; readonly reason: string }

/**
 * `text` with every character outside printable ASCII replaced by `?`. A malformed request's
 * detail can quote what the guest sent - a header name, a decoder message about a key - and
 * that is guest-chosen text.
 */
function printableAscii(text: string): string {
  return text.replace(/[^\x20-\x7e]/g, '?')
}

/**
 * The refusal as text. ASCII only (Pitfall 8): the DATA-09 sovereign marker byte `0x80` is
 * the middle byte of an em dash, and the egress tap rewrites a frame carrying it. The fixed
 * texts are ASCII as written; the one part a guest can shape, a malformed request's detail,
 * is reduced to printable ASCII here.
 */
export function describeGuestFetchRefusal(refusal: GuestFetchRefusal): string {
  switch (refusal.kind) {
    case 'fetch-limit':
      return `fetch-limit: the guest made more than ${refusal.limit} fetches in one task`
    case 'request-too-large':
      return `request-too-large: a fetch request of ${refusal.bytes} bytes exceeds the ${refusal.limit}-byte cap`
    case 'request-malformed':
      return `request-malformed: ${printableAscii(refusal.detail)}`
    case 'log-too-large':
      return `log-too-large: the fetch log would reach ${refusal.bytes} bytes, over the ${refusal.limit}-byte cap`
    case 'not-replay-stable':
      return `not-replay-stable: on replay the guest sent a different request ${refusal.at} than it sent before`
    case 'refused-by-node':
      return `refused-by-node: ${refusal.reason}`
  }
}

/** The decoded request, or why it is not one. A security input: every field is checked. */
export type ParsedGuestFetchRequest =
  | { readonly ok: true; readonly request: GuestFetchRequest }
  | { readonly ok: false; readonly detail: string }

const REQUEST_KEYS = ['body', 'headers', 'method', 'url'] as const

function isPlainMap(value: CanonicalValue): value is { readonly [k: string]: CanonicalValue } {
  return (
    typeof value === 'object' &&
    value !== null &&
    !(value instanceof Uint8Array) &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  )
}

/** Exactly the four keys, each of its type, and headers a map of text to text. */
export function parseGuestFetchRequest(bytes: Uint8Array<ArrayBuffer>): ParsedGuestFetchRequest {
  let value: CanonicalValue
  try {
    value = decodeCanonical(bytes)
  } catch (cause) {
    return {
      ok: false,
      detail: `the fetch request is not DAG-CBOR: ${cause instanceof Error ? cause.message : String(cause)}`,
    }
  }
  if (!isPlainMap(value)) return { ok: false, detail: 'the fetch request is not a map' }
  const keys = Object.keys(value).sort()
  if (keys.length !== REQUEST_KEYS.length || keys.some((k, i) => k !== REQUEST_KEYS[i])) {
    return { ok: false, detail: `the fetch request must have exactly the keys ${REQUEST_KEYS.join(', ')}` }
  }
  const { url, method, headers, body } = value
  if (typeof url !== 'string') return { ok: false, detail: 'the fetch request url is not text' }
  if (typeof method !== 'string' || method.length === 0) {
    return { ok: false, detail: 'the fetch request method is not non-empty text' }
  }
  if (headers === undefined || !isPlainMap(headers)) {
    return { ok: false, detail: 'the fetch request headers are not a map' }
  }
  const textHeaders: Record<string, string> = {}
  for (const [name, headerValue] of Object.entries(headers)) {
    if (typeof headerValue !== 'string') {
      return { ok: false, detail: `the fetch request header ${JSON.stringify(name)} is not text` }
    }
    textHeaders[name] = headerValue
  }
  if (!(body instanceof Uint8Array)) return { ok: false, detail: 'the fetch request body is not bytes' }
  return { ok: true, request: { url, method, headers: textHeaders, body } }
}

/**
 * The response as the guest reads it. Throws a `TypeError` on a response no session should
 * produce - a status that is not a whole number, a header that is not text - because that is
 * a host defect, and the executor reports it as the task's failure.
 */
export function encodeGuestFetchResponse(response: GuestFetchResponse): Uint8Array<ArrayBuffer> {
  let value: CanonicalValue
  if ('error' in response) {
    if (response.error !== 'timeout' && response.error !== 'network') {
      throw new TypeError(`unknown fetch error shape ${JSON.stringify(response.error)}`)
    }
    value = { error: response.error }
  } else {
    if (!Number.isSafeInteger(response.status) || response.status < 0) {
      throw new TypeError(`fetch response status ${String(response.status)} is not a whole number`)
    }
    const headers: Record<string, string> = {}
    for (const [name, headerValue] of Object.entries(response.headers)) {
      if (typeof headerValue !== 'string') throw new TypeError(`fetch response header ${name} is not text`)
      headers[name] = headerValue
    }
    value = { status: response.status, headers, body: response.body }
  }
  const encoded = encodeCanonical(value)
  if (!encoded.ok) throw new TypeError(`fetch response does not encode: ${encoded.error.kind}`)
  return encoded.bytes
}

/** One answered fetch: the guest's request bytes and the encoded response it read. */
export interface FetchLogEntry {
  readonly request: Uint8Array<ArrayBuffer>
  readonly response: Uint8Array<ArrayBuffer>
}

/** Every request and every response in the log, encoded. What {@link MAX_FETCH_LOG_BYTES} bounds. */
export function fetchLogBytes(log: readonly FetchLogEntry[]): number {
  let total = 0
  for (const entry of log) total += entry.request.length + entry.response.length
  return total
}

/** Appends `entry`, or names the cap it would cross and leaves the log as it was. */
export function appendFetchLog(log: FetchLogEntry[], entry: FetchLogEntry): GuestFetchRefusal | null {
  const bytes = fetchLogBytes(log) + entry.request.length + entry.response.length
  if (bytes > MAX_FETCH_LOG_BYTES) return { kind: 'log-too-large', bytes, limit: MAX_FETCH_LOG_BYTES }
  log.push(entry)
  return null
}

/**
 * What one run's fetch calls came to, written by the imports and read by the executor after
 * the run. At most one of `pending`, `divergedAt` and `refusal` is ever set, because once one
 * is set every later fetch call throws without being recorded.
 */
export interface FetchRunState {
  /** The first request the log could not answer: the one to send, if the run is otherwise clean. */
  pending: { readonly bytes: Uint8Array<ArrayBuffer>; readonly request: GuestFetchRequest } | null
  /** The index of the first replayed request that differed from its logged bytes. */
  divergedAt: number | null
  /** A request the host refused on its own: a cap, or a request that does not parse. */
  refusal: GuestFetchRefusal | null
  /** Fetch calls that were answered or recorded, in call order `0, 1, 2, ...`. */
  calls: number
}

/** What the executor does with a run, decided from the host's state alone. */
export type FetchRunVerdict =
  | { readonly kind: 'refused'; readonly refusal: GuestFetchRefusal }
  | { readonly kind: 'fetch'; readonly bytes: Uint8Array<ArrayBuffer>; readonly request: GuestFetchRequest }
  | { readonly kind: 'complete' }

/**
 * The run's verdict, from {@link FetchRunState} and nothing else: whether the guest returned,
 * trapped or let the sentinel escape is deliberately not an argument. A diverged or refused
 * run ends the task; a pending one is discarded and replayed once the session answers; only a
 * run with none of the three stands, and only then is how the guest ended worth reading.
 */
export function fetchRunVerdict(state: FetchRunState): FetchRunVerdict {
  if (state.refusal !== null) return { kind: 'refused', refusal: state.refusal }
  if (state.divergedAt !== null) return { kind: 'refused', refusal: { kind: 'not-replay-stable', at: state.divergedAt } }
  if (state.pending !== null) return { kind: 'fetch', bytes: state.pending.bytes, request: state.pending.request }
  return { kind: 'complete' }
}

/** Thrown by an unanswered fetch to unwind the guest. Module-private: no guest can construct it. */
const NEEDS_FETCH: unique symbol = Symbol('o2.needs-fetch')

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

/**
 * The `o2.fetch` / `o2.fetch_read` pair for **one run**, answering from `log`, and the state
 * the executor reads after it. Build a fresh pair for every replay: the state is per run.
 *
 * `memory` is read at call time, because the guest's memory is known only after
 * instantiation. The checks run in this order, each before any byte is copied: a run already
 * void, the fetch count, the request length, the bounds, then replay identity or parsing.
 */
export function buildFetchImports(
  log: readonly FetchLogEntry[],
  memory: () => WebAssembly.Memory | null,
): {
  readonly imports: {
    readonly fetch: (ptr: number, len: number) => number
    readonly fetch_read: (ptr: number, len: number) => number
  }
  readonly state: FetchRunState
} {
  const state: FetchRunState = { pending: null, divergedAt: null, refusal: null, calls: 0 }
  let staged: Uint8Array<ArrayBuffer> | null = null
  let cursor = 0

  const fetch = (ptr: number, len: number): number => {
    // This run is already void: throw again, record nothing, so a guest that swallowed the
    // first sentinel cannot queue a second request behind it.
    if (state.pending !== null || state.divergedAt !== null || state.refusal !== null) throw NEEDS_FETCH
    const i = state.calls
    if (i >= MAX_FETCHES_PER_TASK) {
      state.refusal = { kind: 'fetch-limit', limit: MAX_FETCHES_PER_TASK }
      throw NEEDS_FETCH
    }
    if (len > MAX_FETCH_REQUEST_BYTES) {
      state.refusal = { kind: 'request-too-large', bytes: len, limit: MAX_FETCH_REQUEST_BYTES }
      throw NEEDS_FETCH
    }
    const mem = memory()
    if (mem === null) {
      state.refusal = { kind: 'request-malformed', detail: 'the module exported no memory to read the fetch request from' }
      throw NEEDS_FETCH
    }
    const view = new Uint8Array(mem.buffer)
    if (len < 0 || ptr < 0 || ptr + len > view.length) {
      state.refusal = {
        kind: 'request-malformed',
        detail: `a fetch request at ${ptr} for ${len} bytes is outside the module's ${view.length}-byte memory`,
      }
      throw NEEDS_FETCH
    }
    // Copied out: the guest's memory is not stable across the throw and the replay.
    const bytes = view.slice(ptr, ptr + len)
    const logged = log[i]
    if (logged !== undefined) {
      if (!bytesEqual(logged.request, bytes)) {
        // Recorded and acted on after the run, not thrown as its own error: a guest
        // catch_all would swallow that the same way it swallows the sentinel.
        state.divergedAt = i
        throw NEEDS_FETCH
      }
      state.calls = i + 1
      staged = logged.response
      cursor = 0
      return logged.response.length
    }
    const parsed = parseGuestFetchRequest(bytes)
    if (!parsed.ok) {
      state.refusal = { kind: 'request-malformed', detail: parsed.detail }
      throw NEEDS_FETCH
    }
    state.calls = i + 1
    state.pending = { bytes, request: parsed.request }
    throw NEEDS_FETCH
  }

  const fetch_read = (ptr: number, len: number): number => {
    const mem = memory()
    if (staged === null || mem === null) return 0
    const view = new Uint8Array(mem.buffer)
    const n = Math.max(0, Math.min(len, staged.length - cursor))
    if (ptr < 0 || ptr + n > view.length) return 0
    view.set(staged.subarray(cursor, cursor + n), ptr)
    cursor += n
    return n
  }

  return { imports: { fetch, fetch_read }, state }
}
