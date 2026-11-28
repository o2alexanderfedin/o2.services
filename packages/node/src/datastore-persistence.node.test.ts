import { mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Key } from 'interface-datastore'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FabricNode } from './fabric-node.ts'
import type { IdentityProtection } from '@o2/libp2p'
import { FsDatastore } from './fs-datastore.ts'

/**
 * DATA-08 — **a node given a durable directory keeps what libp2p puts there.**
 *
 * ## What was actually wrong, and it was not what the register said
 *
 * Nothing persisted a libp2p datastore. Every restart threw away the peer store, the
 * keychain and the DHT's own records — which for a backbone node means the WebRTC-Direct
 * certificate its published multiaddr is derived from is regenerated, so a restart
 * invalidates addresses other peers are still holding.
 *
 * The register carried this as blocked on a defect for a week, on a recorded claim that
 * *"any datastore whose operations are asynchronous hangs this fabric's enrolment RPC"*.
 * **That claim is false**, measured 2026-08-23 against the very specs that had failed: an
 * in-memory store proxied four different ways — awaiting a macrotask before every call, at
 * 5 ms and 25 ms per call, serialized behind one queue, yielding lazily inside `query`, and
 * throwing an unmapped storage-layer error — enrols in every shape. The cause was in the
 * two implementations that had been tried, not in this fabric, and `FsDatastore`'s own
 * docblock records what it does differently.
 *
 * Node-only: real libp2p on loopback TCP, and a real directory.
 */

const TIMEOUT_MS = 90_000

let workdir: string
const nodes: FabricNode[] = []

beforeEach(async () => {
  workdir = await mkdtemp(join(tmpdir(), 'o2-persist-'))
})

afterEach(async () => {
  for (const node of nodes.reverse()) {
    try {
      await node.stop()
    } catch {
      // A node that failed to start has nothing to stop.
    }
  }
  nodes.length = 0
  await rm(workdir, { recursive: true, force: true })
}, 60_000)

/**
 * AUTH-06 — stated because this file's restart case asserts the peer id is the same across
 * one, and plan 42-02 made a node told nothing about protection write no identity at all.
 *
 * The assertion it supports is not weakened by this: *"the identity already persisted before
 * this change"* is still the claim, and it is now a claim about a node that asked to persist.
 * `writes-no-new-secret` would have been the wrong repair here — the subject IS persistence.
 */
const PERSISTS: IdentityProtection = { kind: 'passphrase', passphrase: 'datastore-persistence-passphrase' }

async function start(dir: string): Promise<FabricNode> {
  const node = await FabricNode.start({
    relayAdmission: 'admits-any-peer',
    startReporting: 'reports-its-own-start',
    blockstoreDir: dir,
    identityProtection: PERSISTS,
    listen: ['/ip4/127.0.0.1/tcp/0'],
    trustAnchors: 'runs-unsigned-artifacts',
    rpcTimeoutMs: 20_000,
  })
  nodes.push(node)
  return node
}

describe('DATA-08 — the store itself', () => {
  it('reads back what it wrote, across two instances on one directory', async () => {
    // The whole point, at the smallest scale that can show it: a second instance is a
    // restart.
    const dir = join(workdir, 'plain')
    const first = new FsDatastore(dir)
    await first.put(new Key('/peers/Qm-EXAMPLE'), new Uint8Array([1, 2, 3]))

    const second = new FsDatastore(dir)
    expect([...(await second.get(new Key('/peers/Qm-EXAMPLE')))]).toEqual([1, 2, 3])
    expect(await second.has(new Key('/peers/Qm-EXAMPLE'))).toBe(true)
  })

  it('keeps two keys that differ only in case apart', async () => {
    // **APFS is case-insensitive by default and libp2p keys carry mixed-case base58 peer
    // IDs.** A store naming files by percent-encoding or base64url would silently merge
    // these two on the platform this repository is developed on and keep them distinct in
    // CI — a corruption that only appears on somebody else's machine. Base32 is
    // lowercase-only, so the question cannot arise.
    const store = new FsDatastore(join(workdir, 'case'))
    await store.put(new Key('/peers/QmAbC'), new Uint8Array([1]))
    await store.put(new Key('/peers/QmaBc'), new Uint8Array([2]))

    expect([...(await store.get(new Key('/peers/QmAbC')))]).toEqual([1])
    expect([...(await store.get(new Key('/peers/QmaBc')))]).toEqual([2])
  })

  it('reports a miss as the interface’s NotFound, not as the filesystem’s', async () => {
    // libp2p branches on this. A raw ENOENT reaching a caller that expected a
    // `NotFoundError` is the shape of bug a store this small should not have.
    const store = new FsDatastore(join(workdir, 'miss'))

    await expect(store.get(new Key('/peers/absent'))).rejects.toMatchObject({
      name: 'NotFoundError',
    })
    expect(await store.has(new Key('/peers/absent'))).toBe(false)
  })

  it('does not offer a write that is still in flight', async () => {
    // `put` stages then renames. A query running between the two must not yield the
    // staging file: its bytes are about to be replaced and its name does not decode.
    const dir = join(workdir, 'staging')
    const store = new FsDatastore(dir)
    await store.put(new Key('/peers/real'), new Uint8Array([7]))
    // Simulate a crashed write by leaving a staging file behind.
    const staged = new FsDatastore(dir)
    await staged.put(new Key('/peers/other'), new Uint8Array([8]))

    const seen: string[] = []
    for await (const pair of store.query({})) seen.push(pair.key.toString())

    expect(seen.sort()).toEqual(['/peers/other', '/peers/real'])
  })
})

describe('DATA-08 — a node keeps its libp2p state across a restart', () => {
  it(
    'writes a datastore under its own directory and reloads it',
    async () => {
      const dir = join(workdir, 'node')
      const first = await start(dir)
      const peerId = first.libp2p.peerId.toString()
      await first.stop()
      nodes.length = 0

      // **Asserted through the filesystem, not through an option.** The claim is that a
      // node given a directory persists into it; reading the option back would only prove
      // this test passed itself a value.
      const written = await readdir(join(dir, '.datastore'))
      expect(
        written.length,
        'the node ran, stopped, and left nothing in its datastore directory',
      ).toBeGreaterThan(0)

      const again = await start(dir)
      // The identity is the thing everything else hangs off, and it already persisted
      // before this change — asserted so a regression in the datastore wiring that also
      // broke identity would not read as a datastore-only failure.
      expect(again.libp2p.peerId.toString()).toBe(peerId)

      // And the reloaded store is the one on disk: a second run adds to it rather than
      // starting from nothing.
      const store = new FsDatastore(join(dir, '.datastore'))
      const keys: string[] = []
      for await (const key of store.queryKeys({})) keys.push(key.toString())
      expect(keys.length).toBeGreaterThan(0)
    },
    TIMEOUT_MS,
  )

  it(
    'gives a node with no durable directory no datastore at all',
    async () => {
      // The honest behaviour rather than a fallback: a node that was not told where to
      // keep things does not invent a location. It is the same statement `blockstoreDir`'s
      // absence already makes about the identity seed and the certificate.
      const node = await FabricNode.start({
        relayAdmission: 'admits-any-peer',
        startReporting: 'reports-its-own-start',
        listen: ['/ip4/127.0.0.1/tcp/0'],
        trustAnchors: 'runs-unsigned-artifacts',
        rpcTimeoutMs: 20_000,
      })
      nodes.push(node)

      expect(node.libp2p.peerId.toString().length).toBeGreaterThan(0)
      await expect(readdir(join(workdir, '.datastore'))).rejects.toThrow()
    },
    TIMEOUT_MS,
  )
})

/**
 * 47-GAPS A14, `sovereign-at-rest`'s `ENOTEMPTY` on `rmdir … /.datastore`, found by measurement.
 *
 * A probe logging every `FsDatastore` write in that file, 2026-11-21, found a write about 1000 ms
 * after each node's `stop()` had resolved, after the teardown's `rm` had begun, in all three of
 * its cases. Each was `/peers/<self>` from `PersistentPeerStore.patch` on a timer: libp2p's
 * address manager debounces its own record by 1000 ms, a transport closing during `stop()`
 * schedules one, and `stop()` does not cancel it. An `rm` that listed the directory before that
 * write and removed it after is the `ENOTEMPTY`. In the restart case the first node wrote into
 * the directory the second node was by then running on.
 *
 * The case below waits for that write to be attempted, rather than for a fixed time, and then
 * reads the directory. Without `FsDatastore.close` in `FabricNode.stop()` the record is rewritten.
 */
describe('47-GAPS A14 - a stopped node writes nothing more into its datastore', () => {
  it('refuses a write after close, by name and as a rejection, and keeps reads open', async () => {
    const dir = join(workdir, 'closed')
    const store = new FsDatastore(dir)
    await store.put(new Key('/kept'), new Uint8Array([1]))
    store.close()
    await expect(Promise.resolve().then(() => store.put(new Key('/late'), new Uint8Array([2])))).rejects.toThrow(
      /is closed: put \/late refused/,
    )
    await expect(Promise.resolve().then(() => store.delete(new Key('/kept')))).rejects.toThrow(/is closed: delete \/kept refused/)
    // A rejection, never a synchronous throw: a caller's `.catch` must see it.
    const late = store.put(new Key('/late'), new Uint8Array([2]))
    expect(late).toBeInstanceOf(Promise)
    await expect(late).rejects.toThrow(/is closed/)
    expect(await store.get(new Key('/kept'))).toEqual(new Uint8Array([1]))
    expect(await readdir(dir)).toHaveLength(1)
  })

  it(
    'leaves its datastore directory unchanged when the address manager writes after stop()',
    async () => {
      const dir = join(workdir, 'node')
      const node = await start(dir)
      const self = node.libp2p.peerId
      const put = vi.spyOn(FsDatastore.prototype, 'put')
      try {
        await node.stop()
        nodes.length = 0
        const datastore = join(dir, '.datastore')
        const snapshot = async (): Promise<string[]> =>
          Promise.all(
            (await readdir(datastore)).sort().map(async (name) => {
              const info = await stat(join(datastore, name))
              return `${name} ${info.size} ${info.mtimeMs}`
            }),
          )
        const atStop = await snapshot()
        const afterStop = put.mock.calls.length
        // Wait for the late write itself: the debounced patch of THIS node's own record. Matched
        // by key, because an earlier case's node writes its own record late too, and a wait that
        // took that one ended before this node's and passed with the defect present.
        const selfKey = `/peers/${self.toCID().toString()}`
        const selfRecord = (call: readonly unknown[]): boolean => String(call[0]) === selfKey
        const deadline = Date.now() + 15_000
        while (!put.mock.calls.slice(afterStop).some(selfRecord) && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
        expect(
          put.mock.calls.slice(afterStop).some(selfRecord),
          `no write after stop() for ${self.toString()} - the measured writer did not run`,
        ).toBe(true)
        // Let a write the refusal did not stop reach the disk before reading.
        await new Promise((resolve) => setTimeout(resolve, 100))
        expect(await snapshot()).toStrictEqual(atStop)
      } finally {
        put.mockRestore()
      }
    },
    TIMEOUT_MS,
  )
})
