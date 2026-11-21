/**
 * Hand-assembled WASM test modules.
 *
 * Built as raw bytes rather than compiled from WAT so the tests need no build
 * step and no toolchain dependency. Every fixture is asserted against
 * `WebAssembly.validate` in the test file — that is what proves the assembly is
 * genuinely correct, rather than merely accepted by our own admission gate.
 */

import { encodeCanonical } from '../canonical/encode.ts'

const utf8 = (s: string): number[] => [s.length, ...[...s].map((c) => c.charCodeAt(0))]

/** Unsigned LEB128 — section and body sizes can exceed 127. */
function uleb(n: number): number[] {
  const out: number[] = []
  let v = n
  do {
    let byte = v & 0x7f
    v >>>= 7
    if (v !== 0) byte |= 0x80
    out.push(byte)
  } while (v !== 0)
  return out
}

/**
 * Signed LEB128 — `i32.const` immediates are *signed*, so a value like 161
 * encodes as `A1 01`, not the bare `A1` (which sets the continuation bit and
 * would swallow the following opcode).
 */
function sleb(n: number): number[] {
  const out: number[] = []
  let v = n
  for (;;) {
    const byte = v & 0x7f
    v >>= 7
    const signBitSet = (byte & 0x40) !== 0
    if ((v === 0 && !signBitSet) || (v === -1 && signBitSet)) {
      out.push(byte)
      return out
    }
    out.push(byte | 0x80)
  }
}

/** `i32.const n` */
const i32 = (n: number): number[] => [0x41, ...sleb(n)]

const section = (id: number, payload: number[]): number[] => [id, ...uleb(payload.length), ...payload]

const HEADER = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]

// Host ABI function types.
const T_VOID_TO_I32 = [0x60, 0x00, 0x01, 0x7f] //  () -> i32
const T_I32I32_TO_I32 = [0x60, 0x02, 0x7f, 0x7f, 0x01, 0x7f] // (i32,i32) -> i32
const T_I32I32_TO_VOID = [0x60, 0x02, 0x7f, 0x7f, 0x00] // (i32,i32) -> ()
const T_VOID_TO_VOID = [0x60, 0x00, 0x00] //  () -> ()

const TYPES = section(1, [
  0x04,
  ...T_VOID_TO_I32,
  ...T_I32I32_TO_I32,
  ...T_I32I32_TO_VOID,
  ...T_VOID_TO_VOID,
])

/** The four host imports, in ABI order — func indices 0..3. */
const IMPORTS = section(2, [
  0x04,
  ...utf8('o2'), ...utf8('input_len'), 0x00, 0x00,
  ...utf8('o2'), ...utf8('input_read'), 0x00, 0x01,
  ...utf8('o2'), ...utf8('output_write'), 0x00, 0x02,
  ...utf8('o2'), ...utf8('partition'), 0x00, 0x00,
])

const FUNCS = section(3, [0x01, 0x03]) // one local func of type 3: () -> ()
const MEMORY = section(5, [0x01, 0x01, 0x01, 0x01]) // flags=has-max, min=1, max=1
const EXPORTS = section(7, [
  0x02,
  ...utf8('run'), 0x00, 0x04, // func 4 = first non-imported function
  ...utf8('memory'), 0x02, 0x00,
])

const I32_LOCALS = (n: number): number[] => (n === 0 ? [0x00] : [0x01, ...uleb(n), 0x7f])

function code(body: number[], i32Locals = 0): number[] {
  const withLocals = [...I32_LOCALS(i32Locals), ...body, 0x0b] // ..., end
  return section(10, [0x01, ...uleb(withLocals.length), ...withLocals])
}

const build = (body: number[], i32Locals = 0, memory = MEMORY): Uint8Array<ArrayBuffer> =>
  new Uint8Array([
    ...HEADER, ...TYPES, ...IMPORTS, ...FUNCS, ...memory, ...EXPORTS,
    ...code(body, i32Locals),
  ])

const STORE8 = [0x3a, 0x00, 0x00] // i32.store8 align=0 offset=0
const SHR_U = 0x76
const LOCAL_SET_0 = [0x21, 0x00]
const LOCAL_GET_0 = [0x20, 0x00]

/**
 * Writes `{"p": <4-byte LE partitionIndex>}` as DAG-CBOR.
 *
 * The index goes out as a fixed-width **byte string**, not a CBOR integer.
 * That is deliberate: CBOR integers under 24 must be encoded in the type byte
 * itself, so a guest emitting `18 03` for the value 3 produces a non-minimal
 * encoding that strict DAG-CBOR rightly rejects. Emitting the index as four raw
 * bytes has one encoding regardless of magnitude, so the guest needs no branch —
 * which is exactly the kind of trap the codec is supposed to catch, and does.
 *
 * Prefix: `a1` (map, 1 pair), `61 70` (text "p"), `44` (byte string, length 4).
 */
const LAY_PARTITION_MAP = [
  ...i32(0), ...i32(0xa1), ...STORE8,
  ...i32(1), ...i32(0x61), ...STORE8,
  ...i32(2), ...i32(0x70), ...STORE8,
  ...i32(3), ...i32(0x44), ...STORE8,
  // mem[4..7] = partition() >>> 16 — the shard index, little-endian i32
  ...i32(4),
  0x10, 0x03,
  ...i32(16), SHR_U,
  0x36, 0x00, 0x00, // i32.store align=0 offset=0
]

/** `output_write(ptr, len)` — the call, so a module can make several of them. */
const WRITE = (ptr: number, len: number): number[] => [...i32(ptr), ...i32(len), 0x10, 0x02]

export const MODULE_WRITES_PARTITION: Uint8Array<ArrayBuffer> = build([
  ...LAY_PARTITION_MAP,
  ...WRITE(0, 8),
])

/**
 * The same `{"p": <4-byte LE>}` shape, carrying **the input's own byte count** — MR-02.
 *
 * **Why a second fixture rather than a flag on the first.** `MODULE_WRITES_PARTITION`
 * emits a number the *host* supplied: the shard's position in the job. That is exactly
 * right for every test about placement, dispatch and topology, and exactly wrong for the
 * one claim MR-02 makes, which is that **an owner computes a partial over its own data**.
 * A partial derived from the partition index is a pure function of an integer the
 * requestor already holds, so a job whose guests never read a byte of anyone's row would
 * produce the identical aggregate — and the sovereignty reading built on it would be
 * measuring nothing. This guest reads the row.
 *
 * It is also the smallest honest summary: `input_len()` is one call, the answer is four
 * bytes wide regardless of how large the row is, and **no byte of the row is in the
 * output**. That is the map-side half of *nothing raw leaves* stated as a property of the
 * guest rather than as a hope about it — an aggregation over these partials is an
 * aggregation over row sizes, and row sizes are not rows.
 *
 * Deliberately **not** `MODULE_ECHOES_INPUT`, which is the same experiment with the
 * opposite disposition: echoing a sovereign row back is precisely the frame
 * `EgressGuard.send` refuses, and it is useful as a negative rather than as a map.
 */
export const MODULE_COUNTS_INPUT_BYTES: Uint8Array<ArrayBuffer> = build([
  ...i32(0), ...i32(0xa1), ...STORE8,
  ...i32(1), ...i32(0x61), ...STORE8,
  ...i32(2), ...i32(0x70), ...STORE8,
  ...i32(3), ...i32(0x44), ...STORE8,
  // mem[4..7] = input_len() — the row's own size, little-endian i32. Same fixed-width
  // byte-string encoding as `LAY_PARTITION_MAP`, and for the identical reason: a CBOR
  // integer under 24 has to live in the type byte, so a guest emitting one would need a
  // branch and would produce a non-minimal encoding that strict DAG-CBOR rejects.
  ...i32(4),
  0x10, 0x00,
  0x36, 0x00, 0x00, // i32.store align=0 offset=0
  ...WRITE(0, 8),
])

/**
 * A guest whose cost is known by hand: **seven host calls, three pages**.
 *
 * Each of the four imports is called a different number of times — `input_len` twice,
 * `partition` three times, `input_read` once, `output_write` once — so a counter that
 * missed any one of them reports a total that names which. Memory is declared one page
 * with a maximum of three and grown by two before the answer is written, so "size after
 * the run" (3) and "size before it" (1) are different numbers.
 *
 * `initial < maximum` here and nowhere else in this file, on purpose: every other fixture
 * pins its memory so `memory.grow` cannot fail differently on two hosts, and that would
 * leave the peak-memory figure untested. The growth is two pages under a declared cap.
 *
 * Output: the byte at 200, still zero — DAG-CBOR for the integer `0`.
 */
export const MODULE_METERED: Uint8Array<ArrayBuffer> = build(
  [
    0x10, 0x00, 0x1a, // input_len(), drop
    0x10, 0x00, 0x1a, // input_len(), drop
    0x10, 0x03, 0x1a, // partition(), drop
    0x10, 0x03, 0x1a, // partition(), drop
    0x10, 0x03, 0x1a, // partition(), drop
    ...i32(100), ...i32(0), 0x10, 0x01, 0x1a, // input_read(100, 0), drop
    ...i32(2), 0x40, 0x00, 0x1a, // memory.grow 2, drop
    ...WRITE(200, 1),
  ],
  0,
  section(5, [0x01, 0x01, 0x01, 0x03]), // flags=has-max, min=1, max=3
)

/**
 * Writes once, over the cap, and nothing else.
 *
 * 64 bytes: comfortably inside the fixture's one 64 KiB page, so the host's
 * bounds check is not what refuses it, and far above the 8-byte cap the tests
 * that use it declare. A module that reaches the end having written nothing the
 * host would take is not the same event as one that never called `output_write`,
 * and this fixture is what tells the two apart.
 */
export const MODULE_OUTPUT_OVER_CAP: Uint8Array<ArrayBuffer> = build([...WRITE(0, 64)])

/** A valid 8-byte output, then an over-cap write. The reported instance of B11. */
export const MODULE_OUTPUT_THEN_OVER_CAP: Uint8Array<ArrayBuffer> = build([
  ...LAY_PARTITION_MAP,
  ...WRITE(0, 8),
  ...WRITE(0, 64),
])

/**
 * An over-cap write, then a valid 8-byte one — the mirror.
 *
 * The obvious fix for the case above (clear the slot on refusal) leaves this one
 * returning `ok: true`, so a module can spend its refusal and then launder it.
 */
export const MODULE_OVER_CAP_THEN_OUTPUT: Uint8Array<ArrayBuffer> = build([
  ...LAY_PARTITION_MAP,
  ...WRITE(0, 64),
  ...WRITE(0, 8),
])

/**
 * Declares a negative length.
 *
 * `len` arrives as a wasm `i32`, so negative is representable at the ABI. It is a
 * malformed call and not a policy bound, and an operator must be able to tell the
 * two apart from the reason alone.
 */
export const MODULE_OUTPUT_NEGATIVE_LENGTH: Uint8Array<ArrayBuffer> = build([...WRITE(0, -1)])

/**
 * Echoes its input straight back as the output.
 *
 * Needs one local: `input_read` leaves the byte count on the stack, but
 * `output_write` wants `(ptr, len)` — so the count is parked in a local and the
 * pointer pushed beneath it.
 */
export const MODULE_ECHOES_INPUT: Uint8Array<ArrayBuffer> = build(
  [
    ...i32(0), // ptr for input_read
    0x10, 0x00, // call input_len
    0x10, 0x01, // call input_read -> count
    ...LOCAL_SET_0,
    ...i32(0), // ptr for output_write
    ...LOCAL_GET_0, // len
    0x10, 0x02, // call output_write
  ],
  1,
)

/** Produces no output — the executor must report that rather than hang. */
export const MODULE_NO_OUTPUT: Uint8Array<ArrayBuffer> = build([0x01]) // nop

/** Traps immediately. */
export const MODULE_TRAPS: Uint8Array<ArrayBuffer> = build([0x00]) // unreachable

/**
 * Spins forever — `loop … br 0 … end` with no exit.
 *
 * `run()` is a synchronous call, and V8 has no fuel metering, so nothing on the
 * thread executing this can interrupt it: not a timer, not a flag, not a stop
 * button. Only killing the thread ends it. That is what makes this the only honest
 * probe for a wall-clock bound — a module that finishes on its own cannot tell a
 * deadline that fired from a deadline that was never armed.
 *
 * Shared by both tiers deliberately, so the browser probe and the Node one spin
 * identical bytes.
 */
export const MODULE_NEVER_RETURNS: Uint8Array<ArrayBuffer> = build([
  0x03, 0x40, // loop (void)
  0x0c, 0x00, // br 0
  0x0b, // end loop
])



/**
 * Imports `env.now`, which the host does not provide.
 *
 * No allow-list check is needed for this: `WebAssembly.instantiate` refuses the
 * module with a TypeError naming the import. The runtime is the sandbox.
 */
export const MODULE_IMPORTS_CLOCK: Uint8Array<ArrayBuffer> = new Uint8Array([
  ...HEADER,
  ...TYPES,
  ...section(2, [0x01, ...utf8('env'), ...utf8('now'), 0x00, 0x00]),
])

/** `MODULE_ECHOES_INPUT`'s body, with whatever memory section the caller declares. */
const ECHO_BODY = [
  ...i32(0), 0x10, 0x00, 0x10, 0x01, ...LOCAL_SET_0, ...i32(0), ...LOCAL_GET_0, 0x10, 0x02,
]

/**
 * The echo guest with its memory declared as `min` pages and a maximum of `max` pages,
 * or **no maximum at all** when `max` is `null` — the declaration a node refuses.
 */
export function moduleEchoWithMemory(min: number, max: number | null): Uint8Array<ArrayBuffer> {
  const limits = max === null ? [0x00, ...uleb(min)] : [0x01, ...uleb(min), ...uleb(max)]
  return build(ECHO_BODY, 1, section(5, [0x01, ...limits]))
}

/**
 * The echo guest with **no memory of its own**: it imports `o2.memory` with the given
 * limits instead, and re-exports it. The host supplies no such import, so even a capped
 * one cannot link; an uncapped one must be refused before linking is attempted.
 */
export function moduleEchoImportingMemory(min: number, max: number | null): Uint8Array<ArrayBuffer> {
  const limits = max === null ? [0x00, ...uleb(min)] : [0x01, ...uleb(min), ...uleb(max)]
  return new Uint8Array([
    ...HEADER,
    ...TYPES,
    ...section(2, [
      0x05,
      ...utf8('o2'), ...utf8('input_len'), 0x00, 0x00,
      ...utf8('o2'), ...utf8('input_read'), 0x00, 0x01,
      ...utf8('o2'), ...utf8('output_write'), 0x00, 0x02,
      ...utf8('o2'), ...utf8('partition'), 0x00, 0x00,
      ...utf8('o2'), ...utf8('memory'), 0x02, ...limits,
    ]),
    ...FUNCS,
    ...EXPORTS,
    ...code(ECHO_BODY, 1),
  ])
}

/**
 * The fetch ABI's six imports, CAP-04: the four above in the same order, then `o2.fetch` and
 * `o2.fetch_read`, both `(i32, i32) -> i32` - func indices 0..5, so `run` is func 6.
 */
const FETCH_IMPORTS = section(2, [
  0x06,
  ...utf8('o2'), ...utf8('input_len'), 0x00, 0x00,
  ...utf8('o2'), ...utf8('input_read'), 0x00, 0x01,
  ...utf8('o2'), ...utf8('output_write'), 0x00, 0x02,
  ...utf8('o2'), ...utf8('partition'), 0x00, 0x00,
  ...utf8('o2'), ...utf8('fetch'), 0x00, 0x01,
  ...utf8('o2'), ...utf8('fetch_read'), 0x00, 0x01,
])
const FETCH_EXPORTS = section(7, [
  0x02,
  ...utf8('run'), 0x00, 0x06, // func 6 = first non-imported function
  ...utf8('memory'), 0x02, 0x00,
])
const CALL_FETCH = [0x10, 0x04]
const CALL_FETCH_READ = [0x10, 0x05]
const DROP = 0x1a

/** `pages` pages, pinned: `initial === maximum`, so `memory.grow` cannot differ by host. */
const pinnedMemory = (pages: number): number[] => section(5, [0x01, 0x01, ...uleb(pages), ...uleb(pages)])

/** Active data segments into memory 0, section 11, which follows the code section. */
function dataSection(segments: readonly { offset: number; bytes: Uint8Array }[]): number[] {
  const payload: number[] = [...uleb(segments.length)]
  for (const { offset, bytes } of segments) {
    payload.push(0x00, ...i32(offset), 0x0b, ...uleb(bytes.length))
    for (const byte of bytes) payload.push(byte)
  }
  return section(11, payload)
}

const buildFetching = (
  body: number[],
  i32Locals: number,
  memory: number[],
  segments: readonly { offset: number; bytes: Uint8Array }[],
): Uint8Array<ArrayBuffer> =>
  new Uint8Array([
    ...HEADER, ...TYPES, ...FETCH_IMPORTS, ...FUNCS, ...memory, ...FETCH_EXPORTS,
    ...code(body, i32Locals),
    ...(segments.length === 0 ? [] : dataSection(segments)),
  ])

/**
 * The DAG-CBOR request `{url, method: 'GET', headers: {}, body}` with a body of `bodyLength`
 * zero bytes - the bytes a fetching fixture holds in its data segment.
 */
export function fetchRequestBytes(url: string, bodyLength = 0): Uint8Array<ArrayBuffer> {
  const encoded = encodeCanonical({ url, method: 'GET', headers: {}, body: new Uint8Array(bodyLength) })
  if (!encoded.ok) throw new Error(`fixture request does not encode: ${encoded.error.kind}`)
  return encoded.bytes
}

/**
 * A guest that sends each of `requests` in order through `o2.fetch`, then reads the **last**
 * response with `o2.fetch_read` and writes it as its output, unchanged.
 *
 * The requests sit back to back from address 0 in a data segment, and the response is read
 * into the memory just after them, so `pages` must leave room for both. Every response but
 * the last is dropped unread, which is legal: a response is staged until the next fetch.
 */
export function moduleFetching(requests: readonly Uint8Array[], pages = 1): Uint8Array<ArrayBuffer> {
  if (requests.length === 0) throw new Error('a fetching fixture sends at least one request')
  const segments: { offset: number; bytes: Uint8Array }[] = []
  const body: number[] = []
  let offset = 0
  requests.forEach((bytes, k) => {
    segments.push({ offset, bytes })
    body.push(...i32(offset), ...i32(bytes.length), ...CALL_FETCH)
    if (k < requests.length - 1) body.push(DROP)
    else body.push(...LOCAL_SET_0)
    offset += bytes.length
  })
  const response = offset
  body.push(
    ...i32(response), ...LOCAL_GET_0, ...CALL_FETCH_READ, ...LOCAL_SET_0, // n = fetch_read(response, len)
    ...i32(response), ...LOCAL_GET_0, 0x10, 0x02, // output_write(response, n)
  )
  return buildFetching(body, 1, pinnedMemory(pages), segments)
}

/** The tracer: one fetch of `https://reach.o2.test/one`, and the response is the output. */
export const MODULE_FETCHES_ONCE: Uint8Array<ArrayBuffer> = moduleFetching([
  fetchRequestBytes('https://reach.o2.test/one'),
])

/** Two fetches in order, `/one` then `/two`; the output is the second response. */
export const MODULE_FETCHES_TWICE: Uint8Array<ArrayBuffer> = moduleFetching([
  fetchRequestBytes('https://reach.o2.test/one'),
  fetchRequestBytes('https://reach.o2.test/two'),
])

/**
 * Pitfall 6a as a fixture: the fetch is wrapped in a **legacy** exception-handling
 * `try ... catch_all` (`0x06 ... 0x19 ... 0x0b`), and the handler writes `0x07` - DAG-CBOR
 * for the integer 7 - as its output. The host's sentinel is a JS exception, so `catch_all`
 * catches it and the guest returns normally with its fetch still pending.
 *
 * Output `7` therefore means the host trusted "returned normally"; the logged response means
 * it read its own state. Legacy opcodes rather than `try_table` because they are the ones
 * measured to compile on V8 and JSC (47-RESEARCH.md).
 */
export const MODULE_FETCH_SWALLOWS: Uint8Array<ArrayBuffer> = (() => {
  const request = fetchRequestBytes('https://reach.o2.test/one')
  const response = request.length
  return buildFetching(
    [
      0x06, 0x7f, // try (result i32)
      ...i32(0), ...i32(request.length), ...CALL_FETCH, ...LOCAL_SET_0,
      ...i32(response), ...LOCAL_GET_0, ...CALL_FETCH_READ, // fetch_read(response, len)
      0x19, // catch_all
      ...i32(response), ...i32(0x07), ...STORE8, // the catch value, DAG-CBOR 7
      ...i32(1),
      0x0b, // end try
      ...LOCAL_SET_0,
      ...i32(response), ...LOCAL_GET_0, 0x10, 0x02, // output_write(response, n)
    ],
    1,
    pinnedMemory(1),
    [{ offset: 0, bytes: request }],
  )
})()

/**
 * Imports the fetch pair and never calls it; writes its partition index like
 * `MODULE_WRITES_PARTITION`. Without a session it cannot link, which is the default-deny
 * state; with one it runs once and makes no fetch.
 */
export const MODULE_IMPORTS_FETCH_NO_CALL: Uint8Array<ArrayBuffer> = buildFetching(
  [...LAY_PARTITION_MAP, ...WRITE(0, 8)],
  0,
  MEMORY,
  [],
)
