/**
 * APP-02 (o2 #61) - the host-runtime protocol, version 1: the message codec.
 *
 * A browser-side runtime (the photo app's `spic-server`, for one) has no network stack of its
 * own. It uses the node for app RPC, blocks, discovery and identity through ONE versioned
 * message protocol over a `MessagePort` the node owns. The boundary is messages, never object
 * references, so the node keeps admission, sovereignty, the egress manifest and every key.
 *
 * #61's rules, as adopted in Phase 47 (47-CONTEXT.md):
 *
 * 1. **The node holds every key.** No reply carries a seed or a private key, and a request that
 *    names one is refused by name ({@link HostRuntimeRefusal} `secret-key-refused`). The node
 *    signs no delegation for a runtime in v1 (`delegate` is refused `not-offered-in-v1`).
 * 2. **Replaced by CAP-04** (one egress path): traffic a runtime sends through the node goes
 *    through the node's one egress tap and is in its one manifest. The `fetch` op (47-19) goes
 *    through the session page code attached (`HostRuntimeNode.reach`), whose fetcher is the
 *    node's ONE fetch service: the same grant check, the same egress record and the same
 *    refusal text a WASM guest's fetch gets. Its one field is `request`, the guest's own
 *    DAG-CBOR request bytes, decoded by the guest's own parser; any other field, a `label`
 *    among them, is refused `malformed`, so a runtime can never choose its label.
 * 3. **The runtime identifies itself first.** `hello` with a provider name and version; the
 *    host records it before it answers anything else (`hello-required`).
 * 4. **Versioned and closed.** `v` is exactly {@link HOST_RUNTIME_PROTOCOL_VERSION}; an op not
 *    in the protocol and a value that is not plain data are each refused by name.
 * 5. **Deferred** by owner decision 2026-11-19 (no raw `RTCDataChannel` in an app realm). The
 *    codec refusing a non-plain value is the in-repo part that holds anyway.
 *
 * Wire shapes. A request is `{ v: 1, id, op, ...fields }`; a reply is `{ v: 1, id, ok: true,
 * ...result }` or `{ v: 1, id, ok: false, refusal, reason }`; an event the host starts is
 * `{ v: 1, event, ...fields }`. `id` is the runtime's own: a non-negative safe integer, unique
 * among the requests it has in flight. Replies are matched by `id` and may arrive in any order;
 * no ordering is promised across ids. CIDs cross as their canonical strings, keys as lower-case
 * hex, bodies as `Uint8Array`, and strings as JS strings that are never re-encoded.
 *
 * A reply to a request whose `id` could not be read carries `id: null`.
 *
 * **Refusal precedence**, first match wins: not an object (`malformed`); `v` (`malformed` when
 * it is not an integer, `unsupported-version` when it is another integer); `id` (`malformed`);
 * a value that is not plain data (`not-plain-data`); a field or op naming a secret key
 * (`secret-key-refused`); `op` missing (`malformed`); `delegate`/`publish`
 * (`not-offered-in-v1`); an op not in the protocol
 * (`not-in-protocol`); a field of the op that does not validate (`malformed`), except a `fetch`
 * request over the guest's `MAX_FETCH_REQUEST_BYTES` (`body-too-large`). The host adds
 * the stateful ones after the codec: `duplicate-id`, `too-many-in-flight`, `hello-required`.
 *
 * Portable: no DOM or Node import. Every string here is ASCII.
 */

import { MAX_FETCH_REQUEST_BYTES, parseGuestFetchRequest } from '@o2/core'
import type { GuestFetchRequest, PublicKeyHex } from '@o2/core'
import { CID } from 'multiformats/cid'

/** The one protocol version this host speaks. A request with any other `v` is refused. */
export const HOST_RUNTIME_PROTOCOL_VERSION = 1

/**
 * How many requests one port may have outstanding at once. One more is refused
 * `too-many-in-flight`, and the same number bounds the app requests a host holds for a runtime
 * that has not answered yet.
 *
 * A stated choice, not a measurement: 64 is sixteen times the per-peer inbound bound
 * (`MAX_INBOUND_MESSAGES_IN_FLIGHT_PER_PEER`, 4) a node already applies to one remote peer,
 * because a runtime fans one app out over many peers. It bounds the host's memory per port at
 * 64 bodies.
 */
export const HOST_RUNTIME_MAX_IN_FLIGHT = 64

/** Why a message was refused. Every arm is named in {@link describeHostRuntimeRefusal}. */
export type HostRuntimeRefusal =
  | 'unsupported-version'
  | 'not-in-protocol'
  | 'secret-key-refused'
  | 'not-plain-data'
  | 'hello-required'
  | 'duplicate-id'
  | 'too-many-in-flight'
  | 'malformed'
  | 'not-offered-in-v1'
  | 'refused-by-node'
  | 'body-too-large'
  | 'app-not-open'
  | 'op-failed'
  | 'closed'

/** One sentence per refusal, ASCII-only. Exhaustive with no default arm. */
export function describeHostRuntimeRefusal(refusal: HostRuntimeRefusal): string {
  switch (refusal) {
    case 'unsupported-version':
      return `unsupported protocol version (this host speaks v${HOST_RUNTIME_PROTOCOL_VERSION})`
    case 'not-in-protocol':
      return 'operation not in the protocol'
    case 'secret-key-refused':
      return 'the node never hands out or accepts secret key material'
    case 'not-plain-data':
      return 'a value is not plain data (null, boolean, number, string, Uint8Array, array, plain object)'
    case 'hello-required':
      return 'the runtime must send hello before any other request'
    case 'duplicate-id':
      return 'a request with this id is still in flight'
    case 'too-many-in-flight':
      return `more than ${HOST_RUNTIME_MAX_IN_FLIGHT} requests are in flight on this port`
    case 'malformed':
      return 'the message does not have the shape its op requires'
    case 'not-offered-in-v1':
      return 'this operation is not offered in protocol v1'
    // The kernel's own prefix for a node refusal (`describeGuestFetchRefusal`), so the reason a
    // runtime reads, `refused-by-node: <detail>`, is byte for byte the text a guest's task
    // outcome carries for the same request on the same node.
    case 'refused-by-node':
      return 'refused-by-node'
    case 'body-too-large':
      return 'the body is larger than the node message bound'
    case 'app-not-open':
      return 'no app endpoint is open on this protocol id through this port'
    case 'op-failed':
      return 'the node could not complete the operation'
    case 'closed':
      return 'the host closed this port'
  }
}

/**
 * The port a host speaks on: the part of a `MessagePort` it uses. A browser `MessagePort` and
 * Node's global `MessageChannel` ports both satisfy it. `close` is the event a port fires when
 * its other end closes. Node fires it; Chromium, Firefox and WebKit in the browser lane did not
 * (measured 2026-11-22, 47-14), so in a page, page code calls `HostRuntime.close()` itself.
 */
export interface HostRuntimePort {
  postMessage(message: unknown, transfer: Transferable[]): void
  addEventListener(type: 'message' | 'close', listener: (event: MessageEvent) => void): void
  removeEventListener(type: 'message' | 'close', listener: (event: MessageEvent) => void): void
  start(): void
  close(): void
}

/** What a runtime sends, after {@link parseHostRuntimeRequest} has validated every field. */
export type HostRuntimeRequest =
  | { readonly id: number; readonly op: 'hello'; readonly name: string; readonly version: string }
  | { readonly id: number; readonly op: 'whoami' }
  | { readonly id: number; readonly op: 'app.open'; readonly protocol: string }
  | { readonly id: number; readonly op: 'app.serve'; readonly protocol: string }
  | {
      readonly id: number
      readonly op: 'app.request'
      readonly protocol: string
      readonly to: string
      readonly body: Uint8Array<ArrayBuffer>
    }
  | { readonly id: number; readonly op: 'app.reply'; readonly incomingId: number; readonly body: Uint8Array<ArrayBuffer> }
  | { readonly id: number; readonly op: 'block.get'; readonly cid: CID }
  | { readonly id: number; readonly op: 'block.put'; readonly bytes: Uint8Array<ArrayBuffer> }
  | { readonly id: number; readonly op: 'providers'; readonly cid: CID }
  | { readonly id: number; readonly op: 'recordsFor'; readonly nodeKey: PublicKeyHex }
  | { readonly id: number; readonly op: 'fetch'; readonly request: GuestFetchRequest }
  | {
      readonly id: number
      readonly op: 'verifyChain'
      readonly chain: readonly unknown[]
      readonly ownerKey: PublicKeyHex
      readonly ownerId: string
      readonly audience: PublicKeyHex
      readonly ability: string
    }

/** The op names of protocol v1. */
export type HostRuntimeOp = HostRuntimeRequest['op']

/** A parse result: the request, or the refusal with whatever `id` could be read. */
export type HostRuntimeParse =
  | { readonly ok: true; readonly request: HostRuntimeRequest }
  | { readonly ok: false; readonly id: number | null; readonly refusal: HostRuntimeRefusal; readonly detail: string }

/** A message the host posts: a reply to one request, or an event the host starts. */
export type HostRuntimeOutbound =
  | { readonly v: 1; readonly id: number | null; readonly ok: true; readonly [field: string]: unknown }
  | {
      readonly v: 1
      readonly id: number | null
      readonly ok: false
      readonly refusal: HostRuntimeRefusal
      readonly reason: string
    }
  | { readonly v: 1; readonly event: 'app.incoming' | 'stop'; readonly [field: string]: unknown }

/** Ops a later protocol version may offer; v1 refuses them by name. */
const NOT_OFFERED_IN_V1: ReadonlySet<string> = new Set(['delegate', 'publish'])

/** Each v1 op and the fields it carries besides `v`, `id` and `op`. Any other field is refused. */
const FIELDS: { readonly [op in HostRuntimeOp]: readonly string[] } = {
  hello: ['name', 'version'],
  whoami: [],
  'app.open': ['protocol'],
  'app.serve': ['protocol'],
  'app.request': ['protocol', 'to', 'body'],
  'app.reply': ['incomingId', 'body'],
  'block.get': ['cid'],
  'block.put': ['bytes'],
  providers: ['cid'],
  recordsFor: ['nodeKey'],
  verifyChain: ['chain', 'ownerKey', 'ownerId', 'audience', 'ability'],
  fetch: ['request'],
}

/**
 * Names that mean secret key material, compared lower-case with `-` and `_` removed, as a whole
 * field name or as one dotted segment of an op. `seed` is the 32-byte Ed25519 seed every node
 * and owner key is derived from.
 */
const SECRET_NAMES: ReadonlySet<string> = new Set([
  'secretkey',
  'privatekey',
  'seed',
  'userprivatekey',
  'privkey',
  'secret',
])

function namesASecret(name: string): boolean {
  return name
    .split('.')
    .some((segment) => SECRET_NAMES.has(segment.toLowerCase().replace(/[-_]/g, '')))
}

/** How deep a request's values may nest. A capability chain is three levels. */
const MAX_DEPTH = 16

/** How many values one request may hold in all. Bounds the walk on a crafted message. */
const MAX_VALUES = 4096

/**
 * The first problem with `value` as plain data, or `null`. Cycle-safe (a structured clone can
 * carry a cycle) and bounded in depth and in count, so a crafted message cannot exhaust the
 * stack. Also reports the first field name, at any depth, that names a secret key. Bytes are
 * opaque: a `Uint8Array` is not walked.
 */
function inspect(value: unknown): { readonly kind: 'not-plain-data' | 'secret-key-refused'; readonly detail: string } | null {
  const ancestors = new Set<object>()
  let count = 0
  let secret: string | null = null
  const walk = (current: unknown, depth: number, path: string): string | null => {
    count += 1
    if (count > MAX_VALUES) return `more than ${MAX_VALUES} values`
    if (depth > MAX_DEPTH) return `nested deeper than ${MAX_DEPTH} at ${path}`
    if (current === null) return null
    switch (typeof current) {
      case 'boolean':
      case 'string':
        return null
      case 'number':
        return Number.isFinite(current) ? null : `${path} is not a finite number`
      case 'object':
        break
      default:
        return `${path} is a ${typeof current}`
    }
    const proto: unknown = Object.getPrototypeOf(current)
    if (proto === Uint8Array.prototype) return null
    const isArray = Array.isArray(current) && proto === Array.prototype
    if (!isArray && proto !== Object.prototype && proto !== null) {
      const ctor = (current as { readonly constructor?: { readonly name?: unknown } }).constructor
      const name = typeof ctor?.name === 'string' && ctor.name !== '' ? ctor.name : 'object'
      return `${path} is a ${name}`
    }
    if (ancestors.has(current)) return `${path} refers back to an enclosing value`
    ancestors.add(current)
    try {
      if (isArray) {
        const list = current as readonly unknown[]
        for (let i = 0; i < list.length; i++) {
          const problem = walk(list[i], depth + 1, `${path}[${i}]`)
          if (problem !== null) return problem
        }
        return null
      }
      for (const key of Object.keys(current)) {
        if (secret === null && namesASecret(key)) secret = `${path}.${key}`
        const problem = walk((current as { readonly [k: string]: unknown })[key], depth + 1, `${path}.${key}`)
        if (problem !== null) return problem
      }
      return null
    } finally {
      ancestors.delete(current)
    }
  }
  const problem = walk(value, 0, 'message')
  if (problem !== null) return { kind: 'not-plain-data', detail: problem }
  if (secret !== null) return { kind: 'secret-key-refused', detail: `field ${secret}` }
  return null
}

const HEX_KEY = /^[0-9a-f]{64}$/

function isOpName(op: string): op is HostRuntimeOp {
  return Object.hasOwn(FIELDS, op)
}

function isBytes(value: unknown): value is Uint8Array<ArrayBuffer> {
  return value instanceof Uint8Array && Object.getPrototypeOf(value) === Uint8Array.prototype
}

/** A copy that owns its own buffer, so neither side can detach or alias the other's bytes. */
function ownedCopy(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return new Uint8Array(bytes)
}

function isIdNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/** A short, ASCII-ish string field: non-empty and at most `max` UTF-16 units. */
function isShortString(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max
}

/** The canonical CID a string names, or `null` when it is not one or not in canonical form. */
function canonicalCid(value: unknown): CID | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) return null
  try {
    const cid = CID.parse(value)
    return cid.toString() === value ? cid : null
  } catch {
    return null
  }
}

/**
 * Validate one message from a runtime, every field, before anything acts on it. Stateless: the
 * stateful refusals are the host's. Never throws. Bytes in the result are copies the host owns.
 */
export function parseHostRuntimeRequest(value: unknown): HostRuntimeParse {
  const refuse = (id: number | null, refusal: HostRuntimeRefusal, detail: string): HostRuntimeParse => ({
    ok: false,
    id,
    refusal,
    detail,
  })
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return refuse(null, 'malformed', 'a message is an object')
  }
  const record = value as { readonly [k: string]: unknown }
  const rawId = Object.hasOwn(record, 'id') ? record['id'] : undefined
  const id = isIdNumber(rawId) ? rawId : null

  const v = Object.hasOwn(record, 'v') ? record['v'] : undefined
  if (typeof v !== 'number' || !Number.isInteger(v)) return refuse(id, 'malformed', 'v is an integer')
  if (v !== HOST_RUNTIME_PROTOCOL_VERSION) return refuse(id, 'unsupported-version', `v is ${v}`)
  if (id === null) return refuse(null, 'malformed', 'id is a non-negative safe integer')

  const problem = inspect(value)
  if (problem !== null) return refuse(id, problem.kind, problem.detail)

  const op = Object.hasOwn(record, 'op') ? record['op'] : undefined
  if (typeof op !== 'string' || op.length === 0) return refuse(id, 'malformed', 'op is a non-empty string')
  if (namesASecret(op)) return refuse(id, 'secret-key-refused', `op ${op}`)
  if (NOT_OFFERED_IN_V1.has(op)) return refuse(id, 'not-offered-in-v1', `op ${op}`)
  if (!isOpName(op)) return refuse(id, 'not-in-protocol', `op ${op.slice(0, 64)}`)

  const allowed = FIELDS[op]
  for (const key of Object.keys(record)) {
    if (key === 'v' || key === 'id' || key === 'op') continue
    if (!allowed.includes(key)) return refuse(id, 'malformed', `${op} carries no field ${key.slice(0, 64)}`)
  }
  const bad = (what: string): HostRuntimeParse => refuse(id, 'malformed', `${op}: ${what}`)
  const field = (name: string): unknown => (Object.hasOwn(record, name) ? record[name] : undefined)

  switch (op) {
    case 'hello': {
      const name = field('name')
      const version = field('version')
      if (!isShortString(name, 128)) return bad('name is a string of 1 to 128 characters')
      if (!isShortString(version, 64)) return bad('version is a string of 1 to 64 characters')
      return { ok: true, request: { id, op, name, version } }
    }
    case 'whoami':
      return { ok: true, request: { id, op } }
    case 'app.open':
    case 'app.serve': {
      const protocol = field('protocol')
      if (!isShortString(protocol, 256) || !protocol.startsWith('/')) return bad('protocol is a protocol id')
      return { ok: true, request: { id, op, protocol } }
    }
    case 'app.request': {
      const protocol = field('protocol')
      const to = field('to')
      const body = field('body')
      if (!isShortString(protocol, 256) || !protocol.startsWith('/')) return bad('protocol is a protocol id')
      if (!isShortString(to, 256)) return bad('to is a peer id')
      if (!isBytes(body)) return bad('body is a Uint8Array')
      return { ok: true, request: { id, op, protocol, to, body: ownedCopy(body) } }
    }
    case 'app.reply': {
      const incomingId = field('incomingId')
      const body = field('body')
      if (!isIdNumber(incomingId)) return bad('incomingId is a non-negative safe integer')
      if (!isBytes(body)) return bad('body is a Uint8Array')
      return { ok: true, request: { id, op, incomingId, body: ownedCopy(body) } }
    }
    case 'block.get':
    case 'providers': {
      const cid = canonicalCid(field('cid'))
      if (cid === null) return bad('cid is a CID in its canonical string form')
      return { ok: true, request: { id, op, cid } }
    }
    case 'block.put': {
      const bytes = field('bytes')
      if (!isBytes(bytes)) return bad('bytes is a Uint8Array')
      return { ok: true, request: { id, op, bytes: ownedCopy(bytes) } }
    }
    case 'recordsFor': {
      const nodeKey = field('nodeKey')
      if (typeof nodeKey !== 'string' || !HEX_KEY.test(nodeKey)) return bad('nodeKey is 64 lower-case hex digits')
      return { ok: true, request: { id, op, nodeKey } }
    }
    case 'verifyChain': {
      const chain = field('chain')
      const ownerKey = field('ownerKey')
      const ownerId = field('ownerId')
      const audience = field('audience')
      const ability = field('ability')
      if (!Array.isArray(chain)) return bad('chain is an array of delegations')
      if (typeof ownerKey !== 'string' || !HEX_KEY.test(ownerKey)) return bad('ownerKey is 64 lower-case hex digits')
      if (!isShortString(ownerId, 256)) return bad('ownerId is a string of 1 to 256 characters')
      if (typeof audience !== 'string' || !HEX_KEY.test(audience)) return bad('audience is 64 lower-case hex digits')
      if (!isShortString(ability, 64)) return bad('ability is a string of 1 to 64 characters')
      return { ok: true, request: { id, op, chain: chain as readonly unknown[], ownerKey, ownerId, audience, ability } }
    }
    case 'fetch': {
      const bytes = field('request')
      if (!isBytes(bytes)) return bad('request is a Uint8Array holding a DAG-CBOR fetch request')
      // The guest's own cap and the guest's own parser: one rule for both callers.
      if (bytes.byteLength > MAX_FETCH_REQUEST_BYTES) {
        return refuse(id, 'body-too-large', `a fetch request of ${bytes.byteLength} bytes against ${MAX_FETCH_REQUEST_BYTES}`)
      }
      const parsed = parseGuestFetchRequest(ownedCopy(bytes))
      if (!parsed.ok) return bad(parsed.detail.replace(/[^\x20-\x7e]/g, '?'))
      return { ok: true, request: { id, op, request: parsed.request } }
    }
  }
}

/**
 * Prepare one outbound message for `postMessage`: every `Uint8Array` in it is replaced by a copy
 * that owns its buffer, and those buffers are the transfer list. Copying first is what makes
 * transferring safe: transferring a block's own buffer would detach the blockstore's copy, and a
 * decoded body is often a view over a whole frame.
 */
export function encodeHostRuntimeReply(message: HostRuntimeOutbound): {
  readonly message: HostRuntimeOutbound
  readonly transfer: ArrayBuffer[]
} {
  const transfer: ArrayBuffer[] = []
  const copy = (value: unknown): unknown => {
    if (value instanceof Uint8Array) {
      const owned = ownedCopy(value)
      transfer.push(owned.buffer)
      return owned
    }
    if (Array.isArray(value)) return value.map(copy)
    if (value !== null && typeof value === 'object') {
      const out: { [k: string]: unknown } = {}
      for (const [key, inner] of Object.entries(value)) out[key] = copy(inner)
      return out
    }
    return value
  }
  return { message: copy(message) as HostRuntimeOutbound, transfer }
}
