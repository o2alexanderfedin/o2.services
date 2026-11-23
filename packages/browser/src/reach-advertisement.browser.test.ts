import { ed25519 } from '@noble/curves/ed25519.js'
import { NETWORK_REACH_FEATURE, signName, toHex, verifyCapabilityRecord } from '@o2/core'
import type { NodeCertificate, NodeRecords, Task } from '@o2/core'
import { dhtKeyForNodeKey, generateSeed, identityFromSeed } from '@o2/libp2p'
import { decodeNodeRecords } from '@o2/net'
import { openDB } from 'idb'
import { afterEach, describe, expect, it } from 'vitest'
// Test-only relative import, the one `network-reach-composition.browser.test.ts` takes.
import { certificatePayload } from '../../core/src/enrollment.ts'
import { MODULE_FETCHES_ONCE } from '../../core/src/executor/fixtures.ts'
import { BrowserNode } from './browser-node.ts'
import { IDENTITY_STORE, IdbIdentityStore, SEED_KEY } from './idb-identity-store.ts'
import TaskExecutorWorker from './task-executor.worker.ts?worker'

/**
 * CAP-04 (47-17) on the browser tier: a tab publishes `network-reach` in its signed
 * `CapabilityRecord.features` exactly when it built a fetch service, by the Node tier's rule
 * (`fabric-node.node.test.ts`, "CAP-04 - a node advertises network reach exactly when it
 * offers it").
 *
 * **What "published" means here.** The browser lane starts no peer, so nobody can ask a tab
 * for its records over RPC. What a tab publishes is what its `RecordPublisher` puts into the
 * keyspace, and `kad-dht` stores that record locally before it reaches anybody
 * (`dht-registration.ts`, "Why publishing once is not publishing"). So the record is read back
 * from the tab's own DHT store under the key every peer reads it by, decoded with the codec
 * every peer decodes it with, and verified. That is the published value, not a field of the
 * object. It covers the publisher's call of `recordsFrom`. The serving index's call is the
 * same expression, and this file does not read it. **Corrected 2026-11-23 (47-23):** this
 * sentence said the serving index is read over RPC on the Node tier only. Since 47-24
 * (`b213a307`, 47-GAPS B13) a real tab's serving index is also read over RPC, in
 * `packages/node/src/host-runtime.e2e.test.ts` "[47-GAPS B13]", where a relay asks two tabs for
 * `records` and the `ownRecords` plant (ledger AD1b) turns it red.
 *
 * Each tab is also dispatched a declaring public task, so advertisement and refusal are read
 * off the SAME tab: a tab that publishes no feature refuses as `reach-not-offered` with its own
 * `why`, and the one that publishes it does not.
 *
 * The certificate is placed rather than enrolled for, as in
 * `network-reach-composition.browser.test.ts`'s `placeCertificate`, because the browser lane
 * can start no provider peer.
 */

const started: BrowserNode[] = []

afterEach(async () => {
  await Promise.all(
    started.splice(0).map(async (node) => {
      try {
        await node.stop()
      } catch {
        // A node that already failed is not worth failing teardown over.
      }
    }),
  )
})

const publisherPriv = new Uint8Array(32).fill(47)
const publisherPub = toHex(ed25519.getPublicKey(publisherPriv))
const REACH_HOST = 'reach.o2.test'
let seq = 0

async function placeCertificate(blockstoreName: string): Promise<void> {
  const seed = generateSeed()
  const dbName = `${blockstoreName}-identity`
  const db = await openDB(dbName, 1, {
    upgrade(database) {
      if (!database.objectStoreNames.contains(IDENTITY_STORE)) database.createObjectStore(IDENTITY_STORE)
    },
  })
  try {
    await db.put(IDENTITY_STORE, seed, SEED_KEY)
  } finally {
    db.close()
  }
  const issuerSeed = generateSeed()
  const unsigned: Omit<NodeCertificate, 'signature'> = {
    nodeKey: (await identityFromSeed(seed)).nodeKey,
    userKey: toHex(ed25519.getPublicKey(issuerSeed)),
    operatorId: 'phase-47-browser-advertisement',
    discoverability: 'via-relay',
    relayIds: [],
    issuedAt: Date.now() - 1000,
    expiresAt: Date.now() + 3_600_000,
    issuer: toHex(ed25519.getPublicKey(issuerSeed)),
  }
  const certificate = { ...unsigned, signature: toHex(ed25519.sign(certificatePayload(unsigned), issuerSeed)) }
  const store = await IdbIdentityStore.open(dbName)
  try {
    await store.saveCertificate(certificate)
  } finally {
    store.close()
  }
}

async function startTab(options: {
  readonly label: string
  readonly reachGrants: boolean
  readonly trustAnchors: string[] | 'runs-unsigned-artifacts'
  readonly certificate: boolean
}): Promise<BrowserNode> {
  const blockstoreName = `o2-cap04-advert-${options.label}-${seq++}-${Math.trunc(performance.now() * 1000)}`
  if (options.certificate) await placeCertificate(blockstoreName)
  const node = await BrowserNode.start({
    relayAddrs: [],
    createWorker: () => new TaskExecutorWorker(),
    blockstoreName,
    trustAnchors: options.trustAnchors,
    whenSeedIsGone: 'mints-a-new-identity',
    identityProtection: { kind: 'writes-no-new-secret' },
    startReporting: 'reports-its-own-start',
    ...(options.certificate
      ? { enrollment: { userPrivateKey: new Uint8Array(32).fill(0xb5), providerAddr: '/dns4/provider.o2.test/tcp/443/tls/ws' } }
      : {}),
    ...(options.reachGrants ? { reachGrants: { operatorKey: 'ab'.repeat(32), chains: [] } } : {}),
  })
  started.push(node)
  return node
}

/**
 * The DHT's own local read, reached through a narrow structural cast.
 *
 * **This depends on a private member of a pinned library**, `@libp2p/kad-dht`'s
 * `contentFetching.getLocal`, and says so rather than hiding it. The public `get` cannot be
 * used: it holds every value until its network query ends, and with no peer that query waits
 * for the first one forever, so the local value is never yielded. `getLocal` returns the bytes
 * the tab's `RecordPublisher` wrote, after the DHT's validators, which is what a peer's
 * `GET_VALUE` is answered from. If the member moves, this throws a `TypeError` by name.
 */
interface LocalRecordReader {
  readonly contentFetching: { getLocal(key: Uint8Array): Promise<{ readonly value: Uint8Array }> }
}

/** The records this tab put into the keyspace, read back under the key peers read them by. */
async function publishedRecords(node: BrowserNode, nodeKey: string): Promise<NodeRecords> {
  const reader = (node.dht as unknown as LocalRecordReader).contentFetching
  expect(typeof reader?.getLocal).toBe('function')
  // Polled, because the start path's publish is not awaited.
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    try {
      const record = await reader.getLocal(dhtKeyForNodeKey(nodeKey))
      const records = decodeNodeRecords(record.value as Uint8Array<ArrayBuffer>)
      if (records !== null) {
        expect(records.certificate.nodeKey).toBe(nodeKey)
        return records
      }
    } catch {
      // Not written yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`no published records for ${nodeKey} inside 10 s`)
}

async function declaringTask(node: BrowserNode): Promise<Task> {
  const moduleCid = await node.store.put(MODULE_FETCHES_ONCE)
  const inputCid = await node.store.put(new Uint8Array([0x11, 0x22, 0x33, 0x44]))
  const moduleRecord = signName(publisherPriv, {
    name: 'cap04-advertises',
    cid: moduleCid,
    version: 1,
    expiresAt: Date.now() + 3_600_000,
    wantsNetworkReach: true,
    wantedHosts: [REACH_HOST],
  })
  return { moduleCid, inputCid, partitionIndex: 0, partitionCount: 1, label: 'public', moduleRecord }
}

async function refusalOf(node: BrowserNode): Promise<string> {
  const outcome = await node.executor.execute(await declaringTask(node))
  expect(outcome.ok).toBe(false)
  return outcome.ok ? '' : outcome.reason
}

describe('CAP-04 - a tab advertises network reach exactly when it offers it', () => {
  it('publishes network-reach on a tab with reachGrants, verified artifacts and a certificate, and does not refuse as not-offered', async () => {
    const node = await startTab({ label: 'offers', reachGrants: true, trustAnchors: [publisherPub], certificate: true })
    expect(node.offersNetworkReach).toBe(true)
    const records = await publishedRecords(node, node.certificate!.nodeKey)
    expect(records.capabilities.features).toStrictEqual([NETWORK_REACH_FEATURE])
    expect(NETWORK_REACH_FEATURE).toBe('network-reach')
    expect(verifyCapabilityRecord(records.capabilities, Date.now())).toBe(true)
    const refusal = await refusalOf(node)
    expect(refusal).not.toContain('does not offer it')
    expect(refusal).toContain(`network reach not granted on ${node.peerId}`)
  }, 60_000)

  it('publishes no feature on a tab without reachGrants, and refuses a declaring task as no-reach-grants', async () => {
    const node = await startTab({ label: 'no-grants', reachGrants: false, trustAnchors: [publisherPub], certificate: true })
    expect(node.offersNetworkReach).toBe(false)
    const records = await publishedRecords(node, node.certificate!.nodeKey)
    // Additive: exactly the `[]` this tab published before the string existed.
    expect(records.capabilities.features).toStrictEqual([])
    expect(verifyCapabilityRecord(records.capabilities, Date.now())).toBe(true)
    const refusal = await refusalOf(node)
    expect(refusal).toContain('does not offer it (no-reach-grants: ')
    expect(refusal).toContain('capability mismatch')
  }, 60_000)

  it('publishes no feature on a tab that runs unsigned artifacts, and refuses a declaring task as unsigned-artifacts', async () => {
    const node = await startTab({ label: 'unsigned', reachGrants: true, trustAnchors: 'runs-unsigned-artifacts', certificate: true })
    expect(node.offersNetworkReach).toBe(false)
    const records = await publishedRecords(node, node.certificate!.nodeKey)
    expect(records.capabilities.features).toStrictEqual([])
    expect(verifyCapabilityRecord(records.capabilities, Date.now())).toBe(true)
    const refusal = await refusalOf(node)
    expect(refusal).toContain('does not offer it (unsigned-artifacts: ')
    expect(refusal).toContain('capability mismatch')
  }, 60_000)

  it('publishes nothing at all from a tab with no certificate, and refuses a declaring task as holds-no-certificate', async () => {
    const node = await startTab({ label: 'unenrolled', reachGrants: true, trustAnchors: [publisherPub], certificate: false })
    expect(node.certificate).toBeNull()
    expect(node.offersNetworkReach).toBe(false)
    const refusal = await refusalOf(node)
    expect(refusal).toContain('does not offer it (holds-no-certificate: ')
    expect(refusal).toContain('capability mismatch')
  }, 60_000)
})
