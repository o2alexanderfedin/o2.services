import { ed25519 } from '@noble/curves/ed25519.js'
import { delegate, signName, toHex } from '@o2/core'
import type { Delegation, ExecutionOutcome, NameRecord, NodeCertificate, Task } from '@o2/core'
import { blockCid } from '@o2/net'
import { generateSeed, identityFromSeed } from '@o2/libp2p'
import { openDB } from 'idb'
import { afterEach, describe, expect, it } from 'vitest'
// Test-only relative import, the one `idb-identity-at-rest.browser.test.ts` takes.
import { certificatePayload } from '../../core/src/enrollment.ts'
import { MODULE_FETCHES_ONCE, fetchRequestBytes, moduleFetching } from '../../core/src/executor/fixtures.ts'
import { BrowserNode, REACH_LOG_LIMIT } from './browser-node.ts'
import { IDENTITY_STORE, IdbIdentityStore, SEED_KEY } from './idb-identity-store.ts'
// Vite's `?worker` suffix bundles the module and its imports into a real Worker.
// Browser project only — see vitest.config.ts, and `worker-executor.browser.test.ts`,
// whose fixture this file reuses rather than inventing a second one.
import TaskExecutorWorker from './task-executor.worker.ts?worker'
import { PROBE_EMITS_TEN } from './wasm-probes.ts'
// Test-only relative import, as `certificatePayload` above: the WASI arm's fetching fixture.
import { wasiFetch } from '../../aot/src/fixtures/wasi-fixtures.ts'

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

/**
 * **47-GAPS B28 — the task deadline every tab in this file runs under.**
 *
 * `WorkerExecutor`'s deadline starts when a task is submitted and covers everything until it
 * answers, the worker's own start-up included (stated in `worker-executor.ts`; not changed
 * here). In this lane a worker's module graph is served unbundled by the Vite dev server, and
 * under load that start-up, not the guest, ran past the 10 s default: the non-declaring
 * sovereign case read `refused: execution exceeded 10000ms` in the browser lane, chromium, in 3
 * of 4 lane runs on 2026-11-24 (the reds started at load/core 1.07-1.93 on 32 cores, the green
 * one at 0.45), and was green 14 of 15 alone, where its
 * first `execute()` took 93-388 ms. Traced in the lane (temporary lines, since removed), as the
 * time from a worker's creation to its first message: chromium's first worker sent none before
 * the deadline took its thread, its replacement 3 281 ms; WebKit 8 038 ms of an 8 047 ms
 * `execute()`. With this tab's deadline at 50 s for one lane run: chromium 13 616 ms, WebKit
 * 10 223 ms, Firefox 1 316 ms, no `error` or `messageerror`, lane green.
 *
 * So the cases here carry a deadline above that start-up. **Every claim in the file is
 * unchanged**: what left the cases is harness start-up time, and no case here reads the
 * deadline itself. Below the 60 s case timeouts, so a worker that never starts is still a red
 * that names the deadline. `allows for a slow worker start` below holds the mechanism.
 */
const WORKER_START_TOLERANT_DEADLINE_MS = 45_000

/**
 * A worker whose messages are held `delayMs` from its creation in both directions: a stand-in
 * for one whose start-up is slow, with the real worker behind it.
 */
function slowStartingWorker(delayMs: number): () => Worker {
  return () => {
    const inner = new TaskExecutorWorker()
    const ready = new Promise<void>((resolve) => setTimeout(resolve, delayMs))
    const facade = {
      postMessage: (message: unknown) => {
        void ready.then(() => {
          inner.postMessage(message)
        })
      },
      addEventListener: (type: string, listener: (event: Event) => void) => {
        inner.addEventListener(type, (event) => {
          void ready.then(() => {
            listener(event)
          })
        })
      },
      terminate: () => {
        inner.terminate()
      },
    }
    return facade as unknown as Worker
  }
}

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
async function startTab(
  label: string,
  worker: { readonly createWorker?: () => Worker; readonly taskDeadlineMs?: number } = {},
): Promise<BrowserNode> {
  const node = await BrowserNode.start({
    relayAddrs: [],
    createWorker: worker.createWorker ?? createWorker,
    taskDeadlineMs: worker.taskDeadlineMs ?? WORKER_START_TOLERANT_DEADLINE_MS,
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

  /**
   * **Re-cut 2026-11-22 by plan 47-13 (CAP-02).** This case read "runs the identical declaring
   * module as a public task" and asserted `{ ok: true, output: 10 }`. Phase 47's locked ruling
   * (47-CONTEXT.md, "Capability mismatch") is that a tab without a fetch service refuses every
   * declaring task by name, and this tab runs unsigned artifacts, which can never grant.
   * Observed red at 47-13's browser wiring. The refusal is CAP-02's `reach-not-offered`, not
   * CAP-01's sovereign refusal, so the sovereign case above is still not a fixture that refuses
   * everything. The declaring public positive control is now the CAP-02 block at the end of
   * this file, on a tab that grants.
   */
  it('refuses the identical declaring module as a public task on a tab that offers no reach, by name', async () => {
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
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.reason).toContain(node.peerId)
    expect(outcome.reason).toContain(moduleCid.toString())
    expect(outcome.reason).toContain('does not offer it (unsigned-artifacts: ')
    expect(outcome.reason).not.toContain('labelled sovereign')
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
    //
    // 47-GAPS B28: a refusal prints its `reason` and the whole outcome. The bare
    // `expect(outcome.ok).toBe(true)` read `expected false to be true` once in the browser lane
    // under load, and nothing said why.
    const observed = (): string => {
      try {
        return JSON.stringify(outcome, (_key, value: unknown) => (typeof value === 'bigint' ? value.toString() : value))
      } catch {
        return String(outcome)
      }
    }
    expect(outcome.ok, outcome.ok ? '' : `refused: ${outcome.reason}; outcome ${observed()}`).toBe(true)
    if (!outcome.ok) return
    expect(outcome.output, `outcome ${observed()}`).toBe(10)
  }, 60_000)

  /**
   * **47-GAPS B28 — the deadline counts a worker's start-up, so this file's tabs allow for it.**
   * The worker's messages are held {@link SLOW_START_MS}, a stand-in for the start-up measured
   * in the lane. Under a deadline below that, the non-declaring sovereign task is refused as a
   * worker that did not start, not as a reach refusal; under this file's deadline it runs.
   *
   * **AMENDED 2026-11-24, 47-GAPS B32.** The short arm read `execution exceeded 300ms`, the
   * reason a guest that overran gets, for a worker that had run no guest at all. A thread now
   * reports its start, and a task whose thread did not start before the deadline is refused
   * with its own reason, the one asserted below.
   */
  it('allows for a slow worker start: the deadline counts it, and the file deadline covers it', async () => {
    const SLOW_START_MS = 900
    const runOn = async (node: BrowserNode) => {
      const moduleCid = await node.store.put(PROBE_EMITS_TEN)
      const inputCid = await node.store.put(new Uint8Array([0x0a]))
      return node.executor.execute({
        moduleCid,
        inputCid,
        partitionIndex: 0,
        partitionCount: 1,
        label: 'sovereign',
        ownerId: 'alice',
        moduleRecord: nonDeclaringRecord(moduleCid),
      })
    }
    const short = await startTab('slow-start-short', { createWorker: slowStartingWorker(SLOW_START_MS), taskDeadlineMs: 300 })
    expect(await runOn(short)).toStrictEqual({ ok: false, reason: `worker did not start within 300ms on ${short.peerId}`, failure: 'node' })

    const covered = await startTab('slow-start-covered', { createWorker: slowStartingWorker(SLOW_START_MS) })
    const outcome = await runOn(covered)
    expect(outcome.ok, outcome.ok ? '' : `refused: ${outcome.reason}`).toBe(true)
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
async function placeCertificate(blockstoreName: string): Promise<string> {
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
  return unsigned.nodeKey
}

async function startReachTab(options: {
  readonly label: string
  readonly reachGrants?: boolean
  readonly trustAnchors?: [] | 'runs-unsigned-artifacts'
  readonly certificate?: boolean
  /** 47-GAPS B2: replaces the empty chain list, and adds an operator's public-suffix list. */
  readonly chains?: readonly (readonly Delegation[])[]
  readonly publicSuffixList?: string
}): Promise<BrowserNode> {
  const blockstoreName = `o2-cap04-${options.label}-${seq++}-${Math.trunc(performance.now() * 1000)}`
  if (options.certificate === true) await placeCertificate(blockstoreName)
  const node = await BrowserNode.start({
    relayAddrs: [],
    createWorker,
    taskDeadlineMs: WORKER_START_TOLERANT_DEADLINE_MS,
    blockstoreName,
    trustAnchors: options.trustAnchors ?? [],
    whenSeedIsGone: 'mints-a-new-identity',
    identityProtection: { kind: 'writes-no-new-secret' },
    startReporting: 'reports-its-own-start',
    ...(options.certificate === true
      ? { enrollment: { userPrivateKey: new Uint8Array(32).fill(0xb4), providerAddr: '/dns4/provider.o2.test/tcp/443/tls/ws' } }
      : {}),
    ...(options.reachGrants === true
      ? {
          reachGrants: {
            operatorKey: 'ab'.repeat(32),
            chains: options.chains ?? [],
            ...(options.publicSuffixList === undefined ? {} : { publicSuffixList: options.publicSuffixList }),
          },
        }
      : {}),
  })
  started.push(node)
  return node
}

/**
 * **47-GAPS B34 — the tab's half: what `BrowserNode.start` armed last, released by `stop()`.**
 *
 * A tab started with a certificate and `enrollment` arms the certificate renewal's timer and
 * three `peer:identify` listeners (the record publisher, the announcer sweep and the relay
 * top-up), and pushes their releases onto `undo`, which runs only when a start fails. A page
 * has no `async_hooks`, so the timer globals are wrapped for the length of the case and a timer
 * is counted when `certificate-renewal.ts` is on the stack that set it.
 */
describe('47-GAPS B34 - a stopped tab releases what its start armed', () => {
  it('holds no renewal timer and no peer-arrival listener after stop', async () => {
    const realSet = globalThis.setTimeout
    const realClear = globalThis.clearTimeout
    const live = new Set<unknown>()
    const wrappedSet = (handler: (...args: unknown[]) => void, ms?: number, ...args: unknown[]): unknown => {
      const fromRenewal = (new Error().stack ?? '').includes('certificate-renewal.ts')
      const id: unknown = realSet(() => {
        live.delete(id)
        handler(...args)
      }, ms)
      if (fromRenewal) live.add(id)
      return id
    }
    globalThis.setTimeout = wrappedSet as unknown as typeof setTimeout
    globalThis.clearTimeout = ((id: Parameters<typeof clearTimeout>[0]) => {
      live.delete(id)
      realClear(id)
    }) as typeof clearTimeout
    try {
      const node = await startReachTab({ label: 'b34-stop', certificate: true })
      expect(node.certificate).not.toBeNull()
      const identifyListeners = (): number =>
        (node.libp2p as unknown as { listenerCount(type: string): number }).listenerCount('peer:identify')
      const before = { renewalTimers: live.size, listeners: identifyListeners() }
      expect(before.renewalTimers, 'the renewal is armed before stop').toBeGreaterThan(0)
      expect(before.listeners, 'the tab holds its arrival listeners before stop').toBeGreaterThan(0)

      started.splice(started.indexOf(node), 1)
      await node.stop()
      const after = { renewalTimers: live.size, listeners: identifyListeners() }
      expect(after, `before stop ${JSON.stringify(before)}`).toEqual({ renewalTimers: 0, listeners: 0 })
    } finally {
      globalThis.setTimeout = realSet
      globalThis.clearTimeout = realClear
    }
  }, 60_000)
})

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

  // 47-GAPS B2 (owner ruling 2026-11-23, "only if optional"): the tab's half. A fixture list in
  // the PSL text format, written here; none is bundled or fetched.
  const suffixList = 'uk\nco.uk\ncom\n*.ck\n!www.ck\ngithub.io\n'
  const hostsLink = (hosts: readonly string[]): Delegation =>
    delegate(new Uint8Array(32).fill(0xb4), {
      audience: 'cd'.repeat(32),
      ownerId: 'ab'.repeat(32),
      abilities: ['reach'],
      expiresAt: Date.now() + 3_600_000,
      hosts,
      subject: { publisher: 'ef'.repeat(32) },
    })

  it('[47-GAPS B2] off by default: a tab with a *.co.uk grant and no public-suffix list offers reach as before', async () => {
    const node = await startReachTab({ label: 'suffix-off', reachGrants: true, certificate: true, chains: [[hostsLink(['*.co.uk'])]] })
    expect(node.offersNetworkReach).toBe(true)
  }, 60_000)

  it('[47-GAPS B2] with a public-suffix list a tab refuses a suffix grant and a bad list by name, and starts with a registrable domain', async () => {
    await expect(
      startReachTab({ label: 'suffix-wild', reachGrants: true, chains: [[hostsLink(['*.co.uk'])]], publicSuffixList: suffixList }),
    ).rejects.toThrow('reachGrants.chains[0] grants "*.co.uk", which spans every registrable domain under the public suffix "co.uk"')
    await expect(
      startReachTab({ label: 'suffix-bad', reachGrants: true, chains: [[hostsLink(['example.co.uk'])]], publicSuffixList: '\n// none\n' }),
    ).rejects.toThrow('reachGrants.publicSuffixList holds no rule, so it would check nothing')
    const node = await startReachTab({
      label: 'suffix-ok',
      reachGrants: true,
      certificate: true,
      chains: [[hostsLink(['*.example.co.uk', 'www.ck'])]],
      publicSuffixList: suffixList,
    })
    expect(node.offersNetworkReach).toBe(true)
  }, 60_000)
})

// ── CAP-02, plan 47-13 Task 3: a tab grants reach exactly as a server does ─────────────────

/**
 * The browser half of success criterion 1: a tab pinned to the publisher, holding a placed
 * certificate and reach grants built from its own node key, runs a public declaring task
 * through `node.executor`, and the guest's fetch leaves through the tab's one fetch service.
 *
 * **What the injected port proves, and what it does not (47-01 decision).** The port records
 * each request and answers it in-process. It proves the grant decision inside provenance, the
 * fetch service's policy path and the egress record, on chromium, firefox and webkit. It does
 * NOT prove a TLS handshake and says nothing about CORS: no request leaves the browser.
 */
describe('CAP-02 - a tab grants reach exactly as a server does', () => {
  const REACH_HOST = 'reach.o2.test'
  const operator = keypair(44)

  async function grantingTab(
    label: string,
    grants: (nodeKey: string, moduleCid: string) => readonly (readonly Delegation[])[],
    module: Uint8Array<ArrayBuffer> = MODULE_FETCHES_ONCE,
  ): Promise<{
    node: BrowserNode
    requests: string[]
    task: Task
  }> {
    const blockstoreName = `o2-cap02-${label}-${seq++}-${Math.trunc(performance.now() * 1000)}`
    const nodeKey = await placeCertificate(blockstoreName)
    // The module's CID does not depend on the tab, so the grant can name it before the start.
    const moduleCid = (await blockCid(module)).toString()
    const requests: string[] = []
    const node = await BrowserNode.start({
      relayAddrs: [],
      createWorker,
      taskDeadlineMs: WORKER_START_TOLERANT_DEADLINE_MS,
      blockstoreName,
      trustAnchors: [publisher.pub],
      whenSeedIsGone: 'mints-a-new-identity',
      identityProtection: { kind: 'writes-no-new-secret' },
      startReporting: 'reports-its-own-start',
      enrollment: { userPrivateKey: new Uint8Array(32).fill(0xb4), providerAddr: '/dns4/provider.o2.test/tcp/443/tls/ws' },
      reachGrants: {
        operatorKey: operator.pub,
        chains: grants(nodeKey, moduleCid),
        port: async (url) => {
          requests.push(url)
          return new Response(`reached ${new URL(url).pathname}`, { status: 200, headers: { 'content-type': 'text/plain' } })
        },
      },
    })
    started.push(node)
    expect(node.offersNetworkReach).toBe(true)
    const stored = await node.store.put(module)
    expect(stored.toString()).toBe(moduleCid)
    const inputCid = await node.store.put(new Uint8Array([0xa0]) as Uint8Array<ArrayBuffer>)
    const moduleRecord = signName(publisher.priv, {
      name: 'cap02-browser-reaches',
      cid: stored,
      version: 1,
      expiresAt: Date.now() + 3_600_000,
      wantsNetworkReach: true,
      wantedHosts: [REACH_HOST],
    })
    return { node, requests, task: { moduleCid: stored, inputCid, partitionIndex: 0, partitionCount: 1, label: 'public', moduleRecord } }
  }

  const reachChain = (nodeKey: string, moduleCid: string): readonly (readonly Delegation[])[] => [
    [
      delegate(operator.priv, {
        audience: nodeKey,
        ownerId: operator.pub,
        abilities: ['reach'],
        expiresAt: Date.now() + 3_600_000,
        hosts: [REACH_HOST],
        subject: { moduleCid },
      }),
    ],
  ]

  it('runs a declared and granted public task: the port records the request and the manifest has it', async () => {
    const { node, requests, task } = await grantingTab('granted', reachChain)
    const outcome = await node.executor.execute(task)
    expect(outcome.ok, outcome.ok ? '' : outcome.reason).toBe(true)
    if (!outcome.ok) return
    const output = outcome.output as { status: number; body: Uint8Array }
    expect(output.status).toBe(200)
    expect(new TextDecoder().decode(output.body)).toBe('reached /one')
    expect(requests).toEqual([`https://${REACH_HOST}/one`])
    expect(node.egress.manifest.entries.filter((entry) => entry.to.startsWith('https://'))).toEqual([
      { to: `https://${REACH_HOST}`, bytes: new TextEncoder().encode(`GET https://${REACH_HOST}/one\r\n\r\n`).byteLength },
    ])
    expect(node.reachLog.some((line) => line.startsWith(`reach granted module=${task.moduleCid.toString()}`))).toBe(true)
  }, 60_000)

  it('[T-47-30] never grants from an unverified record: a record no pinned anchor signed is refused by provenance, and no grant is made', async () => {
    const { node, requests, task } = await grantingTab('unverified', reachChain)
    // The same fields, signed by a key this tab does not pin. The chain names the module by CID,
    // so a grant decided before provenance would cover it.
    const forged = signName(keypair(45).priv, {
      name: 'cap02-browser-reaches',
      cid: task.moduleCid,
      version: 1,
      expiresAt: Date.now() + 3_600_000,
      wantsNetworkReach: true,
      wantedHosts: [REACH_HOST],
    })
    const outcome = await node.executor.execute({ ...task, moduleRecord: forged })
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.reason).toContain('module provenance refused')
    expect(requests).toEqual([])
    expect(node.egress.manifest.entries.filter((entry) => entry.to.startsWith('https://'))).toEqual([])
    expect(node.reachLog).toEqual([])
  }, 60_000)

  /**
   * 47-REVIEW WR-03, the stated limit closed here: the `live:` thunk the tab factory passes to
   * `grantNetworkReach`, isolated, as `reach-fetch.node.test.ts` isolates the Node tier's. Read
   * through `node.executor`, below the exec refusal, on the WASI arm: it runs inline, so
   * `stop()`'s `worker.terminate()` does not end it, and the session's own `live()` check is the
   * only thing between the guest's request and the port. Planted as `() => true`, the port
   * records the request and the task succeeds.
   *
   * **Ordering, stated:** `stop()` sets the stopping cell before its first await, so it is set
   * before this task's first block read. `stop()` closes the tab's IndexedDB blockstore after
   * libp2p, and measured on all three engines that close lands before this task's reads
   * (`InvalidStateError ... The database connection is closing`). So the case defers that one
   * close until the task has settled, and then makes it: the instrument orders the close, and
   * nothing the case reads depends on the blockstore being open or closed.
   */
  it('[47-REVIEW WR-03] a task session on a stopping tab sends nothing: the live thunk the factory passes is read', async () => {
    const { node, requests, task } = await grantingTab('stopping-session', reachChain, wasiFetch)
    // The control: on the running tab the same task, through the same entry, reaches the port.
    const control = await node.executor.execute(task)
    expect(control.ok, control.ok ? '' : control.reason).toBe(true)
    expect(requests).toEqual([`https://${REACH_HOST}/wasi`])

    const idb = node.store.inner
    const closeIdb = idb.close.bind(idb)
    let running: Promise<unknown> = Promise.resolve()
    idb.close = () => void running.finally(closeIdb)
    const stopping = node.stop()
    running = node.executor.execute(task)
    const outcome = await running
    await stopping
    expect(outcome).toStrictEqual({ ok: false, reason: `refused-by-node: network reach not granted on ${node.peerId}` })
    expect(requests).toEqual([`https://${REACH_HOST}/wasi`])
    expect(node.reachLog.at(-1)).toMatch(
      new RegExp(`^reach refused module=${task.moduleCid.toString()} node=${node.peerId}: the node is stopping at=\\d+$`),
    )
  }, 60_000)

  it('refuses the same task on a tab whose grants cover nothing, as not-granted, with nothing sent', async () => {
    const { node, requests, task } = await grantingTab('ungranted', () => [])
    const outcome = await node.executor.execute(task)
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.reason).toBe(`refused-by-node: network reach not granted on ${node.peerId}`)
    expect(outcome.reason).not.toContain(operator.pub)
    expect(requests).toEqual([])
    expect(node.egress.manifest.entries.filter((entry) => entry.to.startsWith('https://'))).toEqual([])
    expect(node.reachLog.at(-1)).toContain('no reach chain is configured on this node')
  }, 60_000)
})

// ── CAP-02, plan 47-16 Task 3: success criterion 2 at a real BrowserNode ─────────────────────

/**
 * The browser half of success criterion 2: the Node tier's matrix (`reach-fetch.node.test.ts`,
 * "success criterion 2 at a real FabricNode"), row for row, read through `node.executor` on a
 * real tab with an injected recording port, on chromium, firefox and webkit.
 *
 * **The browser tier proves the policy path with an injected port, not a handshake (47-01
 * decision).** The port records every URL it is handed and answers 200 in-process. Nothing
 * leaves the browser, so a row here says nothing about TLS or CORS. What it does prove is that
 * the tab's own composition - provenance, the grant adapter, the one fetch service and the
 * egress manifest - refuses each row by name before the port is reached.
 *
 * **Why a zero count can fail here.** The port answers anything, including an `http://` URL
 * or a name the grant does not cover, so with a refusal removed the port records the request.
 * The positive control reads one recorded request through the same helper in the same file.
 * The unenrolled shape carries a valid chain to its own key, so a tab that built its fetch
 * service without a certificate hands the port the request (watched: 47-16 SUMMARY). The
 * unsigned shape and the shape without reach grants have no fetch service, so zero is
 * structural there and the named reason carries the row. The sovereign row is CAP-01's guard,
 * which writes no reach log; its presence half is the grant already in the tab's log.
 *
 * **Every row consults the requestor's text and the operator's log together** (Pitfall 4): the
 * reason holds no granted host, no delegation signature and no operator key, and `reachLog`
 * holds the reason that concerns this node.
 */
describe('CAP-02 - success criterion 2 at a real BrowserNode', () => {
  const REACH_HOST = 'reach.o2.test'
  const WILD_GRANTED = 'api.wild.o2.test'
  const WILD_ASKED = 'b.wild.o2.test'
  const UNDECLARED = 'u.wild.o2.test'
  const GRANTED_HOSTS = [REACH_HOST, WILD_GRANTED] as const
  const operator = keypair(46)
  const FETCH_UNDECLARED = moduleFetching([fetchRequestBytes(`https://${UNDECLARED}/x`)])
  const FETCH_WILD = moduleFetching([fetchRequestBytes(`https://${WILD_ASKED}/`)])
  const FETCH_HTTP = moduleFetching([fetchRequestBytes(`http://${REACH_HOST}/one`)])
  /** Not `[0xa0]`: the Node tier's four bytes, so the egress tap cannot match a refusal's em dash. */
  const SOVEREIGN_INPUT = new Uint8Array([0x11, 0x22, 0x33, 0x44]) as Uint8Array<ArrayBuffer>

  /** A plaintext seed in the pre-AUTH-06 shape, with no certificate: an unenrolled tab's identity. */
  async function placeSeed(blockstoreName: string): Promise<string> {
    const seed = generateSeed()
    const db = await openDB(`${blockstoreName}-identity`, 1, {
      upgrade(database) {
        if (!database.objectStoreNames.contains(IDENTITY_STORE)) database.createObjectStore(IDENTITY_STORE)
      },
    })
    try {
      await db.put(IDENTITY_STORE, seed, SEED_KEY)
    } finally {
      db.close()
    }
    return (await identityFromSeed(seed)).nodeKey
  }

  function publisherLink(nodeKey: string, expiresAt: number): Delegation {
    return delegate(operator.priv, {
      audience: nodeKey,
      ownerId: operator.pub,
      abilities: ['reach'],
      expiresAt,
      hosts: [...GRANTED_HOSTS],
      subject: { publisher: publisher.pub },
    })
  }

  interface ShapeOptions {
    readonly grants: 'absent' | ((nodeKey: string) => readonly (readonly Delegation[])[])
    readonly anchors: 'pinned' | 'runs-unsigned-artifacts'
    readonly enrolled: boolean
  }

  interface Shape {
    readonly node: BrowserNode
    /** Every URL the tab's port was handed. */
    readonly requests: string[]
    readonly signatures: readonly string[]
  }

  async function shape(label: string, options: ShapeOptions): Promise<Shape> {
    const blockstoreName = `o2-cap02-sc2-${label}-${seq++}-${Math.trunc(performance.now() * 1000)}`
    const nodeKey = options.enrolled ? await placeCertificate(blockstoreName) : await placeSeed(blockstoreName)
    const requests: string[] = []
    const chains = options.grants === 'absent' ? [] : options.grants(nodeKey)
    const node = await BrowserNode.start({
      relayAddrs: [],
      createWorker,
      taskDeadlineMs: WORKER_START_TOLERANT_DEADLINE_MS,
      blockstoreName,
      trustAnchors: options.anchors === 'pinned' ? [publisher.pub] : 'runs-unsigned-artifacts',
      sovereignty: { ownerId: 'alice', canExecuteSovereign: true },
      whenSeedIsGone: 'mints-a-new-identity',
      identityProtection: { kind: 'writes-no-new-secret' },
      startReporting: 'reports-its-own-start',
      ...(options.enrolled
        ? { enrollment: { userPrivateKey: new Uint8Array(32).fill(0xb4), providerAddr: '/dns4/provider.o2.test/tcp/443/tls/ws' } }
        : {}),
      ...(options.grants === 'absent'
        ? {}
        : {
            reachGrants: {
              operatorKey: operator.pub,
              chains,
              port: async (url: string) => {
                requests.push(url)
                return new Response(`reached ${new URL(url).pathname}`, { status: 200, headers: { 'content-type': 'text/plain' } })
              },
            },
          }),
    })
    started.push(node)
    expect(node.certificate === null).toBe(!options.enrolled)
    return { node, requests, signatures: chains.flat().map((link) => link.signature) }
  }

  async function taskFor(
    node: BrowserNode,
    module: Uint8Array<ArrayBuffer>,
    hosts: readonly string[] | null,
    label: 'public' | 'sovereign' | 'absent' = 'public',
  ): Promise<Task> {
    const moduleCid = await node.store.put(module)
    const inputCid = await node.store.put(label === 'sovereign' ? SOVEREIGN_INPUT : (new Uint8Array([0xa0]) as Uint8Array<ArrayBuffer>))
    const moduleRecord = signName(publisher.priv, {
      name: 'cap02-browser-matrix',
      cid: moduleCid,
      version: 1,
      expiresAt: Date.now() + 3_600_000,
      ...(hosts === null ? {} : { wantsNetworkReach: true, wantedHosts: hosts }),
    })
    const base = { moduleCid, inputCid, partitionIndex: 0, partitionCount: 1, moduleRecord }
    if (label === 'absent') return base
    if (label === 'sovereign') return { ...base, label, ownerId: 'alice' }
    return { ...base, label }
  }

  interface Reading {
    readonly outcome: ExecutionOutcome
    readonly requests: readonly string[]
    readonly fetches: readonly { to: string; bytes: number }[]
    readonly log: readonly string[]
  }

  const httpsEntries = (node: BrowserNode): readonly { to: string; bytes: number }[] =>
    node.egress.manifest.entries.filter((entry) => entry.to.startsWith('https://'))

  async function dispatch(at: Shape, task: Task): Promise<Reading> {
    const [requests, fetches, log] = [at.requests.length, httpsEntries(at.node).length, at.node.reachLog.length]
    expect(log).toBeLessThan(REACH_LOG_LIMIT - 4)
    const outcome = await at.node.executor.execute(task)
    return {
      outcome,
      requests: at.requests.slice(requests),
      fetches: httpsEntries(at.node).slice(fetches),
      log: at.node.reachLog.slice(log),
    }
  }

  function refusedBeforeEgress(at: Shape, reading: Reading): string {
    // The target first, so a refusal that stopped refusing reads as the request that landed.
    expect(reading.requests, "the tab's port was handed a request").toEqual([])
    expect(reading.fetches, 'the manifest gained a fetch entry').toEqual([])
    expect(reading.outcome.ok, 'a refusal row was answered').toBe(false)
    if (reading.outcome.ok) return ''
    const reason = reading.outcome.reason
    for (const host of GRANTED_HOSTS) expect(reason, `the requestor reads the granted host ${host}`).not.toContain(host)
    expect(reason).not.toContain(operator.pub)
    for (const signature of at.signatures) {
      expect(reason).not.toContain(signature)
      expect(reason).not.toContain(signature.slice(0, 16))
    }
    return reason
  }

  const granted = (nodeKey: string): readonly (readonly Delegation[])[] => [[publisherLink(nodeKey, Date.now() + 3_600_000)]]

  it('the positive control: a declared and granted public task reaches the port once, through the same helper', async () => {
    const at = await shape('granting', { grants: granted, anchors: 'pinned', enrolled: true })
    expect(at.node.offersNetworkReach).toBe(true)
    const reading = await dispatch(at, await taskFor(at.node, MODULE_FETCHES_ONCE, [REACH_HOST]))
    expect(reading.outcome.ok, reading.outcome.ok ? '' : reading.outcome.reason).toBe(true)
    if (!reading.outcome.ok) return
    expect(new TextDecoder().decode((reading.outcome.output as { body: Uint8Array }).body)).toBe('reached /one')
    expect(reading.requests).toEqual([`https://${REACH_HOST}/one`])
    expect(reading.fetches.map((entry) => entry.to)).toEqual([`https://${REACH_HOST}`])
    expect(reading.log.some((line) => line.startsWith('reach granted module='))).toBe(true)
  }, 60_000)

  it('refuses a tab holding no delegation: not-granted for the requestor, no chain in the log', async () => {
    const at = await shape('no-delegation', { grants: () => [], anchors: 'pinned', enrolled: true })
    const reading = await dispatch(at, await taskFor(at.node, MODULE_FETCHES_ONCE, [REACH_HOST]))
    expect(refusedBeforeEgress(at, reading)).toBe(`refused-by-node: network reach not granted on ${at.node.peerId}`)
    expect(reading.log).toEqual([expect.stringContaining('no reach chain is configured on this node')])
  }, 60_000)

  it('refuses a tab whose only delegation has expired: not-granted for the requestor, the expiry in the log', async () => {
    const expiredAt = Date.now() - 60_000
    const at = await shape('expired', { grants: (nodeKey) => [[publisherLink(nodeKey, expiredAt)]], anchors: 'pinned', enrolled: true })
    const reading = await dispatch(at, await taskFor(at.node, MODULE_FETCHES_ONCE, [REACH_HOST]))
    const reason = refusedBeforeEgress(at, reading)
    expect(reason).toBe(`refused-by-node: network reach not granted on ${at.node.peerId}`)
    expect(reason).not.toContain(String(expiredAt))
    expect(reading.log).toEqual([expect.stringContaining(`chain 0: link 0 expired at ${expiredAt}`)])
  }, 60_000)

  it('refuses the fetch-level rows on a granting tab: undeclared host, a declared host not granted, not HTTPS', async () => {
    const at = await shape('fetch-rows', { grants: granted, anchors: 'pinned', enrolled: true })

    const undeclared = await dispatch(at, await taskFor(at.node, FETCH_UNDECLARED, [REACH_HOST]))
    expect(refusedBeforeEgress(at, undeclared)).toBe(`refused-by-node: host-not-declared: ${UNDECLARED} is not among the hosts the module declares`)
    expect(undeclared.log.find((line) => line.startsWith('fetch refused (host-not-declared)'))).toContain(`host=${UNDECLARED}`)

    const wild = await dispatch(at, await taskFor(at.node, FETCH_WILD, ['*.wild.o2.test']))
    const wildReason = refusedBeforeEgress(at, wild)
    expect(wildReason).toBe(`refused-by-node: network reach not granted on ${at.node.peerId}`)
    expect(wildReason).not.toContain(WILD_ASKED)
    expect(wild.log.find((line) => line.startsWith('reach granted'))).toContain(`hosts=${WILD_GRANTED}`)
    const refused = wild.log.find((line) => line.startsWith('fetch refused (host-not-granted)')) ?? ''
    expect(refused).toContain(`host=${WILD_ASKED}`)
    expect(refused).toContain(`grant=chain 0 sig ${at.signatures[0]?.slice(0, 16)}`)

    const http = await dispatch(at, await taskFor(at.node, FETCH_HTTP, [REACH_HOST]))
    expect(refusedBeforeEgress(at, http)).toBe('refused-by-node: not-https: this node fetches over HTTPS only')
    expect(http.log.find((line) => line.startsWith('fetch refused (not-https)'))).toContain('scheme=http:')
  }, 60_000)

  /**
   * 47-GAPS B12 on this tier, the Node matrix's case of the same name: one granting tab refuses
   * at the grant decision (the module declares only a host no chain grants) and inside the
   * guest's fetch (a declared wildcard whose asked-for name is not granted). The requestor's two
   * outcomes are equal whole; the reach log tells them apart.
   */
  it('[47-GAPS B12] gives the requestor one text for a decision-level and a fetch-level not-granted on the same tab; the log tells them apart', async () => {
    const at = await shape('b12', { grants: granted, anchors: 'pinned', enrolled: true })
    const decision = await dispatch(at, await taskFor(at.node, MODULE_FETCHES_ONCE, ['nowhere.o2.test']))
    const fetchLevel = await dispatch(at, await taskFor(at.node, FETCH_WILD, ['*.wild.o2.test']))
    const decisionText = refusedBeforeEgress(at, decision)
    const fetchText = refusedBeforeEgress(at, fetchLevel)
    expect(decisionText).toBe(fetchText)
    expect(decision.outcome).toEqual(fetchLevel.outcome)
    expect(decisionText).toBe(`refused-by-node: network reach not granted on ${at.node.peerId}`)
    expect(decision.log).toEqual([expect.stringContaining('reach refused (not-granted)')])
    expect(decision.log[0]).toContain('nowhere.o2.test')
    expect(fetchLevel.log.some((line) => line.startsWith('reach granted'))).toBe(true)
    expect(fetchLevel.log.find((line) => line.startsWith('fetch refused (host-not-granted)'))).toContain(`host=${WILD_ASKED}`)
  }, 60_000)

  it('refuses an unlabelled task as not-public and a sovereign one by CAP-01, before the guest runs', async () => {
    const at = await shape('labels', { grants: granted, anchors: 'pinned', enrolled: true })
    // One granted dispatch first, so the operator's log holds the policy these two rows' requestor
    // texts are checked against: the sovereign row's guard writes no reach line of its own.
    expect((await dispatch(at, await taskFor(at.node, MODULE_FETCHES_ONCE, [REACH_HOST]))).requests).toEqual([`https://${REACH_HOST}/one`])
    const policyInLog = (): boolean =>
      at.node.reachLog.some((line) => line.includes(`sig ${at.signatures[0]?.slice(0, 16)}`) && line.includes(`hosts=${REACH_HOST}`))

    const unlabelled = await taskFor(at.node, MODULE_FETCHES_ONCE, [REACH_HOST], 'absent')
    const absent = await dispatch(at, unlabelled)
    expect(refusedBeforeEgress(at, absent)).toContain('and the task is not labelled: network reach is granted only to a task labelled public')
    expect(absent.log).toEqual([expect.stringContaining(`reach refused (not-public) module=${unlabelled.moduleCid.toString()} label=absent`)])

    const sovereignTask = await taskFor(at.node, MODULE_FETCHES_ONCE, [REACH_HOST], 'sovereign')
    const sovereign = await dispatch(at, sovereignTask)
    expect(refusedBeforeEgress(at, sovereign)).toBe(
      `network reach refused on ${at.node.peerId}: module ${sovereignTask.moduleCid.toString()} declares network reach ` +
        '(wantsNetworkReach), and the task is labelled sovereign — a module that wants the internet cannot run against sovereign data',
    )
    expect(sovereign.log).toEqual([])
    expect(policyInLog()).toBe(true)
  }, 60_000)

  const NOT_OFFERED = [
    { why: 'unsigned-artifacts', text: 'it runs unsigned artifacts, so it has no verified record to grant from', options: { grants: granted, anchors: 'runs-unsigned-artifacts', enrolled: true } },
    { why: 'holds-no-certificate', text: 'it holds no certificate, so a requestor could not name what it fetched', options: { grants: granted, anchors: 'pinned', enrolled: false } },
    { why: 'no-reach-grants', text: 'it was configured with no reach grants', options: { grants: 'absent', anchors: 'pinned', enrolled: true } },
  ] as const satisfies readonly { why: string; text: string; options: ShapeOptions }[]

  for (const row of NOT_OFFERED) {
    it(`refuses a tab that cannot offer reach as reach-not-offered (${row.why}), by name, and a module that declares nothing still runs there`, async () => {
      const at = await shape(`not-offered-${row.why}`, row.options)
      const task = await taskFor(at.node, MODULE_FETCHES_ONCE, [REACH_HOST])
      // Dispatched before the offer is read, so a shape that wrongly offers reach reads as the
      // request that landed. The unenrolled and unsigned shapes carry a valid chain to their own
      // key; the shape without reach grants has no fetch service, so its zero is structural.
      const reading = await dispatch(at, task)
      const reason = refusedBeforeEgress(at, reading)
      expect(at.node.offersNetworkReach).toBe(false)
      expect(reason).toBe(
        `network reach refused on ${at.node.peerId}: module ${task.moduleCid.toString()} declares network reach, ` +
          `and this node does not offer it (${row.why}: ${row.text}): capability mismatch`,
      )
      expect(reading.log).toEqual([expect.stringContaining(`reach refused (reach-not-offered) module=${task.moduleCid.toString()} why=${row.why}`)])

      const quiet = await dispatch(at, await taskFor(at.node, PROBE_EMITS_TEN, null))
      expect(quiet.outcome.ok, quiet.outcome.ok ? '' : quiet.outcome.reason).toBe(true)
      if (quiet.outcome.ok) expect(quiet.outcome.output).toBe(10)
      expect(quiet.log).toEqual([])
    }, 60_000)
  }

  it('runs a module that declares nothing, unchanged, on the granting, no-delegation and expired shapes', async () => {
    const shapes = await Promise.all([
      shape('quiet-granting', { grants: granted, anchors: 'pinned', enrolled: true }),
      shape('quiet-no-delegation', { grants: () => [], anchors: 'pinned', enrolled: true }),
      shape('quiet-expired', { grants: (nodeKey) => [[publisherLink(nodeKey, Date.now() - 60_000)]], anchors: 'pinned', enrolled: true }),
    ])
    for (const at of shapes) {
      const reading = await dispatch(at, await taskFor(at.node, PROBE_EMITS_TEN, null))
      expect(reading.outcome.ok, reading.outcome.ok ? '' : reading.outcome.reason).toBe(true)
      if (reading.outcome.ok) expect(reading.outcome.output).toBe(10)
      expect(reading.requests).toEqual([])
      expect(reading.log).toEqual([])
    }
  }, 60_000)
})
