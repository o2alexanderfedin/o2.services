import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { ed25519 } from '@noble/curves/ed25519.js'
import { toHex } from '@o2/core'
import type { PublicKeyHex } from '@o2/core'
import { SEED_BYTES } from '@o2/libp2p'
import { stopChild } from './child-teardown.ts'
import { FabricNode } from './fabric-node.ts'

/**
 * 47-GAPS B24, owner ruling 2026-11-23: relays and seeds hold certificates, and no relay is
 * exempt. `bin/seed.ts` enrols through `--provider-addr --user-key`, the pair and the
 * mechanism (`FabricNodeOptions.enrollment`) `bin/agent.ts` uses.
 *
 * Why it matters: a tab that pins an issuer holds and names certified fabric DHT peers only
 * (`fabric-dht-gate.ts`), and a seed is usually that tab's one DHT peer. An uncertified seed
 * is dropped from the tab's routing table.
 *
 * The certificate is read off the seed's own banner, and the issuer it names is compared with
 * the provider this file started, never with the argv it passed.
 */

const PUBLISHER = toHex(ed25519.getPublicKey(new Uint8Array(32).fill(0x62))) as PublicKeyHex
const SEED = fileURLToPath(new URL('./bin/seed.ts', import.meta.url))
const SENTINEL = 'Ctrl-C to stop.'

const children: ChildProcess[] = []
const dirs: string[] = []
const nodes: FabricNode[] = []

afterEach(async () => {
  await Promise.all(children.splice(0).map((child) => stopChild(child)))
  await Promise.all(nodes.splice(0).map((node) => node.stop().catch(() => {})))
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
}, 60_000)

async function madeDir(name: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), `o2-seed-enrol-${name}-`))
  dirs.push(dir)
  return dir
}

/** Spawn one seed and resolve its complete banner, or its refusal. fd 0 piped, for the leash. */
function spawnSeed(args: readonly string[]): Promise<{ banner: string; stderr: string; code: number | null }> {
  const child = spawn(process.execPath, [SEED, ...args], { stdio: ['pipe', 'pipe', 'pipe'] })
  children.push(child)
  return new Promise((resolve, reject) => {
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => reject(new Error(`the seed neither announced nor exited: ${stderr}`)), 90_000)
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString()
      if (!stdout.includes(SENTINEL)) return
      clearTimeout(timer)
      resolve({ banner: stdout, stderr, code: null })
    })
    child.on('exit', (exitCode: number | null) => {
      clearTimeout(timer)
      resolve({ banner: stdout, stderr, code: exitCode })
    })
  })
}

const certifiedLine = (banner: string): string =>
  (banner.split('\n').find((l) => l.trim().startsWith('certified ')) ?? '<no certified line>').trim()

describe('47-GAPS B24 — a seed holds a certificate from the provider it is told to enrol with', () => {
  it('enrols through --provider-addr --user-key and names the issuer on its banner, and says so when it holds none', async () => {
    const provider = await FabricNode.start({
      relayAdmission: 'admits-any-peer',
      startReporting: 'reports-its-own-start',
      listen: ['/ip4/127.0.0.1/tcp/0'],
      // A pinned publisher key, not the opt-out: this node runs no artifact, and the opt-out is
      // counted by `trust-anchors.node.test.ts`.
      trustAnchors: [PUBLISHER],
      blockstoreDir: await madeDir('provider'),
      issuesCertificates: 'issues-without-an-aggregate-budget',
    })
    nodes.push(provider)
    const providerAddr = provider.multiaddrs.find((a) => a.includes('/ip4/127.0.0.1/tcp/'))
    expect(providerAddr, `provider has no loopback address: ${JSON.stringify(provider.multiaddrs)}`).toBeDefined()
    const issuer = provider.issuerKey
    expect(issuer).not.toBeNull()

    const userKey = join(await madeDir('user'), 'user.key')
    await writeFile(userKey, new Uint8Array(SEED_BYTES).fill(0x51))

    // The absent arm first, so the present arm below cannot pass on a line that always says yes.
    const plain = await spawnSeed(['--dir', await madeDir('plain'), '--port', '0', '--ws-port', '0'])
    expect(plain.code, `the plain seed exited: ${plain.stderr}`).toBeNull()
    expect(certifiedLine(plain.banner)).toContain('certified  no')

    const enrolled = await spawnSeed([
      '--dir', await madeDir('enrolled'), '--port', '0', '--ws-port', '0',
      '--provider-addr', providerAddr as string, '--user-key', userKey,
    ])
    expect(enrolled.code, `the enrolling seed exited: ${enrolled.stderr}`).toBeNull()
    expect(certifiedLine(enrolled.banner)).toContain(`certified  by ${issuer as string}`)
  }, 180_000)

  it('refuses half an enrolment and a user key file of the wrong size, exit 2, by name', async () => {
    const userKey = join(await madeDir('short'), 'user.key')
    await writeFile(userKey, new Uint8Array(SEED_BYTES - 1))
    const addr = '/ip4/127.0.0.1/tcp/1/p2p/12D3KooWQYV9dGMFoRzNStwpXztXaBUjtPWmycqhNMKfSDDGrVGL'

    const noKey = await spawnSeed(['--dir', await madeDir('a'), '--provider-addr', addr])
    expect(noKey.code).toBe(2)
    expect(noKey.stderr).toContain('--provider-addr requires --user-key <path>')

    const noProvider = await spawnSeed(['--dir', await madeDir('b'), '--user-key', userKey])
    expect(noProvider.code).toBe(2)
    expect(noProvider.stderr).toContain('--user-key requires --provider-addr <multiaddr>')

    const short = await spawnSeed(['--dir', await madeDir('c'), '--provider-addr', addr, '--user-key', userKey])
    expect(short.code).toBe(2)
    expect(short.stderr).toContain(`holds ${String(SEED_BYTES - 1)} bytes, expected exactly ${String(SEED_BYTES)}`)
  }, 120_000)
})
