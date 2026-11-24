import { spawn } from 'node:child_process'
import type { ChildProcessByStdio } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Readable, Writable } from 'node:stream'
import { chromium } from 'playwright'
import type { Browser, BrowserContext, Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { freeSeedHttpPort, launchFixtureBrowser, seedBannerPorts } from './e2e-browser-launch.ts'
import { signInHarnessTab } from './e2e-signin.ts'
import { stopChild as stopSpawned } from './child-teardown.ts'

/**
 * NET-03, runnable half — the relay binary an operator actually runs, on a real socket,
 * dialled by real browsers.
 *
 * ## The row this file is a partial answer to, split honestly
 *
 * NET-03 reads: *"A backbone relay node auto-acquires a TLS certificate and accepts browser
 * reservations without manual certificate management."* That is two clauses, and only one
 * of them is obtainable on a private host:
 *
 * - **`accepts browser reservations without manual certificate management`** — measured
 *   here. No certificate is configured anywhere below, none is needed, and two real
 *   browsers reserve on the relay and find each other through it.
 * - **`auto-acquires a TLS certificate`** — **not** measured here and not measurable here.
 *   AutoTLS (`@ipshipyard/libp2p-auto-tls`) obtains a Let's Encrypt certificate for
 *   `<peerId>.libp2p.direct` by proving control of a publicly reachable address to
 *   `registration.libp2p.direct`; a host behind NAT with no public DNS name cannot make
 *   that proof, and the package is not installed in this repository. Nothing in this file
 *   should be read as evidence about it. The clause stays unmet.
 *
 * ## Why this spawns the binary rather than importing `SeedServer`
 *
 * `seed-discovery.e2e.test.ts` already drives real browsers against a `SeedServer.start()`
 * **in this process**, and it is the closest existing picture of what a joining device
 * sees. What it cannot see is the binary: `bin/seed.ts` parses argv, applies its own
 * defaults, arms an orphan leash and prints a banner, and a page joining a real deployment
 * meets *that*, not a constructor call. So the seed here is a separate operating-system
 * process, started exactly as an operator starts it, and every fact this file asserts about
 * reservations is read back **over HTTP from that process** — never off an in-process
 * object it could have read from a variable instead.
 *
 * That is also what makes the reservation reading non-vacuous. `/bootstrap.json` is built
 * per request from `FabricNode.reservedPeerIds` inside the seed process, so a browser peer
 * id appearing in `peerAddrs` is the *seed* stating that it granted that peer a circuit.
 * A harness holding the node object could assert the same field without a socket in the
 * path; this one cannot.
 *
 * ## What it does not establish
 *
 * One host, one kernel, one browser engine (Chromium). Two isolated `BrowserContext`s are
 * two independent nodes in every sense except the machine they run on — separate origin
 * storage, separate IndexedDB, separate peer identity, separate libp2p state — and that one
 * exception is the one this file makes no claim about. The standing ruling at
 * `vitest.config.ts:716` binds here too: contexts on one host are not machines.
 */

const SEED = fileURLToPath(new URL('./bin/seed.ts', import.meta.url))
const PAGE_PATH = '/packages/browser/demo/index.html'

/** The seed's banner is measured at ~590 ms; this is two orders of margin over that. */
const BANNER_BUDGET_MS = 120_000
/** A browser tab joining a relay: page load, wasm init, dial, reservation. */
const JOIN_BUDGET_MS = 60_000
/** Whole-case budget: a spawn, two browser contexts, two joins and a rendezvous. */
const CASE_TIMEOUT_MS = 300_000

type SeedProcess = ChildProcessByStdio<Writable, Readable, Readable>

interface Timings {
  [stage: string]: number
}

/** Every stage this file measured, printed once at the end beside what bounds it. */
const timings: Timings = {}

/** Time an awaited stage and record it under `name`. */
async function timed<T>(name: string, work: () => Promise<T>): Promise<T> {
  const started = performance.now()
  const value = await work()
  timings[name] = performance.now() - started
  return value
}

interface Seed {
  readonly child: SeedProcess
  readonly httpPort: number
  readonly wsPort: number
  /** What the seed has written to stderr so far, for a failure message. */
  readonly stderr: () => string
  readonly peerId: string
  readonly relayAddrs: readonly string[]
  readonly banner: string
}

/** Spawn the real binary and resolve once its banner names a peer id and a relay address. */
async function startSeed(dir: string): Promise<Seed> {
  // **The ports are read back off the banner — 47-GAPS B27, B25's repair applied here.** This
  // spawn passed ports a `freePort()` probe had found free on `127.0.0.1`, and used them. B25
  // measured that a process holding the same port on the wildcard address passes that probe,
  // and that the seed's Vite server, which binds every interface and is not `strictPort`,
  // moves to the next port without failing and banners that one. Planted here 2026-11-23 (a
  // wildcard squatter on the probed port, opened after the probe): red, `TypeError: fetch
  // failed`, `Caused by: Error: read ECONNRESET`, the squatter answering the probed port. The
  // probe's docblock said `bin/seed.ts` prints its HTTP port nowhere and that a collision
  // would surface as a spawn that never banners; its join URLs print the port, and the
  // collision bannered normally. `--ws-port 0` is the OS's choice, and the `relay` line
  // names it.
  const child: SeedProcess = spawn(
    process.execPath,
    [
      SEED,
      '--dir',
      dir,
      '--port',
      String(await freeSeedHttpPort()),
      '--ws-port',
      '0',
      '--reservations',
      '32',
    ],
    // `'pipe'` on fd 0 is load-bearing: `bin/seed.ts` arms its orphan leash by watching fd
    // 0, and `'ignore'` hands it a character device, which opts the leash out and leaves a
    // server holding a port for the rest of the run.
    { stdio: ['pipe', 'pipe', 'pipe'] },
  )

  let banner = ''
  let stderr = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk: string) => {
    stderr += chunk
  })

  const ready = new Promise<Seed>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(
        new Error(
          `seed printed no complete banner in ${BANNER_BUDGET_MS} ms.\n` +
            `stdout so far:\n${banner}\nstderr:\n${stderr}`,
        ),
      )
    }, BANNER_BUDGET_MS)

    child.once('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`seed exited with ${code} before bannering.\nstderr:\n${stderr}`))
    })

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      banner += chunk
      const peerId = /^\s*peer id\s+(\S+)\s*$/m.exec(banner)?.[1]
      const relayAddrs = [...banner.matchAll(/^\s*relay\s+(\S+)\s*$/gm)].map((m) => m[1] as string)
      // The `trusts` line is printed after every `relay` line, so its presence is what says
      // the relay list is complete rather than mid-write.
      const complete = /^\s*trusts\s+/m.test(banner)
      // The ports the seed actually bound, as it states them; the join URL that carries the
      // HTTP port is printed after `trusts` — see the note at the spawn.
      const ports = seedBannerPorts(banner)
      if (peerId === undefined || relayAddrs.length === 0 || !complete || ports === undefined) return
      clearTimeout(timer)
      resolve({
        child,
        httpPort: ports.httpPort,
        wsPort: ports.wsPort,
        stderr: () => stderr,
        peerId,
        relayAddrs,
        banner,
      })
    })
  })

  return ready
}

async function stopSeed(seed: Seed | undefined): Promise<void> {
  if (seed === undefined) return
  const { child } = seed
  if (child.exitCode !== null) return
  await stopSpawned(child)
}

interface Bootstrap {
  readonly relayAddrs: readonly string[]
  readonly seedPeerId: string
  readonly peerAddrs: readonly string[]
  readonly enrollmentProvider?: string
}

/** Ask the seed process, over a real socket, what it is currently publishing. */
async function fetchBootstrap(live: Seed): Promise<Bootstrap> {
  const { child } = live
  const response = await fetch(`http://127.0.0.1:${live.httpPort}/bootstrap.json`).catch((cause: unknown) => {
    // 47-GAPS B27, as B25: a refused or reset socket says nothing about which side is gone,
    // so the seed's own state goes into the message.
    throw new Error(
      `/bootstrap.json on ${live.httpPort} failed (${cause instanceof Error ? cause.message : String(cause)}); ` +
        `seed exitCode=${String(child.exitCode)} signal=${String(child.signalCode)} ` +
        `stderr tail=${JSON.stringify(live.stderr().slice(-600))}`,
    )
  })
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toContain('application/json')
  return (await response.json()) as Bootstrap
}

let workdir: string
let seed: Seed | undefined
let browser: Browser | undefined
const contexts: BrowserContext[] = []

beforeAll(async () => {
  workdir = await mkdtemp(join(tmpdir(), 'o2-seed-bin-'))
  seed = await timed('seed-spawn-to-banner', async () => startSeed(join(workdir, 'seed')))
  browser = await timed('chromium-launch', async () => launchFixtureBrowser(chromium))
}, 240_000)

/**
 * **The budget is stated because its absence is arithmetically fatal, not marginal.**
 *
 * This hook carried no timeout until 2026-08-16 and therefore ran on vitest's 10 000 ms
 * default — while `stopSeed` below waits **10 000 ms** for the seed to answer `SIGTERM`
 * before escalating to `SIGKILL`. The teardown's *last* step could consume the whole
 * hook budget on its own, before `context.close()`, `browser.close()` and the `rm` are
 * counted at all, so a seed that is slow to exit could never be waited out. Measured: a
 * whole `--project e2e` run at `(user+sys)/real` **0.347** failed this file with
 * `Error: Hook timed out in 10000ms` while every one of its own 206 assertions passed —
 * a file-level red over a green body, which is the least useful shape a failure has.
 *
 * 120 000 is not a new number: it is what `built-bundle`, `gated-admission`,
 * `browser-enrollment`, `background-tab` and `colouring-demo` already use for a teardown
 * of this shape, and it leaves 12× headroom over the inner `SIGTERM` wait. Every other
 * `*.e2e.test.ts` in this directory sizes its `afterAll`; this file was the only one that
 * did not.
 */
afterAll(async () => {
  for (const context of contexts) await context.close().catch(() => {})
  await browser?.close().catch(() => {})
  await stopSeed(seed)
  if (workdir !== undefined) await rm(workdir, { recursive: true, force: true })
}, 120_000)

describe('NET-03 (runnable half) — the seed binary on a real socket, joined by real browsers', () => {
  it('bannered a relay address a browser can dial, with no certificate configured anywhere', () => {
    const live = seed
    if (live === undefined) throw new Error('seed did not start')
    // A browser can only dial a WebSocket relay. The banner has to contain one, or the two
    // joins below could only ever fail — and they would fail for a reason this reading
    // names precisely.
    expect(live.relayAddrs.some((addr) => addr.includes('/ws'))).toBe(true)
    expect(live.relayAddrs.every((addr) => addr.includes(live.peerId))).toBe(true)
    // Manual certificate management is what NET-03's second clause is about. Nothing was
    // configured, and the relay is dialable regardless — over `ws`, not `wss`, which is
    // exactly why the AutoTLS clause is the one that stays unmet.
    //
    // **The peer id is masked first — found closing 47-GAPS B27, 2026-11-23.** A peer id is
    // base58 and is printed on four lines, so a fresh identity can spell either word: run 5 of
    // 5 here went red on `12D3KooWSssBo6ThXgfqHPTLSzxFu55hruDervZzzdC6hroFtbXS`, whose `PTLS`
    // matched, with every relay address plain `/ws`. The claim is about what the operator
    // configured, and the peer id is not configuration.
    expect(live.banner.replaceAll(live.peerId, '<peer id>')).not.toMatch(/wss|tls/i)
  })

  it(
    'two real browsers fetch bootstrap, reserve on the relay, and find each other through it',
    async () => {
      const live = seed
      const engine = browser
      if (live === undefined || engine === undefined) throw new Error('rig did not start')

      // Before anyone joins: the seed publishes itself and nobody else.
      const before = await timed('bootstrap-fetch-empty', async () => fetchBootstrap(live))
      expect(before.seedPeerId).toBe(live.peerId)
      expect(before.relayAddrs.length).toBe(1)
      expect(before.relayAddrs[0]).toContain(live.peerId)
      // `peerAddrs[0]` is the seed's own address; a reservation adds entries after it. With
      // no tab joined there is exactly one, and that is what makes the growth below mean
      // something rather than being a field that was always populated.
      expect(before.peerAddrs.length).toBe(1)

      const url = `http://127.0.0.1:${live.httpPort}${PAGE_PATH}`
      const pages: Page[] = []
      const peerIds: string[] = []

      for (const [index, name] of ['peer-a', 'peer-b'].entries()) {
        // A separate context per tab: separate origin storage, so the two share no
        // IndexedDB, no identity and no libp2p state. Two nodes, not two views of one.
        const context = await engine.newContext()
        contexts.push(context)
        const page = await context.newPage()
        page.on('pageerror', (error) => {
          process.stderr.write(`[${name}] page error: ${error.message}\n`)
        })
        pages.push(page)

        await timed(`${name}-page-ready`, async () => {
          await page.goto(url)
          await page.waitForFunction(() => typeof window.o2 !== 'undefined', null, {
            timeout: JOIN_BUDGET_MS,
          })
        })

        // The page fetches `/bootstrap.json` **from its own origin** and is handed the relay
        // to dial. No address is passed in from the harness anywhere in this file.
        const fetched = await page.evaluate(async () => {
          const res = await fetch('/bootstrap.json')
          return (await res.json()) as { relayAddrs: string[]; seedPeerId: string }
        })
        expect(fetched.seedPeerId).toBe(live.peerId)
        expect(fetched.relayAddrs[0]).toContain(`/tcp/${live.wsPort}/ws`)

        // BROW-01 / AUTH-06: a harness consents and signs in for the same reasons a visitor
        // presses the two controls — see `signInHarnessTab`.
        await signInHarnessTab(page)
        const joined = await timed(`${name}-autostart`, async () =>
          page.evaluate(
            async (store: string) => window.o2.autoStart({ blockstoreName: store }),
            `seed-binary-${index}`,
          ),
        )
        expect(joined.relayAddrs[0]).toContain(live.peerId)

        // It reserved and became addressable — a real circuit, not merely a fetch.
        const addrs = await timed(`${name}-reservation`, async () =>
          page.evaluate(async (budget) => window.o2.waitForWebrtcAddr(budget), JOIN_BUDGET_MS),
        )
        expect(addrs.length).toBeGreaterThan(0)
        expect(addrs[0]).toContain(live.peerId)
        peerIds.push(joined.peerId)
      }

      const [idA, idB] = peerIds as [string, string]
      expect(idA).not.toBe(idB)

      // ── the cross-process reservation proof ──────────────────────────────────────
      //
      // Read back over HTTP from the seed **process**, which is where `reservedPeerIds`
      // lives. This file holds no reference to that node and could not have written these
      // ids into the answer.
      const after = await timed('bootstrap-fetch-joined', async () =>
        fetchBootstrap(live),
      )
      expect(after.peerAddrs.length).toBe(3)
      for (const id of [idA, idB]) {
        expect(after.peerAddrs.some((addr) => addr.endsWith(`/p2p-circuit/webrtc/p2p/${id}`))).toBe(
          true,
        )
      }

      // ── each page asks the origin who is here and dials them ─────────────────────
      //
      // Deliberately no `window.o2.dial(...)` anywhere: a browser binds no listening socket,
      // so if the harness dials for it the test proves nothing about whether the fabric can
      // introduce two tabs that cannot announce themselves.
      const rounds: { dialed: number; failed: number }[] = []
      for (const [index, page] of pages.entries()) {
        const found = await timed(`rendezvous-${index}`, async () =>
          page.evaluate(async () => window.o2.connectDiscoveredPeers()),
        )
        // The page reached a directory. On a seed-served origin that is `/bootstrap.json`;
        // `asked` false would mean no directory answered at all, and every reading below
        // would then be about a page that never looked.
        expect(found.asked).toBe(true)
        rounds.push({ dialed: found.dialed.length, failed: found.failed.length })
      }

      // **The outcome, not the round, is the claim** — and this is a correction made after
      // watching the first version fail. Asserting `dialed + failed > 0` on *this* call
      // treats the explicit round as the only one that can have dialled, and the demo page
      // polls discovery on its own 4 s timer. By the time both tabs had joined, that timer
      // had already run a round and connected them, so the explicit call correctly reported
      // a no-op — `dialed: []`, `failed: []` — and the assertion failed on a fabric that had
      // done exactly what it is supposed to do.
      //
      // What NET-03's runnable half actually claims is that two tabs which cannot announce
      // themselves end up connected through the relay **with nobody outside the pages
      // dialling for them**. That is a statement about the end state, and it is what is
      // asserted here. The no-harness-dial half is structural: `window.o2.dial(` appears
      // nowhere in this file, which is a property a reader can check by grepping it.
      const rendezvousBudgetMs = 30_000
      const deadline = Date.now() + rendezvousBudgetMs
      let peersOfA: string[] = []
      let peersOfB: string[] = []
      const rendezvousStarted = performance.now()
      for (;;) {
        peersOfA = await pages[0]!.evaluate(() => window.o2.peers())
        peersOfB = await pages[1]!.evaluate(() => window.o2.peers())
        if (peersOfA.includes(idB) && peersOfB.includes(idA)) break
        if (Date.now() >= deadline) break
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
      timings['rendezvous-settle'] = performance.now() - rendezvousStarted

      expect(peersOfA).toContain(idB)
      expect(peersOfB).toContain(idA)
      // A page filters its own published address out rather than dialling itself.
      expect(peersOfA).not.toContain(idA)
      expect(peersOfB).not.toContain(idB)
      process.stdout.write(
        `[seed-binary-join] explicit discovery rounds: ${rounds
          .map((r, i) => `tab${i}(dialed=${r.dialed} failed=${r.failed})`)
          .join(' ')}\n`,
      )

      // ── the seed is still a separate live process, which is the whole premise ────
      expect(live.child.exitCode).toBe(null)
      expect(live.child.pid).not.toBe(process.pid)

      process.stdout.write(
        `[seed-binary-join] seedPid=${live.child.pid} driverPid=${process.pid} ` +
          `httpPort=${live.httpPort} wsPort=${live.wsPort} reservations=2\n` +
          `[seed-binary-join] ${Object.entries(timings)
            .map(([stage, ms]) => `${stage}=${ms.toFixed(0)}ms`)
            .join(' ')}\n` +
          `[seed-binary-join] ONE HOST, ONE KERNEL, ONE ENGINE (chromium): real sockets and ` +
          `two isolated browser contexts; NOT two machines, and NOT a TLS certificate — ` +
          `AutoTLS is unmeasured here and stays unmet\n`,
      )
    },
    CASE_TIMEOUT_MS,
  )
})
