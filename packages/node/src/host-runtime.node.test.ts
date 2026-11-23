import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { verifyChain } from '@o2/core'
import { HostRuntime } from '@o2/net'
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
    maxMessageBytes: node.transport.maxMessageBytes,
    blockstore: node.blockstore,
    recordIndex: node.recordIndex,
    verifyChain: (chain, options) => verifyChain(chain, { ...options, now: Date.now() }),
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

    const hello = await runtime.ask({ op: 'hello', name: 'o2-node-lane', version: '1' })
    expect(hello).toEqual({ v: 1, id: 0, ok: true, protocolVersion: 1 })
    expect(host.provider).toEqual({ name: 'o2-node-lane', version: '1' })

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
  })
})
