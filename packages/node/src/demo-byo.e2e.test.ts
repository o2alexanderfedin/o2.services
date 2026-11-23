import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ed25519 } from '@noble/curves/ed25519.js'
import { delegate, signName, toHex } from '@o2/core'
import type { Delegation } from '@o2/core'
import { KERNEL_RECORD, KERNEL_TRUST_ANCHOR, kernelBytes, piKernelBytes } from '@o2/demo'
import { CID } from 'multiformats/cid'
import { chromium } from 'playwright'
import type { Browser, BrowserContext, Page } from 'playwright'
import { createServer } from 'vite'
import type { ViteDevServer } from 'vite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { fixtureViteCacheDir, launchFixtureBrowser } from './e2e-browser-launch.ts'
import { signInDemoTab } from './e2e-signin.ts'
// Test-only relative import, the one `two-tabs.e2e.test.ts` takes.
import { MODULE_FETCHES_ONCE } from '../../core/src/executor/fixtures.ts'
import { FabricNode } from './fabric-node.ts'

/**
 * Both arms of bring-your-own, read off the screen — Plan 27-07, UI-SPEC section 4.5.
 *
 * ## The arm this file exists for
 *
 * **A module signed by a key this tab does not pin is refused, and the refusal is READ rather
 * than waited out.** That is the whole design of the surface: `TabApi.runJob` requires
 * `moduleRecord` by construction, and its docblock says why — making the field optional *would
 * let a caller write the refusal rather than the job and discover it as a timeout*. So the
 * refused arm below asserts on a rendered reason, records the elapsed time as a number, and
 * asserts that number against the accepted arm's. A future regression to timeout-discovery is
 * then visible as a figure rather than as a slow suite.
 *
 * ## Every reading is taken off the SCREEN and cross-checked against the run
 *
 * `window.__o2LastByoRun` is published by the page's own submit handler and is what each
 * screen reading is compared against — the same forcing function `window.__o2LastPiRun` is one
 * surface over. *The right value read from the wrong object* is the divergence class this
 * repository's mutation ledger records against this tier; without the hook this file could
 * only compare the page with itself.
 *
 * ## The form is driven through its own inputs, never through `page.evaluate`
 *
 * `page.fill`, `page.check`, `page.uncheck`. The validity model and the disabled reason are
 * part of what this surface delivers, and a harness that wrote page state directly would test
 * neither.
 *
 * ## Why the form opens filled, and what that costs this file
 *
 * `scripts/sign-kernel.ts` discards its private half on every run, so the only records in
 * existence under the anchor a stock tab pins are the two committed in
 * `packages/demo/src/kernel-record.ts`. An empty form would open at a state no visitor could
 * ever leave. It opens on `KERNEL_RECORD`, and this file's accepted arm therefore presses the
 * control **without typing anything** — which is also what lets
 * `demo-liveness.e2e.test.ts`'s P5 drive this surface with no edit to it.
 *
 * What it costs: the accepted arm dispatches the demo's colouring kernel against `runJob`'s
 * canonical `{a: <shard index>}`, which is not a colouring problem. The guest answers it
 * deterministically with a well-formed partial carrying **no partition field**, every replica
 * agrees, and every entry of `report.partitions` is the `-1` sentinel for a reason that is not
 * *no agreement*. That is measured here rather than assumed, and it is why `surfaces/byo.ts`
 * reads `partitions[i]` beside `agreeing[i]`.
 */

const ROOT = fileURLToPath(new URL('../../..', import.meta.url))
const PAGE = 'packages/browser/demo/index.html'
/** The test-only page `capability-harness.ts` installs `window.o2capability` on. */
const HARNESS_PAGE = 'packages/browser/harness/capability.html'

/** UI-SPEC's Y6 unavailable sentence, quoted so a reworded page reddens rather than passes. */
const NO_PLACEMENT = 'No placement: no shard reached agreement.'
/** UI-SPEC's Y10 unavailable sentence. */
const NO_REFUSALS =
  'No refusals: no node declined a shard — the placement reading above says whether every shard was agreed.'

/**
 * A key nobody pins. Seed 53, distinct from every other fixture key in this repository
 * (1-3, 9, 11-12, 21-24, 30-31, 40-42, 50-52, 60, 70-82, 90-98), so a mixed-up key produces a
 * clear untrusted-signer refusal rather than an accidental pass.
 */
const unpinnedPriv = new Uint8Array(32).fill(53)
const unpinnedPub = toHex(ed25519.getPublicKey(unpinnedPriv))

/**
 * A record that is genuine in every respect except the one that matters.
 *
 * Same name, same CID, same version, same expiry as `KERNEL_RECORD` — correctly signed, over
 * the real payload, naming the module actually dispatched — and signed by a key this tab does
 * not pin. **Minted here rather than corrupted**: a malformed signature would produce a
 * different refusal, and the claim this file makes is about *provenance*, not about parsing.
 */
const forged = signName(unpinnedPriv, {
  name: KERNEL_RECORD.name,
  cid: KERNEL_RECORD.cid,
  version: KERNEL_RECORD.version,
  expiresAt: KERNEL_RECORD.expiresAt,
})

/** The report the page published about the dispatch it just rendered. */
interface ByoHook {
  readonly complete: boolean
  readonly partitions: readonly number[]
  readonly agreeing: readonly (readonly string[])[]
  readonly replicas: readonly number[]
  /** 47-GAPS A20: each shard's verification class, as `TabJobReport.statuses`. */
  readonly statuses: readonly string[]
  readonly verificationMultiplier: number
  readonly fetched: number
  readonly rejected: number
  readonly failures: readonly { readonly nodeId: string; readonly reason: string }[]
  readonly egress: {
    readonly entries: readonly unknown[]
    readonly totalBytes: number
    readonly violations: readonly string[]
    /**
     * EGR-01. Declared here because this file's sovereign arms assert the rendered sentence
     * against it: it is the only field on the manifest that can tell *the run registered no
     * sovereign data* from *the guard saw no sovereign data leave*, and reading the page
     * without it is how this file spent two days requiring the false one.
     */
    readonly registeredSovereign: number
  }
  readonly attestation: { readonly kind?: string; readonly description?: string; readonly reason?: string }
}

/** One `[data-region]` inside `#s-byo`, as plain data. */
interface ByoRegion {
  readonly id: string
  readonly text: string
}

let relay: FabricNode
let relayAddr: string
let server: ViteDevServer
let browser: Browser
let baseUrl: string
let workdir: string
const contexts: BrowserContext[] = []
let tabA: Page
let tabB: Page

async function openPage(name: string, query: string): Promise<Page> {
  const context = await browser.newContext()
  contexts.push(context)
  const page = await context.newPage()
  page.on('pageerror', (error) => {
    process.stderr.write(`[${name}] page error: ${error.message}\n`)
  })
  page.on('console', (message) => {
    if (message.type() === 'error') process.stderr.write(`[${name}] console: ${message.text()}\n`)
  })
  await page.goto(`${baseUrl}${PAGE}${query}`)
  await page.waitForFunction(() => typeof window.o2 !== 'undefined', null, { timeout: 60_000 })
  // BROW-01 has no test-only bypass: a harness consents by pressing the button a visitor
  // presses, and joins by pressing the button a visitor presses.
  await page.click('#allow')
  // `42-04` moved the door: `#allow` reveals `#signin`, and `#main` is what UNLOCK reveals.
  await signInDemoTab(page)
  return page
}

/** Select the surface the way a visitor does — the tab, which writes the hash. */
async function showByo(page: Page): Promise<void> {
  await page.click('#nav-byo')
  await page.waitForSelector('#s-byo', { state: 'visible', timeout: 30_000 })
}

/**
 * Press `Dispatch this module` and wait for the surface's own text view to be rewritten.
 *
 * Returns the elapsed milliseconds. The refused arm asserts on that number: a refusal
 * discovered as a timeout is the failure this surface exists to prevent, and a summary that
 * only said *it passed* would not notice the day it starts being discovered that way again.
 */
async function dispatch(page: Page, budgetMs: number): Promise<number> {
  await page.waitForFunction(
    () => document.getElementById('run-byo')?.hasAttribute('disabled') === false,
    null,
    { timeout: 120_000 },
  )
  const before = (await page.textContent('#byo-report')) ?? ''
  const started = Date.now()
  await page.click('#run-byo')
  // The text view and the thirteen regions are written by one `applyRender` call, so the view
  // changing IS the dispatch having produced a reading. The control is deliberately not the
  // signal: this page's reconciler re-enables it on a one-second tick.
  await page.waitForFunction(
    (was) => (document.getElementById('byo-report')?.textContent ?? '') !== was,
    before,
    { timeout: budgetMs },
  )
  return Date.now() - started
}

/** Every bring-your-own region, off the screen. */
async function byoRegions(page: Page): Promise<ByoRegion[]> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('#s-byo [data-region]')).map((element) => ({
      id: element.getAttribute('data-region') ?? '',
      text: (element.textContent ?? '').trim(),
    })),
  )
}

/** The report the page published, read fresh in the same page. */
async function byoHook(page: Page): Promise<ByoHook> {
  const raw = await page.evaluate(() => {
    const value = (window as unknown as Record<string, unknown>)['__o2LastByoRun']
    return value === undefined || value === null ? null : JSON.stringify(value)
  })
  expect(
    raw,
    'the page published no window.__o2LastByoRun, so every reading below would be the page compared against itself',
  ).not.toBeNull()
  return JSON.parse(raw as string) as ByoHook
}

/** P8's hook, read fresh in the same page — the receipt this surface rendered. */
async function attestationHook(page: Page): Promise<{ description?: string; reason?: string }> {
  const raw = await page.evaluate(() => {
    const value = (window as unknown as Record<string, unknown>)['__o2LastAttestation']
    return value === undefined || value === null ? null : JSON.stringify(value)
  })
  expect(raw, 'the page published no window.__o2LastAttestation for this dispatch').not.toBeNull()
  return JSON.parse(raw as string) as { description?: string; reason?: string }
}

/**
 * Print every region, verbatim, for the arm named.
 *
 * Not decoration. 27-04's summary had to be corrected because it *inferred* regions from the
 * shipped symbols and then said it had read them. A summary claiming what is on screen should
 * be quoting this output and nothing else.
 */
function printRegions(arm: string, regions: readonly ByoRegion[]): void {
  for (const region of regions) {
    process.stderr.write(`[${arm}] ${region.id} = ${region.text.replace(/\n/g, ' ⏎ ')}\n`)
  }
}

function textOf(regions: readonly ByoRegion[], id: string): string {
  const found = regions.find((region) => region.id === id)
  expect(found, `${id} is not on the bring-your-own surface at all`).toBeDefined()
  return (found as ByoRegion).text
}

/** The disabled control's visible reason, and whether the control is disabled. */
async function control(page: Page): Promise<{ disabled: boolean; reason: string }> {
  return page.evaluate(() => ({
    disabled: (document.getElementById('run-byo') as HTMLButtonElement).disabled,
    reason: (document.getElementById('byo-validity')?.textContent ?? '').trim(),
  }))
}

/** Put the form back to this bundle's own record, through the page's own inputs. */
async function restoreDefaults(page: Page): Promise<void> {
  await page.fill('#byo-module-cid', KERNEL_RECORD.cid.toString())
  await page.fill('#byo-record-name', KERNEL_RECORD.name)
  await page.fill('#byo-record-cid', KERNEL_RECORD.cid.toString())
  await page.fill('#byo-record-version', String(KERNEL_RECORD.version))
  await page.fill('#byo-record-expires', String(KERNEL_RECORD.expiresAt))
  await page.fill('#byo-record-signer', KERNEL_RECORD.signer)
  await page.fill('#byo-record-signature', KERNEL_RECORD.signature)
  await page.uncheck('#byo-sovereign')
  await page.fill('#byo-owner-id', '')
  // 47-GAPS A21's reach pair, back to a record that declares nothing.
  await page.uncheck('#byo-wants-network-reach')
  await page.fill('#byo-wanted-hosts', '')
}

beforeAll(async () => {
  workdir = await mkdtemp(join(tmpdir(), 'o2-demo-byo-'))
  // DET-03: the demo's own anchor, matching what `bin/seed.ts` pins with no flags. The tabs
  // dispatch the demo's signed kernel, so the authority that vouches for it is the one that
  // belongs in the relay too.
  relay = await FabricNode.start({
    relayAdmission: 'admits-any-peer',
    startReporting: 'reports-its-own-start',
    maxReservations: 16,
    listen: ['/ip4/127.0.0.1/tcp/0/ws'],
    trustAnchors: [KERNEL_TRUST_ANCHOR],
  })
  const address = relay.browserDialableAddrs[0]
  if (address === undefined) throw new Error('relay produced no browser-dialable address')
  relayAddr = address

  server = await createServer({ root: ROOT, logLevel: 'error', server: { port: 0 }, cacheDir: fixtureViteCacheDir(ROOT) })
  await server.listen()
  const url = server.resolvedUrls?.local[0]
  if (url === undefined) throw new Error('vite dev server produced no URL')
  baseUrl = url.endsWith('/') ? url : `${url}/`

  browser = await launchFixtureBrowser(chromium)
}, 420_000)

afterAll(async () => {
  for (const context of contexts) await context.close().catch(() => {})
  await browser?.close().catch(() => {})
  await server?.close().catch(() => {})
  await relay?.stop().catch(() => {})
  await rm(workdir, { recursive: true, force: true })
}, 180_000)

describe('bring your own — the record is required, and the refusal is read rather than timed out', () => {
  /** Filled by the accepted arm and compared against by the refused arm's elapsed reading. */
  let acceptedMs = 0
  let refusedMs = 0

  it('has two nodes computing, on the page, before anything is dispatched', async () => {
    // Opened and joined one at a time, which is `demo-liveness.e2e.test.ts`'s order rather
    // than a preference: the two tabs find each other through the relay's reservation store,
    // and a tab that has not reserved yet is not there to be found.
    const join = async (name: string): Promise<Page> => {
      const page = await openPage(name, `?relay=${encodeURIComponent(relayAddr)}`)
      // **No `#join` click since `42-04`.** This fixture serves the page with a relay in the
      // query string, so `revealMain` starts the node on unlock and disables the control
      // while it does — a click here would wait on a button the page has already spent.
      // What "joined" means is unchanged, and it is the wait below.
      await page.waitForFunction(
        () => document.getElementById('state')?.dataset['tone'] === 'live',
        null,
        { timeout: 120_000 },
      )
      return page
    }
    tabA = await join('a')
    tabB = await join('b')

    // One harness intervention, named: tab A dials tab B's WebRTC address once, as every
    // other two-tab spec here does. Rendezvous over the relay's reservation store would get
    // there on its own timetable; the dial makes *when* deterministic without changing *what*.
    const bAddrs = await tabB.evaluate(async () => window.o2.waitForWebrtcAddr(120_000))
    const bPeerId = await tabB.evaluate(() => window.o2.addresses().peerId)
    expect(await tabA.evaluate(async (addr) => window.o2.dial(addr), bAddrs[0] as string)).toBe(
      bPeerId,
    )

    await tabA.waitForFunction(
      () => (document.getElementById('peers')?.textContent ?? '').includes('2 node(s) computing'),
      null,
      { timeout: 120_000 },
    )
    expect(await tabA.textContent('#peers')).toContain('2 node(s) computing')
    await showByo(tabA)
  }, 900_000)

  /**
   * UI-SPEC section 7.5, and the copy the surface exists to put on screen before a refusal.
   *
   * Asserted before anything is dispatched, because that is the whole claim: a visitor is told
   * that this tab pins one authority *first*, not after waiting out a job.
   */
  it('states the provenance rule above the form, and labels every input visibly', async () => {
    const shape = await tabA.evaluate(() => {
      const panel = document.getElementById('s-byo') as HTMLElement
      const inputs = Array.from(panel.querySelectorAll('input'))
      return {
        notice: (document.getElementById('byo-notice')?.textContent ?? '').trim(),
        primaries: panel.querySelectorAll('.btn-primary').length,
        buttons: panel.querySelectorAll('button').length,
        secondaries: Array.from(panel.querySelectorAll('button'))
          .filter((button) => !button.classList.contains('btn-primary'))
          .map((button) => button.id),
        describedBy: document.getElementById('run-byo')?.getAttribute('aria-describedby') ?? '',
        formDescribedBy: document.getElementById('byo-form')?.getAttribute('aria-describedby') ?? '',
        statusRole: document.getElementById('byo-status')?.getAttribute('role') ?? '',
        unlabelled: inputs
          .filter((input) => document.querySelector(`label[for="${input.id}"]`) === null)
          .map((input) => input.id),
        placeholders: inputs
          .filter((input) => input.getAttribute('placeholder') !== null)
          .map((input) => input.id),
        values: Object.fromEntries(
          inputs
            .filter((input) => input.type !== 'checkbox')
            .map((input) => [input.id, input.value]),
        ),
        sovereignChecked: (document.getElementById('byo-sovereign') as HTMLInputElement).checked,
        reachChecked: (document.getElementById('byo-wants-network-reach') as HTMLInputElement).checked,
      }
    })

    // The copy, verbatim on the four clauses that carry the claim.
    expect(shape.notice).toContain('This tab pins one build authority')
    expect(shape.notice).toContain('refused by every executor it reaches')
    expect(shape.notice).toContain('in the fabric’s own words')
    expect(shape.notice).toContain('there is no value you can enter here that turns the check off')

    // UI-SPEC section 7.5: a visible label per input, and no placeholder standing in for one.
    expect(shape.unlabelled, 'an input on this form has no visible label').toEqual([])
    expect(shape.placeholders, 'a placeholder is standing in for a label').toEqual([])
    // A floor: an empty input set would satisfy both of the above. Nine as of 2026-08-17 —
    // the seven record fields, the owner id, and `#byo-gateway`, which AOT-05's fetch added.
    // Ten as of 2026-11-21: 47-GAPS A21 added `#byo-wanted-hosts` (its checkbox is not counted).
    expect(Object.keys(shape.values).length).toBe(10)

    // **One primary, and now exactly one secondary — changed 2026-08-17 from "no other button
    // at all", and the reason the sentence changed is worth keeping.** It read that way so P5
    // in `demo-liveness.e2e.test.ts` had exactly one control to discover on this surface. P5
    // does not in fact require that: it drives the primary and then drives every *non*-primary
    // button it finds enabled, which is why `#fetch-byo` is deliberately not `.btn-primary`.
    // What the original assertion was really protecting is that a visitor cannot mistake which
    // control dispatches, and that survives: `Dispatch this module` is still the only primary.
    expect(shape.primaries).toBe(1)
    expect(shape.buttons).toBe(2)
    expect(shape.secondaries).toEqual(['fetch-byo'])
    expect(shape.describedBy).toBe('byo-validity')
    expect(shape.formDescribedBy).toBe('byo-failures')
    expect(shape.statusRole).toBe('status')

    // The form opens on this bundle's own record — the only one in existence under the anchor
    // this tab pins, because `sign-kernel.ts` discards its private half at signing time.
    expect(shape.values['byo-module-cid']).toBe(KERNEL_RECORD.cid.toString())
    expect(shape.values['byo-record-name']).toBe(KERNEL_RECORD.name)
    expect(shape.values['byo-record-cid']).toBe(KERNEL_RECORD.cid.toString())
    expect(shape.values['byo-record-version']).toBe(String(KERNEL_RECORD.version))
    expect(shape.values['byo-record-expires']).toBe(String(KERNEL_RECORD.expiresAt))
    expect(shape.values['byo-record-signer']).toBe(KERNEL_RECORD.signer)
    expect(shape.values['byo-record-signature']).toBe(KERNEL_RECORD.signature)
    expect(shape.values['byo-owner-id']).toBe('')
    // AOT-05's gateway root opens **empty**, and that is a decision rather than an oversight.
    // A path gateway must answer `Content-Type: application/wasm` or the streaming compiler
    // refuses the response, and public IPFS path gateways sniff a type from the payload — so a
    // baked-in default would be a real host that always fails. `gateway-module.ts`'s header
    // carries the argument; this line is what stops one being added quietly.
    expect(shape.values['byo-gateway']).toBe('')
    expect(shape.sovereignChecked).toBe(false)
    // 47-GAPS A21: the form opens on a record that declares nothing.
    expect(shape.values['byo-wanted-hosts']).toBe('')
    expect(shape.reachChecked).toBe(false)

    // Y1, on screen and equal to the anchor a stock tab pins.
    const regions = await byoRegions(tabA)
    expect(textOf(regions, 'byo/pinned-anchor')).toBe(KERNEL_TRUST_ANCHOR)
    expect(textOf(regions, 'byo/shard-input')).toContain('{ a: <shard index> }')
    expect(textOf(regions, 'byo/shard-input')).toContain('carries no caller-supplied input')
  }, 120_000)

  /**
   * The validity model, driven through the page's own inputs.
   *
   * Every case here asserts the control is disabled **and** that the reason names the field,
   * because a disabled control with no reason is the same defect as a placeholder — UI-SPEC
   * section 4.5 says so in those words.
   */
  it('disables the control with a reason naming every field it is missing', async () => {
    const ready = await control(tabA)
    // The floor. Every negative below is only a reading if the control is seen enabled first.
    expect(ready.disabled, 'the control is already disabled before anything was cleared').toBe(false)
    expect(ready.reason, 'the reason element is empty while the form is valid').not.toBe('')
    process.stderr.write(`[validity] ready → "${ready.reason}"\n`)

    const cases: { readonly what: string; readonly apply: () => Promise<void>; readonly names: string }[] = [
      {
        what: 'the module CID cleared',
        apply: async () => tabA.fill('#byo-module-cid', ''),
        names: 'module CID',
      },
      {
        what: 'the record signature cleared',
        apply: async () => tabA.fill('#byo-record-signature', ''),
        names: 'record signature',
      },
      {
        what: 'the record version made unparsable',
        apply: async () => tabA.fill('#byo-record-version', 'one'),
        names: 'record version',
      },
      {
        what: "the record's cid disagreeing with the module cid",
        apply: async () => tabA.fill('#byo-record-cid', KERNEL_RECORD.cid.toString().slice(0, -1)),
        names: "the record's cid does not match the module cid",
      },
      {
        what: 'the sovereign box checked with no owner id',
        apply: async () => tabA.check('#byo-sovereign'),
        names: 'owner id',
      },
    ]

    for (const arm of cases) {
      await restoreDefaults(tabA)
      await arm.apply()
      const state = await control(tabA)
      process.stderr.write(`[validity] ${arm.what} → disabled=${state.disabled} "${state.reason}"\n`)
      expect(state.disabled, `${arm.what}: the control is still enabled`).toBe(true)
      expect(state.reason, `${arm.what}: the disabled state carries no reason`).not.toBe('')
      expect(state.reason, `${arm.what}: the reason does not name it`).toContain(arm.names)
    }

    // Nothing was dispatched by any of the above: the text view still holds its pre-run
    // literal, which is the only way to say *the form refused rather than the fabric*.
    expect((await tabA.textContent('#byo-report'))?.trim()).toBe('nothing dispatched yet')
    await restoreDefaults(tabA)
    expect((await control(tabA)).disabled).toBe(false)
  }, 300_000)

  /** THE ACCEPTED ARM. The form as it opens, dispatched with nothing typed. */
  describe('a record this tab pins', () => {
    let regions: readonly ByoRegion[] = []
    let hook: ByoHook
    let report = ''

    it('dispatches and completes, with every reading equal to the run', async () => {
      await restoreDefaults(tabA)
      acceptedMs = await dispatch(tabA, 900_000)
      regions = await byoRegions(tabA)
      hook = await byoHook(tabA)
      report = (await tabA.textContent('#byo-report')) ?? ''

      process.stderr.write(
        `[accepted] ${acceptedMs}ms complete=${hook.complete} shards=${hook.partitions.length} ` +
          `multiplier=${hook.verificationMultiplier} failures=${hook.failures.length} ` +
          `partitions=[${hook.partitions.join(',')}] ` +
          `violations=${hook.egress.violations.length}\n`,
      )
      printRegions('accepted', regions)

      expect(hook.complete).toBe(true)
      expect(hook.failures).toEqual([])

      // Y3, Y7, Y8, Y9 — against the run, never against a literal this file holds.
      expect(textOf(regions, 'byo/complete')).toBe('true')
      expect(textOf(regions, 'byo/verification-multiplier')).toBe(
        hook.verificationMultiplier.toFixed(2) + '×',
      )
      expect(textOf(regions, 'byo/fetched')).toBe(String(hook.fetched))
      expect(textOf(regions, 'byo/rejected')).toBe(String(hook.rejected))
      // P6's property on this surface: the multiplier's string occurs character for character
      // in the surface's own text view, because both come out of one record.
      expect(report).toContain(hook.verificationMultiplier.toFixed(2) + '×')

      // Y5 — one row per shard, and the counts are the run's. Every shard agreed on this
      // arm, so every row is a number; the refused arm below is where the sentinel appears.
      expect(textOf(regions, 'byo/replicas').split('\n')).toEqual(
        hook.replicas.map((replicas, index) => `shard ${index}: ${replicas}`),
      )
      for (const replicas of hook.replicas) expect(replicas).toBeGreaterThan(0)

      // Y6 — placement, naming the nodes the run named.
      const placement = textOf(regions, 'byo/agreeing')
      expect(placement).not.toBe(NO_PLACEMENT)
      for (const [index, nodes] of hook.agreeing.entries()) {
        expect(placement).toContain(`shard ${index}: ${nodes.join(', ')}`)
      }

      // Y10 — no refusals, said in UI-SPEC's own words rather than as an empty element.
      expect(textOf(regions, 'byo/failures')).toBe(NO_REFUSALS)

      // Y13 — this dispatch carried no owner.
      expect(textOf(regions, 'byo/sovereign-label')).toContain('public')
      expect(textOf(regions, 'byo/sovereign-label')).toContain('nothing in it was registered')
    }, 900_000)

    /**
     * Y4, and the measurement that made this file's Y4 rendering what it is.
     *
     * Every partition is `-1` here, and **not because a shard failed to agree** — `complete` is
     * true and every shard has agreeing replicas. `runJob` derives the index from `output.p`
     * and the demo's colouring kernel writes `{c, s}`, so the sentinel means *this module wrote
     * no index*. Rendering UI-SPEC's `no agreement` there would say the opposite of what the
     * run reports one field over, which is why `surfaces/byo.ts` reads the two together.
     */
    it('never renders the partition sentinel as a number, and never as the wrong sentence', () => {
      const rows = textOf(regions, 'byo/partitions').split('\n')
      expect(rows.length).toBe(hook.partitions.length)
      for (const [index, partition] of hook.partitions.entries()) {
        const agreed = (hook.agreeing[index] ?? []).length > 0
        const row = rows[index] as string
        expect(row).not.toContain('-1')
        if (!agreed) {
          expect(row).toBe(`shard ${index}: no agreement`)
        } else if (partition < 0) {
          expect(row).toBe(`shard ${index}: no partition index — this module’s output carries no such field`)
        } else {
          expect(row).toBe(`shard ${index}: ${partition}`)
        }
      }
      // The reading this case is about, recorded as a fact rather than left implicit: these
      // shards agreed AND carry the sentinel, which is the pair UI-SPEC's Y4 row does not cover.
      const agreedWithSentinel = hook.partitions.filter(
        (partition, index) => partition < 0 && (hook.agreeing[index] ?? []).length > 0,
      ).length
      process.stderr.write(
        `[accepted] shards that agreed and carry the -1 sentinel: ${agreedWithSentinel} of ${hook.partitions.length}\n`,
      )
    })

    it("renders the receipt in the kernel's own words, checked against a fresh reading", async () => {
      const attestation = await attestationHook(tabA)
      const rendered = textOf(regions, 'byo/attestation')
      // Section 5.1 and P8: the receipt arm equals `description` exactly; the absence arm
      // contains `reason` verbatim. Compared against a reading taken in the same page.
      if (attestation.description !== undefined) {
        expect(rendered).toBe(attestation.description)
      } else {
        expect(attestation.reason).toBeDefined()
        expect(rendered).toContain(attestation.reason as string)
      }
      process.stderr.write(`[accepted] attestation → ${rendered.replace(/\n/g, ' ⏎ ')}\n`)
    })

    it('measures what left the device, count and sentence inseparable', () => {
      const egress = textOf(regions, 'byo/egress')
      expect(egress).toContain('What left this device:')
      expect(egress).toContain('withheld')
      // Y12's arm for a public dispatch. The count alone would read as a sovereignty proof.
      //
      // EGR-01: the sentence is asserted together with the manifest fact that makes it TRUE
      // here, which is what the sovereign arms further down assert the negative of. This
      // dispatch left `#byo-sovereign` unchecked, so nothing was registered and the guard
      // really did have nothing to hold back.
      expect(hook.egress.registeredSovereign).toBe(0)
      expect(egress).toContain('registered no sovereign data')
      expect(report).toContain('withheld')
    })
  })

  /** THE REFUSED ARM. Same CID, same name, same expiry — a signer this tab does not pin. */
  describe('a record signed by a key this tab does not pin', () => {
    let regions: readonly ByoRegion[] = []
    let hook: ByoHook

    it('is refused, and the refusal is on screen inside the normal timeout', async () => {
      await restoreDefaults(tabA)
      // Only two fields change. The record is correctly signed over the real payload, names
      // the module actually dispatched, and has not expired — so the only thing wrong with it
      // is who signed it, which is what makes this a provenance reading and not a parse one.
      await tabA.fill('#byo-record-signer', forged.signer)
      await tabA.fill('#byo-record-signature', forged.signature)
      expect(forged.signer).toBe(unpinnedPub)
      expect(forged.signer).not.toBe(KERNEL_TRUST_ANCHOR)
      expect((await control(tabA)).disabled, 'a well-formed record is refused by the FORM').toBe(
        false,
      )

      refusedMs = await dispatch(tabA, 900_000)
      regions = await byoRegions(tabA)
      hook = await byoHook(tabA)

      process.stderr.write(
        `[refused] ${refusedMs}ms complete=${hook.complete} failures=${hook.failures.length}\n`,
      )
      for (const failure of hook.failures) {
        process.stderr.write(`[refused] ${failure.nodeId}: ${failure.reason}\n`)
      }
      printRegions('refused', regions)

      expect(hook.complete).toBe(false)
      // Asserted before anything about the text: a `some()` over an empty array is `false` for
      // the wrong reason and would read as a passing test that measured nothing.
      expect(hook.failures.length).toBeGreaterThan(0)

      // **The claim this arm exists for.** The refusal was rendered, and it was rendered
      // without waiting out a timeout. Compared against the accepted arm taken in the same
      // run rather than against an absolute, so the reading survives a slower machine.
      expect(
        refusedMs,
        `the refusal took ${refusedMs}ms against an accepted dispatch's ${acceptedMs}ms in the same run — a refusal that costs an order of magnitude more than an acceptance is one being discovered as a timeout`,
      ).toBeLessThan(Math.max(acceptedMs * 10, 60_000))
    }, 900_000)

    it("renders every refusal verbatim, nodeId and reason, in the fabric's own words", () => {
      const rendered = textOf(regions, 'byo/failures')
      expect(rendered).not.toBe(NO_REFUSALS)
      // **Verbatim**, compared against what the run returned rather than against a string this
      // file holds. A page that prefixed or paraphrased the reason would still contain a line
      // per failure, which is why the comparison is against the hook and is exact.
      for (const failure of hook.failures) {
        expect(rendered).toContain(`${failure.nodeId}: ${failure.reason}`)
      }
      expect(rendered.split('\n').length).toBe(hook.failures.length)
      // The refusal is a PROVENANCE refusal — the thing this surface's copy promises — and not
      // a dropped connection that happened to produce the same boolean.
      expect(hook.failures.some((failure) => failure.reason.includes('not a pinned trust anchor'))).toBe(
        true,
      )
    })

    it('says no shard was placed, in UI-SPEC’s own sentence', () => {
      expect(textOf(regions, 'byo/agreeing')).toBe(NO_PLACEMENT)
      expect(textOf(regions, 'byo/complete')).toBe('false')
      // Every shard's row says no agreement — and here that sentence is TRUE, which is the
      // pair the accepted arm above showed is not automatic.
      for (const [index, nodes] of hook.agreeing.entries()) {
        expect(nodes).toEqual([])
        expect(textOf(regions, 'byo/partitions')).toContain(`shard ${index}: no agreement`)
      }
    })

    /**
     * The other two sentinels, and the one that would be easiest to ship by accident.
     *
     * `main.ts` maps a shard that did not agree to `replicas: 0`, and `submitJob` computes
     * `verificationMultiplier` as `useful === 0 ? 0 : gross / useful` — so on a run where
     * nothing agreed both fields are **zero as a sentinel**. Rendered as figures they read
     * *no replicas were needed* and *verification was free*, directly above eighteen
     * refusals. Measured here rather than reasoned about: both zeros are real in the hook
     * and neither reaches the screen as a quantity.
     */
    it('renders no zero for the replica count or the verification cost', () => {
      expect(hook.verificationMultiplier).toBe(0)
      for (const replicas of hook.replicas) expect(replicas).toBe(0)

      expect(textOf(regions, 'byo/verification-multiplier')).toBe(
        'No cost measured: no shard produced an answer, so there is no verified work to divide the total by.',
      )
      expect(textOf(regions, 'byo/replicas').split('\n')).toEqual(
        hook.replicas.map((_unused, index) => `shard ${index}: no agreement`),
      )

      // The sweep, with its two exemptions stated rather than quietly excluded.
      //
      // `byo/fetched` and `byo/rejected` are `activity()`-style counters: their zero is a
      // real observation — this tab pulled no block over the wire and refused none for a CID
      // mismatch — and prose in place of it would be replacing a measurement with a sentence.
      // Every other zero on this surface is written by the fabric as a stand-in for *there
      // was nothing to report*, and those are the ones a figure must never carry.
      const TRUE_COUNTERS = ['byo/fetched', 'byo/rejected']
      const zeros = regions
        .filter((region) => /^\s*0(\.0+)?×?\s*$/.test(region.text))
        .map((region) => region.id)
      expect(
        zeros.filter((id) => !TRUE_COUNTERS.includes(id)),
        'a bring-your-own region reads as the quantity zero on a run where nothing was measured',
      ).toEqual([])
      // And the exemption is not a hole: both counters are asserted to be exactly the run's
      // own figures in the accepted arm above, and here they are asserted to be what the hook
      // says rather than merely tolerated at zero.
      expect(textOf(regions, 'byo/fetched')).toBe(String(hook.fetched))
      expect(textOf(regions, 'byo/rejected')).toBe(String(hook.rejected))
    })
  })

  /** THE SOVEREIGN ARM. The one dispatch in this demo that can register an owner row. */
  describe('the sovereign option, which is one control pair', () => {
    /**
     * The owner id every node descriptor this page builds declares.
     *
     * `attestedNodes` in `packages/browser/demo/main.ts` hardcodes `ownerId: 'public'` on every
     * descriptor it returns, and `eligibleNodes` (`packages/core/src/sovereignty.ts`) places a
     * sovereign shard only on a node whose `ownerId` **equals** the shard's. So this literal
     * is the one owner id a dispatch from this page can be placed for, and every other one is
     * correctly reported as unplaceable. The next case asserts that the literal is still there,
     * so the day a tab is handed a real owner identity this arm reddens and is re-planned
     * rather than quietly measuring something else.
     */
    const OWNER_THE_NODES_DECLARE = 'public'
    /** An owner id no node in this fabric declares. */
    const OWNER_NOBODY_DECLARES = 'o2-demo-byo-owner'

    it('EGR-01 — is refused as unplaceable for an owner no node declares, and nothing leaves the device', async () => {
      await restoreDefaults(tabA)
      await tabA.check('#byo-sovereign')
      // Checked with no owner id, the control is disabled and names the field. Asserted here
      // as well as in the validity block, because this is the state a visitor reaches by
      // pressing the checkbox rather than by clearing something.
      const half = await control(tabA)
      expect(half.disabled).toBe(true)
      expect(half.reason).toContain('owner id')

      await tabA.fill('#byo-owner-id', OWNER_NOBODY_DECLARES)
      expect((await control(tabA)).disabled).toBe(false)

      const elapsed = await dispatch(tabA, 900_000)
      const regions = await byoRegions(tabA)
      const hook = await byoHook(tabA)
      process.stderr.write(
        `[sovereign·unowned] ${elapsed}ms complete=${hook.complete} ` +
          `frames=${hook.egress.entries.length} bytes=${hook.egress.totalBytes} ` +
          `violations=${hook.egress.violations.length}\n`,
      )
      printRegions('sovereign·unowned', regions)

      // The sovereignty property, seen from the submitter's side: a shard nobody may run is
      // stalled rather than run somewhere else. Nothing left the device because there was
      // nowhere it was allowed to go.
      expect(hook.complete).toBe(false)
      for (const nodes of hook.agreeing) expect(nodes).toEqual([])
      expect(hook.egress.entries.length).toBe(0)
      expect(hook.egress.totalBytes).toBe(0)
      // Y13 still reports what was submitted.
      expect(textOf(regions, 'byo/sovereign-label')).toContain('sovereign')
      expect(textOf(regions, 'byo/sovereign-label')).toContain(OWNER_NOBODY_DECLARES)

      // **EGR-01, on the arm where the old sentence was most obviously false.** Nothing was
      // placed and nothing left, so a manifest read alone cannot tell this apart from a run
      // that had no sovereign data to begin with — and the page used to say the second about
      // the first, directly beneath Y13 saying the first. The count is what separates them,
      // and the egress region is asserted against it here rather than only printed.
      expect(hook.egress.registeredSovereign).toBe(hook.partitions.length)
      expect(hook.egress.registeredSovereign).toBeGreaterThan(0)
      const unownedEgress = textOf(regions, 'byo/egress')
      expect(
        unownedEgress,
        'Y13 says every shard was submitted owner-pinned and the egress region says the run registered no sovereign data — one render pass, two contradictory readings, which is the finding EGR-01 names',
      ).not.toContain('registered no sovereign data')
      expect(unownedEgress).toContain(
        `registered ${hook.egress.registeredSovereign} sovereign shard`,
      )
    }, 900_000)

    it('EGR-01 — places a shard for the owner this page’s node descriptors declare, and records the egress branch', async () => {
      // The forcing function for the literal above. `attestedNodes` is read from disk rather
      // than trusted, so the day this page hands a tab a real owner identity the arm below
      // stops measuring what it claims to and says so here first.
      //
      // **HALF OF THAT DAY ARRIVED ON 2026-08-18, and this guard is narrowed rather than
      // relaxed.** `attestedNodes` no longer declares `ownerId: 'public'` on *every*
      // descriptor: SCHED-01's lookup (`discoveredPool`, same file) replaces the
      // placeholder outright for every peer it qualifies, and a discovered descriptor carries
      // the certified user key. The literal below is now the **fallback** rather than the
      // rule, so the source check alone would go on passing while quietly ceasing to describe
      // this fixture — which is the precise failure it was written to prevent.
      //
      // What actually makes this arm's owner id the placeable one is that the tabs here hold
      // no certificate, so the lookup declines before it asks and every descriptor falls back.
      // That is read off the running page below rather than argued, so the day these tabs are
      // enrolled this case reddens naming the reason instead of silently dispatching for an
      // owner nobody declares.
      const mainSource = readFileSync(join(ROOT, 'packages/browser/demo/main.ts'), 'utf8')
      expect(
        mainSource,
        "attestedNodes no longer falls back to ownerId: 'public', so the owner id this arm dispatches for is no longer the one the fabric would place — re-plan this case",
      ).toContain(`ownerId: '${OWNER_THE_NODES_DECLARE}'`)

      await restoreDefaults(tabA)
      await tabA.check('#byo-sovereign')
      await tabA.fill('#byo-owner-id', OWNER_THE_NODES_DECLARE)
      expect((await control(tabA)).disabled).toBe(false)

      const elapsed = await dispatch(tabA, 900_000)
      const regions = await byoRegions(tabA)
      const hook = await byoHook(tabA)

      // The arm actually rendered, named by BOTH facts (EGR-01). This line read
      // `violations.length === 0 ? 'registered-no-sovereign-data' : 'WITHHELD'` until
      // 2026-08-10 — a two-way label for a three-way branch, which printed the name of the
      // false sentence into the record of every clean sovereign run.
      const branch =
        hook.egress.violations.length > 0
          ? 'WITHHELD'
          : hook.egress.registeredSovereign === 0
            ? 'registered-no-sovereign-data'
            : `registered-${hook.egress.registeredSovereign}-none-withheld`
      process.stderr.write(
        `[sovereign·placed] ${elapsed}ms ARM=${branch} complete=${hook.complete} ` +
          `placed=${hook.agreeing.filter((nodes) => nodes.length > 0).length}/${hook.agreeing.length} ` +
          `frames=${hook.egress.entries.length} bytes=${hook.egress.totalBytes} ` +
          `violations=${hook.egress.violations.length}\n`,
      )
      printRegions('sovereign·placed', regions)

      // The precondition the paragraph above names, off the running page. `asked: false` is
      // the lookup declining for want of a pinned issuer, which is the only state in which
      // every descriptor this page builds carries the fallback owner id.
      const lookup = await tabA.evaluate(() => window.o2.lastCandidates())
      process.stderr.write(`[sovereign·placed] lastCandidates = ${JSON.stringify(lookup)}\n`)
      expect(
        lookup?.asked,
        'this tab now runs a candidate lookup, so some descriptor may carry a certified owner id and the literal this arm dispatches for is no longer the whole story — re-plan this case',
      ).toBe(false)

      expect(textOf(regions, 'byo/sovereign-label')).toContain('sovereign')

      // Y12, against whichever branch the run actually produced. Reported rather than
      // demanded: this is the first place in this demo where the withheld branch is reachable
      // at all, and which one fired is a finding either way — so the branch is written to
      // stderr above and asserted here against what the manifest says, never against a hope.
      //
      // **What this block asserted until 2026-08-10, and why replacing it was the fix.** The
      // empty-violations arm read `expect(egress).toContain('registered no sovereign data')`.
      // It passed — and it was a green spec *requiring* the page to say something false about
      // this very dispatch, which submits owner-pinned shards on every shard. EGR-01. The
      // replacement below asserts the two facts separately and would go red if either were
      // conflated with the other again: the count must equal the shards this arm submitted,
      // and the *no sovereign data* sentence is forbidden on a run that registered some,
      // whichever of the two clean branches fired.
      const egress = textOf(regions, 'byo/egress')
      expect(egress).toContain('What left this device:')

      // Fact one: what the RUN submitted. Asserted before anything about the text, so a page
      // that rendered the right words off a manifest that had lost the count cannot pass.
      expect(
        hook.egress.registeredSovereign,
        'this arm submits every shard owner-pinned, so the manifest must report one sovereign registration per shard — a zero here is the count never reaching the page, which is the defect EGR-01 closed and not a property of the run',
      ).toBe(hook.partitions.length)
      expect(hook.egress.registeredSovereign).toBeGreaterThan(0)

      // Fact two: what the GUARD saw. The sentence that speaks for the run must never be the
      // one that only speaks for the guard.
      expect(
        egress,
        'the page told a visitor this run registered no sovereign data, on a dispatch that registered ' +
          `${hook.egress.registeredSovereign} — the two facts are conflated again`,
      ).not.toContain('registered no sovereign data')
      if (hook.egress.violations.length === 0) {
        expect(egress).toContain(`registered ${hook.egress.registeredSovereign} sovereign shard`)
        expect(egress).toContain('saw none of them leave')
      } else {
        expect(egress).toContain('WITHHELD')
        expect(egress).toContain('They were not sent anywhere.')
        for (const violation of hook.egress.violations) expect(egress).toContain(violation)
      }
    }, 900_000)
  })
})

/**
 * AOT-05's last mile, driven through the page a visitor uses — added 2026-08-17.
 *
 * ## What was missing, exactly
 *
 * `streaming-load.ts` has been able to fetch a `.wasm` from a content-addressed gateway,
 * verify it against its CID and compile it through the streaming API since Plan 26. Nothing
 * called it. `reachability-guard.node.test.ts` carried the fact in its own words —
 * *"Nobody has wired a gateway fetch into a page and nobody has decided to"* — so the two
 * halves of the AOT flow never met: `tools/aot/cli.ts` writes bytes and signs a record, the
 * form above can carry the **record**, and the **bytes** had no route into a running tab.
 * Every CID this bundle does not ship came back `module block missing` from every shard.
 *
 * `#fetch-byo` is that route and these arms are what say so from outside the page.
 *
 * ## The gateway is intercepted, and that is the point rather than a convenience
 *
 * `page.route` answers `https://gateway.invalid/ipfs/…` in-process. A real gateway could
 * only ever demonstrate the honest case; the case that matters is a gateway that answers
 * with **the wrong artifact**, which no honest gateway produces and which is precisely what
 * the CID check exists to catch. So the refused arm serves a real, valid, compilable
 * WebAssembly module — this bundle's *other* kernel — under the CID of the one that was
 * asked for. Nothing about it is malformed. Only its identity is wrong.
 *
 * ## `hasBlock` before and after is the whole proof, and the dispatch is not
 *
 * The block transition is unambiguous: this tab has never dispatched, so nothing but the
 * fetch can have put those bytes in its store. The dispatch that follows is deliberately
 * *not* offered as proof that the fetch supplied the bytes — the submit handler also puts a
 * bundled module when the form names one, so on this CID the two are indistinguishable after
 * the fact. It is here to show the fetched module then runs, which is the other half of the
 * sentence, and it is stated this way rather than left for a reader to work out.
 */
describe('bring your own — a module pulled from a gateway, verified, and refused when it is not the one', () => {
  const GATEWAY = 'https://gateway.invalid/ipfs/'
  const MODULE_CID = KERNEL_RECORD.cid.toString()

  /** A fresh tab, so nothing it holds can have come from an earlier arm of this file. */
  let tabC: Page

  /** Requests the routed gateway actually received. Asserted, never merely printed. */
  let served: string[] = []

  /** Answer every gateway request with `bytes`, as a path gateway serving a raw block would. */
  async function serve(page: Page, bytes: Uint8Array): Promise<void> {
    await page.unroute(`${GATEWAY}*`).catch(() => {})
    await page.route(`${GATEWAY}*`, async (route) => {
      served.push(route.request().url())
      await route.fulfill({
        status: 200,
        // Exact, parameters and all — `loadArtifact` compares the whole header and the
        // WebAssembly Web API spec forbids even an empty parameter.
        contentType: 'application/wasm',
        // The page is on http://localhost and the gateway is another origin, so without this
        // the fetch fails as a CORS error and every arm below would pass for the wrong reason.
        headers: { 'access-control-allow-origin': '*' },
        body: Buffer.from(bytes),
      })
    })
  }

  /** Press *Fetch this module* and wait for its own text view to be rewritten. */
  async function fetchModule(page: Page): Promise<string> {
    const before = (await page.textContent('#byo-fetch')) ?? ''
    await page.click('#fetch-byo')
    await page.waitForFunction(
      (was) => {
        const text = document.getElementById('byo-fetch')?.textContent ?? ''
        return text !== was && text !== 'fetching…'
      },
      before,
      { timeout: 120_000 },
    )
    return (await page.textContent('#byo-fetch')) ?? ''
  }

  const holdsModule = async (page: Page): Promise<boolean> =>
    page.evaluate(async (cid) => window.o2.hasBlock(cid), MODULE_CID)

  it('opens a tab that holds no module at all, and fills the gateway root', async () => {
    tabC = await openPage('c', `?relay=${encodeURIComponent(relayAddr)}`)
    // No `#join` click since `42-04` — see the note in the two-tab `join` helper above.
    await tabC.waitForFunction(
      () => document.getElementById('state')?.dataset['tone'] === 'live',
      null,
      { timeout: 120_000 },
    )
    await showByo(tabC)

    // The premise every arm below rests on. This tab has dispatched nothing and executed
    // nothing, so it holds no module — and a tab that already held it would make the accepted
    // arm's transition unreadable.
    expect(
      await holdsModule(tabC),
      'this tab has dispatched nothing, so it must hold no module before the fetch — an arm that ' +
        'starts holding it cannot show the fetch put it there',
    ).toBe(false)

    // The form opens on this bundle's own record; only the gateway root is typed, through the
    // input a visitor types into.
    await tabC.fill('#byo-gateway', GATEWAY)
    expect(await tabC.textContent('#byo-fetch')).toBe('nothing fetched yet')
  }, 900_000)

  it('refuses bytes that are not the artifact the CID names, and stores nothing', async () => {
    // A real module, correctly typed, that compiles — and is the wrong one. Served under the
    // colouring kernel's CID, so only the digest comparison can tell.
    served = []
    await serve(tabC, piKernelBytes)
    const text = await fetchModule(tabC)

    expect(served, 'the arm did not reach the gateway at all, so it proves nothing').toEqual([
      `${GATEWAY}${MODULE_CID}`,
    ])
    expect(text).toContain('Nothing was fetched')
    expect(text).toContain(MODULE_CID)
    expect(text).toContain('was requested but')
    expect(text).toContain('the artifact was not stored, returned, or run')
    // The refusal is not decoration. The bytes arrived, compiled, and were dropped.
    expect(
      await holdsModule(tabC),
      'the page rendered a cid-mismatch refusal and stored the bytes anyway — the sentence and ' +
        'the behaviour have come apart, which is worse than either failure alone',
    ).toBe(false)
  }, 900_000)

  it('fetches the real artifact, verifies it, and puts it where a dispatch can reach it', async () => {
    served = []
    await serve(tabC, kernelBytes)
    const text = await fetchModule(tabC)

    expect(served).toEqual([`${GATEWAY}${MODULE_CID}`])
    expect(text).toContain('and verified them against')
    expect(text).toContain(MODULE_CID)
    expect(text).toContain(`${GATEWAY}${MODULE_CID}`)
    expect(text).toContain(String(kernelBytes.length))
    // The page says what it has NOT established in the same breath. A visitor reading
    // "verified" is one step from "cleared to run", and the signature has not been checked by
    // anything yet.
    expect(text).toContain('Verified is not cleared to run')

    // The transition nothing else in this tab can explain.
    expect(
      await holdsModule(tabC),
      'the page reported a verified fetch and the module is not in the store — the reading and ' +
        'the store disagree',
    ).toBe(true)
  }, 900_000)

  it('then dispatches the module it fetched, and every shard agrees', async () => {
    // Not offered as proof that the FETCH supplied the bytes — see this describe's header. It
    // is the other half of the sentence: a module pulled from a gateway runs.
    const elapsed = await dispatch(tabC, 600_000)
    const hook = await byoHook(tabC)
    expect(hook.complete, `dispatch of the fetched module did not complete in ${elapsed} ms`).toBe(
      true,
    )
    expect(hook.failures).toEqual([])
    // The fetch reading survives the dispatch. It is its own text view precisely so a run
    // cannot overwrite what a visitor was told about where the module came from.
    expect(await tabC.textContent('#byo-fetch')).toContain('and verified them against')
  }, 900_000)
})

/**
 * 47-GAPS A21 — a declaring record entered through the form, run, and reported as declaring.
 *
 * The page pins an anchor whose private half nobody holds, so no harness can sign a record
 * this page would accept, and an unpinned signer reads `untrusted-signer` whether or not the
 * reach fields arrive. So this tab is restarted once, through `window.o2.start`, pinning a key
 * this harness holds: one named intervention, the same one `two-tabs.e2e.test.ts` makes for
 * every tab. Everything after it goes through the page's own inputs and its own handler.
 *
 * **Its own relay, and the reason was measured.** On this file's shared relay the first run
 * found tabs A, B and C by rendezvous and placed shards on them; they pin the demo's anchor, so
 * they refused (`not a pinned trust anchor`) while the two shards tab D ran itself came back
 * `network-attested`. Its own relay pins the harness key and carries no other tab, so nothing
 * here can refuse the record for its signer.
 *
 * Before A21 the form had no reach inputs and `recordOf` dropped both fields, so the record
 * reached every executor without them and was refused as `bad-signature`. Now the record is
 * read as declaring: every shard is `network-attested` and nothing is reported as a failure.
 *
 * **Amended 2026-11-22 (47-GAPS B7).** Since 47-13 a node with no reach grants refuses a
 * declaring module by name, so tab D and the solo relay, which hold none, can no longer be the
 * nodes that answer. The first case below reads exactly that refusal. The second adds one more
 * peer on the solo relay: a granting tab started through the capability harness (the demo
 * grants nothing, 47-18), pinned to the harness key, which tab D finds as a connected peer.
 */
describe('bring your own — a record that declares network reach, entered through the form', () => {
  // Seed 55: distinct from every other fixture key in the repository (53 is this file's
  // unpinned key, 54 is byo-surface.node.test.ts's).
  const harnessPriv = new Uint8Array(32).fill(55)
  const harnessPub = toHex(ed25519.getPublicKey(harnessPriv))
  const HOSTS = ['*.cdn.example.org', 'api.example.org'] as const
  let tabD: Page
  let soloRelay: FabricNode | undefined
  let soloAddr: string
  const granting: FabricNode[] = []
  const grantingTabs: GrantingTab[] = []

  /**
   * 47-GAPS B7 - a tab that grants network reach, started through the capability harness.
   *
   * The demo's `TabApi.start` has no `reachGrants` field and must not grow one (47-18: the
   * demo grants nothing), so the granting tab is the harness page's real `BrowserNode`, in its
   * own context, wired as `network-reach-composition.browser.test.ts` wires one: verified
   * artifacts, a certificate, and an operator chain naming its node key, the kernel and
   * {@link HOSTS}. A chain names the node key, so the tab starts once enrolled to learn it,
   * stops, and starts again on the same identity with the chain. With `grant: false` the
   * second start passes no `reachGrants`, the plant A21 is watched red with. Its port is its
   * page `fetch`, and every https request in its context is routed here, recorded in `hits`
   * and answered in-process. Duplicated from `two-tabs.e2e.test.ts` rather than imported, as
   * `attestation-ui.e2e.test.ts` duplicates `showByo`: neither file's fixture can move the other's.
   */
  interface GrantingTab {
    readonly context: BrowserContext
    readonly page: Page
    readonly peerId: string
    readonly hits: string[]
  }

  const reachOperatorPriv = new Uint8Array(32).fill(58)
  const reachOperatorPub = toHex(ed25519.getPublicKey(reachOperatorPriv))

  /** A provider that issues certificates, so tabs enrolled at the same one pin the same issuer. */
  async function startEnrolmentProvider(): Promise<FabricNode> {
    const provider = await FabricNode.start({
      relayAdmission: 'admits-any-peer',
      startReporting: 'reports-its-own-start',
      listen: ['/ip4/127.0.0.1/tcp/0/ws'],
      trustAnchors: [],
      issuesCertificates: 'issues-without-an-aggregate-budget',
    })
    granting.push(provider)
    return provider
  }

  /**
   * `shared`, when given, is the enrolment provider and stays up: 47-GAPS B14 enrols the
   * submitter and two harness tabs at one provider, so each verifies the others' records against
   * one pinned issuer. Without it the tab enrols at a provider of its own, stopped afterwards.
   */
  async function openGrantingTab(
    name: string,
    moduleCid: string,
    grant: boolean,
    hosts: readonly string[] = HOSTS,
    shared?: FabricNode,
  ): Promise<GrantingTab> {
    const provider = shared ?? (await startEnrolmentProvider())
    const providerAddr = provider.browserDialableAddrs[0]
    if (providerAddr === undefined) throw new Error('the enrolment provider produced no browser-dialable address')
    const context = await browser.newContext()
    contexts.push(context)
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
      process.stderr.write(`[${name}] page error: ${error.message}\n`)
    })
    await page.goto(`${baseUrl}${HARNESS_PAGE}`)
    await page.waitForFunction(() => typeof window.o2capability !== 'undefined', null, { timeout: 60_000 })
    const base = {
      relayAddrs: [soloAddr],
      blockstoreName: `o2-byo-${name}`,
      trustAnchors: [harnessPub],
      sovereignty: { ownerId: 'reach-harness', canExecuteSovereign: false },
      enrollment: { userPrivateKey: [...new Uint8Array(32).fill(59)], providerAddr },
      identityProtection: { kind: 'passphrase' as const, passphrase: 'demo-byo reach harness' },
    }
    const first = await page.evaluate(async (start) => {
      const peerId = await window.o2capability.start({ ...start, whenSeedIsGone: 'mints-a-new-identity' })
      const nodeKey = window.o2capability.certificate()?.nodeKey ?? null
      await window.o2capability.stop()
      return { peerId, nodeKey }
    }, base)
    if (first.nodeKey === null) throw new Error(`${name} holds no certificate after enrolling`)
    const chains: readonly (readonly Delegation[])[] = [
      [
        delegate(reachOperatorPriv, {
          audience: first.nodeKey,
          ownerId: reachOperatorPub,
          abilities: ['reach'],
          expiresAt: Date.now() + 600_000,
          hosts: [...hosts],
          subject: { moduleCid },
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
      [base, grant ? { operatorKey: reachOperatorPub, chains } : null] as const,
    )
    // The same identity on both starts, or the chain names a key this tab no longer holds.
    expect(second.peerId).toBe(first.peerId)
    expect(second.nodeKey).toBe(first.nodeKey)
    expect(second.offers).toBe(grant)
    if (shared === undefined) await provider.stop()
    const tab = { context, page, peerId: second.peerId, hits }
    grantingTabs.push(tab)
    return tab
  }

  /**
   * The declaring record, entered through the page's own inputs: the kernel over {@link HOSTS}
   * unless a module tab D already holds and its hosts are named (47-GAPS B9(a)).
   */
  async function enterDeclaringRecord(
    module: { readonly cid: string; readonly hosts: readonly string[] } = { cid: KERNEL_RECORD.cid.toString(), hosts: HOSTS },
    page: Page = tabD,
  ): Promise<void> {
    const declaring = signName(harnessPriv, {
      name: 'o2-byo-reach-fixture',
      cid: CID.parse(module.cid),
      version: 1,
      expiresAt: Date.now() + 600_000,
      wantsNetworkReach: true,
      wantedHosts: [...module.hosts],
    })
    await page.fill('#byo-module-cid', module.cid)
    await page.fill('#byo-record-name', declaring.name)
    await page.fill('#byo-record-cid', declaring.cid.toString())
    await page.fill('#byo-record-version', String(declaring.version))
    await page.fill('#byo-record-expires', String(declaring.expiresAt))
    await page.fill('#byo-record-signer', declaring.signer)
    await page.fill('#byo-record-signature', declaring.signature)
    await page.check('#byo-wants-network-reach')
    await page.fill('#byo-wanted-hosts', module.hosts.join(', '))
  }

  /** `MODULE_FETCHES_ONCE`, put into tab D's store: a module that really fetches (47-GAPS B9(a)). */
  const FETCHED_HOST = 'reach.o2.test'
  async function putFetchingModule(): Promise<{ readonly cid: string; readonly hosts: readonly string[] }> {
    const cid = await tabD.evaluate(async (bytes) => window.o2.putModule(bytes), [...MODULE_FETCHES_ONCE])
    return { cid, hosts: [FETCHED_HOST] }
  }

  beforeAll(async () => {
    soloRelay = await FabricNode.start({
      relayAdmission: 'admits-any-peer',
      startReporting: 'reports-its-own-start',
      maxReservations: 16,
      listen: ['/ip4/127.0.0.1/tcp/0/ws'],
      trustAnchors: [harnessPub],
    })
    const address = soloRelay.browserDialableAddrs[0]
    if (address === undefined) throw new Error('the solo relay produced no browser-dialable address')
    soloAddr = address
    tabD = await openPage('d', `?relay=${encodeURIComponent(soloAddr)}`)
    await tabD.waitForFunction(
      () => document.getElementById('state')?.dataset['tone'] === 'live',
      null,
      { timeout: 120_000 },
    )
    await tabD.evaluate(
      async ([address, anchor]) => {
        await window.o2.stop()
        await window.o2.start({
          relayAddrs: [address as string],
          blockstoreName: 'o2-byo-reach',
          trustAnchors: [anchor as string],
        })
      },
      [soloAddr, harnessPub] as const,
    )
    await showByo(tabD)
  }, 300_000)

  afterAll(async () => {
    for (const tab of grantingTabs) await tab.page.evaluate(async () => window.o2capability.stop()).catch(() => {})
    for (const node of granting) await node.stop().catch(() => {})
    await soloRelay?.stop().catch(() => {})
  }, 120_000)

  /**
   * 47-GAPS B7, the paired negative - before any granting tab exists, every executor this
   * dispatch reaches (tab D itself and the solo relay) verifies the record and holds no reach
   * grants, so each refuses every shard by name as a capability mismatch. The route on tab D's
   * context counts https requests.
   *
   * **Amended 2026-11-22 (plan 47-16, 47-GAPS B9(a)).** This case sent the kernel, which calls
   * no `fetch`, so its zero request count could not fail. It now sends `MODULE_FETCHES_ONCE`,
   * and the last case of this describe sends the same module to a granting tab and reads its
   * request at that tab's route. Tab D and the solo relay have no fetch service, so the zero
   * here is still structural, and the named refusal carries this case.
   */
  it('refuses a declaring module that fetches on nodes that hold no reach grants, by name, and fetches nothing', async () => {
    const hits: string[] = []
    await tabD.context().route(
      (url) => url.protocol === 'https:',
      async (route) => {
        hits.push(route.request().url())
        await route.fulfill({ status: 200, contentType: 'text/plain', body: 'reached' })
      },
    )
    await enterDeclaringRecord(await putFetchingModule())
    const elapsed = await dispatch(tabD, 600_000)
    await tabD.context().unrouteAll()
    const hook = await byoHook(tabD)
    process.stderr.write(
      `[B7-] ${elapsed}ms complete=${String(hook.complete)} statuses=${hook.statuses.join(',')} ` +
        `failures=${hook.failures.map((f) => f.reason).join(' | ')}\n`,
    )
    expect(hook.complete).toBe(false)
    expect(hook.statuses).not.toContain('network-attested')
    expect(hook.failures.length).toBeGreaterThan(0)
    for (const failure of hook.failures) {
      expect(failure.reason).toContain('declares network reach, and this node does not offer it (no-reach-grants')
      expect(failure.reason).toContain('capability mismatch')
    }
    expect(hits).toEqual([])
  }, 900_000)

  it('runs it as a declaring module, every shard network-attested and none a failure', async () => {
    const g = await openGrantingTab('g', KERNEL_RECORD.cid.toString(), true)
    const dAddrs = await tabD.evaluate(async () => window.o2.waitForWebrtcAddr(60_000))
    const dPeer = await g.page.evaluate(async (address) => window.o2capability.dial(address), dAddrs[0] as string)
    expect(dAddrs[0]?.endsWith(`/p2p/${dPeer}`)).toBe(true)
    await enterDeclaringRecord()

    const elapsed = await dispatch(tabD, 600_000)
    const hook = await byoHook(tabD)
    process.stderr.write(
      `[A21] ${elapsed}ms complete=${String(hook.complete)} statuses=${hook.statuses.join(',')} ` +
        `failures=${hook.failures.map((f) => f.reason).join(' | ')}\n`,
    )
    expect(hook.failures).toEqual([])
    expect(hook.complete).toBe(true)
    expect(hook.statuses.length).toBeGreaterThan(0)
    for (const status of hook.statuses) expect(status).toBe('network-attested')

    // A20 on this surface: the rows name the class and never say agreed.
    const regions = await byoRegions(tabD)
    for (const row of textOf(regions, 'byo/partitions').split('\n')) expect(row).toContain('network-attested')
    expect(await tabD.textContent('#byo-report')).toContain('Every shard answered: true')
    // 47-GAPS B7: the granting tab answered because it granted, and fetched nothing.
    const gLog = await g.page.evaluate(() => window.o2capability.reachLog())
    expect(gLog.some((line) => line.startsWith(`reach granted module=${KERNEL_RECORD.cid.toString()}`)), gLog.join(' | ')).toBe(true)
    expect(g.hits).toEqual([])
  }, 900_000)

  it('names a host list that is not canonical before anything is dispatched', async () => {
    await tabD.fill('#byo-wanted-hosts', 'api.example.org, *.cdn.example.org')
    const refused = await control(tabD)
    expect(refused.disabled).toBe(true)
    expect(refused.reason).toContain('not in canonical form')
    await tabD.uncheck('#byo-wants-network-reach')
    await tabD.fill('#byo-wanted-hosts', 'api.example.org')
    expect((await control(tabD)).reason).toContain('does not declare network reach')
  }, 120_000)

  /**
   * 47-GAPS B9(a), the paired positive: the negative's fetching module, entered through the same
   * form, reaches the route of a tab that grants it. The kernel's granting tab is stopped first,
   * so it cannot take this module's shards and refuse them for a chain that names the kernel.
   */
  it('runs the same fetching module on a granting tab, and its route counts the request', async () => {
    for (const tab of grantingTabs) await tab.page.evaluate(async () => window.o2capability.stop())
    const fetching = await putFetchingModule()
    const f = await openGrantingTab('f', fetching.cid, true, fetching.hosts)
    const dAddrs = await tabD.evaluate(async () => window.o2.waitForWebrtcAddr(60_000))
    expect(await f.page.evaluate(async (address) => window.o2capability.dial(address), dAddrs[0] as string)).toBeTruthy()
    await enterDeclaringRecord(fetching)
    const elapsed = await dispatch(tabD, 600_000)
    const hook = await byoHook(tabD)
    const fLog = await f.page.evaluate(() => window.o2capability.reachLog())
    process.stderr.write(
      `[B9a+] ${elapsed}ms complete=${String(hook.complete)} statuses=${hook.statuses.join(',')} hits=${f.hits.join(',')}\n` +
        `[B9a+] reach log ${fLog.join(' | ')}\n`,
    )
    expect(f.hits.length, fLog.join(' | ')).toBeGreaterThan(0)
    expect(f.hits).toContain(`https://${FETCHED_HOST}/one`)
    expect(fLog.some((line) => line.startsWith(`reach granted module=${fetching.cid}`))).toBe(true)
    expect(hook.statuses).toContain('network-attested')
  }, 900_000)

  /**
   * 47-GAPS B14: the demo's discovery passes `requiredFeatures: requiredFeaturesFor(record)` on
   * every surface (47-18), so for a declaring record a tab that does not advertise
   * `network-reach` drops out of the discovered pool, and a tab that grants stays.
   *
   * Tab D cannot carry this. It holds no certificate, so its lookup declines before it asks
   * (`asked: false`) and never reaches `requiredFeatures`; and every granting tab above enrolled
   * at a provider of its own, so no two of them pin one issuer. This case opens its own
   * submitter, tab E, and enrols E, a granting harness tab and a plain harness tab at ONE
   * provider, so E verifies both tabs' records against the issuer it pinned. Both harness tabs
   * hold the kernel before anything runs, so both answer `providers` for it, and the feature is
   * the one thing that separates them. `qualified` is the lookup's own answer, read before the
   * page filters the peers a caller named, so it does not depend on `peerIds`.
   */
  it('[47-GAPS B14] drops a tab that does not advertise network reach from the discovered pool, and keeps a granting one', async () => {
    for (const tab of grantingTabs) await tab.page.evaluate(async () => window.o2capability.stop()).catch(() => {})
    const provider = await startEnrolmentProvider()
    const providerAddr = provider.browserDialableAddrs[0]
    if (providerAddr === undefined) throw new Error('the B14 enrolment provider produced no browser-dialable address')

    const tabE = await openPage('e', `?relay=${encodeURIComponent(soloAddr)}`)
    await tabE.waitForFunction(() => document.getElementById('state')?.dataset['tone'] === 'live', null, {
      timeout: 120_000,
    })
    const eId = await tabE.evaluate(
      async ([address, anchor, enrolAt, userKey]) => {
        await window.o2.stop()
        return window.o2.start({
          relayAddrs: [address as string],
          blockstoreName: 'o2-byo-b14',
          trustAnchors: [anchor as string],
          enrollment: { userPrivateKey: userKey as number[], providerAddr: enrolAt as string },
        })
      },
      [soloAddr, harnessPub, providerAddr, [...new Uint8Array(32).fill(59)]] as const,
    )

    const kernel = KERNEL_RECORD.cid.toString()
    const g = await openGrantingTab('g14', kernel, true, HOSTS, provider)
    const plain = await openGrantingTab('p14', kernel, false, HOSTS, provider)
    const plainNodeKey = await plain.page.evaluate(() => window.o2capability.certificate()?.nodeKey ?? null)
    if (plainNodeKey === null) throw new Error('the plain tab holds no certificate')
    for (const tab of [g, plain]) {
      expect(await tab.page.evaluate(async (bytes) => window.o2capability.putBytes(bytes), [...kernelBytes])).toBe(kernel)
    }
    const eAddrs = await tabE.evaluate(async () => window.o2.waitForWebrtcAddr(60_000))
    for (const tab of [g, plain]) {
      expect(await tab.page.evaluate(async (address) => window.o2capability.dial(address), eAddrs[0] as string)).toBe(eId)
    }

    await showByo(tabE)
    await enterDeclaringRecord(undefined, tabE)
    const elapsed = await dispatch(tabE, 600_000)
    const lookup = await tabE.evaluate(() => window.o2.lastCandidates())
    process.stderr.write(
      `[B14] ${elapsed}ms granting=${g.peerId} plain=${plain.peerId} plainKey=${plainNodeKey} ` +
        `lastCandidates=${JSON.stringify(lookup)}\n`,
    )

    // The lookup ran to completion. Either named absence (no pinned issuer, no answer inside
    // the deadline) would make an exclusion below mean something else.
    expect(lookup, 'the page ran no candidate lookup').not.toBeNull()
    const found = lookup as NonNullable<typeof lookup>
    expect(found.asked).toBe(true)
    expect(found.declined).toBeNull()
    expect(found.inputCid).toBe(kernel)
    // Both tabs hold the module, so both were candidates before the feature was read.
    expect(found.providers).toBeGreaterThanOrEqual(2)
    // The reading: the granting tab stays, the plain tab is dropped by name for the feature.
    expect(found.qualified).toContain(g.peerId)
    expect(found.qualified).not.toContain(plain.peerId)
    expect(found.excluded).toContain(`${plainNodeKey} lacks required engine features: network-reach`)
    expect(found.qualified).not.toContain(eId)
  }, 900_000)
})
