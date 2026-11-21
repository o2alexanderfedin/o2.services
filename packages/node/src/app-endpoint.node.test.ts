import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { encodeCanonical } from '@o2/core'
import type { CanonicalValue } from '@o2/core'
import { AppProtocolRefusedError } from '@o2/libp2p'
import { encodeRequest, parseResponse } from '@o2/net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
// Test-only relative import, the same one `execution-deadline.node.test.ts` takes.
import { MODULE_ECHOES_INPUT } from '../../core/src/executor/fixtures.ts'
import { FabricNode } from './fabric-node.ts'

/**
 * APP-01 (o2 #60), the node half: an app gets its own protocol id beside the fabric's.
 *
 * Before this, an app had one way to talk to a peer, `node.rpc.serve(...)`, and that call
 * replaces the endpoint's only handler. The fabric's exec, block fetch and enrolment answer
 * on that handler, so the app silently stopped the node serving the fabric. The cases below
 * hold #60's node-side acceptance criteria at real `FabricNode`s on loopback, started the
 * way `execution-deadline.node.test.ts` starts its pair.
 */

/** The photo app's protocol id, from o2alexanderfedin/photo-compression#19. */
const APP = '/spic/rpc/1.0.0'

let workdir: string
const running: FabricNode[] = []

beforeEach(async () => {
  workdir = await mkdtemp(join(tmpdir(), 'o2-app-endpoint-'))
})

afterEach(async () => {
  await Promise.all(running.splice(0).map((node) => node.stop().catch(() => {})))
  await rm(workdir, { recursive: true, force: true })
})

async function startNode(name: string, extra: Record<string, unknown> = {}): Promise<FabricNode> {
  const node = await FabricNode.start({
    relayAdmission: 'admits-any-peer',
    startReporting: 'reports-its-own-start',
    blockstoreDir: join(workdir, name),
    listen: ['/ip4/127.0.0.1/tcp/0'],
    // DET-03: the fabric exec below runs an unsigned fixture module, and the subject here
    // is that the fabric keeps executing beside an app endpoint, not artifact provenance.
    trustAnchors: 'runs-unsigned-artifacts',
    ...extra,
  })
  running.push(node)
  return node
}

/** One fabric exec from `from` to `to` over `node.rpc`, the path an app used to displace. */
async function fabricExec(from: FabricNode, to: FabricNode): Promise<boolean> {
  // The module echoes its input, and the executor requires DAG-CBOR output, so the input is
  // a canonical encoding.
  const input = encodeCanonical({ shard: 'beside-an-app' })
  if (!input.ok) throw new Error('fixture input does not encode')
  const moduleCid = await from.store.put(MODULE_ECHOES_INPUT)
  const inputCid = await from.store.put(input.bytes)
  const reply = parseResponse(
    await from.rpc.request(
      to.peerId,
      encodeRequest({
        kind: 'exec',
        task: { moduleCid, inputCid, partitionIndex: 0, partitionCount: 1, label: 'public' },
      }),
    ),
  )
  return reply?.kind === 'exec' && reply.outcome.ok
}

/** The byte length of the reply frame `RpcEndpoint` sends for request `id`. */
function replyFrameBytes(id: number, body: CanonicalValue): number {
  const encoded = encodeCanonical({ k: 'res', id, body })
  if (!encoded.ok) throw new Error('reply frame does not encode')
  return encoded.bytes.byteLength
}

describe('APP-01 - an app endpoint beside the fabric (o2 #60)', () => {
  it('carries one app request on its own protocol id, and the fabric still executes beside it', async () => {
    const [a, b] = await Promise.all([startNode('a'), startNode('b')])
    await b.dial(a.multiaddrs[0]!)

    const served = await a.openAppEndpoint(APP)
    const asking = await b.openAppEndpoint(APP)
    // The endpoint is the app's own, never the fabric's one under another name.
    expect(served).not.toBe(a.rpc)
    expect(asking).not.toBe(b.rpc)

    let handled = 0
    served.serve(async (_from, body) => {
      handled += 1
      return body
    })

    // An odd size on purpose: A's manifest also holds fabric frames to B, so the entry is
    // identified by the exact length of this one reply frame and not by its destination.
    const body: CanonicalValue = { echo: new Uint8Array(1237).fill(0x5a) }
    const reply = await asking.request(a.peerId, body)
    expect(reply).toEqual(body)
    expect(handled).toBe(1)

    // The app's outbound reply is in A's ONE manifest. B's endpoint is fresh, so its first
    // request carries id 1, and A's reply frame is `{k:'res', id:1, body}`.
    expect(a.egress.manifest.entries).toContainEqual({ to: b.peerId, bytes: replyFrameBytes(1, body) })

    // The fabric handler was not displaced: an exec over `node.rpc` still runs.
    expect(await fabricExec(b, a)).toBe(true)
  }, 60_000)

  it('refuses any /o2/ protocol id by name, before a transport is started for it', async () => {
    const [a, b] = await Promise.all([startNode('a'), startNode('b')])
    await b.dial(a.multiaddrs[0]!)
    const before = [...a.libp2p.getProtocols()].sort()

    for (const id of ['/o2/rpc/1.0.0', '/o2/anything']) {
      const refusal = await a.openAppEndpoint(id).then(
        () => null,
        (cause: unknown) => cause,
      )
      expect(refusal).toBeInstanceOf(AppProtocolRefusedError)
      expect((refusal as AppProtocolRefusedError).protocol).toBe(id)
      expect((refusal as Error).message).toContain(id)
    }

    // Nothing was registered, and the fabric's own registration is the one still serving.
    expect([...a.libp2p.getProtocols()].sort()).toEqual(before)
    expect(a.libp2p.getProtocols()).not.toContain('/o2/anything')
    expect(await fabricExec(b, a)).toBe(true)
  }, 60_000)

  it('opens one endpoint per protocol id per node, and refuses a second by name', async () => {
    const a = await startNode('a')
    await a.openAppEndpoint(APP)
    const second = await a.openAppEndpoint(APP).then(
      () => null,
      (cause: unknown) => cause,
    )
    expect(second).toBeInstanceOf(AppProtocolRefusedError)
    expect((second as AppProtocolRefusedError).protocol).toBe(APP)
  }, 60_000)
})
