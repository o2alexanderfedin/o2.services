import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { ed25519 } from '@noble/curves/ed25519.js'
import { CID } from 'multiformats/cid'
import { chromium } from 'playwright'
import type { Browser, BrowserContext, Page } from 'playwright'
import { createServer } from 'vite'
import type { ViteDevServer } from 'vite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { delegate, signName, toHex } from '@o2/core'
import type { Delegation, NameRecord } from '@o2/core'
import type { TabNameRecord } from '@o2/browser'
import { KERNEL_RECORD, kernelBytes } from '@o2/demo'
// Test-only relative import — see the note in packages/net/src/distributed.test.ts.
import { MODULE_FETCHES_ONCE, MODULE_WRITES_PARTITION } from '../../core/src/executor/fixtures.ts'
import { fixtureViteCacheDir, launchFixtureBrowser } from './e2e-browser-launch.ts'
import { signInHarnessTab } from './e2e-signin.ts'
import { FabricNode } from './fabric-node.ts'

/**
 * NET-02 — two browser tabs, one machine, a real WebRTC data path.
 *
 * The topology this project is a bet on. Neither tab can accept a connection, so
 * both reserve on a Circuit Relay v2 peer; the relay carries only the SDP exchange,
 * and once ICE completes the job runs over a direct browser-to-browser WebRTC
 * connection with the relay out of the path.
 *
 * Two isolated `BrowserContext`s rather than two pages in one context: each gets its
 * own origin storage, so the tabs share no IndexedDB, no peer identity, and no
 * libp2p state. They are separate nodes in every sense except the machine they run
 * on — which is the one thing this test does not claim.
 *
 * Driven from Node because the pieces live on both sides of the boundary: the relay
 * and the WASM fixture are Node-side, the nodes are browser-side. Vitest's browser
 * mode gives one page per file, so genuine multi-tab work needs Playwright directly.
 */

const ROOT = fileURLToPath(new URL('../../..', import.meta.url))
const PAGE = 'packages/browser/demo/index.html'
/** The test-only page `capability-harness.ts` installs `window.o2capability` on. */
const HARNESS_PAGE = 'packages/browser/harness/capability.html'

interface Tab {
  readonly name: string
  readonly context: BrowserContext
  readonly page: Page
  readonly peerId: string
}

/** The `keypair(seed)` fixture from `packages/core/src/naming.test.ts`. */
function keypair(seed: number): { priv: Uint8Array; pub: string } {
  const priv = new Uint8Array(32).fill(seed)
  return { priv, pub: toHex(ed25519.getPublicKey(priv)) }
}

/**
 * DET-03/DATA-08 — the build authority for the fixture module these tabs run.
 *
 * Both tabs pin `harness.pub` and nothing else, which **replaces** the demo's own
 * default anchor rather than joining it (see `TabApi.start`). That is correct here: the
 * module under test is `MODULE_WRITES_PARTITION`, a fixture this harness built and signs
 * for — the demo's kernel is not involved, so the demo's build authority has no standing
 * over it.
 *
 * `unpinned` signs records that are genuine in every respect except that no tab asked
 * for them. Seeds 51 and 52 are distinct from every other fixture key in the repository
 * (1-3, 9, 11-12, 21-24, 30-31, 40-42, 50, 60, 70-82, 90-98), so a mixed-up key produces
 * a clear untrusted-signer refusal rather than an accidental pass.
 */
const harness = keypair(51)
const unpinned = keypair(52)

/** The fixture module's published name. Arbitrary, and shared by both records below. */
const FIXTURE_NAME = 'o2-two-tabs-partition-fixture'
/** The host `MODULE_FETCHES_ONCE` fetches, which the B9(a) cases declare. */
const FETCHED_HOST = 'reach.o2.test'

/**
 * A `NameRecord` in the shape that survives `page.evaluate`.
 *
 * Structured cloning does not preserve a `CID` instance — see `TabNameRecord`'s own doc
 * in `packages/browser/src/tab-api.ts`, which is the one place that reason is written
 * down.
 */
function asTabRecord(record: NameRecord): TabNameRecord {
  return { ...record, cid: record.cid.toString() }
}

/** Sign `cid` under {@link FIXTURE_NAME} with `key`, five minutes from now. */
function signFixture(key: { priv: Uint8Array }, cid: string): TabNameRecord {
  return asTabRecord(
    signName(key.priv, {
      name: FIXTURE_NAME,
      cid: CID.parse(cid),
      version: 1,
      expiresAt: Date.now() + 300_000,
    }),
  )
}

let relay: FabricNode
let relayAddr: string
let server: ViteDevServer
let browser: Browser
let baseUrl: string
let workdir: string
const tabs: Tab[] = []

/**
 * Open an isolated context, load the page, and start a node in it, pinning `anchor` (the
 * harness key unless a case says otherwise).
 */
async function openTab(name: string, anchor: string = harness.pub): Promise<Tab> {
  const context = await browser.newContext()
  const page = await context.newPage()

  // Surface page errors in the test output; a silent browser failure here is
  // otherwise indistinguishable from a timeout.
  page.on('pageerror', (error) => {
    process.stderr.write(`[${name}] page error: ${error.message}\n`)
  })
  page.on('console', (message) => {
    if (message.type() === 'error') process.stderr.write(`[${name}] console: ${message.text()}\n`)
  })

  await page.goto(`${baseUrl}${PAGE}`)
  await page.waitForFunction(() => typeof window.o2 !== 'undefined', null, { timeout: 30_000 })

  // BROW-01 has no test-only bypass: a harness consents for the same reason a
  // visitor clicks the button, and `signInHarnessTab` grants it BARE — no reporting — which
  // is what the start-outcome case below reads as *one visitor declining to be counted*.
  // AUTH-06, `42-06`: it signs in for the same reason too, because `window.o2.start`
  // refuses with `SignedOutError` until somebody has opened their own envelope.
  await signInHarnessTab(page)
  const peerId = await page.evaluate(
    async ([address, store, anchor]) => {
      // DET-03: this tab will run a module exactly when `harness` signed for it — see
      // `harness` above. Replaces the demo's default anchor rather than joining it, which
      // the third case below reads rather than assumes.
      return window.o2.start({
        relayAddrs: [address!],
        blockstoreName: store!,
        trustAnchors: [anchor!],
      })
    },
    [relayAddr, `o2-${name}`, anchor],
  )

  const tab: Tab = { name, context, page, peerId }
  tabs.push(tab)
  return tab
}

beforeAll(async () => {
  workdir = await mkdtemp(join(tmpdir(), 'o2-tabs-'))

  relay = await FabricNode.start({
    relayAdmission: 'admits-any-peer',
    startReporting: 'reports-its-own-start',
    // Comfortably above the two tabs, so a refusal cannot be mistaken for a bug.
    maxReservations: 16,
    listen: ['/ip4/127.0.0.1/tcp/0/ws'],
    // DET-03: relays, executes nothing — the subject is two tabs reaching each other.
    // See `background-tab.e2e.test.ts` for the full note.
    trustAnchors: 'runs-unsigned-artifacts',
  })
  const address = relay.browserDialableAddrs[0]
  if (address === undefined) throw new Error('relay produced no browser-dialable address')
  relayAddr = address

  // Root at the repo so workspace packages and their `./src/index.ts` entries
  // resolve without fs.allow gymnastics.
  server = await createServer({
    root: ROOT,
    logLevel: 'error',
    server: { port: 0 },
    cacheDir: fixtureViteCacheDir(ROOT),
    // Dependency pre-bundling must stay ON. Several libp2p transitive deps are
    // CommonJS (`netmask`, reached via @libp2p/utils), and without pre-bundling the
    // browser fails on `does not provide an export named 'Netmask'` — an ESM/CJS
    // interop error that looks like a missing module.
  })
  await server.listen()
  const url = server.resolvedUrls?.local[0]
  if (url === undefined) throw new Error('vite dev server produced no URL')
  baseUrl = url.endsWith('/') ? url : `${url}/`

  browser = await launchFixtureBrowser(chromium)
}, 180_000)

/**
 * 47-GAPS B7 - a tab that grants network reach, started through the capability harness.
 *
 * The demo's `TabApi.start` has no `reachGrants` field and must not grow one (47-18: the demo
 * grants nothing), so this tab is the harness page's real `BrowserNode` instead, in its own
 * context, wired as `network-reach-composition.browser.test.ts` wires a granting tab: verified
 * artifacts (`anchor`), a certificate, and an operator chain naming this tab's node key, the
 * module and `hosts`. A chain names the node key, so the tab starts once enrolled to learn it,
 * stops, and starts again on the same identity with the chain. With `grant: false` the second
 * start passes no `reachGrants`, which is the plant this file's A20 case is watched red with.
 *
 * **The target.** The tab's port is its page `fetch`; every https request in its context is
 * routed here, recorded in `hits` and answered in-process, so nothing leaves the machine.
 */
interface GrantingTab {
  readonly context: BrowserContext
  readonly page: Page
  readonly peerId: string
  readonly hits: string[]
}

const reachOperator = keypair(56)

async function openGrantingTab(options: {
  readonly name: string
  readonly relayAddr: string
  readonly anchor: string
  readonly moduleCid: string
  readonly hosts: readonly string[]
  readonly grant: boolean
}): Promise<GrantingTab> {
  const provider = await FabricNode.start({
    relayAdmission: 'admits-any-peer',
    startReporting: 'reports-its-own-start',
    listen: ['/ip4/127.0.0.1/tcp/0/ws'],
    trustAnchors: [],
    issuesCertificates: 'issues-without-an-aggregate-budget',
  })
  granting.push(provider)
  const providerAddr = provider.browserDialableAddrs[0]
  if (providerAddr === undefined) throw new Error('the enrolment provider produced no browser-dialable address')
  const context = await browser.newContext()
  const hits: string[] = []
  await context.route(
    (url) => url.protocol === 'https:',
    async (route) => {
      hits.push(route.request().url())
      // The page is on http://localhost and the target is another origin, so without this a
      // granted fetch would end as a CORS failure after the route had already counted it.
      await route.fulfill({ status: 200, contentType: 'text/plain', headers: { 'access-control-allow-origin': '*' }, body: 'reached' })
    },
  )
  const page = await context.newPage()
  page.on('pageerror', (error) => {
    process.stderr.write(`[${options.name}] page error: ${error.message}\n`)
  })
  await page.goto(`${baseUrl}${HARNESS_PAGE}`)
  await page.waitForFunction(() => typeof window.o2capability !== 'undefined', null, { timeout: 30_000 })
  const base = {
    relayAddrs: [options.relayAddr],
    blockstoreName: `o2-${options.name}`,
    trustAnchors: [options.anchor],
    sovereignty: { ownerId: 'reach-harness', canExecuteSovereign: false },
    enrollment: { userPrivateKey: [...new Uint8Array(32).fill(57)], providerAddr },
    identityProtection: { kind: 'passphrase' as const, passphrase: 'two-tabs reach harness' },
  }
  const first = await page.evaluate(async (start) => {
    const peerId = await window.o2capability.start({ ...start, whenSeedIsGone: 'mints-a-new-identity' })
    const nodeKey = window.o2capability.certificate()?.nodeKey ?? null
    await window.o2capability.stop()
    return { peerId, nodeKey }
  }, base)
  if (first.nodeKey === null) throw new Error(`${options.name} holds no certificate after enrolling`)
  const chains: readonly (readonly Delegation[])[] = [
    [
      delegate(reachOperator.priv, {
        audience: first.nodeKey,
        ownerId: reachOperator.pub,
        abilities: ['reach'],
        expiresAt: Date.now() + 600_000,
        hosts: options.hosts,
        subject: { moduleCid: options.moduleCid },
      }),
    ],
  ]
  const second = await page.evaluate(
    async ([start, grants]) => {
      const peerId = await window.o2capability.start({
        ...start,
        whenSeedIsGone: 'refuses-to-start-without-its-seed',
        ...(grants === null ? {} : { reachGrants: grants }),
      })
      return { peerId, nodeKey: window.o2capability.certificate()?.nodeKey ?? null, offers: window.o2capability.offersNetworkReach() }
    },
    [base, options.grant ? { operatorKey: reachOperator.pub, chains } : null] as const,
  )
  // The same identity on both starts, or the chain names a key this tab no longer holds.
  expect(second.peerId).toBe(first.peerId)
  expect(second.nodeKey).toBe(first.nodeKey)
  expect(second.offers).toBe(options.grant)
  await provider.stop()
  return { context, page, peerId: second.peerId, hits }
}

const granting: FabricNode[] = []
const grantingTabs: GrantingTab[] = []

afterAll(async () => {
  for (const tab of grantingTabs) {
    await tab.page.evaluate(async () => window.o2capability.stop()).catch(() => {})
    await tab.context.close().catch(() => {})
  }
  for (const node of granting) await node.stop().catch(() => {})
  for (const tab of tabs) {
    await tab.page.evaluate(async () => window.o2.stop()).catch(() => {})
    await tab.context.close().catch(() => {})
  }
  await browser?.close().catch(() => {})
  await server?.close().catch(() => {})
  await relay?.stop().catch(() => {})
  await rm(workdir, { recursive: true, force: true })
}, 120_000)

describe('NET-02 — two tabs on one machine', () => {
  it('each tab reserves on the relay and gets a dialable /webrtc address', async () => {
    const a = await openTab('a')
    const b = await openTab('b')

    expect(a.peerId).not.toBe(b.peerId)

    const [aAddrs, bAddrs] = await Promise.all([
      a.page.evaluate(async () => window.o2.waitForWebrtcAddr(60_000)),
      b.page.evaluate(async () => window.o2.waitForWebrtcAddr(60_000)),
    ])

    for (const [tab, addrs] of [
      [a, aAddrs],
      [b, bAddrs],
    ] as const) {
      expect(addrs.length).toBeGreaterThan(0)
      // A browser's WebRTC address is expressed through the relay that will carry
      // its SDP exchange — it cannot exist standalone.
      expect(addrs[0]).toContain('/webrtc')
      expect(addrs[0]).toContain(relay.peerId)
      expect(addrs[0]).toContain(tab.peerId)
    }

    // Both reservations are held simultaneously.
    expect(relay.capacity.granted).toBeGreaterThanOrEqual(2)
    expect(relay.capacity.atCapacity).toBe(false)
  }, 180_000)

  it('completes a 2x-redundant map job over a direct WebRTC connection', async () => {
    const [a, b] = tabs as [Tab, Tab]

    const bAddrs = await b.page.evaluate(async () => window.o2.waitForWebrtcAddr(60_000))
    const target = bAddrs[0]!

    // Tab A dials tab B at its /webrtc address. The relay signals; the resulting
    // connection is direct.
    const dialed = await a.page.evaluate(async (address) => window.o2.dial(address), target)
    expect(dialed).toBe(b.peerId)
    expect(await a.page.evaluate(() => window.o2.peers())).toContain(b.peerId)

    // THE claim of this phase: the relay carried only the SDP exchange, and the data
    // path is a direct WebRTC connection. libp2p marks a relayed circuit as
    // *limited* (2 min / 128 KiB); a WebRTC connection has no such limits. If the
    // job were running over the relay this assertion is what would catch it.
    const connections = await a.page.evaluate(
      async (peer) => window.o2.connectionsTo(peer),
      b.peerId,
    )
    expect(connections.length).toBeGreaterThan(0)
    const webrtc = connections.filter((c) => c.remoteAddr.includes('/webrtc'))
    expect(webrtc.length).toBeGreaterThan(0)
    for (const connection of webrtc) expect(connection.limited).toBe(false)

    // Only tab A holds the module. Tab B has a fresh IndexedDB and must pull it.
    const moduleCid = await a.page.evaluate(
      async (bytes) => window.o2.putModule(bytes),
      [...MODULE_WRITES_PARTITION],
    )

    // DET-03/DATA-08: both tabs pin `harness.pub`, so the module needs a record that key
    // signed for this exact CID. `putModule` returned it; the harness signs over it.
    const record = signFixture(harness, moduleCid)

    const report = await a.page.evaluate(
      async ([cid, peer, signed]) =>
        window.o2.runJob({
          moduleCid: cid as string,
          moduleRecord: signed as TabNameRecord,
          peerIds: [peer as string],
          shards: 4,
          redundancy: 2,
          // A submits and also executes; B executes. Two tabs, 2x redundancy.
          includeSelf: true,
        }),
      [moduleCid, b.peerId, record] as const,
    )

    expect(report.complete).toBe(true)
    // The paired positive for the two refusal cases below: the same field, in the same
    // file, shown reading the other value. An assertion that a refusal happened proves
    // nothing about the instrument unless the instrument is also seen reporting silence.
    expect(report.failures).toEqual([])
    expect(report.partitions).toEqual([0, 1, 2, 3])
    for (const replicas of report.replicas) expect(replicas).toBe(2)
    for (const agreeing of report.agreeing) {
      expect([...agreeing].sort()).toEqual([a.peerId, b.peerId].sort())
    }
    expect(report.verificationMultiplier).toBeCloseTo(2, 6)
    expect(report.rejected).toBe(0)

    // Criterion 2 — the manifest reaches the demo's real entry point (`runJob`,
    // called through `window.o2` exactly as a visitor's page does), not only a
    // test-side harness that builds its own `EgressGuard`. Both `entries.length`
    // and `violations` are checked, per 13-CONTEXT.md decision 3: a manifest with
    // zero entries reports zero violations trivially, and the two must never be
    // allowed to look alike.
    expect(report.egress.entries.length).toBeGreaterThan(0)
    expect(report.egress.violations).toEqual([])
  }, 240_000)

  /**
   * DET-03/DATA-08 — the browser tier's guard, on the live path, between two real
   * contexts.
   *
   * This is the case that goes green-to-red if the `provenance(...)` wrapper in
   * `browser-node.ts`'s executor composition is deleted. Beside it rather than inside
   * the job test above, so the accepted and refused readings are two independent runs of
   * the same instrument rather than two halves of one.
   *
   * **What it proves:** a job dispatched between two genuinely separate browser
   * contexts, over a real relay-signalled WebRTC connection, is refused when its record
   * is signed by a key no tab pinned — and the refusal carries the resolver's own
   * wording, so it is distinguishable from a relay that dropped. `complete: false` alone
   * would be produced by that too, which is exactly why the boolean is not the assertion.
   *
   * **What it does not prove:** that the refusal happened before
   * `WebAssembly.instantiate`. Nothing inside a page can watch that call. That property
   * is carried by `module-provenance.test.ts`'s call-counter readings and by
   * `signed-artifact.node.test.ts`'s never-fetched module block; neither runs in a
   * browser, and this test adds neither and claims neither.
   *
   * The demo bundle these contexts load always passes `createTaskWorker`, so the
   * executor under test here is the `WorkerExecutor`. A guard attached to some other
   * executor would fail this case rather than pass it, which is why the proof lives in
   * e2e and not in a unit test that composes its own executor.
   */
  it('refuses a job whose record no tab pinned, and says so in words', async () => {
    const [a, b] = tabs as [Tab, Tab]

    const moduleCid = await a.page.evaluate(
      async (bytes) => window.o2.putModule(bytes),
      [...MODULE_WRITES_PARTITION],
    )

    // Genuine in every respect except the one that matters: correctly signed, unexpired,
    // naming the CID actually dispatched — and signed by a key neither tab asked for.
    const forged = signFixture(unpinned, moduleCid)

    const report = await a.page.evaluate(
      async ([cid, peer, signed]) =>
        window.o2.runJob({
          moduleCid: cid as string,
          moduleRecord: signed as TabNameRecord,
          peerIds: [peer as string],
          shards: 2,
          redundancy: 2,
          includeSelf: true,
        }),
      [moduleCid, b.peerId, forged] as const,
    )

    expect(report.complete).toBe(false)
    // Asserted before anything about the text: a `some()` over an empty array is `false`
    // for the wrong reason, and would read as a passing test that measured nothing.
    expect(report.failures.length).toBeGreaterThan(0)
    expect(report.failures.some((f) => f.reason.includes('not a pinned trust anchor'))).toBe(true)
  }, 240_000)

  /**
   * The other half of "pins the harness key **and nothing else**".
   *
   * `KERNEL_RECORD` is not a forgery: it is the demo's own committed record, signed by
   * the demo's own build authority, over the CID of the kernel this repository ships. A
   * tab that had *merged* the supplied anchors with the demo default would run this job
   * happily. These tabs asked for `harness.pub`, so they must refuse it.
   *
   * That is what makes "replaced, not extended" a reading rather than a claim — and it
   * is the strongest reading available from outside the page, which is weaker than
   * inspecting the anchor set and is stated as such: it proves the demo anchor is
   * **absent**, not that the set holds exactly one entry. Nothing exposes a tab's pinned
   * anchors, and this phase does not add such a surface — that would put node
   * configuration on `window.o2`.
   *
   * `colouring-demo.e2e.test.ts` supplies the opposite direction: the same record
   * accepted by a tab that pinned nothing and therefore inherited the demo default. Both
   * directions are observed, in two files.
   */
  it('refuses the demo’s own genuine record, because these tabs asked for a different authority', async () => {
    const [a, b] = tabs as [Tab, Tab]

    const moduleCid = await a.page.evaluate(
      async (bytes) => window.o2.putModule(bytes),
      [...kernelBytes],
    )
    // The record vouches for the kernel this repository ships, and `putModule` just
    // hashed those same bytes. `kernel-build.node.test.ts` is what keeps the two equal;
    // asserted here so a drift shows up as this line rather than as a refusal with the
    // right words for the wrong reason.
    expect(moduleCid).toBe(KERNEL_RECORD.cid.toString())

    const report = await a.page.evaluate(
      async ([cid, peer, signed]) =>
        window.o2.runJob({
          moduleCid: cid as string,
          moduleRecord: signed as TabNameRecord,
          peerIds: [peer as string],
          shards: 2,
          redundancy: 2,
          includeSelf: true,
        }),
      [moduleCid, b.peerId, asTabRecord(KERNEL_RECORD)] as const,
    )

    expect(report.complete).toBe(false)
    expect(report.failures.length).toBeGreaterThan(0)
    expect(report.failures.some((f) => f.reason.includes('not a pinned trust anchor'))).toBe(true)
  }, 240_000)

  it('leaves the pulled blocks in the second tab’s IndexedDB', async () => {
    const [a, b] = tabs as [Tab, Tab]

    // The module was only ever put into tab A. Tab B pulled it over the WebRTC
    // connection during the job, and it persisted browser-side — DATA-02 holding on
    // the real path rather than in a unit test.
    const moduleCid = await a.page.evaluate(
      async (bytes) => window.o2.putModule(bytes),
      [...MODULE_WRITES_PARTITION],
    )

    expect(await b.page.evaluate(async (cid) => window.o2.hasBlock(cid), moduleCid)).toBe(true)

    // Blocks: the module, plus one input per shard from the previous test.
    const stored = await b.page.evaluate(async () => window.o2.storedBlocks())
    expect(stored).toBeGreaterThanOrEqual(1 + 4)
  }, 120_000)

  /**
   * The panel presents an aggregate that now exists, and the count beside it is honest.
   *
   * **This case was inverted on 2026-08-04 and the sentence it used to make is kept
   * here rather than deleted.** It read *"renders no peer aggregate beside a report
   * that can only hold this tab"*, and it was right for exactly as long as its premise
   * held: `serveAgent`'s report branch is the only absorber of a peer's start outcome,
   * and every production call site opted out of it with the `'keeps-no-ledger'`
   * sentinel, so a merged report could only ever contain this tab's own row however
   * many peers were asked. Plan 20-02 removed the premise — both node factories now
   * build a real `StartOutcomeLedger` and record their own row into it — and **this case
   * went red on that change alone, before any render was touched**: `expected '0 of 2
   * reported starts failed (0.0%)…' to contain 'no start outcomes reported'`.
   *
   * ## The reading is a family, not a count
   *
   * `openTab` calls `grantConsent()` bare, so `reportingAllowed` is false and this tab
   * sends `outcome: null`. It therefore contributes **nothing** — not to a peer, and not
   * to its own merged view, because `publishStartOutcome` records the local outcome only
   * when there is one. Every row in this panel was learned from somebody else.
   *
   * The load-bearing row is `other`. That is the **Node** tier's family label
   * (`fabric-node.ts`'s `OWN_START_FAMILY`), it arrives from the relay's own ledger, and
   * there is no user-agent string a chromium tab could report that yields it — a count
   * above 1 is satisfiable by an accident or a double-record, and a family this tab has
   * no expression to produce is not.
   *
   * ## What this file does NOT carry
   *
   * **Criterion 5's reading is not here.** Two tabs of one engine share a family label
   * and `mergeOverlapping` takes the maximum per `(browser, result)` key, so a
   * two-chromium fixture cannot tell two browser peers from one. That reading is
   * `peer-ledger.e2e.test.ts`, across three engines. What this case holds is narrower and
   * still worth holding: the demo panel's own rendering, the restored contributor count,
   * and the fact that a visitor who declined to be counted still sees everything.
   *
   * This file runs in the `e2e` project only, so nothing about it is visible to the
   * `npm run test:unit` loop.
   */
  it('renders the merged aggregate a declining tab could not have produced', async () => {
    const [a] = tabs as [Tab]

    // `page.evaluate`, not a locator click: `#refresh-report` lives inside `#main`,
    // which stays hidden until `reveal()` runs on a button press, and this harness
    // drives `window.o2` directly rather than clicking Start. A locator click would
    // fail actionability and the test would go red for the wrong reason.
    await a.page.evaluate(() => {
      document.getElementById('refresh-report')?.click()
    })
    await a.page.waitForFunction(
      () => (document.getElementById('report')?.textContent ?? 'not asked yet') !== 'not asked yet',
      null,
      { timeout: 30_000 },
    )
    const panel = await a.page.evaluate(() => document.getElementById('report')?.textContent ?? '')

    // The load-bearing assertion: a tally line for a family this tab cannot express.
    // Anchored on `describeStartReport`'s two-space row indent so a blind spot note
    // mentioning the word `other` in prose cannot satisfy it.
    expect(panel).toMatch(/^ {2}other: /m)

    // The paired negative, so the row above is shown to be a *merge* rather than this
    // tab's own outcome having been counted after all. This tab declined, so the
    // summary line it would produce alone is exactly the string this used to assert.
    expect(panel).not.toContain('no start outcomes reported')

    // The restored juxtaposition, and the anti-vacuity reading on it. `0 of 0 asked`
    // renders just as happily as a real fan-out, so the count is parsed rather than
    // matched: every peer asked answered, and at least two were asked — the other tab
    // and the relay.
    const answering = /peers answering: (\d+) of (\d+) asked/.exec(panel)
    expect(answering).not.toBeNull()
    const [reached, asked] = [Number(answering?.[1]), Number(answering?.[2])]
    expect(asked).toBeGreaterThanOrEqual(2)
    expect(reached).toBe(asked)

    // That same bare `grantConsent()` is one visitor declining to be counted, and the
    // running-node path is the only place that count could be dropped — no unit test
    // can import the demo glue that passes it. Still local, still never transmitted.
    expect(panel).toContain('not counted: 1')
  }, 120_000)

  /**
   * 47-GAPS B7, the paired negative - the same declaring module, sent to tabs that hold no reach
   * grants, is refused by name and nothing is fetched.
   *
   * Tabs A and B both pin `harness.pub`, so provenance accepts the record on each. Neither was
   * given `reachGrants` (the demo's `TabApi.start` has no such field), so each refuses every
   * shard as `reach-not-offered` with the reason `no-reach-grants`, read by the requestor as a
   * capability mismatch. Phase 47 rules that refusal correct. The routes on both contexts count
   * https requests.
   *
   * **Amended 2026-11-22 (plan 47-16, 47-GAPS B9(a)).** This case sent `MODULE_WRITES_PARTITION`,
   * which never calls `fetch`, so its zero request count could not fail. It now sends
   * `MODULE_FETCHES_ONCE`, which fetches `https://reach.o2.test/one`, and the case after it sends
   * the same module to a granting tab and reads that request at the route. On A and B, which have
   * no fetch service, the zero is still structural rather than a refusal that stopped a request:
   * the named refusal carries this case, and the paired positive is what shows the module
   * fetches and the route counts.
   */
  it('refuses a declaring module that fetches on tabs that hold no reach grants, by name, and fetches nothing', async () => {
    const [a, b] = tabs as [Tab, Tab]
    const hits: string[] = []
    for (const tab of [a, b]) {
      await tab.context.route(
        (url) => url.protocol === 'https:',
        async (route) => {
          hits.push(route.request().url())
          await route.fulfill({ status: 200, contentType: 'text/plain', headers: { 'access-control-allow-origin': '*' }, body: 'reached' })
        },
      )
    }
    const moduleCid = await a.page.evaluate(
      async (bytes) => window.o2.putModule(bytes),
      [...MODULE_FETCHES_ONCE],
    )
    const declaring = asTabRecord(
      signName(harness.priv, {
        name: FIXTURE_NAME,
        cid: CID.parse(moduleCid),
        version: 1,
        expiresAt: Date.now() + 300_000,
        wantsNetworkReach: true,
        wantedHosts: [FETCHED_HOST],
      }),
    )
    const report = await a.page.evaluate(
      async ([cid, peer, signed]) =>
        window.o2.runJob({
          moduleCid: cid as string,
          moduleRecord: signed as TabNameRecord,
          peerIds: [peer as string],
          shards: 4,
          redundancy: 2,
          includeSelf: true,
        }),
      [moduleCid, b.peerId, declaring] as const,
    )
    for (const tab of [a, b]) await tab.context.unrouteAll()
    process.stderr.write(
      `[B7-] complete=${String(report.complete)} statuses=${report.statuses.join(',')} ` +
        `failures=${report.failures.map((f) => f.reason).join(' | ')}\n`,
    )
    expect(report.complete).toBe(false)
    expect(report.statuses).not.toContain('network-attested')
    expect(report.failures.length).toBeGreaterThan(0)
    for (const failure of report.failures) {
      expect(failure.reason).toContain('declares network reach, and this node does not offer it (no-reach-grants')
      expect(failure.reason).toContain('capability mismatch')
    }
    expect(new Set(report.failures.map((f) => f.nodeId))).toEqual(new Set([a.peerId, b.peerId]))
    expect(hits).toEqual([])
  }, 240_000)

  /**
   * 47-GAPS B9(a), the paired positive: the same fetching module, sent from tab A to a granting
   * tab, reaches the route. This is what makes the negative's zero a reading of this harness
   * rather than of a module that never fetches: here the count is one or more.
   */
  it('runs the same fetching module on a granting tab, and the route counts its request', async () => {
    const [a] = tabs as [Tab]
    const moduleCid = await a.page.evaluate(
      async (bytes) => window.o2.putModule(bytes),
      [...MODULE_FETCHES_ONCE],
    )
    const f = await openGrantingTab({
      name: 'f',
      relayAddr,
      anchor: harness.pub,
      moduleCid,
      hosts: [FETCHED_HOST],
      grant: true,
    })
    grantingTabs.push(f)
    const aAddrs = await a.page.evaluate(async () => window.o2.waitForWebrtcAddr(60_000))
    expect(await f.page.evaluate(async (address) => window.o2capability.dial(address), aAddrs[0] as string)).toBe(a.peerId)
    const declaring = asTabRecord(
      signName(harness.priv, {
        name: FIXTURE_NAME,
        cid: CID.parse(moduleCid),
        version: 1,
        expiresAt: Date.now() + 300_000,
        wantsNetworkReach: true,
        wantedHosts: [FETCHED_HOST],
      }),
    )
    const report = await a.page.evaluate(
      async ([cid, peer, signed]) =>
        window.o2.runJob({
          moduleCid: cid as string,
          moduleRecord: signed as TabNameRecord,
          peerIds: [peer as string],
          shards: 1,
          redundancy: 1,
          includeSelf: false,
        }),
      [moduleCid, f.peerId, declaring] as const,
    )
    const fLog = await f.page.evaluate(() => window.o2capability.reachLog())
    process.stderr.write(
      `[B9a+] complete=${String(report.complete)} statuses=${report.statuses.join(',')} hits=${f.hits.join(',')}\n` +
        `[B9a+] reach log ${fLog.join(' | ')}\n`,
    )
    expect(f.hits.length, fLog.join(' | ')).toBeGreaterThan(0)
    expect(f.hits).toContain(`https://${FETCHED_HOST}/one`)
    expect(fLog.some((line) => line.startsWith(`reach granted module=${moduleCid}`))).toBe(true)
    expect(report.statuses).toEqual(['network-attested'])
  }, 240_000)

  /**
   * 47-GAPS A20 — a declaring module through `runJob`, read off the report.
   *
   * The record declares network reach, so `submitJob` runs each shard on one executor and the
   * shard comes back `network-attested`: one answer, never compared. Tab C pins a key that
   * signed nothing here, so every shard placed on C is refused there by provenance. Tab A holds
   * no reach grants, so every shard placed on A is refused there by name (the case above). Tab
   * G is the granting tab: harness-started, pinned to `harness.pub`, enrolled, with an operator
   * chain naming its node key, this module and `api.example.org` (47-GAPS B7). Every shard is
   * placed again until G answers, which `DEFAULT_MAX_GENERATIONS` (3) allows across three
   * nodes. Each such shard's `network-attested` result therefore carries the earlier refusals in
   * its `failures`. `report.failures` must not report them: the shard answered. That is the line
   * in `main.ts` this case exists to hold, and the plant that drops its `network-attested` arm
   * turns it red. **Corrected 2026-11-22 (B7):** this read "placed again on tab A, which
   * answers"; since 47-13 a tab with no grant refuses a declaring module, so G answers instead.
   */
  it('reports a declaring module\'s shards as network-attested, and an earlier refusal nowhere as a failure', async () => {
    const [a] = tabs as [Tab]
    const c = await openTab('c', unpinned.pub)
    const cAddrs = await c.page.evaluate(async () => window.o2.waitForWebrtcAddr(60_000))
    expect(await a.page.evaluate(async (address) => window.o2.dial(address), cAddrs[0] as string)).toBe(c.peerId)

    const moduleCid = await a.page.evaluate(
      async (bytes) => window.o2.putModule(bytes),
      [...MODULE_WRITES_PARTITION],
    )
    const g = await openGrantingTab({
      name: 'g',
      relayAddr,
      anchor: harness.pub,
      moduleCid,
      hosts: ['api.example.org'],
      grant: true,
    })
    grantingTabs.push(g)
    const aAddrs = await a.page.evaluate(async () => window.o2.waitForWebrtcAddr(60_000))
    expect(await g.page.evaluate(async (address) => window.o2capability.dial(address), aAddrs[0] as string)).toBe(a.peerId)
    const declaring = asTabRecord(
      signName(harness.priv, {
        name: FIXTURE_NAME,
        cid: CID.parse(moduleCid),
        version: 1,
        expiresAt: Date.now() + 300_000,
        wantsNetworkReach: true,
        wantedHosts: ['api.example.org'],
      }),
    )

    const report = await a.page.evaluate(
      async ([cid, peer, signed]) =>
        window.o2.runJob({
          moduleCid: cid as string,
          moduleRecord: signed as TabNameRecord,
          peerIds: [...(peer as readonly string[])],
          shards: 4,
          redundancy: 2,
          includeSelf: true,
        }),
      [moduleCid, [c.peerId, g.peerId], declaring] as const,
    )

    process.stderr.write(
      `[A20] complete=${String(report.complete)} statuses=${report.statuses.join(',')} ` +
        `failures=${String(report.failures.length)} partitions=${report.partitions.join(',')}\n` +
        `[A20] failure reasons ${[...new Set(report.failures.map((f) => f.reason))].join(' | ')}\n`,
    )
    expect(report.complete).toBe(true)
    expect(report.statuses).toEqual(['network-attested', 'network-attested', 'network-attested', 'network-attested'])
    // Never reported as agreed ...
    expect(report.partitions).toEqual([-1, -1, -1, -1])
    expect(report.replicas).toEqual([0, 0, 0, 0])
    expect(report.agreeing).toEqual([[], [], [], []])
    // ... and never as a failure, although C refused every shard it was offered.
    expect(report.failures).toEqual([])
    // That C was offered a shard at all, so the line above is not vacuous: frames left tab A for
    // C inside the job's egress window. C fetches nothing before its provenance check refuses,
    // so a frame to C is a dispatch to C.
    const sentTo = [...new Set(report.egress.entries.map((entry) => entry.to))]
    process.stderr.write(`[A20] egress destinations ${sentTo.join(',')}\n`)
    expect(sentTo, 'no frame left tab A for tab C, so no shard was offered to the refusing tab').toContain(c.peerId)
    // 47-GAPS B7: G is the tab that answered, and it answered because it granted.
    const gLog = await g.page.evaluate(() => window.o2capability.reachLog())
    expect(gLog.some((line) => line.startsWith(`reach granted module=${moduleCid}`)), gLog.join(' | ')).toBe(true)
    // Neither module here calls `fetch`, so this is 0 by construction; it is recorded, not proved.
    expect(g.hits).toEqual([])
  }, 240_000)
})
