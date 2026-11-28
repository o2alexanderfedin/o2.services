import { MAX_FETCH_REQUEST_BYTES, MemoryNetwork, encodeCanonical } from '@o2/core'
import type { Blockstore, CanonicalValue, NodeRecords, PublicKeyHex, RecordIndex } from '@o2/core'
import { base58btc } from 'multiformats/bases/base58'
import { CID } from 'multiformats/cid'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { blockCid } from './block.ts'
import {
  HOST_RUNTIME_MAX_IN_FLIGHT,
  HOST_RUNTIME_PROTOCOL_VERSION,
  describeHostRuntimeRefusal,
  encodeHostRuntimeReply,
  parseHostRuntimeRequest,
} from './host-runtime-protocol.ts'
import type { HostRuntimeRefusal } from './host-runtime-protocol.ts'
import { HostRuntime, HostedRuntimes } from './host-runtime.ts'
import type { HostRuntimeNode } from './host-runtime.ts'
import { DEFAULT_RPC_TIMEOUT_MS, RpcEndpoint } from './rpc.ts'

/**
 * APP-02 (o2 #61) - the host-runtime codec, and the host's stateful refusals, with no node.
 *
 * Runs in the `node` and `browser` lanes. The real-node cases are
 * `packages/node/src/host-runtime.node.test.ts`.
 */

const KEY = 'ab'.repeat(32)

/** The refusal a parse produced, or `'accepted'`. */
function refusalOf(value: unknown): HostRuntimeRefusal | 'accepted' {
  const parsed = parseHostRuntimeRequest(value)
  return parsed.ok ? 'accepted' : parsed.refusal
}

/**
 * A guest fetch request as the guest encodes it (DAG-CBOR), padded with a header so the encoding
 * is exactly `size` bytes when `size` is given.
 */
function fetchRequestBytes(url: string, size?: number): Uint8Array<ArrayBuffer> {
  const encode = (headers: Record<string, string>): Uint8Array<ArrayBuffer> => {
    const encoded = encodeCanonical({ url, method: 'GET', headers, body: new Uint8Array() })
    if (!encoded.ok) throw new Error('fixture did not encode')
    return encoded.bytes
  }
  if (size === undefined) return encode({})
  // Grow the pad until the length matches; CBOR length prefixes change size in steps, so walk.
  for (let pad = Math.max(0, size - 200); pad <= size; pad++) {
    const bytes = encode({ x: 'a'.repeat(pad) })
    if (bytes.byteLength === size) return bytes
  }
  throw new Error(`no padding gives exactly ${size} bytes`)
}

describe('APP-02 - the host-runtime codec refuses by name (o2 #61)', () => {
  it('[probe APP-02/boundary, precision] takes v exactly 1, and refuses 2, 1.5, a string and an absent v', () => {
    expect(refusalOf({ v: 1, id: 0, op: 'whoami' })).toBe('accepted')
    expect(refusalOf({ v: 2, id: 0, op: 'whoami' })).toBe('unsupported-version')
    expect(refusalOf({ v: 0, id: 0, op: 'whoami' })).toBe('unsupported-version')
    // Never truncated to 1.
    expect(refusalOf({ v: 1.5, id: 0, op: 'whoami' })).toBe('malformed')
    expect(refusalOf({ v: '1', id: 0, op: 'whoami' })).toBe('malformed')
    expect(refusalOf({ id: 0, op: 'whoami' })).toBe('malformed')
  })

  it('[probe APP-02/boundary, precision] takes a non-negative safe integer id, and replies id null otherwise', () => {
    expect(refusalOf({ v: 1, id: Number.MAX_SAFE_INTEGER, op: 'whoami' })).toBe('accepted')
    for (const id of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, '3', null, undefined]) {
      const parsed = parseHostRuntimeRequest({ v: 1, id, op: 'whoami' })
      expect(parsed.ok, `id ${String(id)}`).toBe(false)
      if (!parsed.ok) {
        expect(parsed.refusal).toBe('malformed')
        expect(parsed.id).toBeNull()
      }
    }
    // A readable id is echoed on a refusal.
    const echoed = parseHostRuntimeRequest({ v: 1, id: 7, op: 'teleport' })
    expect(echoed.ok ? null : echoed.id).toBe(7)
  })

  it('[probe APP-02/empty] refuses a message without op, and anything that is not an object', () => {
    expect(refusalOf({ v: 1, id: 0 })).toBe('malformed')
    expect(refusalOf({ v: 1, id: 0, op: '' })).toBe('malformed')
    for (const value of [null, 3, 'whoami', [1, 0, 'whoami'], undefined]) {
      expect(refusalOf(value), String(value)).toBe('malformed')
    }
  })

  it('refuses an op not in the protocol, and delegate and publish, each by its own name', () => {
    expect(refusalOf({ v: 1, id: 0, op: 'teleport' })).toBe('not-in-protocol')
    expect(refusalOf({ v: 1, id: 0, op: 'constructor' })).toBe('not-in-protocol')
    expect(refusalOf({ v: 1, id: 0, op: 'delegate' })).toBe('not-offered-in-v1')
    expect(refusalOf({ v: 1, id: 0, op: 'publish' })).toBe('not-offered-in-v1')
    // 47-19: fetch is in the protocol; with no request it is malformed, not refused as unwired.
    expect(refusalOf({ v: 1, id: 0, op: 'fetch' })).toBe('malformed')
  })

  it('[47-19] takes fetch with one field, the guest DAG-CBOR request, decoded by the guest parser; a label or any other field is refused', () => {
    const accepted = parseHostRuntimeRequest({ v: 1, id: 3, op: 'fetch', request: fetchRequestBytes('https://reach.o2.test/a') })
    expect(accepted).toEqual({
      ok: true,
      request: { id: 3, op: 'fetch', request: { url: 'https://reach.o2.test/a', method: 'GET', headers: {}, body: new Uint8Array() } },
    })
    const request = fetchRequestBytes('https://reach.o2.test/a')
    // T-47-46: a runtime never chooses its label.
    for (const label of ['public', 'sovereign', null]) {
      const parsed = parseHostRuntimeRequest({ v: 1, id: 0, op: 'fetch', request, label })
      expect(parsed).toEqual({ ok: false, id: 0, refusal: 'malformed', detail: 'fetch carries no field label' })
    }
    expect(refusalOf({ v: 1, id: 0, op: 'fetch', request, url: 'https://reach.o2.test/a' })).toBe('malformed')
    expect(refusalOf({ v: 1, id: 0, op: 'fetch', request: 'https://reach.o2.test/a' })).toBe('malformed')
    // Not DAG-CBOR, and a map missing a key: the guest parser's own refusals.
    const notCbor = parseHostRuntimeRequest({ v: 1, id: 0, op: 'fetch', request: new Uint8Array([0xff, 0x00]) })
    expect(notCbor.ok ? null : [notCbor.refusal, notCbor.detail.startsWith('fetch: the fetch request is not DAG-CBOR')]).toEqual(['malformed', true])
    const encoded = encodeCanonical({ url: 'https://reach.o2.test/a', method: 'GET', headers: {} })
    if (!encoded.ok) throw new Error('fixture did not encode')
    expect(parseHostRuntimeRequest({ v: 1, id: 0, op: 'fetch', request: encoded.bytes })).toMatchObject({
      ok: false,
      refusal: 'malformed',
      detail: 'fetch: the fetch request must have exactly the keys body, headers, method, url',
    })
  })

  it('[47-19] refuses a fetch request over the guest cap by name, and takes one at the cap', () => {
    const at = fetchRequestBytes('https://reach.o2.test/a', MAX_FETCH_REQUEST_BYTES)
    expect(at.byteLength).toBe(MAX_FETCH_REQUEST_BYTES)
    expect(refusalOf({ v: 1, id: 0, op: 'fetch', request: at })).toBe('accepted')
    const over = fetchRequestBytes('https://reach.o2.test/a', MAX_FETCH_REQUEST_BYTES + 1)
    expect(parseHostRuntimeRequest({ v: 1, id: 0, op: 'fetch', request: over })).toEqual({
      ok: false,
      id: 0,
      refusal: 'body-too-large',
      detail: `a fetch request of ${MAX_FETCH_REQUEST_BYTES + 1} bytes against ${MAX_FETCH_REQUEST_BYTES}`,
    })
  })

  it('refuses an op or a field naming a secret key, at any depth', () => {
    for (const op of ['secretKey', 'identity.privateKey', 'seed', 'owner.user_private_key']) {
      expect(refusalOf({ v: 1, id: 0, op }), op).toBe('secret-key-refused')
    }
    for (const name of ['secretKey', 'privateKey', 'seed', 'private_key']) {
      expect(refusalOf({ v: 1, id: 0, op: 'whoami', [name]: 'x' }), name).toBe('secret-key-refused')
    }
    const nested = {
      v: 1,
      id: 0,
      op: 'verifyChain',
      chain: [{ issuer: KEY, seed: new Uint8Array(32) }],
      ownerKey: KEY,
      ownerId: 'o',
      audience: KEY,
      ability: 'read',
    }
    expect(refusalOf(nested)).toBe('secret-key-refused')
    // Before the op is looked at: a secret is refused whatever op carries it.
    expect(refusalOf({ v: 1, id: 0, op: 'fetch', privateKey: 'x' })).toBe('secret-key-refused')
  })

  it('refuses a value that is not plain data: a function, a MessagePort, a cycle, a Date, deep nesting', () => {
    const port = new MessageChannel().port1
    try {
      const cyclic: { [k: string]: unknown } = {}
      cyclic['self'] = cyclic
      let deep: unknown = 'leaf'
      for (let i = 0; i < 40; i++) deep = [deep]
      const cases: ReadonlyArray<readonly [string, unknown]> = [
        ['function', () => 1],
        ['MessagePort', port],
        ['cycle', cyclic],
        ['Date', new Date(0)],
        ['deep', deep],
        ['ArrayBuffer', new ArrayBuffer(4)],
        ['Uint16Array', new Uint16Array(2)],
        ['NaN', Number.NaN],
        ['undefined', undefined],
        ['bigint', 1n],
      ]
      for (const [what, value] of cases) {
        expect(refusalOf({ v: 1, id: 0, op: 'whoami', extra: value }), what).toBe('not-plain-data')
      }
      // A cycle is named as one, not left to the depth bound.
      const cycle = parseHostRuntimeRequest({ v: 1, id: 0, op: 'whoami', extra: cyclic })
      expect(cycle.ok ? '' : cycle.detail).toContain('refers back to an enclosing value')
      // A value repeated in two places is not a cycle.
      const shared = { issuer: KEY }
      expect(
        refusalOf({ v: 1, id: 0, op: 'verifyChain', chain: [shared, shared], ownerKey: KEY, ownerId: 'o', audience: KEY, ability: 'read' }),
      ).toBe('accepted')
    } finally {
      port.close()
    }
  })

  it('states its precedence: version first, then id, then plain data, then secrets, then the op', () => {
    expect(refusalOf({ v: 2, id: -1, op: 'seed', f: () => 1 })).toBe('unsupported-version')
    expect(refusalOf({ v: 1, id: -1, op: 'seed', f: () => 1 })).toBe('malformed')
    expect(refusalOf({ v: 1, id: 0, op: 'seed', f: () => 1 })).toBe('not-plain-data')
    expect(refusalOf({ v: 1, id: 0, op: 'teleport', seed: 1 })).toBe('secret-key-refused')
  })

  it('refuses a field the op does not carry, and a field of the wrong shape', () => {
    expect(refusalOf({ v: 1, id: 0, op: 'whoami', name: 'x' })).toBe('malformed')
    expect(refusalOf({ v: 1, id: 0, op: 'hello', name: '', version: '1' })).toBe('malformed')
    expect(refusalOf({ v: 1, id: 0, op: 'app.open', protocol: 'spic' })).toBe('malformed')
    expect(refusalOf({ v: 1, id: 0, op: 'app.request', protocol: '/a', to: 'p', body: 'text' })).toBe('malformed')
    expect(refusalOf({ v: 1, id: 0, op: 'app.reply', incomingId: -1, body: new Uint8Array() })).toBe('malformed')
    expect(refusalOf({ v: 1, id: 0, op: 'block.put', bytes: [1, 2] })).toBe('malformed')
  })

  it('[probe APP-02/encoding] takes CIDs in canonical string form, keys as lower-case hex, strings unchanged', async () => {
    const cid = await blockCid(new Uint8Array([1, 2, 3]))
    expect(refusalOf({ v: 1, id: 0, op: 'block.get', cid: cid.toString() })).toBe('accepted')
    // The same CID in base58btc parses to an equal CID, and is not its canonical form.
    const other = cid.toString(base58btc)
    expect(CID.parse(other, base58btc).equals(cid)).toBe(true)
    expect(refusalOf({ v: 1, id: 0, op: 'block.get', cid: other })).toBe('malformed')
    expect(refusalOf({ v: 1, id: 0, op: 'providers', cid: 'not a cid' })).toBe('malformed')
    expect(refusalOf({ v: 1, id: 0, op: 'recordsFor', nodeKey: KEY })).toBe('accepted')
    expect(refusalOf({ v: 1, id: 0, op: 'recordsFor', nodeKey: KEY.toUpperCase() })).toBe('malformed')
    expect(refusalOf({ v: 1, id: 0, op: 'recordsFor', nodeKey: KEY.slice(2) })).toBe('malformed')
    const name = 'spic-server é\u{1f4f7}'
    const parsed = parseHostRuntimeRequest({ v: 1, id: 0, op: 'hello', name, version: '1' })
    expect(parsed.ok && parsed.request.op === 'hello' ? parsed.request.name : null).toBe(name)
  })

  it('[probe APP-02/encoding] takes bodies as Uint8Array and keeps a copy that owns its buffer', () => {
    const frame = new Uint8Array([9, 9, 1, 2, 3, 9])
    const view = frame.subarray(2, 5)
    const parsed = parseHostRuntimeRequest({ v: 1, id: 0, op: 'app.request', protocol: '/a', to: 'p', body: view })
    if (!parsed.ok || parsed.request.op !== 'app.request') throw new Error('expected an accepted app.request')
    expect([...parsed.request.body]).toEqual([1, 2, 3])
    expect(parsed.request.body.buffer.byteLength).toBe(3)
    frame[2] = 0
    expect(parsed.request.body[0]).toBe(1)
  })

  it('encodes a reply with a copy of every Uint8Array, and transfers only the copies', () => {
    const held = new Uint8Array([4, 5, 6])
    const nested = new Uint8Array([7])
    const { message, transfer } = encodeHostRuntimeReply({ v: 1, id: 3, ok: true, bytes: held, nested: { list: [nested] } })
    expect(transfer).toHaveLength(2)
    const channel = new MessageChannel()
    try {
      channel.port1.postMessage(message, transfer)
      // The source blocks are intact: only the copies were detached.
      expect([...held]).toEqual([4, 5, 6])
      expect(held.buffer.byteLength).toBe(3)
      expect(nested.buffer.byteLength).toBe(1)
    } finally {
      channel.port1.close()
      channel.port2.close()
    }
  })

  it('describes every refusal in one distinct, non-empty ASCII sentence', () => {
    const all: readonly HostRuntimeRefusal[] = [
      'unsupported-version',
      'not-in-protocol',
      'secret-key-refused',
      'not-plain-data',
      'hello-required',
      'duplicate-id',
      'too-many-in-flight',
      'malformed',
      'not-offered-in-v1',
      'refused-by-node',
      'body-too-large',
      'app-not-open',
      'op-failed',
      'closed',
    ]
    const sentences = all.map(describeHostRuntimeRefusal)
    expect(new Set(sentences).size).toBe(all.length)
    for (const sentence of sentences) expect(sentence).toMatch(/^[\x20-\x7e]+$/)
    expect(HOST_RUNTIME_PROTOCOL_VERSION).toBe(1)
  })
})

/** A deferred value, so a test decides when an op settles. */
function deferred<T>(): { readonly promise: Promise<T>; readonly resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => {}
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

/**
 * A node whose `block.get` waits until the test releases that CID. Given a network, its app
 * endpoints are real `RpcEndpoint`s on it, as `host`; without one it opens none.
 */
function fakeNode(network?: MemoryNetwork): {
  readonly node: HostRuntimeNode
  readonly release: (cid: string, bytes: Uint8Array<ArrayBuffer>) => void
} {
  const waits = new Map<string, ReturnType<typeof deferred<Uint8Array<ArrayBuffer> | undefined>>>()
  const waitFor = (cid: string): ReturnType<typeof deferred<Uint8Array<ArrayBuffer> | undefined>> => {
    const found = waits.get(cid) ?? deferred<Uint8Array<ArrayBuffer> | undefined>()
    waits.set(cid, found)
    return found
  }
  const blockstore: Blockstore = {
    put: async (bytes) => blockCid(bytes),
    get: async (cid) => waitFor(cid.toString()).promise,
    has: async () => false,
    size: 0,
  }
  const recordIndex: RecordIndex = {
    providers: async (): Promise<readonly PublicKeyHex[]> => [],
    recordsFor: async (): Promise<NodeRecords | undefined> => undefined,
  }
  const node: HostRuntimeNode = {
    peerId: 'peer-under-test',
    nodeKey: KEY,
    ownerKey: null,
    openAppEndpoint: async (): Promise<RpcEndpoint> => {
      if (network === undefined) throw new Error('no app endpoints on the fake node')
      const rpc = new RpcEndpoint(network.connect('host'), { timeoutMs: 5_000 })
      endpoints.push(rpc)
      return rpc
    },
    // 47-GAPS B10: the real release is held at real nodes in `host-runtime.node.test.ts`.
    releaseAppEndpoint: async (): Promise<void> => {},
    maxMessageBytes: 1024,
    blockstore,
    // Holds nothing sovereign: these cases are about the codec and in-flight bookkeeping.
    sovereignCids: { add: async () => {}, has: () => false },
    egress: { violationIn: () => null },
    recordIndex,
    verifyChain: () => ({ ok: false, failure: { kind: 'empty-chain' }, reason: 'empty' }),
    hostedRuntimes: new HostedRuntimes(),
  }
  return { node, release: (cid, bytes) => waitFor(cid).resolve(bytes) }
}

type Posted = { readonly [k: string]: unknown }

const opened: MessagePort[] = []
const hosts: HostRuntime[] = []
const endpoints: RpcEndpoint[] = []

afterEach(() => {
  vi.useRealTimers()
  for (const host of hosts.splice(0)) host.close()
  for (const port of opened.splice(0)) port.close()
  for (const rpc of endpoints.splice(0)) rpc.close()
})

/** A host over a fake node, and the runtime's end: send raw messages, read what came back. */
function harness(network?: MemoryNetwork): {
  readonly host: HostRuntime
  readonly release: (cid: string, bytes: Uint8Array<ArrayBuffer>) => void
  readonly send: (message: unknown) => void
  readonly received: Posted[]
  readonly until: (count: number) => Promise<void>
  readonly runtimePort: MessagePort
} {
  const { node, release } = fakeNode(network)
  const channel = new MessageChannel()
  opened.push(channel.port1, channel.port2)
  const host = new HostRuntime(node, channel.port1)
  hosts.push(host)
  const received: Posted[] = []
  const wakers: Array<() => void> = []
  channel.port2.addEventListener('message', (event: MessageEvent) => {
    received.push(event.data as Posted)
    for (const wake of wakers.splice(0)) wake()
  })
  channel.port2.start()
  const until = async (count: number): Promise<void> => {
    const deadline = Date.now() + 5_000
    while (received.length < count) {
      if (Date.now() > deadline) throw new Error(`waited for ${count} messages, have ${received.length}`)
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 50)
        wakers.push(() => {
          clearTimeout(timer)
          resolve()
        })
      })
    }
  }
  return { host, release, send: (message) => channel.port2.postMessage(message), received, until, runtimePort: channel.port2 }
}

async function cidOf(label: string): Promise<string> {
  return (await blockCid(new TextEncoder().encode(label))).toString()
}

describe('#61 rule 3 - a node keeps a bounded record of the runtimes it hosts', () => {
  it('records each provider once, oldest first, and drops the oldest past the bound', () => {
    const hosted = new HostedRuntimes()
    hosted.record({ name: 'a', version: '1' })
    hosted.record({ name: 'a', version: '1' })
    hosted.record({ name: 'a', version: '2' })
    expect(hosted.providers).toEqual([
      { name: 'a', version: '1' },
      { name: 'a', version: '2' },
    ])
    for (let i = 0; i < HostedRuntimes.LIMIT; i++) hosted.record({ name: `r${i}`, version: '1' })
    expect(hosted.providers).toHaveLength(HostedRuntimes.LIMIT)
    expect(hosted.providers[0]).toEqual({ name: 'r0', version: '1' })
    // A copy: what a reader holds does not change the record.
    ;(hosted.providers as { name: string; version: string }[]).length = 0
    expect(hosted.providers).toHaveLength(HostedRuntimes.LIMIT)
  })

  it('tells an observer the providers already recorded, then each new one once (47-GAPS B23)', () => {
    const hosted = new HostedRuntimes()
    hosted.record({ name: 'early', version: '1' })
    const told: string[] = []
    hosted.observe((provider) => told.push(`${provider.name}@${provider.version}`))
    hosted.record({ name: 'early', version: '1' })
    hosted.record({ name: 'late', version: '2' })
    hosted.record({ name: 'late', version: '2' })
    expect(told).toEqual(['early@1', 'late@2'])
  })
})

describe('APP-02 - the host refuses by state: hello, ids, in-flight bound, close (o2 #61)', () => {
  it('refuses before hello, then a second hello, and replies id null to an unreadable id', async () => {
    const h = harness()
    h.send({ v: 1, id: 0, op: 'whoami' })
    h.send({ v: 1, id: 1, op: 'hello', name: 'codec-lane', version: '1' })
    h.send({ v: 1, id: 2, op: 'hello', name: 'again', version: '2' })
    h.send({ v: 1, id: -4, op: 'whoami' })
    await h.until(4)
    const byId = (id: number | null): Posted | undefined => h.received.find((m) => m['id'] === id)
    expect(byId(0)?.['refusal']).toBe('hello-required')
    expect(byId(1)).toEqual({ v: 1, id: 1, ok: true, protocolVersion: 1 })
    expect(byId(2)?.['refusal']).toBe('malformed')
    expect(byId(null)?.['refusal']).toBe('malformed')
    expect(h.host.provider).toEqual({ name: 'codec-lane', version: '1' })
  })

  it('[probe APP-02/adjacency, ordering] refuses an id still in flight, takes it again after its reply, and matches replies by id in any order', async () => {
    const h = harness()
    h.send({ v: 1, id: 0, op: 'hello', name: 'codec-lane', version: '1' })
    await h.until(1)
    const [first, second] = [await cidOf('first'), await cidOf('second')]
    h.send({ v: 1, id: 10, op: 'block.get', cid: first })
    h.send({ v: 1, id: 11, op: 'block.get', cid: second })
    h.send({ v: 1, id: 10, op: 'whoami' })
    await h.until(2)
    expect(h.received[1]).toMatchObject({ id: 10, ok: false, refusal: 'duplicate-id' })
    // Released in the reverse order of sending; each reply carries its own id.
    h.release(second, new Uint8Array([2]))
    await h.until(3)
    expect(h.received[2]).toMatchObject({ id: 11, ok: true })
    h.release(first, new Uint8Array([1]))
    await h.until(4)
    expect(h.received[3]).toMatchObject({ id: 10, ok: true })
    expect([...(h.received[3]?.['bytes'] as Uint8Array)]).toEqual([1])
    // After its reply, id 10 is free again.
    h.send({ v: 1, id: 10, op: 'whoami' })
    await h.until(5)
    expect(h.received[4]).toMatchObject({ id: 10, ok: true, peerId: 'peer-under-test' })
  })

  it(`[probe APP-02/concurrency] holds ${HOST_RUNTIME_MAX_IN_FLIGHT} requests in flight and refuses one more, by name`, async () => {
    const h = harness()
    h.send({ v: 1, id: 0, op: 'hello', name: 'codec-lane', version: '1' })
    await h.until(1)
    const hanging = await cidOf('never released')
    for (let id = 1; id <= HOST_RUNTIME_MAX_IN_FLIGHT; id++) h.send({ v: 1, id, op: 'block.get', cid: hanging })
    h.send({ v: 1, id: HOST_RUNTIME_MAX_IN_FLIGHT + 1, op: 'whoami' })
    await h.until(2)
    expect(h.received[1]).toMatchObject({
      id: HOST_RUNTIME_MAX_IN_FLIGHT + 1,
      ok: false,
      refusal: 'too-many-in-flight',
    })
  })

  it('[probe APP-02/concurrency] on close, refuses every outstanding request closed, then sends stop', async () => {
    const h = harness()
    h.send({ v: 1, id: 0, op: 'hello', name: 'codec-lane', version: '1' })
    await h.until(1)
    const hanging = await cidOf('closed under it')
    h.send({ v: 1, id: 1, op: 'block.get', cid: hanging })
    h.send({ v: 1, id: 2, op: 'block.get', cid: hanging })
    // Both requests must be in flight before the close.
    h.send({ v: 1, id: 3, op: 'whoami' })
    await h.until(2)
    h.host.close()
    await h.until(4)
    expect(h.received.slice(2, 4).map((m) => [m['id'], m['refusal']]).sort()).toEqual([
      [1, 'closed'],
      [2, 'closed'],
    ])
    await h.until(5)
    expect(h.received[4]).toEqual({ v: 1, event: 'stop' })
    // A release after the close posts nothing further.
    h.release(hanging, new Uint8Array([1]))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(h.received).toHaveLength(5)
  })

  it('[probe APP-02/empty] accepts block.put of zero bytes and returns that block’s CID', async () => {
    const h = harness()
    h.send({ v: 1, id: 0, op: 'hello', name: 'codec-lane', version: '1' })
    h.send({ v: 1, id: 1, op: 'block.put', bytes: new Uint8Array(0) })
    await h.until(2)
    expect(h.received[1]).toEqual({ v: 1, id: 1, ok: true, cid: (await blockCid(new Uint8Array(0))).toString() })
  })

  it('refuses a block over the node bound by name, a fetch with no session attached, and delegate and publish over the port', async () => {
    const h = harness()
    h.send({ v: 1, id: 0, op: 'hello', name: 'codec-lane', version: '1' })
    h.send({ v: 1, id: 1, op: 'block.put', bytes: new Uint8Array(1025) })
    h.send({ v: 1, id: 2, op: 'fetch', request: fetchRequestBytes('https://example.org/') })
    h.send({ v: 1, id: 3, op: 'delegate' })
    h.send({ v: 1, id: 4, op: 'publish' })
    await h.until(5)
    const refusal = (id: number): unknown => h.received.find((m) => m['id'] === id)?.['refusal']
    expect([refusal(1), refusal(2), refusal(3), refusal(4)]).toEqual([
      'body-too-large',
      'refused-by-node',
      'not-offered-in-v1',
      'not-offered-in-v1',
    ])
    // 47-19: no `reach` on the node, so the one not-granted text a guest reads (47-GAPS B12).
    expect(h.received.find((m) => m['id'] === 2)?.['reason']).toBe('refused-by-node: network reach not granted on peer-under-test')
    // The 1024-byte bound itself is accepted.
    h.send({ v: 1, id: 5, op: 'block.put', bytes: new Uint8Array(1024) })
    await h.until(6)
    expect(h.received[5]).toMatchObject({ id: 5, ok: true })
  })
})

/** A remote app endpoint on `network`, as `remote`, which the host's endpoint talks to. */
function remoteOn(network: MemoryNetwork, timeoutMs = 5_000): RpcEndpoint {
  const rpc = new RpcEndpoint(network.connect('remote'), { timeoutMs })
  endpoints.push(rpc)
  return rpc
}

/** Whether this engine fires `close` on a port when its other end closes. */
async function closeEventFires(): Promise<boolean> {
  const channel = new MessageChannel()
  let fired = false
  channel.port1.addEventListener('close', () => {
    fired = true
  })
  channel.port1.start()
  channel.port2.close()
  await new Promise((resolve) => setTimeout(resolve, 100))
  channel.port1.close()
  return fired
}

describe('APP-02 - app requests through the host, over an in-process network (o2 #61)', () => {
  it('names a remote app that replies with something other than bytes, and one that throws', async () => {
    const network = new MemoryNetwork()
    const remote = remoteOn(network)
    const h = harness(network)
    h.send({ v: 1, id: 0, op: 'hello', name: 'codec-lane', version: '1' })
    h.send({ v: 1, id: 1, op: 'app.open', protocol: '/spic/rpc/1.0.0' })
    await h.until(2)
    expect(h.received[1]).toEqual({ v: 1, id: 1, ok: true })

    remote.serve(async (): Promise<CanonicalValue> => ({ not: 'bytes' }))
    h.send({ v: 1, id: 2, op: 'app.request', protocol: '/spic/rpc/1.0.0', to: 'remote', body: new Uint8Array([1]) })
    await h.until(3)
    expect(h.received[2]).toMatchObject({ id: 2, ok: false, refusal: 'op-failed' })
    expect(String(h.received[2]?.['reason'])).toContain('replied with something other than bytes')

    remote.serve(async (): Promise<CanonicalValue> => {
      throw new Error('the photo would not decode')
    })
    h.send({ v: 1, id: 3, op: 'app.request', protocol: '/spic/rpc/1.0.0', to: 'remote', body: new Uint8Array([1]) })
    await h.until(4)
    expect(h.received[3]).toMatchObject({ id: 3, ok: false, refusal: 'op-failed' })
    expect(String(h.received[3]?.['reason'])).toContain('the remote app failed: the photo would not decode')
  })

  it(`[probe APP-02/concurrency] holds ${HOST_RUNTIME_MAX_IN_FLIGHT} unanswered app requests and answers one more by name`, async () => {
    const network = new MemoryNetwork()
    const remote = remoteOn(network)
    const h = harness(network)
    h.send({ v: 1, id: 0, op: 'hello', name: 'codec-lane', version: '1' })
    h.send({ v: 1, id: 1, op: 'app.open', protocol: '/spic/rpc/1.0.0' })
    h.send({ v: 1, id: 2, op: 'app.serve', protocol: '/spic/rpc/1.0.0' })
    await h.until(3)
    const waiting = Array.from({ length: HOST_RUNTIME_MAX_IN_FLIGHT }, (_, i) =>
      remote.request('host', new Uint8Array([i])).then(
        () => 'answered',
        () => 'failed',
      ),
    )
    await h.until(3 + HOST_RUNTIME_MAX_IN_FLIGHT)
    expect(h.received.slice(3).every((m) => m['event'] === 'app.incoming')).toBe(true)
    // One more, while all of them wait on the runtime: answered at once, by name.
    expect(await remote.request('host', new Uint8Array([0xff]))).toEqual({
      error: `the runtime has ${HOST_RUNTIME_MAX_IN_FLIGHT} app requests unanswered`,
    })
    // Answering one frees its place.
    const first = h.received[3]
    h.send({ v: 1, id: 3, op: 'app.reply', incomingId: first?.['incomingId'], body: new Uint8Array([1]) })
    expect(await waiting[0]).toBe('answered')
    // Left unanswered; the endpoints close after the case, which rejects it.
    void remote.request('host', new Uint8Array([0xfe])).catch(() => {})
    await h.until(5 + HOST_RUNTIME_MAX_IN_FLIGHT)
    expect(h.received.at(-1)).toMatchObject({ event: 'app.incoming' })
  })

  it('fails an app request the runtime does not answer in time, and its late reply finds nothing', async () => {
    const network = new MemoryNetwork()
    const remote = remoteOn(network, 10 * DEFAULT_RPC_TIMEOUT_MS)
    const h = harness(network)
    h.send({ v: 1, id: 0, op: 'hello', name: 'codec-lane', version: '1' })
    h.send({ v: 1, id: 1, op: 'app.open', protocol: '/spic/rpc/1.0.0' })
    h.send({ v: 1, id: 2, op: 'app.serve', protocol: '/spic/rpc/1.0.0' })
    await h.until(3)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const asked = remote.request('host', new Uint8Array([5]))
    await h.until(4)
    const incomingId = h.received[3]?.['incomingId']
    vi.advanceTimersByTime(DEFAULT_RPC_TIMEOUT_MS - 1)
    vi.advanceTimersByTime(1)
    expect(await asked).toEqual({ error: 'the runtime did not answer in time' })
    vi.useRealTimers()
    h.send({ v: 1, id: 3, op: 'app.reply', incomingId, body: new Uint8Array([1]) })
    await h.until(5)
    expect(h.received[4]).toMatchObject({ id: 3, ok: false, refusal: 'op-failed' })
    expect(String(h.received[4]?.['reason'])).toContain('no unanswered app request')
  })

  it('closes when the runtime closes its end, so a waiting app request is answered at once', async (ctx) => {
    if (!(await closeEventFires())) {
      // Measured 2026-11-22: none of the browser lane's three engines fires `close` on a port,
      // so this case runs in the node lane only. Page code calls `close()` in a page.
      ctx.skip()
      return
    }
    const network = new MemoryNetwork()
    const remote = remoteOn(network)
    const h = harness(network)
    h.send({ v: 1, id: 0, op: 'hello', name: 'codec-lane', version: '1' })
    h.send({ v: 1, id: 1, op: 'app.open', protocol: '/spic/rpc/1.0.0' })
    h.send({ v: 1, id: 2, op: 'app.serve', protocol: '/spic/rpc/1.0.0' })
    await h.until(3)
    const asked = remote.request('host', new Uint8Array([9]))
    await h.until(4)
    const startedAt = Date.now()
    h.runtimePort.close()
    expect(await asked).toEqual({ error: 'the host runtime closed' })
    expect(Date.now() - startedAt).toBeLessThan(2_000)
    // The fake node's release is a no-op, so the endpoint stays and the closed host's handler
    // refuses by name. A real node releases the id (47-GAPS B10, `host-runtime.node.test.ts`).
    expect(await remote.request('host', new Uint8Array([10]))).toEqual({ error: 'the host runtime closed' })
  })
})

