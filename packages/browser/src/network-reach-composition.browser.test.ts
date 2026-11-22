import { ed25519 } from '@noble/curves/ed25519.js'
import { signName, toHex } from '@o2/core'
import type { NameRecord, NodeCertificate, Task } from '@o2/core'
import { generateSeed, identityFromSeed } from '@o2/libp2p'
import { openDB } from 'idb'
import { afterEach, describe, expect, it } from 'vitest'
// Test-only relative import, the one `idb-identity-at-rest.browser.test.ts` takes.
import { certificatePayload } from '../../core/src/enrollment.ts'
import { BrowserNode, REACH_LOG_LIMIT } from './browser-node.ts'
import { IDENTITY_STORE, IdbIdentityStore, SEED_KEY } from './idb-identity-store.ts'
// Vite's `?worker` suffix bundles the module and its imports into a real Worker.
// Browser project only — see vitest.config.ts, and `worker-executor.browser.test.ts`,
// whose fixture this file reuses rather than inventing a second one.
import TaskExecutorWorker from './task-executor.worker.ts?worker'
import { PROBE_EMITS_TEN } from './wasm-probes.ts'

/**
 * CAP-01's browser-tier composition, proven the way `M28`'s own reasoning requires: a
 * real dispatch through a real tab, not an argument by analogy from the Node tier. See
 * `fabric-node.node.test.ts`'s own `CAP-01` block (this phase's Task 2) for the
 * requestor-side counterpart to this file's operator-side one — that file proves the
 * refusal is readable at a real RPC boundary; this file proves the identical property
 * on the tier with no peer-to-peer path in this test, matching this project's
 * "equal functionality across tiers" standard.
 *
 * **No existing browser-project file combines a real `BrowserNode` with a real Worker
 * execution before this one.** `paused-local-admission.browser.test.ts` starts a real
 * node but never executes a task — every case there asks `localAdmission` a question
 * and stops. `worker-executor.browser.test.ts` executes `PROBE_EMITS_TEN` for real but
 * against a bare `browserWorkerExecutor`, not a node. This file is the first to combine
 * the two halves, each independently proven elsewhere.
 *
 * All three cases dispatch through `node.executor.execute` directly rather than over
 * RPC — a single tab, nothing to dial, and `paused-local-admission.browser.test.ts`'s
 * own docblock gives the reason a hand-built executor would not do: the subject is
 * `BrowserNode.#compose`'s real composition, so the node is started for real through
 * the same factory `bin`-less browser callers use.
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

const createWorker = (): Worker => new TaskExecutorWorker()

/** The `naming.test.ts` fixture pattern — an ephemeral key derived from one byte. */
function keypair(seed: number): { priv: Uint8Array; pub: string } {
  const priv = new Uint8Array(32).fill(seed)
  return { priv, pub: toHex(ed25519.getPublicKey(priv)) }
}

// A seed distinct from every other fixture key in the repository.
const publisher = keypair(43)

let seq = 0

/**
 * A cleared tab: `canExecuteSovereign: true` for owner `alice`, and
 * `trustAnchors: 'runs-unsigned-artifacts'` — not the empty-anchor-set opt-out
 * `paused-local-admission.browser.test.ts` uses. This test's subject needs a module
 * that actually runs, and the opt-out is what lets `network-reach-guard.ts`'s own
 * docblock claim — "must still apply when provenance is the identity wrapper" — be
 * exercised for real rather than only argued.
 */
async function startTab(label: string): Promise<BrowserNode> {
  const node = await BrowserNode.start({
    relayAddrs: [],
    createWorker,
    blockstoreName: `o2-cap01-${label}-${seq++}`,
    trustAnchors: 'runs-unsigned-artifacts',
    sovereignty: { ownerId: 'alice', canExecuteSovereign: true },
    whenSeedIsGone: 'mints-a-new-identity',
    identityProtection: { kind: 'writes-no-new-secret' },
    startReporting: 'reports-its-own-start',
  })
  started.push(node)
  return node
}

function declaringRecord(moduleCid: Awaited<ReturnType<BrowserNode['store']['put']>>): NameRecord {
  return signName(publisher.priv, {
    name: 'cap01-browser-reaches',
    cid: moduleCid,
    version: 1,
    expiresAt: Date.now() + 3_600_000,
    wantsNetworkReach: true,
  })
}

function nonDeclaringRecord(moduleCid: Awaited<ReturnType<BrowserNode['store']['put']>>): NameRecord {
  return signName(publisher.priv, {
    name: 'cap01-browser-reaches',
    cid: moduleCid,
    version: 1,
    expiresAt: Date.now() + 3_600_000,
  })
}

describe('CAP-01 — a real BrowserNode refuses a declared module against sovereign data', () => {
  it('refuses a sovereign task whose module declares network reach, read through node.executor directly', async () => {
    const node = await startTab('refuse')
    const moduleCid = await node.store.put(PROBE_EMITS_TEN)
    const inputCid = await node.store.put(new Uint8Array([0x0a]))
    const declaring = declaringRecord(moduleCid)

    const sovereignTask: Task = {
      moduleCid,
      inputCid,
      partitionIndex: 0,
      partitionCount: 1,
      label: 'sovereign',
      ownerId: 'alice',
      moduleRecord: declaring,
    }

    // No fallback for this case: the refusal is the property under test, and it is
    // asserted in full or not at all — a fallback here would let this file
    // degenerate into "refuses everything", the exact failure §5 of 46-CONTEXT.md
    // names as the reason the positive control below exists.
    const outcome = await node.executor.execute(sovereignTask)
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.reason).toContain(node.peerId)
    expect(outcome.reason).toContain(moduleCid.toString())
    expect(outcome.reason).toContain('sovereign')
    expect(outcome.reason).toContain('network reach')
  }, 60_000)

  it('runs the identical declaring module as a public task', async () => {
    const node = await startTab('public-control')
    const moduleCid = await node.store.put(PROBE_EMITS_TEN)
    const inputCid = await node.store.put(new Uint8Array([0x0a]))
    const declaring = declaringRecord(moduleCid)

    const publicTask: Task = {
      moduleCid,
      inputCid,
      partitionIndex: 0,
      partitionCount: 1,
      label: 'public',
      moduleRecord: declaring,
    }

    const outcome = await node.executor.execute(publicTask)
    // Criterion 3, the positive control: a public task must never be refused for
    // network reach. The plan's own fallback text names a weaker, still-
    // discriminating reading for the case where this combination (first of its
    // kind in this project, per this file's own docblock) does not settle within
    // the browser project's default timeout — measured NOT needed: a run taken
    // before this file's commit read `{ ok: true, output: 10, ... }` on all three
    // engines, so the strong form is what lands.
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.output).toBe(10)
  }, 60_000)

  it('runs a sovereign task whose module declares nothing', async () => {
    const node = await startTab('nondeclaring-control')
    const moduleCid = await node.store.put(PROBE_EMITS_TEN)
    const inputCid = await node.store.put(new Uint8Array([0x0a]))
    const nonDeclaring = nonDeclaringRecord(moduleCid)

    const sovereignTask: Task = {
      moduleCid,
      inputCid,
      partitionIndex: 0,
      partitionCount: 1,
      label: 'sovereign',
      ownerId: 'alice',
      moduleRecord: nonDeclaring,
    }

    const outcome = await node.executor.execute(sovereignTask)
    // Criterion 4, the second control: a non-declaring module must never be
    // refused for network reach either. Same reasoning as the public-control
    // case above — measured at full strength, so asserted at full strength.
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.output).toBe(10)
  }, 60_000)
})

// ── CAP-04, plan 47-12 Task 3: a tab offers network reach only when it can ───────────────

/**
 * The browser lane can start no provider peer, so the certificate is placed rather than
 * enrolled for: a plaintext seed in the pre-AUTH-06 shape, which `writes-no-new-secret` adopts,
 * and a certificate over that seed's node key written through the store's own writer. Started
 * with `enrollment` set, the tab reuses that certificate and returns before any dial, which is
 * `resolveCertificate`'s first branch. The pattern is `idb-identity-at-rest.browser.test.ts`'s.
 */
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
    operatorId: 'phase-47-browser-reach',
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

async function startReachTab(options: {
  readonly label: string
  readonly reachGrants?: boolean
  readonly trustAnchors?: [] | 'runs-unsigned-artifacts'
  readonly certificate?: boolean
}): Promise<BrowserNode> {
  const blockstoreName = `o2-cap04-${options.label}-${seq++}-${Math.trunc(performance.now() * 1000)}`
  if (options.certificate === true) await placeCertificate(blockstoreName)
  const node = await BrowserNode.start({
    relayAddrs: [],
    createWorker,
    blockstoreName,
    trustAnchors: options.trustAnchors ?? [],
    whenSeedIsGone: 'mints-a-new-identity',
    identityProtection: { kind: 'writes-no-new-secret' },
    startReporting: 'reports-its-own-start',
    ...(options.certificate === true
      ? { enrollment: { userPrivateKey: new Uint8Array(32).fill(0xb4), providerAddr: '/dns4/provider.o2.test/tcp/443/tls/ws' } }
      : {}),
    ...(options.reachGrants === true ? { reachGrants: { operatorKey: 'ab'.repeat(32), chains: [] } } : {}),
  })
  started.push(node)
  return node
}

describe('CAP-04 - a node offers network reach only when it can', () => {
  it('offers it with reachGrants, verified artifacts and a certificate, and its reach log starts empty', async () => {
    const node = await startReachTab({ label: 'offers', reachGrants: true, certificate: true })
    expect(node.certificate).not.toBeNull()
    expect(node.offersNetworkReach).toBe(true)
    expect(node.reachLog).toEqual([])
    expect(REACH_LOG_LIMIT).toBe(64)
  }, 60_000)

  it('does not offer it without reachGrants', async () => {
    const node = await startReachTab({ label: 'no-grants', certificate: true })
    expect(node.certificate).not.toBeNull()
    expect(node.offersNetworkReach).toBe(false)
    expect(node.reachLog).toEqual([])
  }, 60_000)

  it('does not offer it on a tab that runs unsigned artifacts', async () => {
    const node = await startReachTab({ label: 'unsigned', reachGrants: true, certificate: true, trustAnchors: 'runs-unsigned-artifacts' })
    expect(node.certificate).not.toBeNull()
    expect(node.offersNetworkReach).toBe(false)
  }, 60_000)

  it('does not offer it on a tab that holds no certificate', async () => {
    const node = await startReachTab({ label: 'unenrolled', reachGrants: true })
    expect(node.certificate).toBeNull()
    expect(node.offersNetworkReach).toBe(false)
  }, 60_000)
})
