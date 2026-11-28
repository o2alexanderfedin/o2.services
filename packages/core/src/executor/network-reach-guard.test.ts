import { ed25519 } from '@noble/curves/ed25519.js'
import { describe, expect, it } from 'vitest'
import { CID } from 'multiformats/cid'
import { delegate, toHex } from '../capability.ts'
import type { Delegation } from '../capability.ts'
import type { Executor, ExecutionOutcome, Task } from '../ports.ts'
import { signName } from '../naming.ts'
import type { NameRecord } from '../naming.ts'
import { FetchSessions } from './guest-fetch.ts'
import {
  describeNetworkReachRefusal,
  describeNetworkReachRefusalForOperator,
  guardNetworkReach,
} from './network-reach-guard.ts'
import type { NetworkReachRefusal } from './network-reach-guard.ts'
import { grantNetworkReach, refuseDeclaredReach } from './reach-grant.ts'
import type { ReachLogEntry, ReachScope } from './reach-grant.ts'

/**
 * CAP-01 — a serving node refuses a task whose module declares network reach when the
 * task is labelled sovereign, before its inner `Executor` ever runs. `guardNetworkReach`'s
 * only refusal variant is `'declared-against-sovereign'`, and Case A below is the one case
 * that constructs it.
 *
 * The ordering is the whole requirement, so every case below watches for execution
 * rather than only the outcome's `ok` field — the same discipline
 * `sovereignty-guard.test.ts` establishes for its own subject, one layer over: a guard
 * that runs the module and *then* reports refusal has already reached
 * `WebAssembly.instantiate`.
 *
 * Two controls sit beside the refusal case, and neither is decorative (46-CONTEXT.md
 * §5): the positive control (Case B) proves the refusal is not a broken fixture
 * refusing everything, and the declares-nothing double control (Cases C/D/E) proves a
 * module that never opts in — never sets `wantsNetworkReach`, so `guardNetworkReach`
 * cannot classify it as `'declared-against-sovereign'` — is unaffected on both labels.
 */

const MODULE_CID = CID.parse('bafyreidykglsfhoixmivffc5uwhcgshx4j465xwqntbmu43nb2dzqwfvae')

const baseTask: Omit<Task, 'label' | 'moduleRecord'> = {
  moduleCid: MODULE_CID,
  inputCid: MODULE_CID,
  partitionIndex: 0,
  partitionCount: 1,
}

/** An executor that counts calls and returns a canned success — the watched inner. */
function watched(): { executor: Executor; count: () => number } {
  let calls = 0
  const executor: Executor = {
    nodeId: 'w0',
    async execute(): Promise<ExecutionOutcome> {
      calls += 1
      return { ok: true, output: null, fuelUsed: 1, execMs: 0, hostCalls: 0, peakMemoryPages: 0, attestation: 'signed-by-nobody' }
    },
  }
  return { executor, count: () => calls }
}

/**
 * A `NameRecord`-shaped fixture. This guard never verifies the record — it reads
 * `wantsNetworkReach` off whatever arrived, unverified — so the signer/signature values
 * do not need to be cryptographically real, only type-valid.
 */
function moduleRecord(declares: boolean): NameRecord {
  return {
    name: 'example-module',
    cid: MODULE_CID,
    version: 1,
    expiresAt: 1_900_000_000_000,
    signer: 'a'.repeat(64),
    signature: 'b'.repeat(128),
    // The second variant omits the field entirely, not `wantsNetworkReach: undefined` —
    // matching the spread-omit discipline naming.ts and protocol.ts already established.
    ...(declares ? { wantsNetworkReach: true as const } : {}),
  }
}

describe('guardNetworkReach — CAP-01 refusal before instantiation', () => {
  it('refuses a sovereign task whose module declares network reach, before inner.execute runs', async () => {
    const { executor, count } = watched()
    const guarded = guardNetworkReach(executor)

    const task: Task = { ...baseTask, label: 'sovereign', moduleRecord: moduleRecord(true) }
    const outcome = await guarded.execute(task)

    expect(count()).toBe(0)
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.reason).toContain('w0')
    expect(outcome.reason).toContain(MODULE_CID.toString())
    expect(outcome.reason).toContain('sovereign')
    expect(outcome.reason).toContain('network reach')
    expect(outcome.reason).not.toContain('sovereignty violation')
    expect(outcome.reason).not.toContain('module provenance refused')
  })

  it('the positive control — the same declaring module against a public task reaches inner.execute unchanged', async () => {
    const { executor, count } = watched()
    const guarded = guardNetworkReach(executor)

    const task: Task = { ...baseTask, label: 'public', moduleRecord: moduleRecord(true) }
    const outcome = await guarded.execute(task)

    expect(count()).toBe(1)
    expect(outcome).toEqual({ ok: true, output: null, fuelUsed: 1, execMs: 0, hostCalls: 0, peakMemoryPages: 0, attestation: 'signed-by-nobody' })
  })

  it('a sovereign task whose module record carries no wantsNetworkReach reaches inner.execute unchanged', async () => {
    const { executor, count } = watched()
    const guarded = guardNetworkReach(executor)

    const task: Task = { ...baseTask, label: 'sovereign', moduleRecord: moduleRecord(false) }
    const outcome = await guarded.execute(task)

    expect(count()).toBe(1)
    expect(outcome).toEqual({ ok: true, output: null, fuelUsed: 1, execMs: 0, hostCalls: 0, peakMemoryPages: 0, attestation: 'signed-by-nobody' })
  })

  it('a sovereign task whose moduleRecord is entirely absent reaches inner.execute unchanged — this guard manufactures no refusal of its own', async () => {
    const { executor, count } = watched()
    const guarded = guardNetworkReach(executor)

    const task: Task = { ...baseTask, label: 'sovereign' }
    const outcome = await guarded.execute(task)

    expect(count()).toBe(1)
    expect(outcome).toEqual({ ok: true, output: null, fuelUsed: 1, execMs: 0, hostCalls: 0, peakMemoryPages: 0, attestation: 'signed-by-nobody' })
  })

  it('the declares-nothing double control — a public task with no moduleRecord reaches inner.execute unchanged', async () => {
    const { executor, count } = watched()
    const guarded = guardNetworkReach(executor)

    const task: Task = { ...baseTask, label: 'public' }
    const outcome = await guarded.execute(task)

    expect(count()).toBe(1)
    expect(outcome).toEqual({ ok: true, output: null, fuelUsed: 1, execMs: 0, hostCalls: 0, peakMemoryPages: 0, attestation: 'signed-by-nobody' })
  })

  it("passes the inner executor's nodeId through unchanged", () => {
    const { executor } = watched()
    const guarded = guardNetworkReach(executor)
    expect(guarded.nodeId).toBe(executor.nodeId)
  })
})

// ── CAP-02 (47-13): the grant adapter, around a watched inner executor ─────────────────

describe('CAP-02 - the grant adapter', () => {
  const keyOf = (seed: number): { priv: Uint8Array; pub: string } => {
    const priv = new Uint8Array(32).fill(seed)
    return { priv, pub: toHex(ed25519.getPublicKey(priv)) }
  }
  const operator = keyOf(71)
  const node = keyOf(72)
  const publisher = keyOf(73)
  const NOW = 1_800_000_000_000
  const LATER = NOW + 60_000
  const HOSTS = ['a.example.com']

  const signedRecord = signName(publisher.priv, {
    name: 'reaches',
    cid: MODULE_CID,
    version: 1,
    expiresAt: LATER,
    wantsNetworkReach: true,
    wantedHosts: HOSTS,
  })
  const grantLink = delegate(operator.priv, {
    ownerId: operator.pub,
    audience: node.pub,
    abilities: ['reach'],
    expiresAt: LATER,
    hosts: HOSTS,
    subject: { moduleCid: MODULE_CID.toString() },
  })

  interface Watched {
    readonly executor: Executor
    /** Each task object inner was handed, and whether a session was open on it during the call. */
    readonly seen: { task: Task; session: boolean }[]
  }

  function watchedWith(sessions: FetchSessions): Watched {
    const seen: { task: Task; session: boolean }[] = []
    return {
      seen,
      executor: {
        nodeId: 'w0',
        async execute(task: Task): Promise<ExecutionOutcome> {
          seen.push({ task, session: sessions.get(task) !== undefined })
          // The session is reachable from inside the call, and answers through the fetcher.
          const step = await sessions.get(task)?.fetch({ url: 'https://a.example.com/', method: 'GET', headers: {}, body: new Uint8Array() })
          return { ok: true, output: step?.kind ?? null, fuelUsed: 1, execMs: 0, hostCalls: 0, peakMemoryPages: 0, attestation: 'signed-by-nobody' }
        },
      },
    }
  }

  interface Built {
    readonly adapter: Executor
    readonly inner: Watched
    readonly sessions: FetchSessions
    readonly log: ReachLogEntry[]
    readonly scopes: ReachScope[]
  }

  function build(chains: readonly (readonly Delegation[])[], offered = true, live: () => boolean = () => true): Built {
    const sessions = new FetchSessions()
    const inner = watchedWith(sessions)
    const log: ReachLogEntry[] = []
    const scopes: ReachScope[] = []
    const adapter = grantNetworkReach(inner.executor, {
      offer: offered
        ? {
            offered: true,
            operatorKey: operator.pub,
            chains,
            fetcher: async (_request, scope) => {
              scopes.push(scope)
              return { kind: 'refused', reason: 'fetcher-under-test' }
            },
          }
        : { offered: false, why: 'no-reach-grants' },
      nodeKey: node.pub,
      nodeId: 'w0',
      sessions,
      now: () => NOW,
      log: (entry) => log.push(entry),
      live,
    })
    return { adapter, inner, sessions, log, scopes }
  }

  const declaringTask = (label?: 'public' | 'sovereign'): Task => ({
    ...baseTask,
    ...(label === undefined ? {} : { label }),
    moduleRecord: signedRecord,
  })

  const ASCII = /^[\x20-\x7e]*$/

  it('runs a declaring public granted task once, on a fresh object, with a session open during the call and closed after', async () => {
    const { adapter, inner, sessions, log, scopes } = build([[grantLink]])
    const task = declaringTask('public')
    const outcome = await adapter.execute(task)
    expect(outcome.ok).toBe(true)
    if (outcome.ok) expect(outcome.output).toBe('refused')
    expect(inner.seen.length).toBe(1)
    expect(inner.seen[0]?.session).toBe(true)
    expect(inner.seen[0]?.task).not.toBe(task)
    expect(inner.seen[0]?.task).toEqual(task)
    expect(sessions.get(inner.seen[0]?.task as Task)).toBeUndefined()
    // The dispatcher's own object never carries a session.
    expect(sessions.get(task)).toBeUndefined()
    expect(scopes.map((scope) => scope.isGranted('a.example.com'))).toEqual([true])
    expect(log.map((entry) => entry.detail)).toEqual([
      `reach granted module=${MODULE_CID.toString()} grant=chain 0 sig ${grantLink.signature.slice(0, 16)} hosts=a.example.com expiresAt=${LATER} node=w0`,
    ])
  })

  it('[47-REVIEW WR-03] a task session sends nothing once the node is stopping, with the one not-granted text', async () => {
    let stopping = false
    const sessions = new FetchSessions()
    const scopes: ReachScope[] = []
    const log: ReachLogEntry[] = []
    const steps: unknown[] = []
    const adapter = grantNetworkReach(
      {
        nodeId: 'w0',
        async execute(task: Task): Promise<ExecutionOutcome> {
          const request = { url: 'https://a.example.com/', method: 'GET', headers: {}, body: new Uint8Array() }
          // The control: live, the fetch reaches the fetcher.
          steps.push(await sessions.get(task)?.fetch(request))
          // The operator asks the node to stop while the task is still running.
          stopping = true
          steps.push(await sessions.get(task)?.fetch(request))
          return { ok: true, output: null, fuelUsed: 1, execMs: 0, hostCalls: 0, peakMemoryPages: 0, attestation: 'signed-by-nobody' }
        },
      },
      {
        offer: {
          offered: true,
          operatorKey: operator.pub,
          chains: [[grantLink]],
          fetcher: async (_request, scope) => {
            scopes.push(scope)
            return { kind: 'refused', reason: 'fetcher-under-test' }
          },
        },
        nodeKey: node.pub,
        nodeId: 'w0',
        sessions,
        now: () => NOW,
        log: (entry) => log.push(entry),
        live: () => !stopping,
      },
    )
    await adapter.execute(declaringTask('public'))
    expect(steps).toEqual([
      { kind: 'refused', reason: 'fetcher-under-test' },
      { kind: 'refused', reason: 'network reach not granted on w0' },
    ])
    expect(scopes).toHaveLength(1)
    expect(log.map((entry) => entry.detail)).toContain(`reach refused module=${MODULE_CID.toString()} node=w0: the node is stopping`)
  })

  it('[probe CAP-02/concurrency] two dispatches of one task each open and close their own session', async () => {
    const { adapter, inner, sessions } = build([[grantLink]])
    const task = declaringTask('public')
    await Promise.all([adapter.execute(task), adapter.execute(task)])
    expect(inner.seen.length).toBe(2)
    expect(inner.seen.every((entry) => entry.session)).toBe(true)
    expect(inner.seen[0]?.task).not.toBe(inner.seen[1]?.task)
    for (const entry of inner.seen) expect(sessions.get(entry.task)).toBeUndefined()
  })

  it('closes the session when inner throws', async () => {
    const sessions = new FetchSessions()
    let held: Task | undefined
    const adapter = grantNetworkReach(
      {
        nodeId: 'w0',
        async execute(task: Task): Promise<ExecutionOutcome> {
          held = task
          throw new Error('inner exploded')
        },
      },
      {
        offer: { offered: true, operatorKey: operator.pub, chains: [[grantLink]], fetcher: async () => ({ kind: 'refused', reason: 'x' }) },
        nodeKey: node.pub,
        nodeId: 'w0',
        sessions,
        live: () => true,
        now: () => NOW,
        log: () => {},
      },
    )
    await expect(adapter.execute(declaringTask('public'))).rejects.toThrow('inner exploded')
    expect(held).toBeDefined()
    expect(sessions.get(held as Task)).toBeUndefined()
  })

  for (const [label, words] of [
    [undefined, 'not labelled'],
    ['sovereign', 'labelled sovereign'],
  ] as const) {
    it(`refuses a declaring task labelled ${label ?? 'nothing'} as not-public, and inner never runs`, async () => {
      const { adapter, inner, log } = build([[grantLink]])
      const outcome = await adapter.execute(declaringTask(label))
      expect(inner.seen.length).toBe(0)
      expect(outcome.ok).toBe(false)
      if (outcome.ok) return
      expect(outcome.reason).toBe(
        `network reach refused on w0: module ${MODULE_CID.toString()} declares network reach, and the task is ${words}: network reach is granted only to a task labelled public`,
      )
      expect(log.map((entry) => entry.detail)).toEqual([
        `reach refused (not-public) module=${MODULE_CID.toString()} label=${label ?? 'absent'}`,
      ])
    })
  }

  it('refuses a declaring task as reach-not-offered on an adapter built with offered: false', async () => {
    const { adapter, inner, log } = build([[grantLink]], false)
    const outcome = await adapter.execute(declaringTask('public'))
    expect(inner.seen.length).toBe(0)
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.reason).toContain('does not offer it (no-reach-grants: it was configured with no reach grants): capability mismatch')
    expect(log.map((entry) => entry.detail)).toEqual([`reach refused (reach-not-offered) module=${MODULE_CID.toString()} why=no-reach-grants`])
  })

  it('refuseDeclaredReach refuses a declaring task and passes a non-declaring one through as the same object', async () => {
    const sessions = new FetchSessions()
    const inner = watchedWith(sessions)
    const log: ReachLogEntry[] = []
    const adapter = refuseDeclaredReach(inner.executor, { why: 'unsigned-artifacts', nodeId: 'w0', now: () => NOW, log: (entry) => log.push(entry) })
    const refused = await adapter.execute(declaringTask('public'))
    expect(refused.ok).toBe(false)
    if (!refused.ok) expect(refused.reason).toContain('(unsigned-artifacts: it runs unsigned artifacts')
    expect(inner.seen.length).toBe(0)
    const plain: Task = { ...baseTask, label: 'public', moduleRecord: moduleRecord(false) }
    expect((await adapter.execute(plain)).ok).toBe(true)
    expect(inner.seen.map((entry) => entry.task)).toEqual([plain])
    expect(inner.seen[0]?.task).toBe(plain)
    expect(inner.seen[0]?.session).toBe(false)
    expect(log.length).toBe(1)
  })

  it('passes a non-declaring task through every adapter with its own task object and no session', async () => {
    for (const offered of [true, false]) {
      for (const label of ['public', 'sovereign', undefined] as const) {
        const { adapter, inner, log } = build([[grantLink]], offered)
        const task: Task = { ...baseTask, ...(label === undefined ? {} : { label }), moduleRecord: moduleRecord(false) }
        expect((await adapter.execute(task)).ok).toBe(true)
        expect(inner.seen.length).toBe(1)
        expect(inner.seen[0]?.task).toBe(task)
        expect(inner.seen[0]?.session).toBe(false)
        expect(log).toEqual([])
      }
    }
  })

  it('keeps every grant refusal to the requestor free of the granted hosts, any link signature and the operator key, and gives the operator the reason', async () => {
    const wrongAudience = delegate(operator.priv, { ...grantLinkFields(), audience: operator.pub })
    const otherHosts = delegate(operator.priv, { ...grantLinkFields(), hosts: ['secret.example.com'] })
    const otherPublisher = delegate(operator.priv, { ...grantLinkFields(), subject: { publisher: operator.pub } })
    const shapes: readonly (readonly [string, readonly (readonly Delegation[])[], string])[] = [
      ['no chain', [], 'no reach chain is configured on this node'],
      ['a wrong audience', [[wrongAudience]], `chain ends at ${operator.pub}`],
      ['hosts that do not meet the declaration', [[otherHosts]], 'grants [secret.example.com]'],
      ['a publisher that is not the signer', [[otherPublisher]], `names publisher ${operator.pub}`],
    ]
    for (const [shape, chains, operatorReason] of shapes) {
      const { adapter, inner, log } = build(chains)
      const outcome = await adapter.execute(declaringTask('public'))
      expect(inner.seen.length, shape).toBe(0)
      expect(outcome.ok, shape).toBe(false)
      if (outcome.ok) continue
      expect(outcome.reason, shape).toBe('refused-by-node: network reach not granted on w0')
      for (const secret of ['secret.example.com', operator.pub, ...chains.flat().map((link) => link.signature)]) {
        expect(outcome.reason, shape).not.toContain(secret)
      }
      expect(log.length, shape).toBe(1)
      const line = log[0]?.detail ?? ''
      expect(line, shape).toContain(`reach refused (not-granted) module=${MODULE_CID.toString()} node=w0: `)
      expect(line, shape).toContain(operatorReason)
      expect(line, shape).toMatch(ASCII)
    }
  })

  it('describes every CAP-02 arm in ASCII for both audiences, and the operator text names what the requestor text omits', () => {
    const cid = MODULE_CID.toString()
    const refusals: readonly NetworkReachRefusal[] = [
      { kind: 'not-public', moduleCid: cid, label: 'absent' },
      { kind: 'not-public', moduleCid: cid, label: 'sovereign' },
      { kind: 'reach-not-offered', moduleCid: cid, why: 'no-reach-grants' },
      { kind: 'reach-not-offered', moduleCid: cid, why: 'unsigned-artifacts' },
      { kind: 'reach-not-offered', moduleCid: cid, why: 'holds-no-certificate' },
      { kind: 'not-granted', moduleCid: cid, nodeId: 'w0', reasons: ['chain 0: grants [secret.example.com] and — more'] },
    ]
    for (const refusal of refusals) {
      expect(describeNetworkReachRefusal(refusal)).toMatch(ASCII)
      expect(describeNetworkReachRefusalForOperator(refusal)).toMatch(ASCII)
    }
    const granted = refusals[5] as NetworkReachRefusal
    expect(describeNetworkReachRefusal(granted)).toBe('refused-by-node: network reach not granted on w0')
    expect(describeNetworkReachRefusalForOperator(granted)).toContain('grants [secret.example.com] and ? more')
    // The Phase 46 arm is unchanged, em dash and all; its operator line is ASCII.
    const sovereign: NetworkReachRefusal = { kind: 'declared-against-sovereign', moduleCid: cid, label: 'sovereign' }
    expect(describeNetworkReachRefusal(sovereign)).toContain('labelled sovereign — a module that wants the internet')
    expect(describeNetworkReachRefusalForOperator(sovereign)).toBe(`reach refused (declared-against-sovereign) module=${cid} label=sovereign`)
  })

  function grantLinkFields(): Omit<Delegation, 'issuer' | 'signature'> {
    return {
      ownerId: operator.pub,
      audience: node.pub,
      abilities: ['reach'],
      expiresAt: LATER,
      hosts: HOSTS,
      subject: { moduleCid: MODULE_CID.toString() },
    }
  }
})
