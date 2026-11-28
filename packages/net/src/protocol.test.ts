import { ed25519 } from '@noble/curves/ed25519.js'
import {
  EnrollmentAuthority,
  MemoryBlockstore,
  SignedNameResolver,
  delegate,
  requestEnrollment,
  signName,
  signNameDelegation,
  signResult,
  toHex,
  verifyChain,
} from '@o2/core'
import type { AttestedResult, CanonicalValue, Delegation, NameRecord, ResultAttestation } from '@o2/core'
import { describe, expect, it } from 'vitest'
// Test-only relative import, the same one `distributed.test.ts` documents: `@o2/core`'s
// export map exposes only its public entry, and adding a fixtures export would modify
// the kernel package. Reaching the file directly keeps the fixture DRY.
import { MODULE_WRITES_PARTITION } from '../../core/src/executor/fixtures.ts'
import {
  decodeReachGrantsFile,
  describeReachGrantsFileFailure,
  encodeRequest,
  encodeResponse,
  parseRequest,
  parseResponse,
} from './protocol.ts'
import type { ReachGrantsFileFailure } from './protocol.ts'

/**
 * DET-03 / DATA-08 at the wire — a signed name record survives the crossing.
 *
 * `guardModuleProvenance` (`@o2/core`, Plan 14-01) refuses a task whose module was not
 * vouched for. It reads `task.moduleRecord`. This file is about the only route by which
 * a record reaches a *remote* node's copy of that guard: `encodeRequest` on one side,
 * `parseRequest` on the other.
 *
 * The strong assertion here is not field equality — it is re-verification. A signature
 * is over exact bytes, so a field dropped, re-typed or reordered in transit invalidates
 * the record even when a shallow comparison still passes. So every round trip ends by
 * offering the *parsed* record to a resolver pinned to the fixture's own public key.
 */

function keypair(seed: number): { priv: Uint8Array; pub: string } {
  const priv = new Uint8Array(32).fill(seed)
  return { priv, pub: toHex(ed25519.getPublicKey(priv)) }
}

const publisher = keypair(23)

const NOW = 1_800_000_000_000
const EXPIRES = NOW + 86_400_000

/**
 * The CID a blockstore computes for the fixture module.
 *
 * Derived through `MemoryBlockstore.put` rather than parsed from a literal, because
 * that is the code path a real dispatcher's module CID comes from, and a literal could
 * not drift with it.
 */
const moduleCid = await new MemoryBlockstore().put(MODULE_WRITES_PARTITION)

const record: NameRecord = signName(publisher.priv, {
  name: 'colouring',
  cid: moduleCid,
  version: 1,
  expiresAt: EXPIRES,
})

/** A well-formed exec frame, minus whatever the caller wants to corrupt. */
function execFrame(moduleRecord: CanonicalValue): CanonicalValue {
  return {
    kind: 'exec',
    moduleCid,
    inputCid: moduleCid,
    partitionIndex: 0,
    partitionCount: 1,
    label: 'public',
    moduleRecord,
  }
}

/** The six fields as canonical values, so one at a time can be replaced. */
async function recordValue(overrides: { readonly [k: string]: CanonicalValue }): Promise<CanonicalValue> {
  return {
    name: record.name,
    cid: record.cid,
    version: record.version,
    expiresAt: record.expiresAt,
    signer: record.signer,
    signature: record.signature,
    ...overrides,
  }
}

describe('DET-03 — a signed module record crosses the wire and still verifies', () => {
  it('round-trips every field, and the parsed record re-verifies against its anchor', () => {
    const encoded = encodeRequest({
      kind: 'exec',
      task: {
        moduleCid,
        inputCid: moduleCid,
        partitionIndex: 0,
        partitionCount: 1,
        label: 'public',
        moduleRecord: record,
      },
    })
    const parsed = parseRequest(encoded)

    expect(parsed).not.toBeNull()
    if (parsed === null || parsed.kind !== 'exec') return
    const carried = parsed.task.moduleRecord
    expect(carried).toBeDefined()
    if (carried === undefined) return

    expect(carried.name).toBe(record.name)
    expect(carried.cid.toString()).toBe(record.cid.toString())
    expect(carried.version).toBe(record.version)
    expect(carried.expiresAt).toBe(record.expiresAt)
    expect(carried.signer).toBe(record.signer)
    expect(carried.signature).toBe(record.signature)

    // The assertion that matters. Field equality can pass on a record whose numbers
    // were widened or whose CID was rebuilt under a different codec; re-verification
    // cannot, because the signature is over the canonical encoding of five of these
    // six fields.
    expect(new SignedNameResolver([publisher.pub]).accept(carried, NOW).ok).toBe(true)
  })

  it('carries a DELEGATED record across the wire so it still verifies against the root', () => {
    // Task #4 half 2, and this test exists because the codec was wrong. `nameRecordToValue`
    // listed six fields by hand and `payloadOf` hashes eight, so a record signed by a delegate
    // arrived with its warrant gone. The receiver then recomputed a payload the publisher never
    // signed and reported `bad-signature` — a TRANSPORT bug wearing a forgery's name, which is
    // the worst possible place for one: unfalsifiable from the receiving end, and it looks like
    // the thing the whole provenance path exists to detect.
    //
    // The demo's three kernel records are all delegated now, so this is the live path.
    const root = { priv: new Uint8Array(32).fill(31) }
    const rootPub = toHex(ed25519.getPublicKey(root.priv))
    const delegateKey = { priv: new Uint8Array(32).fill(32) }
    const warrant = signNameDelegation(root.priv, {
      delegate: toHex(ed25519.getPublicKey(delegateKey.priv)),
      expiresAt: record.expiresAt,
    })
    const delegated = signName(delegateKey.priv, {
      name: 'delegated-module',
      cid: record.cid,
      version: 1,
      expiresAt: record.expiresAt,
      delegation: warrant,
    })

    const parsed = parseRequest(
      encodeRequest({
        kind: 'exec',
        task: {
          moduleCid,
          inputCid: moduleCid,
          partitionIndex: 0,
          partitionCount: 1,
          label: 'public',
          moduleRecord: delegated,
        },
      }),
    )

    expect(parsed).not.toBeNull()
    if (parsed === null || parsed.kind !== 'exec') return
    const carried = parsed.task.moduleRecord
    expect(carried).toBeDefined()
    if (carried === undefined) return

    expect(carried.delegation).toEqual(warrant)
    // Re-verification against the ROOT, which the resolver has never seen sign anything. Field
    // equality above would pass on a delegation whose `expiresAt` had been widened by a JSON
    // round trip; only accepting it proves the bytes the root signed survived intact.
    expect(new SignedNameResolver([rootPub]).accept(carried, NOW).ok).toBe(true)
  })

  it('carries a NETWORK-REACH declaration across the wire so it still verifies', () => {
    // CAP-01, wire half. Same shape as the DELEGATED case above, for the same reason:
    // field equality alone would pass on a record whose bytes were altered in transit
    // in a way that happens to preserve field values but not the signed payload.
    const declared = signName(publisher.priv, {
      name: 'reach-declaring',
      cid: record.cid,
      version: 1,
      expiresAt: record.expiresAt,
      wantsNetworkReach: true,
    })

    const parsed = parseRequest(
      encodeRequest({
        kind: 'exec',
        task: {
          moduleCid,
          inputCid: moduleCid,
          partitionIndex: 0,
          partitionCount: 1,
          label: 'public',
          moduleRecord: declared,
        },
      }),
    )

    expect(parsed).not.toBeNull()
    if (parsed === null || parsed.kind !== 'exec') return
    const carried = parsed.task.moduleRecord
    expect(carried).toBeDefined()
    if (carried === undefined) return

    expect(carried.wantsNetworkReach).toBe(true)
    // The assertion that matters, per the DELEGATED case's own comment: re-verification,
    // not field equality, proves the bytes the publisher signed survived the wire intact.
    expect(new SignedNameResolver([publisher.pub]).accept(carried, NOW).ok).toBe(true)
  })

  it('carries a DECLARED HOST LIST across the wire so it still verifies, and a swapped host is a forgery', () => {
    // CAP-03, wire half. The Phase 46 codec trap again: a field `payloadOf` hashes and either
    // wire half drops arrives as a record nobody signed, and the receiver reports
    // `bad-signature` for a transport bug. So the proof is re-verification of the decoded
    // record, never a comparison of its fields.
    const declared = signName(publisher.priv, {
      name: 'host-declaring',
      cid: record.cid,
      version: 1,
      expiresAt: record.expiresAt,
      wantsNetworkReach: true,
      wantedHosts: ['api.example.com'],
    })
    expect(declared.wantedHosts).toEqual(['api.example.com'])
    const resolver = new SignedNameResolver([publisher.pub])
    expect(resolver.accept(declared, NOW).ok).toBe(true)

    const parsed = parseRequest(
      encodeRequest({
        kind: 'exec',
        task: {
          moduleCid,
          inputCid: moduleCid,
          partitionIndex: 0,
          partitionCount: 1,
          label: 'public',
          moduleRecord: declared,
        },
      }),
    )

    expect(parsed).not.toBeNull()
    if (parsed === null || parsed.kind !== 'exec') return
    const carried = parsed.task.moduleRecord
    expect(carried).toBeDefined()
    if (carried === undefined) return

    expect(carried.wantedHosts).toEqual(['api.example.com'])
    expect(resolver.accept(carried, NOW).ok).toBe(true)

    // The host the publisher signed is the only one that verifies: the same decoded record
    // with a different host is refused as a forgery, by name.
    const swapped = resolver.accept({ ...carried, wantedHosts: ['evil.example.com'] }, NOW)
    expect(swapped.ok).toBe(false)
    if (swapped.ok) return
    expect(swapped.failure.kind).toBe('bad-signature')
  })

  it('refuses the WHOLE frame for a malformed host list rather than parsing a record with the list dropped', () => {
    // CAP-03, wire half, refusal side. Every frame below is a genuinely signed record's encoded
    // value with ONE edit to `wantedHosts` (or to the reach declaration beside it) — never a
    // record assembled by hand that nobody signed — so the only thing that can make the parse
    // fail is the edit. The assertion is `null` for the whole request: a parser that dropped
    // the field instead would hand the resolver a record the publisher never signed, and the
    // refusal would arrive later as `bad-signature`, a parsing choice wearing a forgery's name.
    const declared = signName(publisher.priv, {
      name: 'hosts-malformed',
      cid: record.cid,
      version: 1,
      expiresAt: record.expiresAt,
      wantsNetworkReach: true,
      wantedHosts: ['a.example.com', 'b.example.com'],
    })
    const frame = (moduleRecord: NameRecord) =>
      encodeRequest({
        kind: 'exec',
        task: {
          moduleCid,
          inputCid: moduleCid,
          partitionIndex: 0,
          partitionCount: 1,
          label: 'public',
          moduleRecord,
        },
      })
    const edited = (edit: (moduleRecord: Record<string, CanonicalValue>) => void): CanonicalValue => {
      // An `exec` frame is flat: the record sits at its top level beside `moduleCid`.
      const value = frame(declared) as Record<string, CanonicalValue>
      const moduleRecord = { ...(value['moduleRecord'] as Record<string, CanonicalValue>) }
      edit(moduleRecord)
      return { ...value, moduleRecord }
    }

    // The control: the same frame, unedited, parses and the record still verifies.
    const control = parseRequest(edited(() => {}))
    expect(control).not.toBeNull()
    if (control === null || control.kind !== 'exec') return
    expect(control.task.moduleRecord?.wantedHosts).toEqual(['a.example.com', 'b.example.com'])
    expect(new SignedNameResolver([publisher.pub]).accept(control.task.moduleRecord as NameRecord, NOW).ok).toBe(true)

    const malformed: readonly (readonly [string, (moduleRecord: Record<string, CanonicalValue>) => void])[] = [
      ['a string', (r) => { r['wantedHosts'] = 'a.example.com' }],
      ['contains a number', (r) => { r['wantedHosts'] = ['a.example.com', 7] }],
      ['empty', (r) => { r['wantedHosts'] = [] }],
      ['unsorted', (r) => { r['wantedHosts'] = ['b.example.com', 'a.example.com'] }],
      ['duplicated', (r) => { r['wantedHosts'] = ['a.example.com', 'a.example.com', 'b.example.com'] }],
      ['upper-case', (r) => { r['wantedHosts'] = ['A.example.com', 'b.example.com'] }],
      ['a wildcard over one label', (r) => { r['wantedHosts'] = ['*.com', 'a.example.com'] }],
      ['an IP literal', (r) => { r['wantedHosts'] = ['127.0.0.1', 'a.example.com'] }],
      ['without wantsNetworkReach', (r) => { delete r['wantsNetworkReach'] }],
    ]
    for (const [what, edit] of malformed) {
      expect(parseRequest(edited(edit)), what).toBeNull()
    }
  })

  it('still parses and verifies a record that declares nothing, with no wantedHosts key on either side', () => {
    const encoded = encodeRequest({
      kind: 'exec',
      task: {
        moduleCid,
        inputCid: moduleCid,
        partitionIndex: 0,
        partitionCount: 1,
        label: 'public',
        moduleRecord: record,
      },
    })
    const moduleRecord = (encoded as Record<string, CanonicalValue>)['moduleRecord']
    expect(moduleRecord).toBeDefined()
    expect(Object.hasOwn(moduleRecord as object, 'wantedHosts')).toBe(false)

    const parsed = parseRequest(encoded)
    expect(parsed).not.toBeNull()
    if (parsed === null || parsed.kind !== 'exec') return
    const carried = parsed.task.moduleRecord
    expect(carried).toBeDefined()
    if (carried === undefined) return
    expect(Object.hasOwn(carried, 'wantedHosts')).toBe(false)
    expect(new SignedNameResolver([publisher.pub]).accept(carried, NOW).ok).toBe(true)
  })

  it('encodes no moduleRecord key at all for a task that has none', () => {
    const encoded = encodeRequest({
      kind: 'exec',
      task: {
        moduleCid,
        inputCid: moduleCid,
        partitionIndex: 0,
        partitionCount: 1,
        label: 'public',
      },
    })

    // `Object.hasOwn`, not an `undefined` comparison: this project's canonical
    // encoding treats an explicit `undefined` key as a different shape from an absent
    // one, and an `undefined` comparison would pass against either.
    expect(Object.hasOwn(encoded as object, 'moduleRecord')).toBe(false)

    const parsed = parseRequest(encoded)
    expect(parsed).not.toBeNull()
    if (parsed === null || parsed.kind !== 'exec') return
    expect(Object.hasOwn(parsed.task, 'moduleRecord')).toBe(false)
  })

  it('carries a capability chain and a module record together without interference', () => {
    const chain = [
      delegate(keypair(24).priv, {
        ownerId: 'alice',
        audience: 'worker-key',
        abilities: ['execute'] as const,
        expiresAt: EXPIRES,
      }),
    ]

    const parsed = parseRequest(
      encodeRequest({
        kind: 'exec',
        task: {
          moduleCid,
          inputCid: moduleCid,
          partitionIndex: 0,
          partitionCount: 1,
          label: 'public',
          moduleRecord: record,
        },
        capability: chain,
      }),
    )

    expect(parsed).not.toBeNull()
    if (parsed === null || parsed.kind !== 'exec') return
    expect(parsed.capability).toEqual(chain)
    expect(parsed.task.moduleRecord).toBeDefined()
    // Both, verified: the two optional fields are decoded from the same frame and
    // neither may leave the other half-formed.
    expect(new SignedNameResolver([publisher.pub]).accept(parsed.task.moduleRecord!, NOW).ok).toBe(
      true,
    )
  })
})

describe('a malformed module record refuses the whole frame, one field at a time', () => {
  /**
   * Six cases, named for the field each corrupts.
   *
   * Named individually rather than looped over an anonymous list so a parser that
   * validated five fields and forgot one fails with the forgotten field in the test
   * name. Refusing the frame — rather than dropping the record and admitting the task —
   * is the behaviour under test: the alternative converts "this frame is corrupt" into
   * "this task arrived unsigned", and the provenance guard would then refuse it naming
   * the wrong problem.
   */
  it('refuses a name that is not a string', async () => {
    expect(parseRequest(execFrame(await recordValue({ name: 7 })))).toBeNull()
  })

  it('refuses a cid that is not a CID', async () => {
    expect(parseRequest(execFrame(await recordValue({ cid: 'bafy-not-a-cid' })))).toBeNull()
  })

  it('refuses a version that is not a non-negative integer', async () => {
    // Negative, specifically: a record offering version -1 is one no monotonic check
    // can order, so it would slip past the resolver's rollback protection.
    expect(parseRequest(execFrame(await recordValue({ version: -1 })))).toBeNull()
    expect(parseRequest(execFrame(await recordValue({ version: 1.5 })))).toBeNull()
  })

  it('refuses an expiresAt that is not a finite number', async () => {
    expect(parseRequest(execFrame(await recordValue({ expiresAt: 'soon' })))).toBeNull()
  })

  it('refuses a signer that is not a string', async () => {
    expect(parseRequest(execFrame(await recordValue({ signer: 42 })))).toBeNull()
  })

  it('refuses a signature that is not a string', async () => {
    expect(parseRequest(execFrame(await recordValue({ signature: null })))).toBeNull()
  })

  it('refuses a wantsNetworkReach that is present and not true', async () => {
    // T-46-04. Present-and-not-true, including false, refuses the whole frame rather
    // than dropping the field — dropping it would hand the resolver a payload that
    // differs from the signed one, turning a parsing bug into a reported forgery.
    expect(parseRequest(execFrame(await recordValue({ wantsNetworkReach: false })))).toBeNull()
    expect(parseRequest(execFrame(await recordValue({ wantsNetworkReach: 'yes' })))).toBeNull()
  })

  it('refuses a moduleRecord that is not a record at all', () => {
    expect(parseRequest(execFrame('not-a-record'))).toBeNull()
    expect(parseRequest(execFrame([1, 2, 3]))).toBeNull()
    expect(parseRequest(execFrame(9))).toBeNull()
  })

  it('still admits the frame these cases were built from', async () => {
    // The control. Every assertion above would pass against a parser that refused
    // every exec frame outright, so the uncorrupted frame is required to survive.
    const parsed = parseRequest(execFrame(await recordValue({})))
    expect(parsed).not.toBeNull()
    if (parsed === null || parsed.kind !== 'exec') return
    expect(new SignedNameResolver([publisher.pub]).accept(parsed.task.moduleRecord!, NOW).ok).toBe(
      true,
    )
  })
})

/**
 * SCHED-02 / owner ruling D2 — the offer answer carries the node's own room.
 *
 * Two integers and a discriminant. The discriminant is the point: this file's
 * `found: true/false` idiom for `block`, `records` and `combine` exists because the
 * canonical encoding treats an explicit `undefined` key as a different shape from an
 * absent one, so "this node stated nothing" has to be a value the parser can read
 * rather than a gap it has to guess at.
 */
describe('the offer answer states the node’s room, or states that it states none', () => {
  it('round-trips a bounded answer', () => {
    const bounded = {
      kind: 'offer',
      accepted: true,
      reason: '',
      capacity: { slots: 4, inFlight: 1 },
      standing: 'declining-this-offer',
    } as const
    expect(parseResponse(encodeResponse(bounded))).toStrictEqual(bounded)
  })

  it('round-trips a refusal that says how full', () => {
    const refusal = {
      kind: 'offer',
      accepted: false,
      reason: 'over-committed: 1 of 1 slots in use',
      capacity: { slots: 1, inFlight: 1 },
      standing: 'declining-this-offer',
    } as const
    expect(parseResponse(encodeResponse(refusal))).toStrictEqual(refusal)
  })

  it('round-trips an answer that states no capacity', () => {
    const unbounded = {
      kind: 'offer',
      accepted: true,
      reason: '',
      capacity: null,
      standing: 'declining-this-offer',
    } as const
    expect(parseResponse(encodeResponse(unbounded))).toStrictEqual(unbounded)
  })

  it('round-trips a node that has stepped out, standing and capacity both intact', () => {
    // SCHED-03. The capacity is deliberately NOT zero: a paused node publishes what it
    // could do, and says separately that it is not doing it. Both halves have to
    // survive the wire or a requestor cannot tell it from a node that shrank to nothing.
    const out = {
      kind: 'offer',
      accepted: false,
      reason: 'paused: n1 is declining all work right now',
      capacity: { slots: 8, inFlight: 0 },
      standing: 'declining-all-work',
    } as const
    expect(parseResponse(encodeResponse(out))).toStrictEqual(out)
  })

  it('reads an absent or unrecognised standing as declining-this-offer, never as a stand-down', () => {
    // **The direction that matters.** A peer running the previous build sends no
    // `standing` at all. Reading that as `declining-all-work` would drop every such
    // node from every remaining shard the moment one node upgraded — a fabric that
    // partitions itself on an upgrade, which is the identical failure `capacity: null`
    // is shaped to avoid one field up.
    //
    // Garbage is treated the same way and for the same reason: one corrupted frame
    // must not be able to remove a healthy node from a job. The cost is that a genuine
    // stand-down whose field was mangled gets re-offered work it refuses again —
    // bounded by the probe timeout, and strictly the cheaper error.
    const frame = (extra: Record<string, unknown>): CanonicalValue =>
      ({ kind: 'offer', accepted: false, reason: 'busy', bounded: false, ...extra }) as CanonicalValue

    // The control: the exact string is the only thing that stands a node down.
    const down = parseResponse(frame({ standing: 'declining-all-work' }))
    expect(down?.kind === 'offer' && down.standing).toBe('declining-all-work')

    for (const extra of [
      {}, // an older peer: the key is absent entirely
      { standing: 'declining-all-Work' }, // one capital letter
      { standing: 'declining-this-offer' },
      { standing: '' },
      { standing: 7 },
      { standing: true },
      { standing: ['declining-all-work'] },
    ]) {
      const parsed = parseResponse(frame(extra))
      expect(parsed?.kind === 'offer' && parsed.standing).toBe('declining-this-offer')
    }
  })

  it('refuses a corrupt capacity outright rather than softening it to an absence', () => {
    // The same disposition the `combine` arm takes, for the same reason: a peer able
    // to turn a corrupt answer into an ordinary "I state nothing" would be
    // indistinguishable from an honest node that states nothing — and a requestor
    // treats the latter as unbounded.
    const frame = (extra: Record<string, unknown>): CanonicalValue =>
      ({
        kind: 'offer',
        accepted: true,
        reason: '',
        bounded: true,
        slots: 2,
        inFlight: 0,
        ...extra,
      }) as CanonicalValue

    expect(parseResponse(frame({}))).not.toBeNull() // the control
    expect(parseResponse(frame({ slots: -1 }))).toBeNull()
    expect(parseResponse(frame({ inFlight: -1 }))).toBeNull()
    expect(parseResponse(frame({ slots: 1.5 }))).toBeNull()
    expect(parseResponse(frame({ inFlight: 'two' }))).toBeNull()
    expect(parseResponse(frame({ slots: undefined }))).toBeNull()
    expect(parseResponse(frame({ inFlight: undefined }))).toBeNull()
  })
})

/**
 * VER-08/09/10 — the attestation crosses the exec reply, or the frame is refused.
 *
 * The subject is the crossing, not the signature: `result-attestation.test.ts` owns what
 * a signature is worth. What matters here is that a certificate survives **byte-exact**,
 * because one that did not would fail verification as `bad-signature` — an accusation
 * against an honest peer for a defect in this encoder.
 */
describe('what a node said about its own result survives the wire', async () => {
  const provider = keypair(31)
  const nodeSeed = new Uint8Array(32).fill(32)
  const userSeed = new Uint8Array(32).fill(33)

  const issued = new EnrollmentAuthority({
    providerPrivateKey: provider.priv,
    maxIssuedPerWindow: 'issues-without-an-aggregate-budget',
    issuance: 'remembers-only-within-this-process',
  }).enrol(
    await requestEnrollment(nodeSeed, userSeed, {
      discoverability: 'via-relay',
      // Two, so an encoder that dropped or reordered the list has something to drop.
      relayIds: ['relay-b', 'relay-a'],
    }),
    NOW,
  )
  if (!issued.ok) throw new Error('fixture failed to enrol')

  const attestation: ResultAttestation = signResult(
    { nodeSeed, certificate: issued.certificate },
    { moduleCid, inputCid: moduleCid, partitionIndex: 2, outputCid: moduleCid },
  )

  const reply = (outcomeAttestation: AttestedResult) =>
    ({
      kind: 'exec',
      outcome: { ok: true, output: { rows: 3 }, fuelUsed: 12, execMs: 9.5, hostCalls: 7, peakMemoryPages: 3, attestation: outcomeAttestation },
    }) as const

  it('round-trips an attestation exactly, certificate field by certificate field', () => {
    const parsed = parseResponse(encodeResponse(reply(attestation)))

    // Whole-value equality first: this is the assertion that names a dropped field.
    expect(parsed).toStrictEqual(reply(attestation))

    // …and then read out, so a failure says *which* field went rather than only that
    // two objects differ. `relayIds` is the one worth naming: `payloadOf` sorts it when
    // it signs, so a drop here would surface downstream as an unexplainable
    // `bad-signature` against a node that did nothing wrong.
    expect(parsed).not.toBeNull()
    if (parsed === null || parsed.kind !== 'exec' || !parsed.outcome.ok) return
    const carried = parsed.outcome.attestation
    expect(carried).not.toBe('signed-by-nobody')
    if (carried === 'signed-by-nobody') return
    expect(carried.signature).toBe(attestation.signature)
    expect(carried.certificate.relayIds).toEqual(issued.certificate.relayIds)
    expect(carried.certificate.issuer).toBe(provider.pub)
    expect(carried.certificate).toStrictEqual(issued.certificate)
  })

  it('carries the sentinel as an ordinary answer, not as an error', () => {
    // A node that signs nothing is a truthful state. A parser that refused this would
    // make every unenrolled peer look like a broken one.
    expect(parseResponse(encodeResponse(reply('signed-by-nobody')))).toStrictEqual(
      reply('signed-by-nobody'),
    )
  })

  it('reads an answer from a build that sent no execution time as 0 ms, not as a broken frame', () => {
    // Every peer running the previous build answers without `execMs`. Refusing that frame
    // would fail one replica per old peer for the whole of a rollout — a restriction
    // invented from silence. It reads as 0 ms, an understatement the peer never claimed.
    const old = encodeResponse(reply('signed-by-nobody')) as { readonly [k: string]: CanonicalValue }
    const { execMs: _dropped, ...withoutTime } = old
    expect(_dropped).toBe(9.5)
    const parsed = parseResponse(withoutTime as CanonicalValue)
    expect(parsed).not.toBeNull()
    if (parsed?.kind !== 'exec' || !parsed.outcome.ok) throw new Error('expected an exec answer')
    expect(parsed.outcome.execMs).toBe(0)
    expect(parsed.outcome.fuelUsed).toBe(12)
  })

  it('reads an answer from a build that sent no host calls or memory as 0, not as a broken frame', () => {
    // The previous build answers without either field. Refusing it would fail one replica
    // per old peer for a whole rollout; it reads as 0 — "claimed nothing" — for each field
    // independently, and the rest of the frame is read as it was.
    const current = encodeResponse(reply('signed-by-nobody')) as { readonly [k: string]: CanonicalValue }
    const { hostCalls: droppedCalls, peakMemoryPages: droppedPages, ...old } = current
    expect(droppedCalls).toBe(7)
    expect(droppedPages).toBe(3)
    const parsed = parseResponse(old as CanonicalValue)
    if (parsed?.kind !== 'exec' || !parsed.outcome.ok) throw new Error('expected an exec answer')
    expect(parsed.outcome.hostCalls).toBe(0)
    expect(parsed.outcome.peakMemoryPages).toBe(0)
    expect(parsed.outcome.fuelUsed).toBe(12)
    expect(parsed.outcome.execMs).toBe(9.5)

    const { hostCalls: _calls, ...withoutCalls } = current
    const onlyPages = parseResponse(withoutCalls as CanonicalValue)
    if (onlyPages?.kind !== 'exec' || !onlyPages.outcome.ok) throw new Error('expected an exec answer')
    expect(onlyPages.outcome.hostCalls).toBe(0)
    expect(onlyPages.outcome.peakMemoryPages).toBe(3)

    const { peakMemoryPages: _pages, ...withoutPages } = current
    const onlyCalls = parseResponse(withoutPages as CanonicalValue)
    if (onlyCalls?.kind !== 'exec' || !onlyCalls.outcome.ok) throw new Error('expected an exec answer')
    expect(onlyCalls.outcome.hostCalls).toBe(7)
    expect(onlyCalls.outcome.peakMemoryPages).toBe(0)
  })

  it.each(['hostCalls', 'peakMemoryPages'])(
    'refuses a %s that is present and not a non-negative whole number',
    (field) => {
      const frame = (value: CanonicalValue): CanonicalValue =>
        ({ ...(encodeResponse(reply('signed-by-nobody')) as object), [field]: value }) as CanonicalValue
      expect(parseResponse(frame(4))).not.toBeNull() // the control
      expect(parseResponse(frame(0))).not.toBeNull() // zero is a count, not an absence
      expect(parseResponse(frame(-1))).toBeNull()
      expect(parseResponse(frame(1.5))).toBeNull()
      expect(parseResponse(frame(Number.NaN))).toBeNull()
      expect(parseResponse(frame(2 ** 53))).toBeNull()
      expect(parseResponse(frame('7'))).toBeNull()
      expect(parseResponse(frame(null))).toBeNull()
    },
  )

  it('refuses an execution time that is present and not a non-negative finite number', () => {
    const frame = (execMs: CanonicalValue): CanonicalValue =>
      ({ ...(encodeResponse(reply('signed-by-nobody')) as object), execMs }) as CanonicalValue
    expect(parseResponse(frame(3))).not.toBeNull() // the control
    expect(parseResponse(frame(-1))).toBeNull()
    expect(parseResponse(frame('fast'))).toBeNull()
    expect(parseResponse(frame(null))).toBeNull()
  })

  it('refuses a malformed attestation rather than quietly downgrading it', () => {
    const frame = (value: CanonicalValue): CanonicalValue =>
      ({ kind: 'exec', ok: true, output: { rows: 3 }, fuelUsed: 12, attestation: value }) as CanonicalValue

    // The control: the same frame with a well-formed attestation parses.
    expect(parseResponse(frame(encodeResponseAttestation(attestation)))).not.toBeNull()

    // A string that is not the sentinel, a number, an array, and an absence. Each would
    // be read as "unsigned" by a lenient parser, and the requestor would build a weaker
    // receipt without ever learning the frame was broken — a quiet answer, which is
    // worse than a refusal.
    expect(parseResponse(frame('an-attestation-shaped-string'))).toBeNull()
    expect(parseResponse(frame(7))).toBeNull()
    expect(parseResponse(frame([1, 2, 3]))).toBeNull()
    expect(parseResponse({ kind: 'exec', ok: true, output: { rows: 3 }, fuelUsed: 12 })).toBeNull()
  })

  it('refuses an attestation whose certificate is not a well-formed certificate', () => {
    const encoded = encodeResponseAttestation(attestation) as { [k: string]: CanonicalValue }
    const certificate = encoded['certificate'] as { [k: string]: CanonicalValue }

    const corrupt = (extra: Record<string, unknown>): CanonicalValue =>
      ({
        kind: 'exec',
        ok: true,
        output: { rows: 3 },
        fuelUsed: 12,
        attestation: { certificate: { ...certificate, ...extra }, signature: attestation.signature },
      }) as CanonicalValue

    expect(parseResponse(corrupt({}))).not.toBeNull() // the control
    expect(parseResponse(corrupt({ relayIds: undefined }))).toBeNull()
    expect(parseResponse(corrupt({ relayIds: [7] }))).toBeNull()
    expect(parseResponse(corrupt({ nodeKey: 42 }))).toBeNull()
    expect(parseResponse(corrupt({ discoverability: 'sometimes' }))).toBeNull()
    expect(parseResponse(corrupt({ expiresAt: 'never' }))).toBeNull()
    // …and a signature that is not a string, on the attestation itself.
    expect(
      parseResponse({
        kind: 'exec',
        ok: true,
        output: { rows: 3 },
        fuelUsed: 12,
        attestation: { certificate, signature: 9 },
      } as CanonicalValue),
    ).toBeNull()
  })

  /** Reach the encoded attestation without exporting the private helper. */
  function encodeResponseAttestation(value: AttestedResult): CanonicalValue {
    const encoded = encodeResponse(reply(value)) as { readonly [k: string]: CanonicalValue }
    return encoded['attestation'] as CanonicalValue
  }
})

/**
 * CAP-02 at the wire: an operator's reach grant is an ordinary `Delegation` with the ability
 * `'reach'` and two optional signed fields, `hosts` and `subject`. A field the type and the
 * payload carry but the codec drops is the bug this repository has already shipped once, so the
 * strong assertion is re-verification through `verifyChain`, not field equality.
 */
describe('CAP-02 - a reach delegation crosses the wire and still verifies', () => {
  const operator = keypair(31)
  const node = keypair(32)
  const reachOptions = {
    ownerKey: operator.pub,
    ownerId: operator.pub,
    audience: node.pub,
    ability: 'reach' as const,
    now: NOW,
  }

  function reachLink(): Delegation {
    return delegate(operator.priv, {
      audience: node.pub,
      ownerId: operator.pub,
      abilities: ['reach'],
      expiresAt: EXPIRES,
      hosts: ['api.example.com'],
      subject: { moduleCid: moduleCid.toString() },
    })
  }

  function reachFrame(chain: readonly Delegation[]): CanonicalValue {
    return encodeRequest({
      kind: 'exec',
      task: { moduleCid, inputCid: moduleCid, partitionIndex: 0, partitionCount: 1, label: 'public' },
      capability: chain,
    })
  }

  it('carries the reach ability, hosts and subject, so the parsed chain re-verifies, and a swapped host is a bad signature', () => {
    const chain = [reachLink()]
    expect(verifyChain(chain, reachOptions).ok).toBe(true)

    const parsed = parseRequest(reachFrame(chain))
    expect(parsed).not.toBeNull()
    if (parsed === null || parsed.kind !== 'exec') return
    const carried = parsed.capability ?? []
    expect(carried).toHaveLength(1)
    expect(carried[0]?.abilities).toEqual(['reach'])
    expect(carried[0]?.hosts).toEqual(['api.example.com'])
    expect(carried[0]?.subject).toEqual({ moduleCid: moduleCid.toString() })
    expect(verifyChain(carried, reachOptions).ok).toBe(true)

    const swapped = [{ ...carried[0]!, hosts: ['evil.example.com'] }]
    const refused = verifyChain(swapped, reachOptions)
    expect(refused.ok).toBe(false)
    if (refused.ok) return
    expect(refused.failure.kind).toBe('bad-signature')
  })

  /** The encoded frame with link 0's encoded value edited, so every case starts from a genuinely signed link. */
  function editedFrame(edit: (link: { [k: string]: CanonicalValue }) => void): CanonicalValue {
    const frame = reachFrame([reachLink()]) as { [k: string]: CanonicalValue }
    const links = frame['capability'] as { [k: string]: CanonicalValue }[]
    const link = { ...links[0]! }
    edit(link)
    return { ...frame, capability: [link] }
  }

  it('admits the unedited frame these refusals are built from, and it re-verifies', () => {
    // The control: every refusal below would pass against a parser that refused every frame.
    const parsed = parseRequest(editedFrame(() => {}))
    expect(parsed).not.toBeNull()
    if (parsed === null || parsed.kind !== 'exec') return
    expect(verifyChain(parsed.capability ?? [], reachOptions).ok).toBe(true)
  })

  it('refuses the whole frame for a malformed reach field, never repairing it', () => {
    const cases: readonly [string, (link: { [k: string]: CanonicalValue }) => void][] = [
      ['hosts unsorted', (link) => void (link['hosts'] = ['b.example.com', 'a.example.com'])],
      ['hosts duplicated', (link) => void (link['hosts'] = ['api.example.com', 'api.example.com'])],
      ['an upper-case host', (link) => void (link['hosts'] = ['API.example.com'])],
      ['hosts empty', (link) => void (link['hosts'] = [])],
      ['hosts not an array', (link) => void (link['hosts'] = 'api.example.com')],
      ['a host that is not a string', (link) => void (link['hosts'] = [7])],
      ['a wildcard over one label', (link) => void (link['hosts'] = ['*.com'])],
      ['subject with an unknown key', (link) => void (link['subject'] = { module: moduleCid.toString() })],
      ['subject with both keys', (link) => void (link['subject'] = { moduleCid: moduleCid.toString(), publisher: publisher.pub })],
      ['subject with no key', (link) => void (link['subject'] = {})],
      ['subject with an empty value', (link) => void (link['subject'] = { publisher: '' })],
      ['subject not a record', (link) => void (link['subject'] = moduleCid.toString())],
      ['an unknown ability', (link) => void (link['abilities'] = ['reach', 'fetch'])],
      ['hosts and subject on a link whose reach was edited out', (link) => void (link['abilities'] = ['execute'])],
    ]
    for (const [name, edit] of cases) {
      expect(`${name}: ${parseRequest(editedFrame(edit)) === null ? 'refused' : 'admitted'}`).toBe(`${name}: refused`)
    }
  })

  it('refuses hosts alone and subject alone on a link without reach', () => {
    const withoutReach = (field: 'hosts' | 'subject') =>
      editedFrame((link) => {
        link['abilities'] = ['execute']
        delete link[field === 'hosts' ? 'subject' : 'hosts']
      })
    expect(parseRequest(withoutReach('hosts'))).toBeNull()
    expect(parseRequest(withoutReach('subject'))).toBeNull()
    // And the same link with both fields removed is an ordinary execute link again: the refusal
    // above is about the fields, not about the edited ability.
    const ordinary = editedFrame((link) => {
      link['abilities'] = ['execute']
      delete link['hosts']
      delete link['subject']
    })
    expect(parseRequest(ordinary)).not.toBeNull()
  })

  it('encodes a link signed without reach fields with no hosts or subject key at all', () => {
    const frame = reachFrame([
      delegate(operator.priv, { audience: node.pub, ownerId: operator.pub, abilities: ['execute'], expiresAt: EXPIRES }),
    ]) as { [k: string]: CanonicalValue }
    const link = (frame['capability'] as { [k: string]: CanonicalValue }[])[0]!
    expect(Object.hasOwn(link, 'hosts')).toBe(false)
    expect(Object.hasOwn(link, 'subject')).toBe(false)
  })
})

/**
 * CAP-04 (47-18) - the operator's reach-grants file, which `bin/agent.ts --reach-grants` reads.
 * The strong claim is that the file and the wire cannot disagree about a link: the same link
 * edits that refuse an `exec` frame refuse the file, and a link the file admits re-verifies.
 */
describe('CAP-04 - a reach-grants file is decoded by the wire\'s own delegation parser', () => {
  const operator = keypair(41)
  const node = keypair(42)
  const reachOptions = {
    ownerKey: operator.pub,
    ownerId: operator.pub,
    audience: node.pub,
    ability: 'reach' as const,
    now: NOW,
  }
  const link = delegate(operator.priv, {
    audience: node.pub,
    ownerId: operator.pub,
    abilities: ['reach'],
    expiresAt: EXPIRES,
    hosts: ['api.example.com'],
    subject: { moduleCid: moduleCid.toString() },
  })
  /** A grant over a wildcard, for listings under `corp.example` (47-GAPS B22). */
  const corpGrant = {
    abilities: ['reach' as const],
    expiresAt: EXPIRES,
    hosts: ['*.corp.example'],
    subject: { moduleCid: moduleCid.toString() },
  }
  /** The file text, as an operator would write it: plain JSON. */
  const fileOf = (value: unknown): string => JSON.stringify(value)
  const valid = { operatorKey: operator.pub, chains: [[link]], addresses: { 'api.example.com': ['10.0.0.0/8'] } }

  function failureOf(text: string): ReachGrantsFileFailure | 'decoded' {
    const decoded = decodeReachGrantsFile(text)
    return decoded.ok ? 'decoded' : decoded.failure
  }

  it('decodes a valid file, and its chain re-verifies after the round trip through JSON', () => {
    const decoded = decodeReachGrantsFile(fileOf(valid))
    expect(decoded.ok).toBe(true)
    if (!decoded.ok) return
    expect(decoded.grants.operatorKey).toBe(operator.pub)
    expect(decoded.grants.chains).toHaveLength(1)
    expect(verifyChain(decoded.grants.chains[0] ?? [], reachOptions).ok).toBe(true)
    expect(decoded.grants.addresses).toStrictEqual({ 'api.example.com': ['10.0.0.0/8'] })
    // `addresses` is optional, and absent means no key at all, not `undefined`.
    const bare = decodeReachGrantsFile(fileOf({ operatorKey: operator.pub, chains: [[link]] }))
    expect(bare.ok && !('addresses' in bare.grants)).toBe(true)
  })

  it('refuses each malformed shape by name, naming the first bad field', () => {
    const cases: readonly [string, ReachGrantsFileFailure][] = [
      ['{', { kind: 'not-json', detail: (failureOf('{') as { detail: string }).detail }],
      [fileOf([valid]), { kind: 'not-an-object' }],
      [fileOf({ ...valid, adresses: {} }), { kind: 'unknown-field', field: 'adresses' }],
      [fileOf({ ...valid, operatorKey: undefined }), { kind: 'bad-operator-key' }],
      [fileOf({ ...valid, operatorKey: operator.pub.toUpperCase() }), { kind: 'bad-operator-key' }],
      [fileOf({ ...valid, operatorKey: operator.pub.slice(2) }), { kind: 'bad-operator-key' }],
      [fileOf({ ...valid, chains: { 0: [link] } }), { kind: 'chains-not-an-array' }],
      [fileOf({ ...valid, chains: [[link], link] }), { kind: 'chain-not-an-array', chain: 1 }],
      [fileOf({ ...valid, chains: [[link], []] }), { kind: 'empty-chain', chain: 1 }],
      [fileOf({ ...valid, chains: [[link], [link, { ...link, hosts: ['b.example.com', 'a.example.com'] }]] }), { kind: 'bad-link', chain: 1, link: 1 }],
      [fileOf({ ...valid, addresses: ['10.0.0.1'] }), { kind: 'addresses-not-an-object' }],
      [fileOf({ ...valid, addresses: { 'api.example.com': '10.0.0.1' } }), { kind: 'bad-address-list', host: 'api.example.com' }],
      [fileOf({ ...valid, addresses: { 'api.example.com': [10] } }), { kind: 'bad-address-list', host: 'api.example.com' }],
    ]
    for (const [text, expected] of cases) expect(failureOf(text)).toStrictEqual(expected)
    expect((failureOf('{') as { kind: string }).kind).toBe('not-json')
  })

  it('[47-REVIEW WR-02] folds each listing key to the form the pinner looks up, and refuses a key no granted host can be', () => {
    // 47-GAPS B22: a second chain grants `*.corp.example`, so every folded key below is a host
    // some chain could grant, and only the folding rule is read.
    const corp = delegate(operator.priv, { ...corpGrant, audience: node.pub, ownerId: operator.pub })
    const keysOf = (addresses: { readonly [k: string]: unknown }): readonly string[] | ReachGrantsFileFailure => {
      const decoded = decodeReachGrantsFile(fileOf({ ...valid, chains: [[link], [corp]], addresses }))
      return decoded.ok ? Object.keys(decoded.grants.addresses ?? {}) : decoded.failure
    }
    // Folded: lower case, and one trailing dot, so the key is the `URL.hostname` the pinner reads.
    expect(keysOf({ 'API.Corp.Example': ['203.0.113.10'] })).toStrictEqual(['api.corp.example'])
    expect(keysOf({ 'api.corp.example.': ['203.0.113.10'] })).toStrictEqual(['api.corp.example'])
    const folded = decodeReachGrantsFile(fileOf({ ...valid, chains: [[link], [corp]], addresses: { 'API.corp.example.': ['203.0.113.10'] } }))
    expect(folded.ok && folded.grants.addresses?.['api.corp.example']).toStrictEqual(['203.0.113.10'])
    // Refused, by name: a key the grant check never passes to the pinner would silently widen
    // that host to "any public address".
    for (const key of ['*.corp.example', 'ünicode.example', 'fd00::1', '[fd00::1]', '203.0.113.10', 'localhost', 'api..example', 'a.example..']) {
      const failure = keysOf({ [key]: ['203.0.113.10'] })
      expect(Array.isArray(failure) ? `${key}: decoded` : `${key}: ${(failure as ReachGrantsFileFailure).kind}`).toBe(`${key}: bad-address-host`)
    }
    // Two keys that fold to one host are refused, never merged.
    expect(keysOf({ 'api.corp.example': ['203.0.113.10'], 'API.corp.example.': ['198.51.100.1'] })).toStrictEqual({
      kind: 'duplicate-address-host',
      host: 'API.corp.example.',
      folded: 'api.corp.example',
    })
    const wild = keysOf({ '*.corp.example': ['203.0.113.10'] }) as ReachGrantsFileFailure
    expect(describeReachGrantsFileFailure(wild)).toBe(
      'addresses["*.corp.example"] is a wildcard; an address listing names exact hosts',
    )
  })

  it('[47-GAPS B22] refuses, by name, a listed host no configured chain could grant, and keeps one some chain grants', () => {
    const corp = delegate(operator.priv, { ...corpGrant, audience: node.pub, ownerId: operator.pub })
    const decode = (chains: unknown, addresses: { readonly [k: string]: unknown }): readonly string[] | ReachGrantsFileFailure => {
      const decoded = decodeReachGrantsFile(fileOf({ ...valid, chains, addresses }))
      return decoded.ok ? Object.keys(decoded.grants.addresses ?? {}) : decoded.failure
    }
    // The control: granted exactly by the first chain, and under the second chain's wildcard.
    expect(decode([[link], [corp]], { 'api.example.com': ['10.0.0.1'], 'api.corp.example': ['203.0.113.10'] })).toStrictEqual([
      'api.example.com',
      'api.corp.example',
    ])
    // A typo of a granted host: the listing would pin nothing, so the host meant is unpinned.
    const typo = decode([[link], [corp]], { 'api.crop.example': ['203.0.113.10'] })
    expect(typo).toStrictEqual({ kind: 'ungranted-address-host', host: 'api.crop.example', folded: 'api.crop.example' })
    expect(describeReachGrantsFileFailure(typo as ReachGrantsFileFailure)).toBe(
      'addresses["api.crop.example"] names "api.crop.example", which no configured chain grants, so the listing would pin nothing',
    )
    // Named as written, matched as folded; and the apex of a wildcard is not under it.
    expect(decode([[corp]], { 'API.Example.com.': ['10.0.0.1'] })).toMatchObject({ kind: 'ungranted-address-host', host: 'API.Example.com.' })
    expect(decode([[corp]], { 'corp.example': ['10.0.0.1'] })).toMatchObject({ kind: 'ungranted-address-host' })
    // A chain's granted set is the intersection over its links: an onward link that narrows
    // away the host leaves that chain granting nothing for it.
    const narrowed = delegate(node.priv, {
      audience: operator.pub,
      ownerId: operator.pub,
      abilities: ['reach'],
      expiresAt: EXPIRES,
      hosts: ['other.example.com'],
      subject: { moduleCid: moduleCid.toString() },
    })
    expect(decode([[link, narrowed]], { 'api.example.com': ['10.0.0.1'] })).toMatchObject({ kind: 'ungranted-address-host' })
    // A malformed key is named for that first, even when another key is ungranted.
    expect(decode([[link]], { 'api.crop.example': ['10.0.0.1'], '*.corp.example': ['10.0.0.1'] })).toMatchObject({
      kind: 'bad-address-host',
      host: '*.corp.example',
    })
  })

  it('agrees with the wire about every link edit: refused in a frame exactly when refused in the file', () => {
    const edits: readonly [string, (one: { [k: string]: unknown }) => void][] = [
      ['unedited', () => {}],
      ['hosts unsorted', (one) => void (one['hosts'] = ['b.example.com', 'a.example.com'])],
      ['an upper-case host', (one) => void (one['hosts'] = ['API.example.com'])],
      ['subject with both keys', (one) => void (one['subject'] = { moduleCid: moduleCid.toString(), publisher: node.pub })],
      ['an unknown ability', (one) => void (one['abilities'] = ['reach', 'fetch'])],
      ['reach edited out under hosts', (one) => void (one['abilities'] = ['execute'])],
      ['expiresAt not a number', (one) => void (one['expiresAt'] = 'soon')],
    ]
    for (const [name, edit] of edits) {
      const edited: { [k: string]: unknown } = { ...link }
      edit(edited)
      const frame = encodeRequest({
        kind: 'exec',
        task: { moduleCid, inputCid: moduleCid, partitionIndex: 0, partitionCount: 1, label: 'public' },
        capability: [link],
      }) as { [k: string]: CanonicalValue }
      const wire = parseRequest({ ...frame, capability: [edited as CanonicalValue] }) === null ? 'refused' : 'admitted'
      const file = decodeReachGrantsFile(fileOf({ operatorKey: operator.pub, chains: [[edited]] })).ok ? 'admitted' : 'refused'
      expect(`${name}: file ${file}`).toBe(`${name}: file ${wire}`)
    }
  })

  it('describes every failure in one line naming the field', () => {
    const lines: readonly [ReachGrantsFileFailure, string][] = [
      [{ kind: 'not-json', detail: 'x' }, 'is not JSON: x'],
      [{ kind: 'not-an-object' }, 'is not a JSON object'],
      [{ kind: 'unknown-field', field: 'adresses' }, 'unknown field "adresses"'],
      [{ kind: 'bad-operator-key' }, 'operatorKey'],
      [{ kind: 'chains-not-an-array' }, 'chains is not an array'],
      [{ kind: 'chain-not-an-array', chain: 2 }, 'chains[2]'],
      [{ kind: 'empty-chain', chain: 3 }, 'chains[3] holds no links'],
      [{ kind: 'bad-link', chain: 1, link: 4 }, 'chains[1][4]'],
      [{ kind: 'addresses-not-an-object' }, 'addresses is not an object'],
      [{ kind: 'bad-address-list', host: 'h.example' }, 'addresses["h.example"]'],
    ]
    for (const [failure, part] of lines) expect(describeReachGrantsFileFailure(failure)).toContain(part)
  })
})

/**
 * 47-GAPS B37, 47.2-04 — an `exec` failure says whose condition ended it, as a typed key.
 *
 * `ExecutionOutcome`'s failure arm carries an optional `failure: 'task' | 'node'` since
 * 47.2-03. These cases read the key across the codec. The decode rule follows the `standing`
 * precedent above: `'task'` and `'node'` are read, and anything else, or no key, reads as
 * absent. It is never refused (a later value must not cost an old requestor the reason) and
 * never read as `'node'` (garbage must not buy a verdict that blames nobody).
 */
describe('47-GAPS B37 — an exec failure carries its failure kind over the wire', () => {
  it('round-trips an exec failure filed against the node', () => {
    const response = { kind: 'exec', outcome: { ok: false, reason: 'r', failure: 'node' } } as const
    expect(parseResponse(encodeResponse(response))).toStrictEqual(response)
  })

  it('round-trips an exec failure filed against the task', () => {
    const response = { kind: 'exec', outcome: { ok: false, reason: 'r', failure: 'task' } } as const
    expect(parseResponse(encodeResponse(response))).toStrictEqual(response)
  })

  it('encodes no failure key for an exec failure that has none, and decodes none', () => {
    const response = { kind: 'exec', outcome: { ok: false, reason: 'r' } } as const
    const encoded = encodeResponse(response) as Record<string, CanonicalValue>
    expect('failure' in encoded).toBe(false)
    expect(parseResponse(encoded)).toStrictEqual(response)
  })
})

/**
 * 47-GAPS B37, 47.2-04, R5 — a frame from a peer built before the key decodes as it did.
 *
 * Read through the same `asRecord` an old parser uses, so these are also the reading an old
 * requestor makes of a new frame: a key it does not know is a key it does not read.
 */
describe('47-GAPS B37 — an exec failure frame without a recognised kind reads as before', () => {
  it('decodes an exec failure frame with no failure key to the reason alone', () => {
    const frame = { kind: 'exec', ok: false, reason: 'trapped' } as CanonicalValue
    expect(parseResponse(frame)).toStrictEqual({ kind: 'exec', outcome: { ok: false, reason: 'trapped' } })
  })

  it('reads an unrecognised exec failure kind as absent, never refused and never as node', () => {
    for (const failure of ['sender', 7, 'NODE', null] as const) {
      const frame = { kind: 'exec', ok: false, reason: 'trapped', failure } as CanonicalValue
      expect(parseResponse(frame)).toStrictEqual({ kind: 'exec', outcome: { ok: false, reason: 'trapped' } })
    }
  })

  it('decodes an exec failure frame carrying an unrelated extra key exactly as without it', () => {
    const frame = { kind: 'exec', ok: false, reason: 'trapped', hint: 'later' } as CanonicalValue
    expect(parseResponse(frame)).toStrictEqual({ kind: 'exec', outcome: { ok: false, reason: 'trapped' } })
  })
})
