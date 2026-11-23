import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { delegate, encodeCanonical, toHex, verifyChain } from '@o2/core'
import type { CanonicalValue, NodeRecords } from '@o2/core'
import { SEED_BYTES } from '@o2/libp2p'
import { HostRuntime, blockCid } from '@o2/net'
import type { HostRuntimeNode } from '@o2/net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FabricNode } from './fabric-node.ts'

/**
 * APP-02 (o2 #61) at real `FabricNode`s: a runtime that holds only one end of a
 * `MessageChannel` uses the node through the host-runtime protocol, and nothing else.
 *
 * Trusted test code plays the page: it builds the {@link HostRuntimeNode} capability object from
 * a started node, exactly as page code would, and opens a `HostRuntime` on one port. The test
 * then holds the other port and acts as the runtime, sending only protocol messages.
 */

/** The photo app's protocol id, from o2alexanderfedin/photo-compression#19. */
const APP = '/spic/rpc/1.0.0'

/** A's owner seed. It is the needle the secret scan looks for in every reply. */
const USER_SEED = new Uint8Array(SEED_BYTES).fill(0x3c)

let workdir: string
const running: FabricNode[] = []
const hosts: HostRuntime[] = []
const ports: MessagePort[] = []

beforeEach(async () => {
  workdir = await mkdtemp(join(tmpdir(), 'o2-host-runtime-'))
})

afterEach(async () => {
  for (const host of hosts.splice(0)) host.close()
  for (const port of ports.splice(0)) port.close()
  await Promise.all(running.splice(0).map((node) => node.stop().catch(() => {})))
  await rm(workdir, { recursive: true, force: true })
})

async function startNode(name: string, extra: Record<string, unknown> = {}): Promise<FabricNode> {
  const node = await FabricNode.start({
    relayAdmission: 'admits-any-peer',
    startReporting: 'reports-its-own-start',
    blockstoreDir: join(workdir, name),
    listen: ['/ip4/127.0.0.1/tcp/0'],
    trustAnchors: 'runs-unsigned-artifacts',
    ...extra,
  })
  running.push(node)
  return node
}

/** What trusted page code hands the host: the node's capabilities, never its keys. */
function capabilitiesOf(node: FabricNode): HostRuntimeNode {
  return {
    peerId: node.peerId,
    nodeKey: node.nodeKey,
    ownerKey: node.certificate?.userKey ?? null,
    openAppEndpoint: (protocol) => node.openAppEndpoint(protocol),
    releaseAppEndpoint: (protocol) => node.releaseAppEndpoint(protocol),
    maxMessageBytes: node.transport.maxMessageBytes,
    blockstore: node.blockstore,
    sovereignCids: node.sovereignCids,
    egress: node.egress,
    recordIndex: node.recordIndex,
    verifyChain: (chain, options) => verifyChain(chain, { ...options, now: Date.now() }),
    hostedRuntimes: node.hostedRuntimes,
  }
}

/** A message the host posted: a reply (with `id`) or an event (with `event`). */
type Posted = { readonly [k: string]: unknown }

/** The runtime's side of the port: send a request, await the reply with its id. */
class Runtime {
  readonly replies: Posted[] = []
  readonly events: Posted[] = []
  readonly #port: MessagePort
  readonly #waiting = new Map<number, (reply: Posted) => void>()
  readonly #eventWaiters: Array<() => void> = []
  #nextId = 0

  constructor(port: MessagePort) {
    this.#port = port
    port.addEventListener('message', (event: MessageEvent) => {
      const message = event.data as Posted
      if (typeof message['event'] === 'string') {
        this.events.push(message)
        for (const wake of this.#eventWaiters.splice(0)) wake()
        return
      }
      this.replies.push(message)
      const id = message['id']
      if (typeof id === 'number') {
        const wake = this.#waiting.get(id)
        this.#waiting.delete(id)
        wake?.(message)
      }
    })
    port.start()
  }

  /** Send `fields` with a fresh id and `v: 1`; resolve with the reply to that id. */
  ask(fields: { readonly [k: string]: unknown }, transfer: Transferable[] = []): Promise<Posted> {
    const id = this.#nextId++
    return this.raw({ v: 1, id, ...fields }, transfer)
  }

  /** Send exactly `message`; resolve with the reply to its `id`. */
  raw(message: { readonly [k: string]: unknown }, transfer: Transferable[] = []): Promise<Posted> {
    const id = message['id'] as number
    const reply = new Promise<Posted>((resolve) => this.#waiting.set(id, resolve))
    this.#port.postMessage(message, transfer)
    return reply
  }

  async nextEvent(name: string, timeoutMs = 20_000): Promise<Posted> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const found = this.events.find((event) => event['event'] === name)
      if (found !== undefined) {
        this.events.splice(this.events.indexOf(found), 1)
        return found
      }
      const left = deadline - Date.now()
      if (left <= 0) throw new Error(`timed out waiting for event ${name}`)
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, left)
        this.#eventWaiters.push(() => {
          clearTimeout(timer)
          resolve()
        })
      })
    }
  }
}

/** Open a host on `node` and hand back the runtime's end. */
function open(node: FabricNode): { readonly host: HostRuntime; readonly runtime: Runtime } {
  const channel = new MessageChannel()
  ports.push(channel.port1, channel.port2)
  const host = new HostRuntime(capabilitiesOf(node), channel.port1)
  hosts.push(host)
  return { host, runtime: new Runtime(channel.port2) }
}

describe('APP-02 - #61 acceptance criteria against a real FabricNode', () => {
  it('answers hello and then whoami with the node identity, and records the provider', async () => {
    const a = await startNode('a')
    const { host, runtime } = open(a)
    expect(host.provider).toBeNull()
    expect(a.hostedRuntimes.providers).toEqual([])

    const hello = await runtime.ask({ op: 'hello', name: 'o2-node-lane', version: '1' })
    expect(hello).toEqual({ v: 1, id: 0, ok: true, protocolVersion: 1 })
    expect(host.provider).toEqual({ name: 'o2-node-lane', version: '1' })
    // #61 rule 3: the node's own record of the runtimes it hosts, which its operator reads.
    expect(a.hostedRuntimes.providers).toEqual([{ name: 'o2-node-lane', version: '1' }])

    const who = await runtime.ask({ op: 'whoami' })
    expect(who).toEqual({ v: 1, id: 1, ok: true, peerId: a.peerId, nodeKey: a.nodeKey, ownerKey: null })
  })

  it('refuses any request before hello, by name, and records nothing', async () => {
    const a = await startNode('a')
    const { host, runtime } = open(a)
    const before = await runtime.ask({ op: 'whoami' })
    expect(before['ok']).toBe(false)
    expect(before['refusal']).toBe('hello-required')
    expect(before['peerId']).toBeUndefined()
    expect(host.provider).toBeNull()
    expect(a.hostedRuntimes.providers).toEqual([])
  })

  it('carries app request and response both ways through the port, and the runtime frame is in the manifest', async () => {
    const { a, b } = await enrolledPair()
    const { runtime } = open(a)
    await hello(runtime)

    // B answers on the same app id with its own endpoint, as a remote app would.
    const atB = await b.openAppEndpoint(APP)
    let servedAtB = 0
    atB.serve(async (_from, body) => {
      servedAtB += 1
      return Uint8Array.from((body as Uint8Array).toReversed())
    })

    expect(await runtime.ask({ op: 'app.open', protocol: APP })).toEqual({ v: 1, id: 1, ok: true })
    // An odd size on purpose, so the manifest entry is identified by its exact length.
    const body = new Uint8Array(1237).map((_, i) => i % 251)
    const asked = await runtime.ask({ op: 'app.request', protocol: APP, to: b.peerId, body })
    expect(asked['ok']).toBe(true)
    expect([...(asked['body'] as Uint8Array)]).toEqual([...body].reverse())
    expect(servedAtB).toBe(1)
    // CAP-04 / T-47-36: the frame the runtime sent left through A's one egress tap.
    expect(a.egress.manifest.entries).toContainEqual({ to: b.peerId, bytes: requestFrameBytes(1, body) })

    // The other way: B asks A's app id, the runtime gets it as an event and answers it.
    expect(await runtime.ask({ op: 'app.serve', protocol: APP })).toMatchObject({ ok: true })
    const question = new Uint8Array([7, 7, 7])
    const answerAtB = atB.request(a.peerId, question)
    const incoming = await runtime.nextEvent('app.incoming')
    expect(incoming).toMatchObject({ v: 1, event: 'app.incoming', protocol: APP, from: b.peerId })
    expect([...(incoming['body'] as Uint8Array)]).toEqual([7, 7, 7])
    const replied = await runtime.ask({ op: 'app.reply', incomingId: incoming['incomingId'], body: new Uint8Array([42]) })
    expect(replied).toMatchObject({ ok: true })
    expect([...((await answerAtB) as Uint8Array)]).toEqual([42])

    assertNoSecretIn(runtime)
  }, 90_000)

  it('[probe APP-02/boundary] refuses an app body over the node message bound by name, and sends nothing', async () => {
    const { a, b } = await enrolledPair()
    const { runtime } = open(a)
    await hello(runtime)
    const atB = await b.openAppEndpoint(APP)
    let servedAtB = 0
    atB.serve(async (_from, body) => {
      servedAtB += 1
      return body
    })
    await runtime.ask({ op: 'app.open', protocol: APP })
    const bound = a.transport.maxMessageBytes
    const before = a.egress.manifest.entries.length
    const over = await runtime.ask({ op: 'app.request', protocol: APP, to: b.peerId, body: new Uint8Array(bound + 1) })
    expect(over).toMatchObject({ ok: false, refusal: 'body-too-large' })
    expect(a.egress.manifest.entries.length).toBe(before)
    expect(servedAtB).toBe(0)
    // A body AT the bound passes the host's check; its frame is over the bound, so B's
    // transport resets the stream before reading the body, and the runtime reads that by name,
    // not a timeout. Observed: `... send-failed: rpc send to <B> failed: <B> reset the stream
    // carrying a 8388629-byte framed message before accepting it`.
    const at = await runtime.ask({ op: 'app.request', protocol: APP, to: b.peerId, body: new Uint8Array(bound) })
    expect(at).toMatchObject({ ok: false, refusal: 'op-failed' })
    expect(String(at['reason'])).toContain('framed message before accepting it')
    expect(servedAtB).toBe(0)
    // An app id the port never opened is refused by name, not timed out.
    const unopened = await runtime.ask({ op: 'app.request', protocol: '/other/1.0.0', to: b.peerId, body: new Uint8Array(1) })
    expect(unopened).toMatchObject({ ok: false, refusal: 'app-not-open' })
    // The node's own refusal of a fabric id reaches the runtime by name.
    const fabric = await runtime.ask({ op: 'app.open', protocol: '/o2/rpc/2.0.0' })
    expect(fabric).toMatchObject({ ok: false, refusal: 'op-failed' })
    expect(String(fabric['reason'])).toContain('/o2/')
  }, 90_000)

  it('puts and gets a block, finds its provider and records from a second node, and verifies a chain', async () => {
    const { a, b } = await enrolledPair()
    const atA = open(a).runtime
    await hello(atA)

    const bytes = new TextEncoder().encode('a block a runtime put through the port, 47-14')
    const put = await atA.ask({ op: 'block.put', bytes })
    const expected = (await blockCid(bytes)).toString()
    expect(put).toEqual({ v: 1, id: 1, ok: true, cid: expected })
    const got = await atA.ask({ op: 'block.get', cid: expected })
    expect([...(got['bytes'] as Uint8Array)]).toEqual([...bytes])
    // [probe APP-02/empty] zero bytes, into the node's real store, and back.
    const emptyCid = (await blockCid(new Uint8Array(0))).toString()
    expect(await atA.ask({ op: 'block.put', bytes: new Uint8Array(0) })).toMatchObject({ ok: true, cid: emptyCid })
    expect(await a.store.has((await blockCid(new Uint8Array(0))))).toBe(true)
    const emptyBack = await atA.ask({ op: 'block.get', cid: emptyCid })
    expect((emptyBack['bytes'] as Uint8Array).byteLength).toBe(0)

    // Discovery is asked from B's port: a node's asking index excludes the node itself
    // (`DhtRecordIndexOptions.self`), so A's own runtime would never list A.
    const atB = open(b).runtime
    await hello(atB)
    const providers = await atB.ask({ op: 'providers', cid: expected })
    expect(providers['ok']).toBe(true)
    expect(providers['nodeKeys']).toContain(a.nodeKey)
    const records = await atB.ask({ op: 'recordsFor', nodeKey: a.nodeKey })
    expect(records['ok']).toBe(true)
    expect((records['records'] as NodeRecords).certificate.nodeKey).toBe(a.nodeKey)

    // whoami names the owner; a chain from that owner to this node verifies, an empty one does not.
    const who = await atA.ask({ op: 'whoami' })
    // Scanned before anything reads the reply, so a leak through whoami is named as one.
    assertNoSecretIn(atA)
    expect(who['ownerKey']).toBe(a.certificate?.userKey)
    const chain = [
      delegate(USER_SEED, {
        audience: a.nodeKey,
        ownerId: 'photo-owner',
        abilities: ['read'],
        expiresAt: Date.now() + 60_000,
      }),
    ]
    const base = { ownerKey: who['ownerKey'], ownerId: 'photo-owner', audience: a.nodeKey, ability: 'read' }
    const good = await atA.ask({ op: 'verifyChain', chain, ...base })
    expect(good['verdict']).toMatchObject({ ok: true, audience: a.nodeKey })
    const empty = await atA.ask({ op: 'verifyChain', chain: [], ...base })
    expect(empty['verdict']).toMatchObject({ ok: false, failure: { kind: 'empty-chain' } })

    // 47-19: page code attached no reach session here, so a fetch is refused as not granted, in
    // the one text a guest reads (47-GAPS B12). `reach-fetch.node.test.ts` holds the granted path.
    const request = encodeCanonical({ url: 'https://example.org/', method: 'GET', headers: {}, body: new Uint8Array() })
    if (!request.ok) throw new Error('fixture did not encode')
    expect(await atA.ask({ op: 'fetch', request: request.bytes })).toMatchObject({
      ok: false,
      refusal: 'refused-by-node',
      reason: `refused-by-node: network reach not granted on ${a.peerId}`,
    })

    assertNoSecretIn(atA)
    assertNoSecretIn(atB)
  }, 90_000)

  it('[47-REVIEW CR-01] refuses block.get of a sovereign block by name, and of every block on a node that forgets sovereignty', async () => {
    const a = await startNode('a')
    const { runtime } = open(a)
    await hello(runtime)
    const bytes = new TextEncoder().encode('an owner block a runtime must never read, 47-REVIEW CR-01')
    const put = await runtime.ask({ op: 'block.put', bytes })
    const cid = String(put['cid'])
    // The control: the same block, not yet sovereign, is read back.
    expect([...((await runtime.ask({ op: 'block.get', cid }))['bytes'] as Uint8Array)]).toEqual([...bytes])
    if (a.sovereignCids === 'forgets-sovereignty-between-jobs') throw new Error('fixture: a has a blockstoreDir')
    await a.sovereignCids.add(cid)
    const refused = await runtime.ask({ op: 'block.get', cid })
    expect(refused).toMatchObject({ ok: false, refusal: 'refused-by-node' })
    expect(refused['bytes']).toBeUndefined()
    expect(String(refused['reason'])).toBe(`refused-by-node: egress refused: ${cid} on ${a.peerId}`)
    // No sovereign byte is in any reply the runtime received.
    const needle = new TextDecoder().decode(bytes)
    const replies = runtime.replies.slice(-1)
    expect(JSON.stringify(replies)).not.toContain(needle)

    // The live half (47-REVIEW CR-01, as the peer branch's `refusedReason`): bytes under a
    // running sovereign task's hold are refused while the hold lasts, though not durably recorded.
    const held = new TextEncoder().encode('bytes a running sovereign task holds, 47-REVIEW CR-01')
    const heldCid = String((await runtime.ask({ op: 'block.put', bytes: held }))['cid'])
    const hold = a.egress.guard('a running sovereign task', held)
    const live = await runtime.ask({ op: 'block.get', cid: heldCid })
    expect(live).toMatchObject({ ok: false, refusal: 'refused-by-node' })
    expect(String(live['reason'])).toBe(`refused-by-node: egress refused: ${heldCid} on ${a.peerId}`)
    hold.release()
    // The control: the hold released, the same block is read back.
    expect([...((await runtime.ask({ op: 'block.get', cid: heldCid }))['bytes'] as Uint8Array)]).toEqual([...held])

    // A node with no durable sovereign set cannot tell, so it refuses every block by the same text.
    const forgets = await startNode('forgets', { blockstoreDir: undefined })
    expect(forgets.sovereignCids).toBe('forgets-sovereignty-between-jobs')
    const atForgets = open(forgets).runtime
    await hello(atForgets)
    const plain = await atForgets.ask({ op: 'block.put', bytes })
    const plainCid = String(plain['cid'])
    const blind = await atForgets.ask({ op: 'block.get', cid: plainCid })
    expect(blind).toMatchObject({ ok: false, refusal: 'refused-by-node' })
    expect(String(blind['reason'])).toBe(`refused-by-node: egress refused: ${plainCid} on ${forgets.peerId}`)
  })

  it('on close, refuses an outstanding app request, settles an unanswered incoming one, and sends stop', async () => {
    const { a, b } = await enrolledPair()
    const { host, runtime } = open(a)
    await hello(runtime)
    const atB = await b.openAppEndpoint(APP)
    // B never answers, so the runtime's request stays outstanding.
    atB.serve(() => new Promise<CanonicalValue>(() => {}))
    await runtime.ask({ op: 'app.open', protocol: APP })
    await runtime.ask({ op: 'app.serve', protocol: APP })
    const outstanding = runtime.ask({ op: 'app.request', protocol: APP, to: b.peerId, body: new Uint8Array([1]) })
    // And B asks A's app, which the runtime never answers.
    const unanswered = atB.request(a.peerId, new Uint8Array([2]))
    await runtime.nextEvent('app.incoming')

    const closedAt = Date.now()
    const released = host.close()
    expect(await outstanding).toMatchObject({ ok: false, refusal: 'closed' })
    await runtime.nextEvent('stop')
    // B is answered by name at once, not after its 30 s timeout.
    expect(await unanswered).toEqual({ error: 'the host runtime closed' })
    expect(Date.now() - closedAt).toBeLessThan(10_000)
    // 47-GAPS B10: and then the id is given back, after that reply went out.
    expect(host.close()).toBe(released)
    await released
    const releasedMs = Date.now() - closedAt
    expect(a.libp2p.getProtocols()).not.toContain(APP)
    expect(releasedMs).toBeLessThan(10_000)
    console.info(`47-GAPS B10 host close to released: ${releasedMs} ms`)
  }, 90_000)

  it('[B10] a second host on the same node opens the same app id after the first closes, and serves on it', async () => {
    const { a, b } = await enrolledPair()
    const atB = await b.openAppEndpoint(APP)
    const first = open(a)
    await hello(first.runtime)
    expect(await first.runtime.ask({ op: 'app.open', protocol: APP })).toMatchObject({ ok: true })
    // While the first host holds the id, a second is refused by name.
    const second = open(a)
    await hello(second.runtime)
    const held = await second.runtime.ask({ op: 'app.open', protocol: APP })
    expect(held).toMatchObject({ ok: false, refusal: 'op-failed' })
    expect(String(held['reason'])).toContain('already has an app endpoint')

    await first.host.close()
    expect(await second.runtime.ask({ op: 'app.open', protocol: APP })).toMatchObject({ ok: true })
    expect(await second.runtime.ask({ op: 'app.serve', protocol: APP })).toMatchObject({ ok: true })
    const answer = atB.request(a.peerId, new Uint8Array([9]))
    const incoming = await second.runtime.nextEvent('app.incoming')
    expect(incoming).toMatchObject({ protocol: APP, from: b.peerId })
    await second.runtime.ask({ op: 'app.reply', incomingId: incoming['incomingId'], body: new Uint8Array([10]) })
    expect([...((await answer) as Uint8Array)]).toEqual([10])
  }, 90_000)
})

/** B issues certificates and A enrols with it, so A has an owner and records to find. */
async function enrolledPair(): Promise<{ readonly a: FabricNode; readonly b: FabricNode }> {
  const b = await startNode('b', { issuesCertificates: 'issues-without-an-aggregate-budget' })
  const a = await startNode('a', { enrollment: { userPrivateKey: USER_SEED, providerAddr: b.multiaddrs[0]! } })
  expect(a.certificate, 'A enrolled without a certificate').not.toBeNull()
  return { a, b }
}

async function hello(runtime: Runtime): Promise<void> {
  const reply = await runtime.ask({ op: 'hello', name: 'o2-node-lane', version: '1' })
  expect(reply['ok']).toBe(true)
}

/** The byte length of the request frame an app endpoint sends for request `id`. */
function requestFrameBytes(id: number, body: CanonicalValue): number {
  const encoded = encodeCanonical({ k: 'req', id, body })
  if (!encoded.ok) throw new Error('request frame does not encode')
  return encoded.bytes.byteLength
}

/**
 * T-47-34: no reply or event carries A's owner seed, as bytes or as hex, nor a field named for
 * secret key material. The needle is the seed this test supplied, so a public key or a digest
 * of the same length cannot trip it.
 */
function assertNoSecretIn(runtime: Runtime): void {
  const seedHex = toHex(USER_SEED)
  const offences: string[] = []
  const walk = (value: unknown, path: string): void => {
    if (value instanceof Uint8Array) {
      if (value.byteLength === USER_SEED.byteLength && value.every((byte, i) => byte === USER_SEED[i])) {
        offences.push(`${path} is the seed`)
      }
      return
    }
    if (typeof value === 'string') {
      if (value.toLowerCase().includes(seedHex)) offences.push(`${path} holds the seed in hex`)
      return
    }
    if (value === null || typeof value !== 'object') return
    for (const [key, inner] of Object.entries(value)) {
      if (/secret|private|seed/i.test(key)) offences.push(`${path}.${key} names a secret`)
      walk(inner, `${path}.${key}`)
    }
  }
  const seen = [...runtime.replies, ...runtime.events]
  expect(seen.length).toBeGreaterThan(0)
  seen.forEach((message, i) => walk(message, `message[${i}]`))
  expect(offences).toEqual([])
}

