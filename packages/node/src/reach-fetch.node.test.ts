/**
 * CAP-04's positive network control, Wave 0: a hermetic HTTPS harness, and the proof that
 * it can fail.
 *
 * Roadmap success criterion 1 for Phase 47 asks that a granted request really leave the
 * node and land on an HTTPS host. This file holds the rig that lets a spec say so without
 * touching the internet. Later Phase 47 plans append their own `describe` blocks here for
 * the CAP-02/CAP-04 real-node controls; this block is the rig and its self-test only.
 *
 * ## Why a rig is needed at all
 *
 * Two facts, each measured or ruled rather than assumed:
 *
 * - The host canonical form (owner decision 2026-11-20) refuses `localhost` and IP
 *   literals, so the test host needs a real DNS name that still lands on a loopback
 *   socket the spec started. The names used here are `reach.o2.test` and
 *   `*.wild.o2.test` — `.test` is reserved by RFC 6761 §6.2 and resolves nowhere.
 * - Node's global `fetch` takes no CA option, so a certificate signed by an in-process
 *   CA cannot be trusted through it from inside the test process.
 *
 * ## The decision, by the rule in `47-01-PLAN.md`
 *
 * Two routes were probed in a bounded scratch run outside the repository on 2026-11-20,
 * Node 24.22.0 with undici 7.29.1:
 *
 * - **R3, always built**: a fetch-shaped port, `(url, init) => Promise<Response>`, over
 *   `node:https.request` with `servername` set to the URL's host, a `lookup` that maps the
 *   test names to 127.0.0.1 and refuses every other name, and `ca` set to the in-process
 *   CA only. It returns a global `Response`, rejects on any 3xx (as `fetch` does under
 *   `redirect: 'error'`), and honours `init.signal`. In-process real-node specs need it,
 *   because a fetch-service port is injected into a node running in this process.
 * - **R2, LANDED**: a child `node` started with `NODE_EXTRA_CA_CERTS` naming the CA (a PEM
 *   in a fresh directory under the OS temp dir, removed after the case), `NODE_USE_ENV_PROXY=1`
 *   and `HTTPS_PROXY` naming a local `node:http` CONNECT proxy that tunnels each test name
 *   to its loopback TLS server. The child's GLOBAL `fetch` completed a verified handshake:
 *   the scratch probe printed `STATUS 200 hello-from-loopback`, and the proxy saw
 *   `CONNECT reach.o2.test:443`. Pointed at an unrelated CA the same probe failed with
 *   `UNABLE_TO_VERIFY_LEAF_SIGNATURE`. So R2 is an extra case below, and it carries its
 *   own negative in the same child.
 *
 * One scratch failure is recorded so nobody repeats it: certificates made with the macOS
 * `openssl` CLI were refused by Node first with `CA signature digest algorithm too weak`
 * (no `-sha256` on `x509 -req`) and then, with EC keys, with `Certificate public key has
 * explicit ECC parameters`. Neither applies here — `@peculiar/x509` encodes the named curve
 * and signs with SHA-256 — but it is why the scratch probe ended on RSA.
 *
 * ## What each tier's control proves, and what it does NOT
 *
 * On the **Node tier** the success-criterion-1 control exercises a real TLS socket and a
 * real HTTP server through the node's fetch-service policy path, over the R3 port. The R3
 * port is not undici, so an R3-based control says nothing about undici's own redirect,
 * header or body handling. The R2 case below is the one place undici itself is exercised,
 * and it runs in a child process, so it proves the global `fetch` reaches a name-addressed
 * loopback host and verifies its certificate — it does not run the fabric's policy path.
 * In R2 the name is resolved by the CONNECT proxy, not by the child, so it says nothing
 * about the child's DNS.
 *
 * On the **browser tier** (chromium, firefox, webkit) the CAP-02/CAP-04 controls use an
 * injected recording port. That proves the grant and policy path and the egress record,
 * not a handshake, and it says nothing about CORS.
 *
 * ## Keys
 *
 * The CA and every leaf are generated in-process per run and never written into the
 * repository. ECDSA P-256 rather than `local-acme.ts`'s RSA-2048, because key generation is
 * the dominant cost of this file and the harness has no reason to pay for RSA.
 */

// `@peculiar/x509` reaches its crypto provider through tsyringe, which needs the
// `Reflect.metadata` polyfill installed before any of its decorators evaluate. Import
// order is the contract, copied from `local-acme.ts`: below the other imports this throws
// at module load.
import 'reflect-metadata'
import { spawn } from 'node:child_process'
import { KeyObject } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer as createHttpServer } from 'node:http'
import type { IncomingHttpHeaders } from 'node:http'
import { createServer as createHttpsServer, request as httpsRequest } from 'node:https'
import type { Server } from 'node:https'
import type { LookupAddress } from 'node:dns'
import { connect as netConnect } from 'node:net'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  BasicConstraintsExtension,
  ExtendedKeyUsageExtension,
  KeyUsageFlags,
  KeyUsagesExtension,
  SubjectAlternativeNameExtension,
  X509CertificateGenerator,
} from '@peculiar/x509'
import { MAX_FETCH_RESPONSE_BYTES, ReachSuffixConfigError, delegate, signName, verifyChain } from '@o2/core'
import type {
  Delegation,
  ExecutionOutcome,
  FetchSession,
  GuestFetchRequest,
  NameRecord,
  PublicKeyHex,
  Task,
  Transport,
} from '@o2/core'
import { SEED_BYTES, identityFromSeed } from '@o2/libp2p'
import { EgressGuard, FetchService, HostRuntime, RemoteExecutor, RpcRecordIndex, blockCid } from '@o2/net'
import type { CID } from 'multiformats/cid'
// Test-only relative imports, as `fabric-node.node.test.ts` takes the fixtures.
import { wasiFetch } from '../../aot/src/fixtures/wasi-fixtures.ts'
import {
  MODULE_FETCHES_ONCE,
  MODULE_WRITES_PARTITION,
  fetchRequestBytes,
  moduleFetching,
} from '../../core/src/executor/fixtures.ts'
import type { FetchScope, HostRuntimeNode, PinnedAddress } from '@o2/net'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { OWNER_KEY, chainSupplierFor } from './capability-fixture.ts'
import { FabricNode, REACH_LOG_LIMIT } from './fabric-node.ts'
import type { FabricNodeOptions } from './fabric-node.ts'
import { IDENTITY_FILE } from './identity-store.ts'
import {
  ReachAddressConfigError,
  createAddressPinner,
  createPinnedHttpsPort,
  nonPublicRule,
} from './reach-address.ts'
import type { Resolve, ResolvedAddress } from './reach-address.ts'

// ── the rig: an in-process CA, a leaf, a loopback server, a fetch-shaped port ──────────

/** The names the rig answers for. Anything else is refused by the port's lookup. */
const REACH_HOST = 'reach.o2.test'
const WILDCARD_SUFFIX = '.wild.o2.test'
const LEAF_NAMES = [REACH_HOST, `*${WILDCARD_SUFFIX}`] as const

/**
 * 47-GAPS B22: what a harness resolver answers for a name the operator's listing does not name.
 * A node now refuses to start with a listing that names a host no chain could grant, so a rig
 * can no longer list every name a row asks for. A publicly routable answer keeps a zero count
 * able to fail instead: the pinner lets it through, and the harness port records the target and
 * refuses it before any socket opens, so a request the policy let through shows in `targets`.
 * Never connected to.
 */
const UNLISTED_PUBLIC_ANSWER: ResolvedAddress = { address: '1.1.1.1', family: 4 }

const KEY_ALGORITHM = { name: 'ECDSA', namedCurve: 'P-256' } as const
const SIGNING_ALGORITHM = { name: 'ECDSA', hash: 'SHA-256' } as const
const DAY_MS = 24 * 60 * 60 * 1000

interface TestCa {
  readonly pem: string
  issueLeaf(names: readonly string[]): Promise<{ certPem: string; keyPem: string }>
}

function keyPem(key: CryptoKey): string {
  return KeyObject.from(key).export({ type: 'pkcs8', format: 'pem' }).toString()
}

async function createTestCa(commonName: string): Promise<TestCa> {
  const keys = (await crypto.subtle.generateKey(KEY_ALGORITHM, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair
  const now = Date.now()
  const certificate = await X509CertificateGenerator.createSelfSigned({
    serialNumber: '01',
    name: `CN=${commonName}, O=o2.services`,
    notBefore: new Date(now - 60_000),
    notAfter: new Date(now + DAY_MS),
    signingAlgorithm: SIGNING_ALGORITHM,
    keys,
    extensions: [
      new BasicConstraintsExtension(true, 0, true),
      new KeyUsagesExtension(KeyUsageFlags.keyCertSign | KeyUsageFlags.cRLSign, true),
    ],
  })
  let serial = 1
  return {
    pem: certificate.toString('pem'),
    async issueLeaf(names) {
      const leafKeys = (await crypto.subtle.generateKey(KEY_ALGORITHM, true, [
        'sign',
        'verify',
      ])) as CryptoKeyPair
      serial += 1
      const leaf = await X509CertificateGenerator.create({
        serialNumber: serial.toString(16).padStart(2, '0'),
        subject: `CN=${names[0]}`,
        issuer: certificate.subject,
        notBefore: new Date(now - 60_000),
        notAfter: new Date(now + DAY_MS),
        signingAlgorithm: SIGNING_ALGORITHM,
        publicKey: leafKeys.publicKey,
        signingKey: keys.privateKey,
        extensions: [
          new BasicConstraintsExtension(false, undefined, true),
          new KeyUsagesExtension(KeyUsageFlags.digitalSignature, true),
          new ExtendedKeyUsageExtension(['1.3.6.1.5.5.7.3.1']),
          new SubjectAlternativeNameExtension(
            names.map((value) => ({ type: 'dns' as const, value })),
          ),
        ],
      })
      return { certPem: leaf.toString('pem'), keyPem: keyPem(leafKeys.privateKey) }
    },
  }
}

/** One request the loopback server answered, as the server saw it. */
interface Recorded {
  readonly method: string
  readonly path: string
  readonly host: string | undefined
  readonly body: Uint8Array
}

interface LoopbackHttps {
  readonly port: number
  readonly requests: Recorded[]
  close(): Promise<void>
}

/**
 * A `node:https` server on 127.0.0.1:0. Three paths have meaning: `/redirect` answers a
 * 302, `/hold` never answers (for the abort case), and anything else answers 200 with a
 * body naming the path. Only the leaf is served, never the chain, so trust is decided by
 * the client's CA list and nothing the server sends.
 */
async function startLoopbackHttps(leaf: { certPem: string; keyPem: string }): Promise<LoopbackHttps> {
  const requests: Recorded[] = []
  const server: Server = createHttpsServer({ key: leaf.keyPem, cert: leaf.certPem }, (req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const path = req.url ?? ''
      requests.push({
        method: req.method ?? '',
        path,
        host: req.headers.host,
        body: new Uint8Array(Buffer.concat(chunks)),
      })
      if (path === '/hold') return
      if (path === '/past-cap') {
        // 47-12: one byte past the fetch service's response cap, in 64 KiB writes.
        res.writeHead(200, { 'content-type': 'application/octet-stream' })
        const chunk = Buffer.alloc(65_536, 7)
        for (let sent = 0; sent <= MAX_FETCH_RESPONSE_BYTES; sent += chunk.length) res.write(chunk)
        res.end()
        return
      }
      if (path === '/redirect') {
        res.writeHead(302, { location: `https://${REACH_HOST}/elsewhere` })
        res.end()
        return
      }
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end(`reached ${path}`)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    port: (server.address() as AddressInfo).port,
    requests,
    async close() {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

function isTestName(hostname: string): boolean {
  return hostname === REACH_HOST || hostname.endsWith(WILDCARD_SUFFIX)
}

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number,
) => void

/**
 * Maps the test names to 127.0.0.1 and refuses every other name with `ENOTFOUND`, so no
 * request through the port can reach the public internet. Handles both shapes Node asks
 * for: `all: true` wants an array, otherwise an address and a family.
 */
function loopbackLookup(hostname: string, options: { all?: boolean }, callback: LookupCallback): void {
  if (!isTestName(hostname)) {
    const err: NodeJS.ErrnoException = new Error(`refused by the harness lookup: ${hostname}`)
    err.code = 'ENOTFOUND'
    callback(err, options.all ? [] : '')
    return
  }
  if (options.all) callback(null, [{ address: '127.0.0.1', family: 4 }])
  else callback(null, '127.0.0.1', 4)
}

type FetchPort = (url: string, init?: RequestInit) => Promise<Response>

/**
 * R3: the fetch-shaped port. Trusts `ca` and nothing else — no system roots, never
 * `rejectUnauthorized: false`. `agent: false` gives every request its own socket, so a
 * trusted port's session can never be reused by an untrusted one.
 */
function createReachPort(options: { ca: string; loopbackPort: number }): FetchPort {
  return (input, init = {}) =>
    new Promise<Response>((resolve, reject) => {
      const url = new URL(input)
      const signal = init.signal ?? undefined
      if (signal?.aborted) {
        reject(signal.reason)
        return
      }
      const body =
        init.body === undefined || init.body === null
          ? undefined
          : typeof init.body === 'string'
            ? Buffer.from(init.body)
            : Buffer.from(init.body as Uint8Array)
      const req = httpsRequest(
        {
          hostname: url.hostname,
          port: options.loopbackPort,
          path: `${url.pathname}${url.search}`,
          method: init.method ?? 'GET',
          servername: url.hostname,
          lookup: loopbackLookup as never,
          ca: [options.ca],
          agent: false,
          headers: { ...(init.headers as Record<string, string> | undefined), host: url.host },
        },
        (res) => {
          const status = res.statusCode ?? 0
          if (status >= 300 && status < 400) {
            res.destroy()
            reject(new TypeError('fetch failed', { cause: new Error(`unexpected redirect ${status}`) }))
            return
          }
          const chunks: Buffer[] = []
          res.on('data', (chunk: Buffer) => chunks.push(chunk))
          res.on('error', (err) => reject(new TypeError('fetch failed', { cause: err })))
          res.on('end', () =>
            resolve(
              new Response(new Uint8Array(Buffer.concat(chunks)), {
                status,
                statusText: res.statusMessage ?? '',
                headers: responseHeaders(res.headers),
              }),
            ),
          )
        },
      )
      const onAbort = (): void => {
        req.destroy()
        reject(signal?.reason)
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      req.on('close', () => signal?.removeEventListener('abort', onAbort))
      req.on('error', (err) => reject(new TypeError('fetch failed', { cause: err })))
      req.end(body)
    })
}

function responseHeaders(headers: IncomingHttpHeaders): Headers {
  const out = new Headers()
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue
    for (const one of Array.isArray(value) ? value : [value]) out.append(name, one)
  }
  return out
}

/** The `code` a rejected port call carries on its `cause`, or `undefined`. */
async function rejectionCode(pending: Promise<unknown>): Promise<string | undefined> {
  try {
    await pending
  } catch (err) {
    return ((err as { cause?: { code?: string } }).cause ?? {}).code
  }
  throw new Error('expected the request to be refused, and it was answered')
}

// ── the self-test ─────────────────────────────────────────────────────────────────────

describe('CAP-04 Wave 0 - the hermetic HTTPS harness', () => {
  let trustedCa: TestCa
  let unrelatedCa: TestCa
  let server: LoopbackHttps
  let rogue: LoopbackHttps

  beforeAll(async () => {
    trustedCa = await createTestCa('o2 reach harness CA')
    unrelatedCa = await createTestCa('o2 unrelated CA')
    server = await startLoopbackHttps(await trustedCa.issueLeaf(LEAF_NAMES))
    rogue = await startLoopbackHttps(await unrelatedCa.issueLeaf([`*${WILDCARD_SUFFIX}`]))
  })

  afterAll(async () => {
    await server?.close()
    await rogue?.close()
  })

  it('completes a verified handshake to a non-loopback name and the server records the request', async () => {
    const before = server.requests.length
    const port = createReachPort({ ca: trustedCa.pem, loopbackPort: server.port })
    const res = await port(`https://${REACH_HOST}/probe?x=1`)
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('reached /probe?x=1')
    expect(server.requests.slice(before)).toEqual([
      { method: 'GET', path: '/probe?x=1', host: REACH_HOST, body: new Uint8Array() },
    ])
  })

  it('carries a request body byte for byte, and answers for a wildcard name', async () => {
    const before = server.requests.length
    const port = createReachPort({ ca: trustedCa.pem, loopbackPort: server.port })
    const bytes = new Uint8Array([0, 1, 2, 250, 255])
    const res = await port(`https://a${WILDCARD_SUFFIX}/upload`, { method: 'POST', body: bytes })
    expect(res.status).toBe(200)
    expect(server.requests.slice(before)).toEqual([
      { method: 'POST', path: '/upload', host: `a${WILDCARD_SUFFIX}`, body: bytes },
    ])
  })

  it('is refused at the handshake when the port trusts an unrelated CA — the proof can fail', async () => {
    const before = server.requests.length
    const port = createReachPort({ ca: unrelatedCa.pem, loopbackPort: server.port })
    expect(await rejectionCode(port(`https://${REACH_HOST}/probe`))).toBe(
      'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
    )
    expect(server.requests.length).toBe(before)
  })

  it('refuses any name outside the test names without opening a socket', async () => {
    const before = server.requests.length
    const port = createReachPort({ ca: trustedCa.pem, loopbackPort: server.port })
    expect(await rejectionCode(port('https://example.com/probe'))).toBe('ENOTFOUND')
    expect(server.requests.length).toBe(before)
  })

  it('rejects a 302 rather than following it, as fetch does under redirect: error', async () => {
    const before = server.requests.length
    const port = createReachPort({ ca: trustedCa.pem, loopbackPort: server.port })
    await expect(port(`https://${REACH_HOST}/redirect`)).rejects.toThrow(TypeError)
    // One request: the redirect itself. The Location was never fetched.
    expect(server.requests.slice(before).map((r) => r.path)).toEqual(['/redirect'])
  })

  it('rejects when the AbortSignal fires before the server answers', async () => {
    const port = createReachPort({ ca: trustedCa.pem, loopbackPort: server.port })
    const controller = new AbortController()
    const pending = port(`https://${REACH_HOST}/hold`, { signal: controller.signal })
    const deadline = Date.now() + 5_000
    while (!server.requests.some((r) => r.path === '/hold') && Date.now() < deadline) {
      await new Promise((resolve) => setImmediate(resolve))
    }
    // 47-GAPS A13: the port must settle within one event-loop turn of the abort. Before, a
    // port that ignored the signal failed only as `Test timed out in 5000ms.`, which on a
    // loaded host reads the same as a slow case. The port rejects inside the abort listener,
    // so one `setImmediate` is enough, and a port with no listener now fails by name at once.
    let settled = false
    pending.then(
      () => (settled = true),
      () => (settled = true),
    )
    controller.abort()
    await new Promise((resolve) => setImmediate(resolve))
    expect(settled, 'the port did not settle within one event-loop turn of the abort').toBe(true)
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  })

  it("R2: a child's global fetch, through a CONNECT proxy, trusts the CA it was given and no other", async () => {
    const targets = new Map([
      [`${REACH_HOST}:443`, server.port],
      [`rogue${WILDCARD_SUFFIX}:443`, rogue.port],
    ])
    const connects: string[] = []
    const proxy = createHttpServer()
    proxy.on('connect', (req, client, head) => {
      const target = req.url ?? ''
      connects.push(target)
      const port = targets.get(target)
      if (port === undefined) {
        client.end('HTTP/1.1 403 Forbidden\r\n\r\n')
        return
      }
      const upstream = netConnect(port, '127.0.0.1', () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        upstream.write(head)
        upstream.pipe(client)
        client.pipe(upstream)
      })
      upstream.on('error', () => client.destroy())
      client.on('error', () => upstream.destroy())
    })
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve))
    const dir = await mkdtemp(join(tmpdir(), 'o2-reach-fetch-'))
    const before = server.requests.length
    try {
      const caPath = join(dir, 'ca.pem')
      await writeFile(caPath, trustedCa.pem)
      const script = `
        const one = async (url) => {
          try {
            const r = await fetch(url, { redirect: 'error' })
            return { status: r.status, body: await r.text() }
          } catch (e) {
            return { error: e.cause && e.cause.code }
          }
        }
        Promise.all([one('https://${REACH_HOST}/r2'), one('https://rogue${WILDCARD_SUFFIX}/r2')])
          .then((r) => process.stdout.write(JSON.stringify(r)))
      `
      const env: NodeJS.ProcessEnv = { ...process.env }
      for (const name of ['HTTP_PROXY', 'http_proxy', 'https_proxy', 'NO_PROXY', 'no_proxy']) {
        delete env[name]
      }
      Object.assign(env, {
        NODE_EXTRA_CA_CERTS: caPath,
        NODE_USE_ENV_PROXY: '1',
        HTTPS_PROXY: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`,
      })
      const child = spawn(process.execPath, ['-e', script], { env, stdio: ['ignore', 'pipe', 'pipe'] })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (d: Buffer) => (stdout += d.toString()))
      child.stderr.on('data', (d: Buffer) => (stderr += d.toString()))
      const code = await new Promise<number | null>((resolve) => child.on('exit', resolve))
      expect({ code, stderr }).toEqual({ code: 0, stderr: '' })
      expect(JSON.parse(stdout)).toEqual([
        { status: 200, body: 'reached /r2' },
        { error: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' },
      ])
      expect(connects.sort()).toEqual([`${REACH_HOST}:443`, `rogue${WILDCARD_SUFFIX}:443`])
      expect(server.requests.slice(before)).toEqual([
        { method: 'GET', path: '/r2', host: REACH_HOST, body: new Uint8Array() },
      ])
      expect(rogue.requests).toEqual([])
    } finally {
      proxy.closeAllConnections()
      await new Promise<void>((resolve) => proxy.close(() => resolve()))
      await rm(dir, { recursive: true, force: true })
    }
  })
})

// ── CAP-04, plan 47-12: the one fetch service over the rig ──────────────────────────────

/** A transport that sends nowhere, for a guard whose subject is fetch traffic, not frames. */
function silentTransport(localId: string): Transport {
  return {
    localId,
    peers: [],
    onMessage: () => () => {},
    send: async () => {},
  }
}

/** A scope that declares and grants exactly `hosts`, valid for an hour. */
function scopeFor(hosts: readonly string[]): FetchScope {
  return {
    isDeclared: (host) => hosts.includes(host),
    isGranted: (host) => hosts.includes(host),
    expiresAt: Date.now() + 3_600_000,
    grantRef: 'grant-under-test',
    nodeId: 'reach-node',
  }
}

/** What the egress record counts for a bodiless request with no headers. */
function bareRequestBytes(method: string, url: string): number {
  return new TextEncoder().encode(`${method} ${url}\r\n\r\n`).byteLength
}

describe('CAP-04 - the one fetch service reaches a granted host', () => {
  let ca: TestCa
  let server: LoopbackHttps

  beforeAll(async () => {
    ca = await createTestCa('o2 reach service CA')
    server = await startLoopbackHttps(await ca.issueLeaf(LEAF_NAMES))
  })

  afterAll(async () => {
    await server?.close()
  })

  it('sends a granted request through the service over a real TLS socket, and the manifest records it', async () => {
    const egress = new EgressGuard(silentTransport('reach-node'), 'alice')
    const service = new FetchService({
      egress,
      port: createReachPort({ ca: ca.pem, loopbackPort: server.port }),
      // The rig's own lookup maps the name; the connect-time pinner is exercised in its own
      // block below, against the production port.
      pin: async () => ({ ok: true, target: { address: '127.0.0.1', family: 4 } }),
      now: () => Date.now(),
      logLimit: 64,
    })
    const before = server.requests.length
    const step = await service.fetch(
      { url: `https://${REACH_HOST}/one`, method: 'GET', headers: {}, body: new Uint8Array() },
      scopeFor([REACH_HOST]),
    )
    expect(step).toMatchObject({ kind: 'response', response: { status: 200 } })
    if (step.kind !== 'response' || 'error' in step.response) throw new Error('expected a response')
    expect(new TextDecoder().decode(step.response.body)).toBe('reached /one')
    expect(server.requests.slice(before)).toEqual([
      { method: 'GET', path: '/one', host: REACH_HOST, body: new Uint8Array() },
    ])
    const bytes = bareRequestBytes('GET', `https://${REACH_HOST}/one`)
    expect(egress.manifest.entries).toEqual([{ to: `https://${REACH_HOST}`, bytes }])
    expect(egress.manifest.totalBytes).toBe(bytes)
  })
})

// ── 47-GAPS A15 / o2 #63: the address is checked and pinned at connect time ─────────────

const NOT_GRANTED = 'network reach not granted on reach-node'

/** A hermetic resolver: answers `answers[i]` on the i-th question and counts the questions. */
function scriptedResolve(answers: readonly (readonly ResolvedAddress[])[]): { resolve: Resolve; asked: () => number } {
  let asked = 0
  return {
    asked: () => asked,
    resolve: async () => {
      const answer = answers[Math.min(asked, answers.length - 1)] ?? []
      asked += 1
      return answer
    },
  }
}

describe('47-GAPS A15 - the fetch service connects only to an address it checked', () => {
  let ca: TestCa
  let server: LoopbackHttps

  beforeAll(async () => {
    ca = await createTestCa('o2 reach pinning CA')
    server = await startLoopbackHttps(await ca.issueLeaf(LEAF_NAMES))
  })

  afterAll(async () => {
    await server?.close()
  })

  /** The production pinner and the production port, aimed at the harness server. */
  function pinned(options: { addresses?: Record<string, readonly string[]>; resolve: Resolve; timeoutMs?: number }): {
    readonly service: FetchService
    readonly egress: EgressGuard
    readonly targets: (PinnedAddress | null)[]
  } {
    const egress = new EgressGuard(silentTransport('reach-node'), 'alice')
    const real = createPinnedHttpsPort({ ca: [ca.pem], tcpPort: server.port })
    const targets: (PinnedAddress | null)[] = []
    const service = new FetchService({
      egress,
      // The harness connects to 127.0.0.1 and to nothing else. A target outside it is recorded
      // and refused here, so a regressed pinner (or a planted one) cannot send a packet to a
      // LAN, link-local or metadata address while a case is going red.
      port: (url, init, target) => {
        targets.push(target)
        if (target?.address !== '127.0.0.1') {
          return Promise.reject(new TypeError('fetch failed', { cause: new Error(`harness: no socket to ${target?.address}`) }))
        }
        return real(url, init, target)
      },
      pin: createAddressPinner({
        ...(options.addresses === undefined ? {} : { addresses: options.addresses }),
        resolve: options.resolve,
      }),
      now: () => Date.now(),
      logLimit: 64,
      timeoutMs: options.timeoutMs ?? 3_000,
    })
    return { service, egress, targets }
  }

  const request = (path: string): GuestFetchRequest => ({
    url: `https://${REACH_HOST}${path}`,
    method: 'GET',
    headers: {},
    body: new Uint8Array(),
  })

  for (const address of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '::1', 'fd00::1', '::ffff:127.0.0.1']) {
    it(`refuses a granted name that resolves to ${address} when the operator listed no address, before anything leaves`, async () => {
      const { resolve } = scriptedResolve([[{ address, family: address.includes(':') ? 6 : 4 }]])
      const { service, egress, targets } = pinned({ resolve })
      const before = server.requests.length
      const step = await service.fetch(request('/private'), scopeFor([REACH_HOST]))
      expect(step).toEqual({ kind: 'refused', reason: NOT_GRANTED })
      expect(targets).toEqual([])
      expect(server.requests.length).toBe(before)
      expect(egress.manifest.entries).toEqual([])
    })
  }

  it('records the refusal before egress: one operator line with the host, the address and the rule, and no manifest entry', async () => {
    const { resolve } = scriptedResolve([[{ address: '127.0.0.1', family: 4 }]])
    const { service, egress, targets } = pinned({ resolve })
    const before = server.requests.length
    await service.fetch(request('/recorded'), scopeFor([REACH_HOST]))
    expect(service.log).toHaveLength(1)
    const line = service.log[0] ?? ''
    expect(line).toContain('(address-not-allowed)')
    expect(line).toContain(`host=${REACH_HOST}`)
    expect(line).toContain('address=127.0.0.1')
    expect(line).toContain('rule=not publicly routable: loopback 127.0.0.0/8')
    expect(line).toContain('grant=grant-under-test')
    expect(egress.manifest.entries).toEqual([])
    expect(targets).toEqual([])
    expect(server.requests.length).toBe(before)
  })

  for (const listing of ['127.0.0.1', '127.0.0.0/8']) {
    it(`reaches the same address when the operator lists ${listing} for the host`, async () => {
      const { resolve } = scriptedResolve([[{ address: '127.0.0.1', family: 4 }]])
      const { service, egress, targets } = pinned({ addresses: { [REACH_HOST]: [listing] }, resolve })
      const before = server.requests.length
      const step = await service.fetch(request('/listed'), scopeFor([REACH_HOST]))
      expect(step).toMatchObject({ kind: 'response', response: { status: 200 } })
      expect(targets).toEqual([{ address: '127.0.0.1', family: 4 }])
      expect(server.requests.slice(before).map((r) => r.path)).toEqual(['/listed'])
      expect(egress.manifest.entries).toEqual([
        { to: `https://${REACH_HOST}`, bytes: bareRequestBytes('GET', `https://${REACH_HOST}/listed`) },
      ])
    })
  }

  it('refuses when any one resolved address is outside the listing, even if another is inside it', async () => {
    const { resolve } = scriptedResolve([
      [
        { address: '127.0.0.1', family: 4 },
        { address: '10.0.0.1', family: 4 },
      ],
    ])
    const { service, targets } = pinned({ addresses: { [REACH_HOST]: ['127.0.0.1'] }, resolve })
    expect(await service.fetch(request('/mixed'), scopeFor([REACH_HOST]))).toEqual({ kind: 'refused', reason: NOT_GRANTED })
    expect(targets).toEqual([])
    expect(service.log.at(-1)).toContain('address=10.0.0.1')
  })

  it('a rebinding resolver cannot slip its second answer through: one question, and the socket goes to the first, checked answer', async () => {
    // The first answer is listed; the second is not, and would be the attack.
    const { resolve, asked } = scriptedResolve([[{ address: '127.0.0.1', family: 4 }], [{ address: '127.0.0.2', family: 4 }]])
    const { service, targets } = pinned({ addresses: { [REACH_HOST]: ['127.0.0.1'] }, resolve, timeoutMs: 2_000 })
    const before = server.requests.length
    const step = await service.fetch(request('/rebind'), scopeFor([REACH_HOST]))
    expect(step).toMatchObject({ kind: 'response', response: { status: 200 } })
    expect(asked()).toBe(1)
    expect(targets).toEqual([{ address: '127.0.0.1', family: 4 }])
    expect(server.requests.slice(before).map((r) => r.path)).toEqual(['/rebind'])
  })

  it('the production port resolves nothing: it reaches a name no resolver knows, through the address it is given, and refuses a null target', async () => {
    const port = createPinnedHttpsPort({ ca: [ca.pem], tcpPort: server.port })
    const init: RequestInit = { method: 'GET', redirect: 'error', credentials: 'omit' }
    // `.test` resolves nowhere (RFC 6761), so this answers only if the port used the address.
    const res = await port(`https://${REACH_HOST}/no-resolver`, init, { address: '127.0.0.1', family: 4 })
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('reached /no-resolver')
    await expect(port(`https://${REACH_HOST}/no-target`, init, null)).rejects.toThrow(TypeError)
  })

  it('the production port keeps the certificate check on the name: a name the leaf does not cover is refused at the handshake', async () => {
    const port = createPinnedHttpsPort({ ca: [ca.pem], tcpPort: server.port })
    const init: RequestInit = { method: 'GET', redirect: 'error', credentials: 'omit' }
    expect(await rejectionCode(port('https://elsewhere.o2.test/', init, { address: '127.0.0.1', family: 4 }))).toBe(
      'ERR_TLS_CERT_ALTNAME_INVALID',
    )
  })

  it('the production port rejects a 302 rather than following it, which the service reports as a network failure', async () => {
    const { resolve } = scriptedResolve([[{ address: '127.0.0.1', family: 4 }]])
    const { service } = pinned({ addresses: { [REACH_HOST]: ['127.0.0.1'] }, resolve })
    const before = server.requests.length
    expect(await service.fetch(request('/redirect'), scopeFor([REACH_HOST]))).toEqual({
      kind: 'response',
      response: { error: 'network' },
    })
    expect(server.requests.slice(before).map((r) => r.path)).toEqual(['/redirect'])
  })

  it('the production port carries a request body byte for byte to the checked address', async () => {
    const { resolve } = scriptedResolve([[{ address: '127.0.0.1', family: 4 }]])
    const { service } = pinned({ addresses: { [REACH_HOST]: ['127.0.0.1'] }, resolve })
    const before = server.requests.length
    const body = new Uint8Array([0, 1, 2, 250, 255])
    const step = await service.fetch({ ...request('/upload'), method: 'POST', body }, scopeFor([REACH_HOST]))
    expect(step).toMatchObject({ kind: 'response', response: { status: 200 } })
    expect(server.requests.slice(before)).toEqual([{ method: 'POST', path: '/upload', host: REACH_HOST, body }])
  })

  it('the production port streams the body, so a response past the cap is refused by name while reading', async () => {
    const { resolve } = scriptedResolve([[{ address: '127.0.0.1', family: 4 }]])
    const { service } = pinned({ addresses: { [REACH_HOST]: ['127.0.0.1'] }, resolve })
    expect(await service.fetch(request('/past-cap'), scopeFor([REACH_HOST]))).toEqual({
      kind: 'refused',
      reason: `response-too-large: the response exceeds the ${MAX_FETCH_RESPONSE_BYTES}-byte cap`,
    })
  })

  it('a silent server ends as a timeout through the production port', async () => {
    const { resolve } = scriptedResolve([[{ address: '127.0.0.1', family: 4 }]])
    const { service } = pinned({ addresses: { [REACH_HOST]: ['127.0.0.1'] }, resolve, timeoutMs: 200 })
    expect(await service.fetch(request('/hold'), scopeFor([REACH_HOST]))).toEqual({
      kind: 'response',
      response: { error: 'timeout' },
    })
  })

  it('the production port settles within one event-loop turn of an abort', async () => {
    const port = createPinnedHttpsPort({ ca: [ca.pem], tcpPort: server.port })
    const controller = new AbortController()
    const before = server.requests.filter((r) => r.path === '/hold').length
    const pending = port(
      `https://${REACH_HOST}/hold`,
      { method: 'GET', redirect: 'error', credentials: 'omit', signal: controller.signal },
      { address: '127.0.0.1', family: 4 },
    )
    const deadline = Date.now() + 5_000
    while (server.requests.filter((r) => r.path === '/hold').length === before && Date.now() < deadline) {
      await new Promise((resolve) => setImmediate(resolve))
    }
    let settled = false
    pending.then(
      () => (settled = true),
      () => (settled = true),
    )
    controller.abort()
    await new Promise((resolve) => setImmediate(resolve))
    expect(settled, 'the port did not settle within one event-loop turn of the abort').toBe(true)
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('classifies #63 ranges as not publicly routable, and public addresses as routable', () => {
    for (const address of [
      '0.0.0.0',
      '::',
      '127.0.0.1',
      '10.0.0.1',
      '100.64.0.1',
      '169.254.169.254',
      '172.16.0.1',
      '192.168.1.1',
      '224.0.0.1',
      '255.255.255.255',
      '::1',
      'fc00::1',
      'fd12:3456::1',
      'fe80::1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '::ffff:10.0.0.1',
    ]) {
      expect(nonPublicRule(address), address).not.toBeNull()
    }
    for (const address of ['93.184.216.34', '8.8.8.8', '1.1.1.1', '2606:4700::1111', '::ffff:8.8.8.8']) {
      expect(nonPublicRule(address), address).toBeNull()
    }
    expect(nonPublicRule('::ffff:127.0.0.1')).toBe('loopback 127.0.0.0/8')
  })

  it('[47-REVIEW IN-04] classifies the RFC 9637 documentation range 3fff::/20 as not publicly routable', () => {
    expect(nonPublicRule('3fff::1')).toBe('documentation 3fff::/20')
    expect(nonPublicRule('3fff:0fff:ffff::1')).toBe('documentation 3fff::/20')
    // Just outside the /20: public.
    expect(nonPublicRule('3fff:1000::1')).toBeNull()
  })

  it('[47-REVIEW WR-02] folds a programmatic listing key to the host it pins, and refuses one no granted host can be', async () => {
    const pin = createAddressPinner({
      addresses: { 'API.Corp.Example.': ['203.0.113.10'] },
      resolve: async () => [{ address: '93.184.216.34', family: 4 }],
    })
    // Pinned: the listed address is the only one allowed, so a public answer outside it is refused.
    expect(await pin('api.corp.example')).toStrictEqual({
      ok: false,
      address: '93.184.216.34',
      rule: 'not among the addresses the operator configured for api.corp.example',
    })
    expect(() => createAddressPinner({ addresses: { '*.corp.example': ['203.0.113.10'] } })).toThrow(
      'reachGrants.addresses["*.corp.example"] is a wildcard; an address listing names exact hosts',
    )
    expect(() => createAddressPinner({ addresses: { 'fd00::1': ['fd00::1'] } })).toThrow(ReachAddressConfigError)
    expect(() =>
      createAddressPinner({ addresses: { 'api.corp.example': ['203.0.113.10'], 'API.corp.example': ['203.0.113.11'] } }),
    ).toThrow(ReachAddressConfigError)
  })

  it('refuses a malformed operator listing at construction, by name', () => {
    expect(() => createAddressPinner({ addresses: { [REACH_HOST]: ['10.0.0.0/33'] } })).toThrow(ReachAddressConfigError)
    expect(() => createAddressPinner({ addresses: { [REACH_HOST]: ['intranet'] } })).toThrow(ReachAddressConfigError)
  })
})

// ── CAP-04, plan 47-12 Task 3: a node offers network reach only when it can ──────────────

describe('CAP-04 - a node offers network reach only when it can', () => {
  const USER_SEED = new Uint8Array(SEED_BYTES).fill(0xb3)
  const grants = { operatorKey: 'ab'.repeat(32), chains: [] }
  let workdir: string
  let provider: FabricNode
  const running: FabricNode[] = []

  async function startNode(name: string, extra: Partial<FabricNodeOptions>): Promise<FabricNode> {
    const node = await FabricNode.start({
      relayAdmission: 'admits-any-peer',
      startReporting: 'reports-its-own-start',
      blockstoreDir: join(workdir, name),
      listen: ['/ip4/127.0.0.1/tcp/0'],
      trustAnchors: [],
      ...extra,
    })
    running.push(node)
    return node
  }

  const enrolled = (): Partial<FabricNodeOptions> => ({
    enrollment: { userPrivateKey: USER_SEED, providerAddr: provider.multiaddrs[0] ?? '' },
  })

  beforeAll(async () => {
    workdir = await mkdtemp(join(tmpdir(), 'o2-reach-offer-'))
    provider = await startNode('provider', { issuesCertificates: 'issues-without-an-aggregate-budget' })
  }, 60_000)

  afterAll(async () => {
    await Promise.all(running.splice(0).map((node) => node.stop().catch(() => {})))
    await rm(workdir, { recursive: true, force: true })
  })

  it('offers it with reachGrants, verified artifacts and a certificate, and its reach log starts empty', async () => {
    const node = await startNode('offers', { reachGrants: grants, ...enrolled() })
    expect(node.certificate).not.toBeNull()
    expect(node.offersNetworkReach).toBe(true)
    expect(node.reachLog).toEqual([])
    expect(REACH_LOG_LIMIT).toBe(64)
  }, 60_000)

  it('does not offer it without reachGrants', async () => {
    const node = await startNode('no-grants', enrolled())
    expect(node.certificate).not.toBeNull()
    expect(node.offersNetworkReach).toBe(false)
    expect(node.reachLog).toEqual([])
  }, 60_000)

  it("does not offer it on a node that runs unsigned artifacts", async () => {
    const node = await startNode('unsigned', { reachGrants: grants, trustAnchors: 'runs-unsigned-artifacts', ...enrolled() })
    expect(node.certificate).not.toBeNull()
    expect(node.offersNetworkReach).toBe(false)
  }, 60_000)

  /** A reach link over `REACH_HOST`. Shape only: the start check reads hosts, never a signature. */
  const reachHostLink = delegate(new Uint8Array(32).fill(0xb4), {
    audience: 'cd'.repeat(32),
    ownerId: 'ab'.repeat(32),
    abilities: ['reach'],
    expiresAt: Date.now() + 3_600_000,
    hosts: [REACH_HOST],
    subject: { publisher: 'ef'.repeat(32) },
  })

  it('refuses to start with a malformed address listing, by name', async () => {
    // 47-GAPS B22: a chain grants the listed host, so the entry is what is refused.
    await expect(
      startNode('bad-listing', {
        reachGrants: { ...grants, chains: [[reachHostLink]], addresses: { [REACH_HOST]: ['10.0.0.0/33'] } },
        ...enrolled(),
      }),
    ).rejects.toThrow(`reachGrants.addresses["${REACH_HOST}"]: "10.0.0.0/33" is not an IP address or CIDR range`)
  }, 60_000)

  it('[47-GAPS B22] refuses to start, by name, with a listed host no configured chain could grant, enrolled or not', async () => {
    // The control: the same listing, granted by the chain, starts.
    const control = await startNode('listing-granted', {
      reachGrants: { ...grants, chains: [[reachHostLink]], addresses: { [REACH_HOST]: ['127.0.0.1'] } },
    })
    expect(control.offersNetworkReach).toBe(false)
    const typo = 'reach.o2.tset'
    const refusal = `reachGrants.addresses["${typo}"] names "${typo}", which no configured chain grants, so the listing would pin nothing`
    // No certificate, so no fetch service and no pinner is ever built: the check is the start's own.
    await expect(
      startNode('listing-typo', { reachGrants: { ...grants, chains: [[reachHostLink]], addresses: { [typo]: ['127.0.0.1'] } } }),
    ).rejects.toThrow(refusal)
    await expect(
      startNode('listing-no-chain', { reachGrants: { ...grants, addresses: { [REACH_HOST]: ['127.0.0.1'] } } }),
    ).rejects.toThrow(`reachGrants.addresses["${REACH_HOST}"] names "${REACH_HOST}", which no configured chain grants`)
    await expect(
      startNode('listing-typo-enrolled', {
        reachGrants: { ...grants, chains: [[reachHostLink]], addresses: { [typo]: ['127.0.0.1'] } },
        ...enrolled(),
      }),
    ).rejects.toThrow(ReachAddressConfigError)
  }, 60_000)

  // 47-GAPS B2 (owner ruling 2026-11-23, "only if optional"): a small fixture list in the PSL
  // text format, written here. No list is bundled and none is fetched.
  const suffixList = '// fixture\nuk\nco.uk\ncom\n*.ck\n!www.ck\n// ===BEGIN PRIVATE DOMAINS===\ngithub.io\n'
  const hostsLink = (hosts: readonly string[]): Delegation =>
    delegate(new Uint8Array(32).fill(0xb4), {
      audience: 'cd'.repeat(32),
      ownerId: 'ab'.repeat(32),
      abilities: ['reach'],
      expiresAt: Date.now() + 3_600_000,
      hosts,
      subject: { publisher: 'ef'.repeat(32) },
    })

  it('[47-GAPS B2] off by default: with no public-suffix list a *.co.uk grant starts and offers reach as before', async () => {
    const node = await startNode('suffix-off', { reachGrants: { ...grants, chains: [[hostsLink(['*.co.uk', 'github.io'])]] }, ...enrolled() })
    expect(node.certificate).not.toBeNull()
    expect(node.offersNetworkReach).toBe(true)
  }, 60_000)

  it('[47-GAPS B2] with a public-suffix list, refuses to start by name with a suffix grant and starts with a registrable domain', async () => {
    const on = (chains: Delegation[][]) => ({ reachGrants: { ...grants, chains, publicSuffixList: suffixList } })
    await expect(startNode('suffix-wild', on([[hostsLink(['*.co.uk'])]]))).rejects.toThrow(
      new ReachSuffixConfigError('reachGrants.chains[0] grants "*.co.uk", which spans every registrable domain under the public suffix "co.uk"'),
    )
    await expect(startNode('suffix-exact', on([[hostsLink(['api.example.com'])], [hostsLink(['github.io'])]]))).rejects.toThrow(
      'reachGrants.chains[1] grants "github.io", which is a public suffix in the operator\'s list',
    )
    // The wildcard rule `*.ck` makes `foo.ck` a suffix; the exception `!www.ck` keeps `www.ck` registrable.
    await expect(startNode('suffix-ck', on([[hostsLink(['foo.ck'])]]))).rejects.toThrow('grants "foo.ck", which is a public suffix')
    const node = await startNode('suffix-ok', {
      ...on([[hostsLink(['*.example.co.uk', 'example.co.uk', 'www.ck'])]]),
      ...enrolled(),
    })
    expect(node.offersNetworkReach).toBe(true)
  }, 60_000)

  it('[47-GAPS B2] refuses to start, by name, with a public-suffix list that does not parse or holds no rule', async () => {
    const chains = [[hostsLink(['example.co.uk'])]]
    await expect(startNode('suffix-bad', { reachGrants: { ...grants, chains, publicSuffixList: 'com\nfoo.*.example\n' } })).rejects.toThrow(
      'reachGrants.publicSuffixList line 2: "foo.*.example": a wildcard is allowed only as one whole leftmost label',
    )
    await expect(startNode('suffix-empty', { reachGrants: { ...grants, chains, publicSuffixList: '// nothing\n' } })).rejects.toThrow(
      ReachSuffixConfigError,
    )
  }, 60_000)

  it('does not offer it on a node that holds no certificate', async () => {
    const node = await startNode('unenrolled', { reachGrants: grants })
    expect(node.certificate).toBeNull()
    expect(node.offersNetworkReach).toBe(false)
  }, 60_000)
})

// ── CAP-02, plan 47-13: success criterion 1 at a real FabricNode ────────────────────────

/**
 * Roadmap success criterion 1, end to end at a real node over real RPC: the publisher's signed
 * declaration with hosts (47-02), the operator's reach chain (47-07), the grant inside
 * provenance (47-13), the guest's fetch by replay on the compute thread (47-10) or the WASI arm
 * (47-11), the one fetch service with its connect-time pin (47-12), the hermetic HTTPS host
 * (47-01), and the node's egress manifest.
 *
 * **Hermetic.** Every reaching node pins `reach.o2.test` through `reachGrants.resolve`, which
 * answers 127.0.0.1, and its port is the production pinned port wrapped so that a target other
 * than 127.0.0.1 is recorded and refused here: a regressed pinner cannot send a packet off the
 * host while a case goes red. The node's identity is written into its directory before the
 * start, so the chain can name the node's key at start time.
 */
describe('CAP-02 - success criterion 1 at a real FabricNode', () => {
  const USER_SEED = new Uint8Array(SEED_BYTES).fill(0xc5)
  const OPERATOR_PRIV = new Uint8Array(32).fill(0xc6)
  const PUBLISHER_PRIV = new Uint8Array(32).fill(0xc7)
  /** A key through `delegate`, the derivation `capability-fixture.ts` uses. */
  const keyOf = (priv: Uint8Array): PublicKeyHex =>
    delegate(priv, { ownerId: 'throwaway', audience: 'throwaway', abilities: ['execute'], expiresAt: 1 }).issuer
  const operatorKey = keyOf(OPERATOR_PRIV)
  const publisherKey = keyOf(PUBLISHER_PRIV)
  const HOUR = 3_600_000

  let ca: TestCa
  let server: LoopbackHttps
  let workdir: string
  let provider: FabricNode
  let submitter: FabricNode
  let nativeCid: CID
  let wasiCid: CID
  const running: FabricNode[] = []

  async function startNode(name: string, extra: Partial<FabricNodeOptions>): Promise<FabricNode> {
    const node = await FabricNode.start({
      relayAdmission: 'admits-any-peer',
      startReporting: 'reports-its-own-start',
      blockstoreDir: join(workdir, name),
      listen: ['/ip4/127.0.0.1/tcp/0'],
      trustAnchors: [],
      ...extra,
    })
    running.push(node)
    return node
  }

  beforeAll(async () => {
    ca = await createTestCa('o2 reach grant CA')
    server = await startLoopbackHttps(await ca.issueLeaf(LEAF_NAMES))
    workdir = await mkdtemp(join(tmpdir(), 'o2-reach-grant-'))
    nativeCid = await blockCid(MODULE_FETCHES_ONCE)
    wasiCid = await blockCid(wasiFetch)
    ;[provider, submitter] = await Promise.all([
      startNode('provider', { issuesCertificates: 'issues-without-an-aggregate-budget' }),
      startNode('submitter', {}),
    ])
  }, 60_000)

  afterAll(async () => {
    await Promise.all(running.splice(0).map((node) => node.stop().catch(() => {})))
    await server?.close()
    await rm(workdir, { recursive: true, force: true })
  })

  /** One reach link from the operator to `nodeKey`, over `hosts`, naming `subject`. */
  function reachLink(nodeKey: PublicKeyHex, subject: NonNullable<Delegation['subject']>, hosts: readonly string[] = [REACH_HOST]): Delegation {
    return delegate(OPERATOR_PRIV, {
      audience: nodeKey,
      ownerId: operatorKey,
      abilities: ['reach'],
      expiresAt: Date.now() + HOUR,
      hosts,
      subject,
    })
  }

  interface ReachingNode {
    readonly node: FabricNode
    /** Every target the node's port was asked to connect to. */
    readonly targets: (PinnedAddress | null)[]
  }

  /**
   * An enrolled node pinned to the publisher, whose reach grants are built from its own key.
   * `listed` adds 127.0.0.1 to the operator's address listing for the test host; without it,
   * the pinner refuses the loopback answer (47-GAPS A15). `answer` is what the resolver gives:
   * loopback by default, or {@link UNLISTED_PUBLIC_ANSWER} for a node with no listing whose zero
   * count must still be able to fail (47-GAPS B22).
   */
  async function reachingNode(
    name: string,
    seedByte: number,
    chainsFor: (nodeKey: PublicKeyHex) => readonly (readonly Delegation[])[],
    listed: boolean,
    answer: ResolvedAddress = { address: '127.0.0.1', family: 4 },
  ): Promise<ReachingNode> {
    const dir = join(workdir, name)
    await mkdir(dir, { recursive: true })
    const seed = new Uint8Array(SEED_BYTES).fill(seedByte)
    await writeFile(join(dir, IDENTITY_FILE), seed)
    const identity = await identityFromSeed(seed)
    const real = createPinnedHttpsPort({ ca: [ca.pem], tcpPort: server.port })
    const targets: (PinnedAddress | null)[] = []
    const node = await startNode(name, {
      trustAnchors: [publisherKey],
      enrollment: { userPrivateKey: USER_SEED, providerAddr: provider.multiaddrs[0] ?? '' },
      reachGrants: {
        operatorKey,
        chains: chainsFor(identity.nodeKey),
        port: (url, init, target) => {
          targets.push(target)
          if (target?.address !== '127.0.0.1') {
            return Promise.reject(new TypeError('fetch failed', { cause: new Error(`harness: no socket to ${target?.address}`) }))
          }
          return real(url, init, target)
        },
        resolve: async () => [answer],
        ...(listed ? { addresses: { [REACH_HOST]: ['127.0.0.1'] } } : {}),
      },
    })
    expect(node.peerId).toBe(identity.peerId)
    expect(node.offersNetworkReach).toBe(true)
    await submitter.dial(node.multiaddrs[0] ?? '')
    return { node, targets }
  }

  /** A public task for `module`, whose record the publisher signed declaring `hosts`. */
  async function declaringTask(node: FabricNode, module: Uint8Array<ArrayBuffer>, hosts: readonly string[] = [REACH_HOST]): Promise<Task> {
    const moduleCid = await node.store.put(module)
    const inputCid = await node.store.put(new Uint8Array([0xa0]) as Uint8Array<ArrayBuffer>)
    const moduleRecord = signName(PUBLISHER_PRIV, {
      name: 'cap02-reaches',
      cid: moduleCid,
      version: 1,
      expiresAt: Date.now() + HOUR,
      wantsNetworkReach: true,
      wantedHosts: hosts,
    })
    return { moduleCid, inputCid, partitionIndex: 0, partitionCount: 1, label: 'public', moduleRecord }
  }

  const overRpc = (node: FabricNode, task: Task): Promise<ExecutionOutcome> =>
    new RemoteExecutor(node.peerId, submitter.rpc, 'dispatches-unauthenticated').execute(task)

  const fetchEntries = (node: FabricNode): readonly { to: string; bytes: number }[] =>
    node.egress.manifest.entries.filter((entry) => entry.to.startsWith('https://'))

  it('runs a declared and granted public task: it reaches the HTTPS host, and the request is in the manifest', async () => {
    const { node, targets } = await reachingNode(
      'granted',
      0xc8,
      (nodeKey) => [[reachLink(nodeKey, { moduleCid: nativeCid.toString() })]],
      true,
    )
    const task = await declaringTask(node, MODULE_FETCHES_ONCE)
    expect(task.moduleCid.toString()).toBe(nativeCid.toString())
    const before = server.requests.length

    const outcome = await overRpc(node, task)
    expect(outcome.ok, outcome.ok ? '' : outcome.reason).toBe(true)
    if (!outcome.ok) return
    const output = outcome.output as { status: number; body: Uint8Array }
    expect(output.status).toBe(200)
    expect(new TextDecoder().decode(output.body)).toBe('reached /one')

    expect(server.requests.slice(before)).toEqual([
      { method: 'GET', path: '/one', host: REACH_HOST, body: new Uint8Array() },
    ])
    expect(targets).toEqual([{ address: '127.0.0.1', family: 4 }])
    expect(fetchEntries(node)).toEqual([{ to: `https://${REACH_HOST}`, bytes: bareRequestBytes('GET', `https://${REACH_HOST}/one`) }])
    const granted = node.reachLog.filter((line) => line.startsWith('reach granted'))
    expect(granted.length).toBe(1)
    expect(granted[0]).toContain(`module=${nativeCid.toString()}`)
    expect(granted[0]).toContain(`hosts=${REACH_HOST}`)
    expect(node.reachLog.some((line) => line.startsWith(`fetch answered host=${REACH_HOST}`))).toBe(true)
  }, 60_000)

  it('runs a granted WASI guest through the same service: the WASI arm fetches by the same session store', async () => {
    const { node, targets } = await reachingNode(
      'granted-wasi',
      0xc9,
      // Two chains: the first covers the native module only, so the WASI task is granted by the
      // second, and the first chain's failure for it is not a refusal.
      (nodeKey) => [
        [reachLink(nodeKey, { moduleCid: nativeCid.toString() })],
        [reachLink(nodeKey, { publisher: publisherKey })],
      ],
      true,
    )
    const task = await declaringTask(node, wasiFetch)
    expect(task.moduleCid.toString()).toBe(wasiCid.toString())
    const before = server.requests.length

    const outcome = await overRpc(node, task)
    expect(outcome.ok, outcome.ok ? '' : outcome.reason).toBe(true)
    const seen = server.requests.slice(before)
    expect(seen.map((request) => [request.method, request.path, request.host])).toEqual([['GET', '/wasi', REACH_HOST]])
    // The WASI fixture's body: eight entropy bytes, the pinned clock, one byte of stdin.
    expect(seen[0]?.body.byteLength).toBe(17)
    expect(targets).toEqual([{ address: '127.0.0.1', family: 4 }])
    expect(fetchEntries(node).map((entry) => entry.to)).toEqual([`https://${REACH_HOST}`])
    expect(node.reachLog.find((line) => line.startsWith('reach granted'))).toContain('grant=chain 1 ')
  }, 60_000)

  /**
   * 47-REVIEW WR-03, the stated limit closed here: the `live:` thunk the Node factory passes to
   * `grantNetworkReach`, isolated. A task's fetch session reads it at every request, so a reaching
   * task that is still running when `stop()` begins sends nothing more. The case reads it through
   * `node.executor`, which sits below the exec refusal (`refusesWhileStopping`), on the WASI arm,
   * which runs inline and is not ended by `stop()`'s `terminate()`: so the only thing between the
   * guest's request and the port is the session's own `live()` check. Planted as `() => true`,
   * the request reaches the port and the task succeeds.
   */
  it('[47-REVIEW WR-03] a task session on a stopping node sends nothing: the live thunk the factory passes is read', async () => {
    const { node, targets } = await reachingNode(
      'stopping-session',
      0xd7,
      (nodeKey) => [[reachLink(nodeKey, { publisher: publisherKey })]],
      true,
    )
    const task = await declaringTask(node, wasiFetch)
    const before = server.requests.length
    // The control: on the running node the same task, through the same entry, reaches the host.
    const control = await node.executor.execute(task)
    expect(control.ok, control.ok ? '' : control.reason).toBe(true)
    expect(server.requests.length).toBe(before + 1)
    expect(targets).toHaveLength(1)

    await node.stop()
    const outcome = await node.executor.execute(task)
    expect(outcome).toStrictEqual({ ok: false, reason: `refused-by-node: network reach not granted on ${node.peerId}` })
    expect(server.requests.length).toBe(before + 1)
    expect(targets).toHaveLength(1)
    expect(fetchEntries(node)).toHaveLength(1)
    expect(node.reachLog.at(-1)).toMatch(
      new RegExp(`^reach refused module=${wasiCid.toString()} node=${node.peerId}: the node is stopping at=\\d+$`),
    )
  }, 60_000)

  it('refuses the same task on a node whose grants cover nothing: the requestor reads only not-granted, the log reads why', async () => {
    // 47-GAPS B22: no chain, so no listing; the resolver's public answer keeps `targets` able to fail.
    const { node, targets } = await reachingNode('ungranted', 0xce, () => [], false, UNLISTED_PUBLIC_ANSWER)
    const task = await declaringTask(node, MODULE_FETCHES_ONCE)
    const before = server.requests.length

    const outcome = await overRpc(node, task)
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.reason).toBe(`refused-by-node: network reach not granted on ${node.peerId}`)
    expect(outcome.reason).not.toContain(REACH_HOST)
    expect(outcome.reason).not.toContain(operatorKey)
    expect(server.requests.length).toBe(before)
    expect(targets).toEqual([])
    expect(fetchEntries(node)).toEqual([])
    const last = node.reachLog.at(-1) ?? ''
    expect(last).toContain('reach refused (not-granted)')
    expect(last).toContain(`module=${nativeCid.toString()}`)
    expect(last).toContain('no reach chain is configured on this node')
  }, 60_000)

  it('[47-GAPS A15] refuses through a real node a granted name whose resolver answers a private address, with nothing in the manifest', async () => {
    const { node, targets } = await reachingNode(
      'private-answer',
      0xcf,
      (nodeKey) => [[reachLink(nodeKey, { moduleCid: nativeCid.toString() })]],
      false,
    )
    const task = await declaringTask(node, MODULE_FETCHES_ONCE)
    const before = server.requests.length

    const outcome = await overRpc(node, task)
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.reason).toBe(`refused-by-node: network reach not granted on ${node.peerId}`)
    expect(outcome.reason).not.toContain('127.0.0.1')
    expect(server.requests.length).toBe(before)
    expect(targets).toEqual([])
    expect(fetchEntries(node)).toEqual([])
    // The grant was made; the address was refused at the service, and the operator reads both.
    expect(node.reachLog.some((line) => line.startsWith('reach granted'))).toBe(true)
    const refused = node.reachLog.find((line) => line.startsWith('fetch refused (address-not-allowed)')) ?? ''
    expect(refused).toContain(`host=${REACH_HOST}`)
    expect(refused).toContain('address=127.0.0.1')
  }, 60_000)

  it('[T-47-30] never grants from an unverified record: a record no pinned anchor signed is refused by provenance, and no grant is made', async () => {
    const { node, targets } = await reachingNode(
      'unverified',
      0xd6,
      (nodeKey) => [[reachLink(nodeKey, { moduleCid: nativeCid.toString() })]],
      true,
    )
    const genuine = await declaringTask(node, MODULE_FETCHES_ONCE)
    // The same fields, signed by a key this node does not pin. The chain names the module by CID,
    // so a grant decided before provenance would cover it.
    const forged = signName(new Uint8Array(32).fill(0xbd), {
      name: 'cap02-reaches',
      cid: genuine.moduleCid,
      version: 1,
      expiresAt: Date.now() + HOUR,
      wantsNetworkReach: true,
      wantedHosts: [REACH_HOST],
    })
    const before = server.requests.length

    const outcome = await overRpc(node, { ...genuine, moduleRecord: forged })
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.reason).toContain('module provenance refused')
    expect(server.requests.length).toBe(before)
    expect(targets).toEqual([])
    expect(fetchEntries(node)).toEqual([])
    expect(node.reachLog).toEqual([])
  }, 60_000)

  it('bounds the node-level reach log at REACH_LOG_LIMIT, on a node with a fetch service and on one without', async () => {
    const { node } = await reachingNode('log-bound', 0xd5, () => [], false)
    const task = await declaringTask(node, MODULE_FETCHES_ONCE)
    const dispatches = REACH_LOG_LIMIT + 6
    for (let i = 0; i < dispatches; i++) {
      const outcome = await node.executor.execute(task)
      expect(outcome.ok).toBe(false)
    }
    expect(node.reachLog.length).toBe(REACH_LOG_LIMIT)
    expect(node.reachLog.every((line) => line.startsWith('reach refused (not-granted)'))).toBe(true)

    // A node pinned to the publisher with no reach grants has no fetch service, so its adapter
    // refuses `reach-not-offered` into the node's own ring, under the same bound.
    const bare = await startNode('log-bound-no-service', { trustAnchors: [publisherKey] })
    expect(bare.offersNetworkReach).toBe(false)
    const unserved = await declaringTask(bare, MODULE_FETCHES_ONCE)
    for (let i = 0; i < dispatches; i++) {
      const outcome = await bare.executor.execute(unserved)
      expect(outcome.ok).toBe(false)
      if (!outcome.ok) expect(outcome.reason).toContain('(no-reach-grants: ')
    }
    expect(bare.reachLog.length).toBe(REACH_LOG_LIMIT)
    expect(bare.reachLog.every((line) => line.startsWith('reach refused (reach-not-offered)'))).toBe(true)
  }, 120_000)
})

// ── CAP-02, plan 47-16: success criterion 2 at a real FabricNode ────────────────────────

/**
 * Roadmap success criterion 2, read where an operator and a requestor actually meet it: each
 * case below is a task sent over real RPC (`RemoteExecutor`) to a production-constructed
 * `FabricNode`, and each refusal is read from both audiences at once.
 *
 * **What every refusal row asserts, and why each part is there.**
 * - The reason is named (`not-public`, `reach-not-offered (<why>)`, `not-https`, ...), so a
 *   row never passes on `ok === false` alone.
 * - The hermetic server saw no request, the node's port was asked for no target, and the
 *   manifest gained no `https://` entry: nothing left the node.
 * - The requestor's text holds none of the operator's policy: no granted host, no delegation
 *   signature, no operator key (owner ruling 2026-09-17). Pitfall 4: an absence on its own
 *   could be an absence everywhere, so every row that consults node-side state also reads the
 *   same fact, by name, in `node.reachLog`.
 *
 * **Why the zero request count can fail here (47-GAPS B9(a)).** Every declaring module in this
 * block really calls `fetch`, at a host the rig answers for and the node's address listing
 * allows, so with the refusal removed the request lands at the server. The positive control
 * runs through the same helper in the same run and reads a request count of one. The
 * unenrolled shape carries a valid chain to its own key, so a node that built its fetch service
 * without a certificate sends the request (watched: 47-16 SUMMARY). Two rows are different,
 * and are stated rather than hidden: the shape without reach grants, and the unsigned shape, have
 * no fetch service and no session, so zero is structural there and the named reason carries the
 * row; and the sovereign row is refused by CAP-01's guard, which writes no reach log, so its
 * presence half is the grant already in the operator's log.
 *
 * **The node shapes.** One granting node (a chain over the publisher, hosts `reach.o2.test`
 * and `api.wild.o2.test`, cleared for `alice`'s sovereign data) carries the positive control,
 * the three fetch-level rows, the unlabelled row, the sovereign row and the non-declaring
 * control. Each other shape fails exactly one condition: no chain, an expired chain, unsigned
 * artifacts, no certificate, no `reachGrants`.
 */
describe('CAP-02 - success criterion 2 at a real FabricNode', () => {
  const USER_SEED = new Uint8Array(SEED_BYTES).fill(0xe1)
  const OPERATOR_PRIV = new Uint8Array(32).fill(0xe2)
  const PUBLISHER_PRIV = new Uint8Array(32).fill(0xe3)
  const keyOf = (priv: Uint8Array): PublicKeyHex =>
    delegate(priv, { ownerId: 'throwaway', audience: 'throwaway', abilities: ['execute'], expiresAt: 1 }).issuer
  const operatorKey = keyOf(OPERATOR_PRIV)
  const publisherKey = keyOf(PUBLISHER_PRIV)
  const HOUR = 3_600_000

  /** The one name the grant covers under the wildcard, the one a guest asks for, and one nobody declared. */
  const WILD_GRANTED = `api${WILDCARD_SUFFIX}`
  const WILD_ASKED = `b${WILDCARD_SUFFIX}`
  const UNDECLARED = `u${WILDCARD_SUFFIX}`
  /** What the granting chain covers. The requestor's text must never name either. */
  const GRANTED_HOSTS = [REACH_HOST, WILD_GRANTED] as const

  /** Guests that really fetch, each at a host the rig and the address listing would answer. */
  const FETCH_UNDECLARED = moduleFetching([fetchRequestBytes(`https://${UNDECLARED}/x`)])
  const FETCH_WILD = moduleFetching([fetchRequestBytes(`https://${WILD_ASKED}/`)])
  const FETCH_HTTP = moduleFetching([fetchRequestBytes(`http://${REACH_HOST}/one`)])

  /** Not `[0xa0]`: the CAP-01 block's four bytes, so the egress tap cannot match a refusal's em dash. */
  const SOVEREIGN_INPUT = new Uint8Array([0x11, 0x22, 0x33, 0x44]) as Uint8Array<ArrayBuffer>

  let ca: TestCa
  let server: LoopbackHttps
  let workdir: string
  let provider: FabricNode
  let submitter: FabricNode
  const running: FabricNode[] = []

  async function startNode(name: string, extra: Partial<FabricNodeOptions>): Promise<FabricNode> {
    const node = await FabricNode.start({
      relayAdmission: 'admits-any-peer',
      startReporting: 'reports-its-own-start',
      blockstoreDir: join(workdir, name),
      listen: ['/ip4/127.0.0.1/tcp/0'],
      trustAnchors: [],
      ...extra,
    })
    running.push(node)
    return node
  }

  beforeAll(async () => {
    ca = await createTestCa('o2 reach matrix CA')
    server = await startLoopbackHttps(await ca.issueLeaf(LEAF_NAMES))
    workdir = await mkdtemp(join(tmpdir(), 'o2-reach-matrix-'))
    ;[provider, submitter] = await Promise.all([
      startNode('provider', { issuesCertificates: 'issues-without-an-aggregate-budget' }),
      startNode('submitter', {}),
    ])
  }, 60_000)

  afterAll(async () => {
    await Promise.all(running.splice(0).map((node) => node.stop().catch(() => {})))
    await server?.close()
    await rm(workdir, { recursive: true, force: true })
  })

  /** One reach link from the operator to `nodeKey`, over the publisher's modules. */
  function publisherLink(nodeKey: PublicKeyHex, expiresAt: number): Delegation {
    return delegate(OPERATOR_PRIV, {
      audience: nodeKey,
      ownerId: operatorKey,
      abilities: ['reach'],
      expiresAt,
      hosts: [...GRANTED_HOSTS],
      subject: { publisher: publisherKey },
    })
  }

  /** The small option set a node shape is built from. */
  interface ShapeOptions {
    /** The operator's chains, built from the node's own key; `'absent'` passes no `reachGrants`. */
    readonly grants: 'absent' | ((nodeKey: PublicKeyHex) => readonly (readonly Delegation[])[])
    readonly anchors: 'pinned' | 'runs-unsigned-artifacts'
    readonly enrolled: boolean
  }

  interface Shape {
    readonly node: FabricNode
    /** Every target the node's port was asked to connect to. */
    readonly targets: (PinnedAddress | null)[]
    /** Every link signature in the node's chains: none may reach the requestor. */
    readonly signatures: readonly string[]
  }

  async function shape(name: string, seedByte: number, options: ShapeOptions): Promise<Shape> {
    const dir = join(workdir, name)
    await mkdir(dir, { recursive: true })
    const seed = new Uint8Array(SEED_BYTES).fill(seedByte)
    await writeFile(join(dir, IDENTITY_FILE), seed)
    const identity = await identityFromSeed(seed)
    const real = createPinnedHttpsPort({ ca: [ca.pem], tcpPort: server.port })
    const targets: (PinnedAddress | null)[] = []
    const chains = options.grants === 'absent' ? [] : options.grants(identity.nodeKey)
    const loopback = ['127.0.0.1']
    const listed: readonly string[] = chains.length === 0 ? [] : GRANTED_HOSTS
    const node = await startNode(name, {
      trustAnchors: options.anchors === 'pinned' ? [publisherKey] : 'runs-unsigned-artifacts',
      sovereignty: { ownerId: 'alice', ownerKey: OWNER_KEY, canExecuteSovereign: true },
      ...(options.enrolled
        ? { enrollment: { userPrivateKey: USER_SEED, providerAddr: provider.multiaddrs[0] ?? '' } }
        : {}),
      ...(options.grants === 'absent'
        ? {}
        : {
            reachGrants: {
              operatorKey,
              chains,
              port: (url: string, init: RequestInit, target: PinnedAddress | null) => {
                targets.push(target)
                if (target?.address !== '127.0.0.1') {
                  return Promise.reject(new TypeError('fetch failed', { cause: new Error(`harness: no socket to ${target?.address}`) }))
                }
                return real(url, init, target)
              },
              // 47-GAPS B22: only a name some chain grants may be listed, so the granted names are
              // listed and land; every other name resolves to a public address the port records
              // and refuses, so a request the policy let through still shows in `targets`.
              resolve: async (host: string) =>
                listed.includes(host) ? [{ address: '127.0.0.1', family: 4 }] : [UNLISTED_PUBLIC_ANSWER],
              ...(chains.length === 0 ? {} : { addresses: Object.fromEntries(listed.map((host) => [host, loopback])) }),
            },
          }),
    })
    expect(node.peerId).toBe(identity.peerId)
    await submitter.dial(node.multiaddrs[0] ?? '')
    return { node, targets, signatures: chains.flat().map((link) => link.signature) }
  }

  /** A task for `module`; `hosts` set signs a declaring record, `null` a record that declares nothing. */
  async function taskFor(
    node: FabricNode,
    module: Uint8Array<ArrayBuffer>,
    hosts: readonly string[] | null,
    label: 'public' | 'sovereign' | 'absent' = 'public',
  ): Promise<Task> {
    const moduleCid = await node.store.put(module)
    const inputCid = await node.store.put(
      label === 'sovereign' ? SOVEREIGN_INPUT : (new Uint8Array([0xa0]) as Uint8Array<ArrayBuffer>),
    )
    const moduleRecord = signName(PUBLISHER_PRIV, {
      name: 'cap02-matrix',
      cid: moduleCid,
      version: 1,
      expiresAt: Date.now() + HOUR,
      ...(hosts === null ? {} : { wantsNetworkReach: true, wantedHosts: hosts }),
    })
    const base = { moduleCid, inputCid, partitionIndex: 0, partitionCount: 1, moduleRecord }
    if (label === 'absent') return base
    if (label === 'sovereign') return { ...base, label, ownerId: 'alice' }
    return { ...base, label }
  }

  /** What one dispatch did, from both audiences and at the target. */
  interface Reading {
    readonly outcome: ExecutionOutcome
    /** Requests the hermetic server received during this dispatch. */
    readonly requests: readonly Recorded[]
    /** Targets the node's port was asked for during this dispatch. */
    readonly targets: readonly (PinnedAddress | null)[]
    /** `https://` manifest entries added during this dispatch. */
    readonly fetches: readonly { to: string; bytes: number }[]
    /** Reach-log lines added during this dispatch. */
    readonly log: readonly string[]
  }

  const httpsEntries = (node: FabricNode): readonly { to: string; bytes: number }[] =>
    node.egress.manifest.entries.filter((entry) => entry.to.startsWith('https://'))

  /**
   * Send `task` to `at` and read what changed: over real RPC, or, for the one row the wire
   * itself refuses (an unlabelled task), through `node.executor` in-process.
   */
  async function dispatch(at: Shape, task: Task, via: 'rpc' | 'executor' = 'rpc'): Promise<Reading> {
    const { node } = at
    const [requests, targets, fetches, log] = [
      server.requests.length,
      at.targets.length,
      httpsEntries(node).length,
      node.reachLog.length,
    ]
    expect(log, 'the reach log is near its bound, so a delta would be misread').toBeLessThan(REACH_LOG_LIMIT - 4)
    const capability = task.label === 'sovereign' ? chainSupplierFor(node.peerId) : 'dispatches-unauthenticated'
    const outcome =
      via === 'executor'
        ? await node.executor.execute(task)
        : await new RemoteExecutor(node.peerId, submitter.rpc, capability).execute(task)
    return {
      outcome,
      requests: server.requests.slice(requests),
      targets: at.targets.slice(targets),
      fetches: httpsEntries(node).slice(fetches),
      log: node.reachLog.slice(log),
    }
  }

  /**
   * A refusal row's common half: refused, nothing left the node, and the requestor's reason
   * carries none of the operator's policy. Returns the reason for the row's named assertion.
   */
  function refusedBeforeEgress(at: Shape, reading: Reading): string {
    // The target first, so a refusal that stopped refusing reads as the request that landed.
    expect(reading.requests, 'a request reached the hermetic server').toEqual([])
    expect(reading.targets, "the node's port was asked to connect").toEqual([])
    expect(reading.fetches, 'the manifest gained a fetch entry').toEqual([])
    expect(reading.outcome.ok, 'a refusal row was answered').toBe(false)
    if (reading.outcome.ok) return ''
    const reason = reading.outcome.reason
    for (const host of GRANTED_HOSTS) expect(reason, `the requestor reads the granted host ${host}`).not.toContain(host)
    expect(reason).not.toContain(operatorKey)
    for (const signature of at.signatures) {
      expect(reason).not.toContain(signature)
      expect(reason).not.toContain(signature.slice(0, 16))
    }
    return reason
  }

  let granting: Shape

  /**
   * Whether `at`'s reach log already names its own grant's signature reference and a granted
   * host. The presence half for a row whose refusal writes no reach line of its own.
   */
  const policyInLog = (at: Shape): boolean =>
    at.node.reachLog.some(
      (line) => line.includes(`sig ${at.signatures[0]?.slice(0, 16)}`) && line.includes(`hosts=${REACH_HOST}`),
    )

  it('the positive control: a declared and granted public task reaches the HTTPS host, once, through the same helper', async () => {
    granting = await shape('granting', 0xe4, {
      grants: (nodeKey) => [[publisherLink(nodeKey, Date.now() + HOUR)]],
      anchors: 'pinned',
      enrolled: true,
    })
    expect(granting.node.offersNetworkReach).toBe(true)
    const reading = await dispatch(granting, await taskFor(granting.node, MODULE_FETCHES_ONCE, [REACH_HOST]))
    expect(reading.outcome.ok, reading.outcome.ok ? '' : reading.outcome.reason).toBe(true)
    if (!reading.outcome.ok) return
    const output = reading.outcome.output as { status: number; body: Uint8Array }
    expect(output.status).toBe(200)
    expect(new TextDecoder().decode(output.body)).toBe('reached /one')
    expect(reading.requests.map((request) => [request.method, request.path, request.host])).toEqual([['GET', '/one', REACH_HOST]])
    expect(reading.targets).toEqual([{ address: '127.0.0.1', family: 4 }])
    expect(reading.fetches.map((entry) => entry.to)).toEqual([`https://${REACH_HOST}`])
    expect(reading.log.some((line) => line.startsWith('reach granted module='))).toBe(true)
  }, 60_000)

  it('refuses a node holding no delegation: the requestor reads only not-granted, the log reads that no chain is configured', async () => {
    const at = await shape('no-delegation', 0xe5, { grants: () => [], anchors: 'pinned', enrolled: true })
    expect(at.node.offersNetworkReach).toBe(true)
    const task = await taskFor(at.node, MODULE_FETCHES_ONCE, [REACH_HOST])
    const reason = refusedBeforeEgress(at, await dispatch(at, task))
    expect(reason).toBe(`refused-by-node: network reach not granted on ${at.node.peerId}`)
    const last = at.node.reachLog.at(-1) ?? ''
    expect(last).toContain('reach refused (not-granted)')
    expect(last).toContain(`module=${task.moduleCid.toString()}`)
    expect(last).toContain('no reach chain is configured on this node')
  }, 60_000)

  it('refuses a node whose only delegation has expired: not-granted for the requestor, the expiry in the log', async () => {
    const expiredAt = Date.now() - 60_000
    const at = await shape('expired', 0xe6, {
      grants: (nodeKey) => [[publisherLink(nodeKey, expiredAt)]],
      anchors: 'pinned',
      enrolled: true,
    })
    const task = await taskFor(at.node, MODULE_FETCHES_ONCE, [REACH_HOST])
    const reading = await dispatch(at, task)
    const reason = refusedBeforeEgress(at, reading)
    expect(reason).toBe(`refused-by-node: network reach not granted on ${at.node.peerId}`)
    expect(reason).not.toContain(String(expiredAt))
    expect(reading.log.length).toBe(1)
    expect(reading.log[0]).toContain('reach refused (not-granted)')
    expect(reading.log[0]).toContain(`chain 0: link 0 expired at ${expiredAt}`)
  }, 60_000)

  it('refuses a guest request to a host the module did not declare, naming that host and only that host', async () => {
    const task = await taskFor(granting.node, FETCH_UNDECLARED, [REACH_HOST])
    const reading = await dispatch(granting, task)
    const reason = refusedBeforeEgress(granting, reading)
    // The declaration is public, so naming the asked-for host tells the requestor nothing new.
    // A refusal inside the guest's fetch ends the task with the kernel's `refused-by-node: ` prefix.
    expect(reason).toBe(`refused-by-node: host-not-declared: ${UNDECLARED} is not among the hosts the module declares`)
    // The grant was made over the declared host; the service refused the undeclared one.
    expect(reading.log.some((line) => line.startsWith(`reach granted module=${task.moduleCid.toString()}`))).toBe(true)
    expect(reading.log.find((line) => line.startsWith('fetch refused (host-not-declared)'))).toContain(`host=${UNDECLARED}`)
  }, 60_000)

  it('refuses a declared host the grant does not cover: not-granted for the requestor, the host and the delegation in the log', async () => {
    const task = await taskFor(granting.node, FETCH_WILD, [`*${WILDCARD_SUFFIX}`])
    const reading = await dispatch(granting, task)
    const reason = refusedBeforeEgress(granting, reading)
    expect(reason).toBe(`refused-by-node: network reach not granted on ${granting.node.peerId}`)
    expect(reason).not.toContain(WILD_ASKED)
    // The effective set is the declared wildcard matched with the granted name: only that name.
    expect(reading.log.find((line) => line.startsWith('reach granted'))).toContain(`hosts=${WILD_GRANTED}`)
    const refused = reading.log.find((line) => line.startsWith('fetch refused (host-not-granted)')) ?? ''
    expect(refused).toContain(`host=${WILD_ASKED}`)
    expect(refused).toContain(`grant=chain 0 sig ${granting.signatures[0]?.slice(0, 16)}`)
  }, 60_000)

  /**
   * **47-GAPS B12, closed by 47-17: one requestor text for every not-granted refusal.** The
   * same granting node refuses twice: once at the grant decision (the module declares only a
   * host no chain grants, so the effective set is empty and nothing runs), once inside the
   * guest's fetch (a declared wildcard whose asked-for name the grant does not cover). Before
   * 47-17 the first read bare and the second carried the kernel's `refused-by-node: ` prefix, so
   * the text told a requestor whether a grant existed for the module. The requestor's two
   * outcomes are now equal whole; only the operator's reach log tells them apart.
   */
  it('[47-GAPS B12] gives the requestor one text for a decision-level and a fetch-level not-granted on the same node; the log tells them apart', async () => {
    const decision = await dispatch(granting, await taskFor(granting.node, MODULE_FETCHES_ONCE, ['nowhere.o2.test']))
    const fetchLevel = await dispatch(granting, await taskFor(granting.node, FETCH_WILD, [`*${WILDCARD_SUFFIX}`]))
    const decisionText = refusedBeforeEgress(granting, decision)
    const fetchText = refusedBeforeEgress(granting, fetchLevel)
    expect(decisionText).toBe(fetchText)
    expect(decision.outcome).toEqual(fetchLevel.outcome)
    expect(decisionText).toBe(`refused-by-node: network reach not granted on ${granting.node.peerId}`)
    // The operator reads which refusal it was, and why.
    expect(decision.log).toEqual([expect.stringContaining('reach refused (not-granted)')])
    expect(decision.log[0]).toContain('nowhere.o2.test')
    expect(fetchLevel.log.some((line) => line.startsWith('reach granted'))).toBe(true)
    expect(fetchLevel.log.find((line) => line.startsWith('fetch refused (host-not-granted)'))).toContain(`host=${WILD_ASKED}`)
  }, 60_000)

  it('refuses a guest request that is not HTTPS, by name', async () => {
    const task = await taskFor(granting.node, FETCH_HTTP, [REACH_HOST])
    const reading = await dispatch(granting, task)
    const reason = refusedBeforeEgress(granting, reading)
    expect(reason).toBe('refused-by-node: not-https: this node fetches over HTTPS only')
    expect(reading.log.find((line) => line.startsWith('fetch refused (not-https)'))).toContain('scheme=http:')
  }, 60_000)

  /**
   * **Two readings, because the wire refuses this task first.** A task with no label is not a
   * request at all on `/o2/rpc` (T-12-07: the label is not optional at the wire), so over RPC it
   * is refused as malformed before any guard runs. The CAP-02 refusal by name is therefore read
   * through `node.executor`, the composed executor the RPC handler calls: an in-process caller
   * of a node is the only one that can hand it an unlabelled task.
   */
  it('refuses a task that carries no label: malformed at the wire, and not-public by name at the node, before the guest runs', async () => {
    const task = await taskFor(granting.node, MODULE_FETCHES_ONCE, [REACH_HOST], 'absent')
    expect('label' in task).toBe(false)
    const overWire = refusedBeforeEgress(granting, await dispatch(granting, task))
    expect(overWire).toBe(`remote error from ${granting.node.peerId}: malformed request`)
    expect(policyInLog(granting)).toBe(true)

    const reading = await dispatch(granting, task, 'executor')
    const reason = refusedBeforeEgress(granting, reading)
    expect(reason).toContain(`network reach refused on ${granting.node.peerId}`)
    expect(reason).toContain('and the task is not labelled: network reach is granted only to a task labelled public')
    expect(reading.log).toEqual([expect.stringContaining(`reach refused (not-public) module=${task.moduleCid.toString()} label=absent`)])
  }, 60_000)

  it("refuses a sovereign task whole by CAP-01's own text, unchanged, on a node cleared for the owner", async () => {
    const task = await taskFor(granting.node, MODULE_FETCHES_ONCE, [REACH_HOST], 'sovereign')
    const reading = await dispatch(granting, task)
    const reason = refusedBeforeEgress(granting, reading)
    expect(reason).toBe(
      `network reach refused on ${granting.node.peerId}: module ${task.moduleCid.toString()} declares network reach ` +
        '(wantsNetworkReach), and the task is labelled sovereign — a module that wants the internet cannot run against sovereign data',
    )
    expect(reason).not.toContain('sovereignty violation')
    // CAP-01's guard sits outside the grant adapter and writes no reach log, so the presence half
    // of this row is the policy the absence was checked against, already in the operator's log.
    expect(reading.log).toEqual([])
    expect(policyInLog(granting)).toBe(true)
  }, 60_000)

  /** The three shapes that cannot offer reach, each failing exactly one condition. */
  const NOT_OFFERED = [
    {
      why: 'unsigned-artifacts',
      title: 'a node that runs unsigned artifacts',
      options: { grants: (nodeKey: PublicKeyHex) => [[publisherLink(nodeKey, Date.now() + HOUR)]], anchors: 'runs-unsigned-artifacts', enrolled: true },
      seed: 0xe7,
    },
    {
      why: 'holds-no-certificate',
      title: 'an unenrolled node',
      options: { grants: (nodeKey: PublicKeyHex) => [[publisherLink(nodeKey, Date.now() + HOUR)]], anchors: 'pinned', enrolled: false },
      seed: 0xe8,
    },
    {
      why: 'no-reach-grants',
      title: 'a node without reach grants',
      options: { grants: 'absent', anchors: 'pinned', enrolled: true },
      seed: 0xe9,
    },
  ] as const satisfies readonly { why: string; title: string; options: ShapeOptions; seed: number }[]

  const notOffered = new Map<string, Shape>()

  for (const row of NOT_OFFERED) {
    it(`refuses ${row.title} as reach-not-offered (${row.why}), by name, and its log reads why`, async () => {
      const at = await shape(`not-offered-${row.why}`, row.seed, row.options)
      notOffered.set(row.why, at)
      expect(at.node.certificate === null).toBe(row.why === 'holds-no-certificate')
      const task = await taskFor(at.node, MODULE_FETCHES_ONCE, [REACH_HOST])
      // Dispatched before the offer is read, so a shape that wrongly offers reach reads as the
      // request that landed. The unenrolled and unsigned shapes carry a valid chain to their own
      // key; the shape without reach grants has no fetch service, so its zero is structural.
      const reading = await dispatch(at, task)
      const reason = refusedBeforeEgress(at, reading)
      expect(at.node.offersNetworkReach).toBe(false)
      expect(reason).toBe(
        `network reach refused on ${at.node.peerId}: module ${task.moduleCid.toString()} declares network reach, ` +
          `and this node does not offer it (${row.why}: ${reasonFor(row.why)}): capability mismatch`,
      )
      expect(reading.log).toEqual([
        expect.stringContaining(`reach refused (reach-not-offered) module=${task.moduleCid.toString()} why=${row.why}`),
      ])
    }, 60_000)
  }

  it('[47-REVIEW WR-01] refuses on a node with no blockstoreDir as reach-not-offered (forgets-sovereignty), and advertises no reach', async () => {
    // Everything else a granting node has: reach grants, a pinned anchor and a certificate. Its
    // identity is ephemeral (no directory), so the chain names a key it does not hold; the offer
    // is withheld before any chain is read, so the chain never decides this row.
    const node = await FabricNode.start({
      relayAdmission: 'admits-any-peer',
      startReporting: 'reports-its-own-start',
      listen: ['/ip4/127.0.0.1/tcp/0'],
      trustAnchors: [publisherKey],
      sovereignty: { ownerId: 'alice', ownerKey: OWNER_KEY, canExecuteSovereign: true },
      enrollment: { userPrivateKey: USER_SEED, providerAddr: provider.multiaddrs[0] ?? '' },
      reachGrants: {
        operatorKey,
        chains: [[publisherLink(OWNER_KEY, Date.now() + HOUR)]],
        resolve: async () => [{ address: '127.0.0.1', family: 4 }],
        addresses: { [REACH_HOST]: ['127.0.0.1'] },
      },
    })
    running.push(node)
    expect(node.sovereignCids).toBe('forgets-sovereignty-between-jobs')
    expect(node.certificate).not.toBeNull()
    expect(node.offersNetworkReach).toBe(false)
    await submitter.dial(node.multiaddrs[0] ?? '')
    // What it PUBLISHES, read over the wire from the node: no `network-reach` feature.
    const published = await new RpcRecordIndex(submitter.rpc, () => [node.peerId]).recordsFor(node.nodeKey)
    expect(published?.capabilities.features).toStrictEqual([])
    const at: Shape = { node, targets: [], signatures: [] }
    const task = await taskFor(node, MODULE_FETCHES_ONCE, [REACH_HOST])
    const reading = await dispatch(at, task)
    const reason = refusedBeforeEgress(at, reading)
    expect(reason).toBe(
      `network reach refused on ${node.peerId}: module ${task.moduleCid.toString()} declares network reach, ` +
        'and this node does not offer it (forgets-sovereignty: it keeps no durable sovereign set, so it ' +
        'cannot tell a sovereign input relabelled public): capability mismatch',
    )
    expect(reading.log).toEqual([
      expect.stringContaining(`reach refused (reach-not-offered) module=${task.moduleCid.toString()} why=forgets-sovereignty`),
    ])
  }, 60_000)

  function reasonFor(why: (typeof NOT_OFFERED)[number]['why']): string {
    switch (why) {
      case 'unsigned-artifacts':
        return 'it runs unsigned artifacts, so it has no verified record to grant from'
      case 'holds-no-certificate':
        return 'it holds no certificate, so a requestor could not name what it fetched'
      case 'no-reach-grants':
        return 'it was configured with no reach grants'
    }
  }

  it('runs a module that declares nothing, unchanged, on every node shape in the matrix', async () => {
    const shapes: [string, Shape | undefined][] = [
      ['granting', granting],
      ...[...notOffered.entries()],
    ]
    expect(shapes.map(([name]) => name)).toEqual(['granting', 'unsigned-artifacts', 'holds-no-certificate', 'no-reach-grants'])
    const others = await Promise.all([
      shape('quiet-no-delegation', 0xea, { grants: () => [], anchors: 'pinned', enrolled: true }),
      shape('quiet-expired', 0xeb, { grants: (nodeKey) => [[publisherLink(nodeKey, Date.now() - 60_000)]], anchors: 'pinned', enrolled: true }),
    ])
    shapes.push(['no-delegation', others[0]], ['expired', others[1]])
    for (const [name, at] of shapes) {
      if (at === undefined) throw new Error(`the ${name} shape was not started by its row`)
      const reading = await dispatch(at, await taskFor(at.node, MODULE_WRITES_PARTITION, null))
      expect(reading.outcome.ok, `${name}: ${reading.outcome.ok ? '' : reading.outcome.reason}`).toBe(true)
      if (!reading.outcome.ok) continue
      expect(reading.outcome.output, name).toEqual({ p: new Uint8Array([0, 0, 0, 0]) })
      expect(reading.requests, name).toEqual([])
      expect(reading.log, name).toEqual([])
    }
  }, 120_000)
})

/**
 * Success criterion 4, first sentence, where it can fail: ONE FabricNode, ONE FetchService, ONE
 * egress manifest, two callers. A WASM guest's host-import fetch (a task over real RPC) and an
 * APP-02 runtime's `fetch` message (a `HostRuntime` over a `MessageChannel`, whose session page
 * code got from `node.openReachSession(appRecord)`) are checked against the same grants and
 * recorded by the same tap.
 *
 * The one service is read three ways in the same run: a spy on `FetchService.prototype.fetch`
 * sees two calls on one instance, the node's pinned port is asked twice, and the hermetic server
 * records both requests. A runtime refused for a declared but ungranted host reads byte for byte
 * the text a guest's task outcome carries for the same host on the same node.
 */
describe('CAP-04 - one fetch service serves a guest and a runtime', () => {
  const USER_SEED = new Uint8Array(SEED_BYTES).fill(0x91)
  const OPERATOR_PRIV = new Uint8Array(32).fill(0x92)
  const PUBLISHER_PRIV = new Uint8Array(32).fill(0x93)
  /** A second pinned publisher, whom no chain names: its records verify and are not granted. */
  const OTHER_PRIV = new Uint8Array(32).fill(0x94)
  /** A key no node pins: its records fail provenance. */
  const STRANGER_PRIV = new Uint8Array(32).fill(0x95)
  const keyOf = (priv: Uint8Array): PublicKeyHex =>
    delegate(priv, { ownerId: 'throwaway', audience: 'throwaway', abilities: ['execute'], expiresAt: 1 }).issuer
  const operatorKey = keyOf(OPERATOR_PRIV)
  const publisherKey = keyOf(PUBLISHER_PRIV)
  const otherKey = keyOf(OTHER_PRIV)
  const HOUR = 3_600_000
  const WILD_GRANTED = `api${WILDCARD_SUFFIX}`
  const WILD_ASKED = `b${WILDCARD_SUFFIX}`
  /** Declared by the app and by the guest; the chain grants only `REACH_HOST` and `WILD_GRANTED`. */
  const DECLARED = [`*${WILDCARD_SUFFIX}`, REACH_HOST] as const
  const FETCH_WILD = moduleFetching([fetchRequestBytes(`https://${WILD_ASKED}/`)])
  /** The app's artifact: any bytes; its record's CID is what a `moduleCid` subject would name. */
  const APP_BYTES = new TextEncoder().encode('the photo app, as its publisher signed it') as Uint8Array<ArrayBuffer>

  let ca: TestCa
  let server: LoopbackHttps
  let workdir: string
  let provider: FabricNode
  let submitter: FabricNode
  let appCid: CID
  let granting: { node: FabricNode; targets: (PinnedAddress | null)[] }
  const running: FabricNode[] = []
  const hosts: HostRuntime[] = []
  const ports: MessagePort[] = []

  async function startNode(name: string, extra: Partial<FabricNodeOptions>): Promise<FabricNode> {
    const node = await FabricNode.start({
      relayAdmission: 'admits-any-peer',
      startReporting: 'reports-its-own-start',
      blockstoreDir: join(workdir, name),
      listen: ['/ip4/127.0.0.1/tcp/0'],
      trustAnchors: [],
      ...extra,
    })
    running.push(node)
    return node
  }

  /** The operator's one chain to `nodeKey`: every record `publisherKey` signs, over two hosts. */
  const publisherChain = (nodeKey: PublicKeyHex): readonly (readonly Delegation[])[] => [
    [
      delegate(OPERATOR_PRIV, {
        audience: nodeKey,
        ownerId: operatorKey,
        abilities: ['reach'],
        expiresAt: Date.now() + HOUR,
        hosts: [REACH_HOST, WILD_GRANTED],
        subject: { publisher: publisherKey },
      }),
    ],
  ]

  /** An enrolled node pinned to both publishers, granting by `publisherChain`, with a recording port. */
  async function grantingNode(name: string, seedByte: number, extra: Partial<FabricNodeOptions> = {}) {
    const dir = join(workdir, name)
    await mkdir(dir, { recursive: true })
    const seed = new Uint8Array(SEED_BYTES).fill(seedByte)
    await writeFile(join(dir, IDENTITY_FILE), seed)
    const identity = await identityFromSeed(seed)
    const real = createPinnedHttpsPort({ ca: [ca.pem], tcpPort: server.port })
    const targets: (PinnedAddress | null)[] = []
    const node = await startNode(name, {
      trustAnchors: [publisherKey, otherKey],
      enrollment: { userPrivateKey: USER_SEED, providerAddr: provider.multiaddrs[0] ?? '' },
      reachGrants: {
        operatorKey,
        chains: publisherChain(identity.nodeKey),
        port: (url, init, target) => {
          targets.push(target)
          // 47-GAPS B22: a name the listing does not hold resolves to a public address, recorded
          // here and refused before any socket.
          if (target?.address !== '127.0.0.1') {
            return Promise.reject(new TypeError('fetch failed', { cause: new Error(`harness: no socket to ${target?.address}`) }))
          }
          return real(url, init, target)
        },
        // 47-GAPS B22: only the names the chain grants may be listed.
        resolve: async (host) =>
          host === REACH_HOST || host === WILD_GRANTED ? [{ address: '127.0.0.1', family: 4 }] : [UNLISTED_PUBLIC_ANSWER],
        addresses: { [REACH_HOST]: ['127.0.0.1'], [WILD_GRANTED]: ['127.0.0.1'] },
      },
      ...extra,
    })
    return { node, targets }
  }

  beforeAll(async () => {
    ca = await createTestCa('o2 one fetch service CA')
    server = await startLoopbackHttps(await ca.issueLeaf(LEAF_NAMES))
    workdir = await mkdtemp(join(tmpdir(), 'o2-one-fetch-service-'))
    appCid = await blockCid(APP_BYTES)
    ;[provider, submitter] = await Promise.all([
      startNode('provider', { issuesCertificates: 'issues-without-an-aggregate-budget' }),
      startNode('submitter', {}),
    ])
    granting = await grantingNode('granting', 0x96)
    expect(granting.node.offersNetworkReach).toBe(true)
    await submitter.dial(granting.node.multiaddrs[0] ?? '')
  }, 60_000)

  afterAll(async () => {
    await Promise.all(hosts.splice(0).map((host) => host.close().catch(() => {})))
    for (const port of ports.splice(0)) port.close()
    await Promise.all(running.splice(0).map((node) => node.stop().catch(() => {})))
    await server?.close()
    await rm(workdir, { recursive: true, force: true })
  })

  /** The app's record as a publisher signs it. */
  function appRecord(signer: Uint8Array, fields: Partial<Parameters<typeof signName>[1]> = {}): NameRecord {
    return signName(signer, {
      name: 'cap04-app',
      cid: appCid,
      version: 1,
      expiresAt: Date.now() + HOUR,
      wantsNetworkReach: true,
      wantedHosts: DECLARED,
      ...fields,
    })
  }

  /** A public task for `module`, signed by the publisher, declaring `DECLARED`. */
  async function guestTask(node: FabricNode, module: Uint8Array<ArrayBuffer>): Promise<Task> {
    const moduleCid = await node.store.put(module)
    const inputCid = await node.store.put(new Uint8Array([0xa0]) as Uint8Array<ArrayBuffer>)
    const moduleRecord = signName(PUBLISHER_PRIV, {
      name: 'cap04-guest',
      cid: moduleCid,
      version: 1,
      expiresAt: Date.now() + HOUR,
      wantsNetworkReach: true,
      wantedHosts: DECLARED,
    })
    return { moduleCid, inputCid, partitionIndex: 0, partitionCount: 1, label: 'public', moduleRecord }
  }

  /** What trusted page code hands the host, with the app's session when it has one. */
  function capabilitiesOf(node: FabricNode, reach: FetchSession | undefined): HostRuntimeNode {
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
      ...(reach === undefined ? {} : { reach }),
    }
  }

  /** Open a host on `node` and return an `ask` that sends one v1 request and awaits its reply. */
  async function runtimeOn(node: FabricNode, reach: FetchSession | undefined) {
    const channel = new MessageChannel()
    ports.push(channel.port1, channel.port2)
    hosts.push(new HostRuntime(capabilitiesOf(node, reach), channel.port1))
    const waiting = new Map<number, (reply: Record<string, unknown>) => void>()
    channel.port2.addEventListener('message', (event: MessageEvent) => {
      const reply = event.data as Record<string, unknown>
      if (typeof reply['id'] === 'number') waiting.get(reply['id'])?.(reply)
    })
    channel.port2.start()
    let next = 0
    const ask = (fields: Record<string, unknown>): Promise<Record<string, unknown>> => {
      const id = next++
      const reply = new Promise<Record<string, unknown>>((resolve) => waiting.set(id, resolve))
      channel.port2.postMessage({ ...fields, v: 1, id })
      return reply
    }
    expect(await ask({ op: 'hello', name: 'cap04-runtime', version: '1' })).toMatchObject({ ok: true })
    return ask
  }

  const sessionOf = (node: FabricNode, record: NameRecord): FetchSession => {
    const opened = node.openReachSession(record)
    if (!opened.ok) throw new Error(`no session: ${opened.refusal}: ${opened.reason}`)
    return opened.session
  }

  const overRpc = (node: FabricNode, task: Task): Promise<ExecutionOutcome> =>
    new RemoteExecutor(node.peerId, submitter.rpc, 'dispatches-unauthenticated').execute(task)

  const fetchEntries = (node: FabricNode): readonly { to: string; bytes: number }[] =>
    node.egress.manifest.entries.filter((entry) => entry.to.startsWith('https://'))

  it('serves a guest fetch and a runtime fetch through the one FetchService the node built, both in its one manifest', async () => {
    const { node, targets } = granting
    const spy = vi.spyOn(FetchService.prototype, 'fetch')
    try {
      const requestsBefore = server.requests.length
      const targetsBefore = targets.length
      const entriesBefore = fetchEntries(node).length

      const outcome = await overRpc(node, await guestTask(node, MODULE_FETCHES_ONCE))
      expect(outcome.ok, outcome.ok ? '' : outcome.reason).toBe(true)

      const ask = await runtimeOn(node, sessionOf(node, appRecord(PUBLISHER_PRIV)))
      const reply = await ask({ op: 'fetch', request: fetchRequestBytes(`https://${REACH_HOST}/app`) })

      // The target first: a fetch that took another path would show here before the outcome.
      expect(server.requests.slice(requestsBefore).map((r) => [r.method, r.path, r.host])).toEqual([
        ['GET', '/one', REACH_HOST],
        ['GET', '/app', REACH_HOST],
      ])
      expect(targets.slice(targetsBefore)).toEqual([
        { address: '127.0.0.1', family: 4 },
        { address: '127.0.0.1', family: 4 },
      ])
      expect(spy.mock.calls.length).toBe(2)
      expect(spy.mock.contexts[0]).toBeInstanceOf(FetchService)
      expect(spy.mock.contexts[1]).toBe(spy.mock.contexts[0])
      expect(fetchEntries(node).slice(entriesBefore)).toEqual([
        { to: `https://${REACH_HOST}`, bytes: bareRequestBytes('GET', `https://${REACH_HOST}/one`) },
        { to: `https://${REACH_HOST}`, bytes: bareRequestBytes('GET', `https://${REACH_HOST}/app`) },
      ])

      expect(reply).toMatchObject({ v: 1, ok: true, response: { status: 200 } })
      const response = reply['response'] as { body: Uint8Array }
      expect(new TextDecoder().decode(response.body)).toBe('reached /app')
      expect(node.reachLog.some((line) => line.startsWith(`reach granted app=${appCid.toString()} `))).toBe(true)
    } finally {
      spy.mockRestore()
    }
  }, 60_000)

  it('refuses a runtime fetch to a declared but ungranted host with the text a guest gets for it, before anything leaves', async () => {
    const { node, targets } = granting
    const requestsBefore = server.requests.length
    const targetsBefore = targets.length
    const entriesBefore = fetchEntries(node).length

    const guest = await overRpc(node, await guestTask(node, FETCH_WILD))
    const ask = await runtimeOn(node, sessionOf(node, appRecord(PUBLISHER_PRIV)))
    const reply = await ask({ op: 'fetch', request: fetchRequestBytes(`https://${WILD_ASKED}/`) })

    expect(server.requests.slice(requestsBefore)).toEqual([])
    expect(targets.slice(targetsBefore)).toEqual([])
    expect(fetchEntries(node).slice(entriesBefore)).toEqual([])
    expect(guest.ok).toBe(false)
    if (guest.ok) return
    expect(guest.reason).toBe(`refused-by-node: network reach not granted on ${node.peerId}`)
    expect(reply).toMatchObject({ ok: false, refusal: 'refused-by-node' })
    expect(reply['reason']).toBe(guest.reason)
    // The operator log tells the two apart; neither text names a granted host.
    const refusals = node.reachLog.filter((line) => line.startsWith(`fetch refused (host-not-granted) host=${WILD_ASKED} `))
    expect(refusals.length).toBe(2)
    expect(String(reply['reason'])).not.toContain(WILD_GRANTED)
  }, 60_000)

  /** Every count a refusal must leave where it was, read before and after. */
  function untouched(node: FabricNode, targets: readonly unknown[]): () => void {
    const requests = server.requests.length
    const targeted = targets.length
    const entries = fetchEntries(node).length
    return () => {
      expect(server.requests.length, 'a request reached the hermetic server').toBe(requests)
      expect(targets.length, 'the port was asked to connect').toBe(targeted)
      expect(fetchEntries(node).length, 'a fetch entry reached the manifest').toBe(entries)
    }
  }

  const notGranted = (node: FabricNode): string => `refused-by-node: network reach not granted on ${node.peerId}`

  it('refuses every fetch of a runtime whose page attached no record, in the one not-granted text', async () => {
    const { node, targets } = granting
    const unchanged = untouched(node, targets)
    const ask = await runtimeOn(node, undefined)
    const reply = await ask({ op: 'fetch', request: fetchRequestBytes(`https://${REACH_HOST}/app`) })
    unchanged()
    expect(reply).toEqual({ v: 1, id: 1, ok: false, refusal: 'refused-by-node', reason: notGranted(node) })
  }, 60_000)

  it('refuses a runtime fetch that carries a label as malformed, at the codec, and sends nothing', async () => {
    const { node, targets } = granting
    const unchanged = untouched(node, targets)
    const ask = await runtimeOn(node, sessionOf(node, appRecord(PUBLISHER_PRIV)))
    for (const label of ['public', 'sovereign']) {
      const reply = await ask({ op: 'fetch', request: fetchRequestBytes(`https://${REACH_HOST}/app`), label })
      expect(reply).toMatchObject({ ok: false, refusal: 'malformed' })
      expect(reply['reason']).toContain('fetch carries no field label')
    }
    unchanged()
  }, 60_000)

  it('opens no session for a record no pinned anchor signed: refused naming provenance, the log says why', async () => {
    const { node } = granting
    const record = appRecord(STRANGER_PRIV, { name: 'cap04-stranger' })
    const opened = node.openReachSession(record)
    expect(opened).toEqual({ ok: false, refusal: 'provenance', reason: notGranted(node) })
    const line = node.reachLog.findLast((entry) => entry.startsWith(`reach refused (provenance) app=${appCid.toString()} `))
    expect(line).toContain('untrusted-signer')
  })

  it('opens no session for a record that declares no network reach: refused naming that', async () => {
    const { node } = granting
    const record = signName(PUBLISHER_PRIV, { name: 'cap04-quiet', cid: appCid, version: 1, expiresAt: Date.now() + HOUR })
    const opened = node.openReachSession(record)
    expect(opened).toEqual({ ok: false, refusal: 'declares-no-reach', reason: notGranted(node) })
    expect(node.reachLog.at(-1)).toMatch(new RegExp(`^reach refused \\(declares-no-reach\\) app=${appCid.toString()} `))
  })

  it('opens no session for a verified record no chain covers: refused not-granted, and the reach log holds which chain failed', async () => {
    const { node } = granting
    const record = appRecord(OTHER_PRIV, { name: 'cap04-other' })
    const opened = node.openReachSession(record)
    expect(opened).toEqual({ ok: false, refusal: 'not-granted', reason: notGranted(node) })
    const line = node.reachLog.findLast((entry) => entry.startsWith(`reach refused (not-granted) module=${appCid.toString()} `))
    expect(line).toContain(`chain 0: link 0 names publisher ${publisherKey}, not ${otherKey}`)
  })

  it('accepts an app record through the resolver provenance uses: a version below one a task already showed it is a rollback', async () => {
    const { node } = granting
    const moduleCid = await node.store.put(MODULE_FETCHES_ONCE)
    const inputCid = await node.store.put(new Uint8Array([0xa0]) as Uint8Array<ArrayBuffer>)
    const moduleRecord = signName(PUBLISHER_PRIV, {
      name: 'cap04-shared-name',
      cid: moduleCid,
      version: 2,
      expiresAt: Date.now() + HOUR,
      wantsNetworkReach: true,
      wantedHosts: DECLARED,
    })
    const outcome = await overRpc(node, { moduleCid, inputCid, partitionIndex: 0, partitionCount: 1, label: 'public', moduleRecord })
    expect(outcome.ok, outcome.ok ? '' : outcome.reason).toBe(true)
    const older = node.openReachSession(appRecord(PUBLISHER_PRIV, { name: 'cap04-shared-name', version: 1 }))
    expect(older).toEqual({ ok: false, refusal: 'provenance', reason: notGranted(node) })
    expect(node.reachLog.find((entry) => entry.startsWith('reach refused (provenance)') && entry.includes('rollback'))).toBeDefined()
  }, 60_000)

  it('stops a session at its record expiry: the first fetch lands, the one after the record expired leaves nothing', async () => {
    const { node, targets } = granting
    const expiresAt = Date.now() + 1_500
    const ask = await runtimeOn(node, sessionOf(node, appRecord(PUBLISHER_PRIV, { name: 'cap04-short', expiresAt })))
    const first = await ask({ op: 'fetch', request: fetchRequestBytes(`https://${REACH_HOST}/early`) })
    expect(first).toMatchObject({ ok: true, response: { status: 200 } })
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, expiresAt - Date.now()) + 50))
    const unchanged = untouched(node, targets)
    const late = await ask({ op: 'fetch', request: fetchRequestBytes(`https://${REACH_HOST}/late`) })
    unchanged()
    expect(late).toMatchObject({ ok: false, refusal: 'refused-by-node', reason: notGranted(node) })
    expect(node.reachLog.some((entry) => entry.includes(`the record expired at ${expiresAt}`))).toBe(true)
  }, 60_000)

  it('sends nothing for a session once its node has stopped, and opens none on a stopping node', async () => {
    const stopping = await grantingNode('stopping', 0x97)
    const session = sessionOf(stopping.node, appRecord(PUBLISHER_PRIV))
    const unchanged = untouched(stopping.node, stopping.targets)
    await stopping.node.stop()
    const request = { url: `https://${REACH_HOST}/after-stop`, method: 'GET', headers: {}, body: new Uint8Array() }
    expect(await session.fetch(request)).toEqual({ kind: 'refused', reason: `network reach not granted on ${stopping.node.peerId}` })
    expect(stopping.node.openReachSession(appRecord(PUBLISHER_PRIV))).toEqual({
      ok: false,
      refusal: 'node-stopping',
      reason: notGranted(stopping.node),
    })
    unchanged()
  }, 60_000)

  it('opens no session on a node that does not offer reach, naming why, as a task reads it', async () => {
    const quiet = await startNode('no-grants', { trustAnchors: [publisherKey] })
    const unsigned = await startNode('unsigned', { trustAnchors: 'runs-unsigned-artifacts', reachGrants: { operatorKey, chains: [] } })
    for (const [node, why] of [[quiet, 'no-reach-grants'], [unsigned, 'unsigned-artifacts']] as const) {
      const opened = node.openReachSession(appRecord(PUBLISHER_PRIV))
      expect(opened.ok, why).toBe(false)
      if (opened.ok) continue
      expect(opened.refusal).toBe('reach-not-offered')
      expect(opened.reason).toContain(`(${why}: `)
      expect(node.reachLog.some((entry) => entry.includes(`why=${why}`)), why).toBe(true)
    }
  }, 60_000)
})
