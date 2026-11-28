import { ed25519 } from '@noble/curves/ed25519.js'
import { SignedNameResolver, signName, toHex } from '@o2/core'
import type { EgressManifest } from '@o2/net'
import { describe, expect, it } from 'vitest'
import { DEFAULT_FORM, format, recordOf, validity } from '../demo/surfaces/byo.ts'
import type { ByoForm, ByoState } from '../demo/surfaces/byo.ts'
import { KERNEL_RECORD } from '@o2/demo'
import { REGIONS } from './demo-regions.ts'
import { nameRecordFromTab } from './tab-api.ts'
import type { TabJobReport } from './tab-api.ts'

/**
 * The bring-your-own formatter, exercised with **no DOM and no node** — and specifically at
 * the arm that carried a false sentence for as long as it existed.
 *
 * ## What this file is for
 *
 * `demo-byo.e2e.test.ts` drives this surface through a real fabric and reads Y10 in two
 * states: a run where every shard agreed, and a run where every shard was **refused** for
 * provenance. Neither is the state that broke.
 *
 * The state that broke is the third one: **`failures` empty AND shards unplaced.** It is a
 * real state of the fabric — `owner-domain-tabs.e2e.test.ts` produced it on an unplanted tree
 * on its first run, printing `No refusals: every shard reached agreement.` beside ten
 * `no agreement` shards, and reproduced it at eight under a deliberate plant. It is also a
 * state a healthy fixture does not produce to order, which is `pi-surface.node.test.ts`'s
 * stated reason for existing one file over: *"a real state of the fabric that a healthy
 * two-tab fixture does not produce to order."*
 *
 * So the reading is taken where it can be taken deterministically — over the pure function,
 * in the `node` project where `document` and `window` do not exist. If `format` ever grows a
 * DOM reference this file stops loading.
 *
 * ## Why an empty `failures` list is CORRECT here, and the sentence still was not
 *
 * `TabJobReport.failures` is filled from `VerificationResult`'s `disagreed` and `insufficient`
 * arms. A shard that was never placed reaches neither — there is no executor to have refused
 * it — so the list is legitimately empty. The old copy read empty-as-universal-success and
 * asserted a fact Y10 does not read. UI-SPEC section 4's amendment states the rule the fix
 * follows: a region's absence copy may describe only what that region reads.
 *
 * ## Watched red before it was trusted
 *
 * The retracted sentence was planted back into `demo-regions.ts` and the first case below
 * failed with, verbatim: *"expected 'No refusals: every shard reached agre…' not to contain
 * 'every shard reached agreement'"*. Restored by the inverse of that edit and verified
 * `cmp`-identical against a snapshot taken immediately before the plant.
 *
 * Note which assertion carried it. `toBe(NO_REFUSALS)` reads the copy out of `REGIONS`, so it
 * would have passed against the planted sentence too — a guard that follows whatever the
 * registry says cannot catch the registry being wrong. The `not.toContain` line is the one
 * that names the defect, and it is written against the false claim rather than against the
 * current string for exactly that reason.
 */

/** A manifest shaped like the sovereign runs this surface is the one path for. */
function manifest(): EgressManifest {
  return {
    entries: [],
    totalBytes: 0,
    violations: [],
    registeredSovereign: 8,
  } as unknown as EgressManifest
}

/**
 * A report in which nothing was placed: no shard agreed, and **no node refused anything**.
 *
 * Every field is what the fabric actually returns in that state rather than a convenient
 * blank. `partitions` is `-1` per shard because `main.ts` maps a shard that did not agree to
 * the sentinel; `replicas` is `0` for the same reason and is *no agreement*, not a count;
 * `verificationMultiplier` is `0` because `useful` was zero.
 */
function unplaced(shards: number): TabJobReport {
  return {
    complete: false,
    partitions: Array.from({ length: shards }, () => -1),
    agreeing: Array.from({ length: shards }, () => []),
    replicas: Array.from({ length: shards }, () => 0),
    statuses: Array.from({ length: shards }, () => 'insufficient'),
    verificationMultiplier: 0,
    fetched: 0,
    rejected: 0,
    egress: manifest(),
    failures: [],
    attestation: {
      description:
        'this shard is unplaceable rather than agreed, so there is no agreement to attest',
    },
  } as unknown as TabJobReport
}

/** The same shape, fully agreed — the arm whose sentence is unchanged by the amendment. */
function agreed(shards: number): TabJobReport {
  return {
    ...unplaced(shards),
    complete: true,
    partitions: Array.from({ length: shards }, (_, i) => i),
    agreeing: Array.from({ length: shards }, () => ['peer-a', 'peer-b']),
    replicas: Array.from({ length: shards }, () => 2),
    statuses: Array.from({ length: shards }, () => 'agreed'),
    verificationMultiplier: 2,
  } as unknown as TabJobReport
}

function copyFor(id: string, state: 'unavailable'): string {
  const found = REGIONS.find((region) => region.id === id)?.absence?.[state]
  if (found === undefined) throw new Error(`${id} holds no "${state}" copy`)
  return found
}

const NO_REFUSALS = copyFor('byo/failures', 'unavailable')
const NO_PLACEMENT = copyFor('byo/agreeing', 'unavailable')

describe('Y10 — the refusals reading never claims another region’s fact', () => {
  it('says there were no refusals, and does NOT say every shard agreed, when nothing was placed', () => {
    const { regions } = format({ report: unplaced(8), sovereign: { ownerId: 'owner-hex' } })

    // The claim, stated as the thing that was false rather than as the string that is now
    // true: whatever this sentence says, it must not assert agreement on a run that had none.
    expect(regions['byo/failures']).not.toContain('every shard reached agreement')
    expect(regions['byo/failures']).toBe(NO_REFUSALS)

    // And the render is internally consistent, which is the property that was violated: two
    // regions of one render said opposite things about the same eight shards.
    expect(regions['byo/agreeing']).toBe(NO_PLACEMENT)
    expect(regions['byo/complete']).toBe('false')
    for (let i = 0; i < 8; i += 1) expect(regions['byo/replicas']).toContain(`shard ${String(i)}: no agreement`)
  })

  it('says the same thing when every shard DID agree — the sentence is about refusals either way', () => {
    // The amendment must not have bought honesty in one arm by making the other arm wrong.
    // Y10's answer is identical in both, because Y10's question is identical in both.
    const { regions } = format({ report: agreed(8), sovereign: null })
    expect(regions['byo/failures']).toBe(NO_REFUSALS)
    expect(regions['byo/agreeing']).not.toBe(NO_PLACEMENT)
    expect(regions['byo/complete']).toBe('true')
  })

  it('renders refusals verbatim rather than the absence copy when there are any', () => {
    // The absence arm must not be able to swallow a real refusal — the failure mode opposite
    // to the one this file is about.
    const report = {
      ...unplaced(2),
      failures: [{ nodeId: 'peer-a', reason: 'not a pinned trust anchor' }],
    } as unknown as TabJobReport
    const { regions } = format({ report, sovereign: null })
    expect(regions['byo/failures']).toBe('peer-a: not a pinned trust anchor')
  })
})

/**
 * 47-GAPS A20. A job whose shards are all `network-attested` is `complete: true` with every
 * per-shard vector at its not-agreed sentinel. Before `statuses`, this surface rendered it as
 * `no agreement` on every row, the no-placement sentence, and `Every shard agreed: true`.
 */
describe('A20 — a network-attested shard is rendered as such, never as a failure or as agreed', () => {
  function networkAttestedRun(shards: number): TabJobReport {
    return {
      ...unplaced(shards),
      complete: true,
      statuses: Array.from({ length: shards }, () => 'network-attested'),
      verificationMultiplier: 1,
    } as unknown as TabJobReport
  }

  it('names the class on the partition, replica and placement rows, and never says agreed', () => {
    const { regions, text } = format({ report: networkAttestedRun(4), sovereign: null })
    for (const id of ['byo/partitions', 'byo/replicas', 'byo/agreeing']) {
      const rows = (regions[id] ?? '').split('\n')
      expect(rows, id).toHaveLength(4)
      for (const row of rows) {
        expect(row, id).toContain('network-attested')
        expect(row, id).not.toContain('no agreement')
      }
    }
    expect(regions['byo/agreeing']).not.toBe(NO_PLACEMENT)
    // Not Y10's absence copy: it says no node declined a shard, and an earlier attempt at a
    // network-attested shard may have been declined without appearing in `failures`.
    expect(regions['byo/failures']).not.toBe(NO_REFUSALS)
    expect(regions['byo/failures']).toContain('any node that declined it first is not reported here')
    expect(text.join('\n')).not.toContain('Every shard agreed')
    expect(text.join('\n')).toContain('Every shard answered: true (network-attested shards were not compared)')
  })

  it('leaves an agreed job and an unplaced job exactly as they were', () => {
    expect(format({ report: agreed(2), sovereign: null }).text.join('\n')).toContain('Every shard agreed: true')
    const unplacedRegions = format({ report: unplaced(2), sovereign: null }).regions
    expect(unplacedRegions['byo/partitions']).toBe('shard 0: no agreement\nshard 1: no agreement')
    expect(unplacedRegions['byo/agreeing']).toBe(NO_PLACEMENT)
  })
})

/**
 * Task #4 — the warrant survives the trip through the DOM, or the demo refuses its own module.
 *
 * `readByoForm` in `index.html` rebuilds the form out of its `<input>` elements, so any value
 * that is not an input is gone by the time `recordOf` sees it. When this bundle's records
 * became delegated on 2026-08-21 that silently dropped the delegation, and the e2e gate
 * reported `untrusted-signer` naming the delegate on six files — a refusal that reads exactly
 * like an attack and was in fact the page forgetting its own paperwork.
 */
describe('#4 — recordOf recovers the delegation the form cannot carry', () => {
  it('attaches this bundle’s warrant to a record signed by the key it authorises', () => {
    const record = recordOf(DEFAULT_FORM)

    expect(KERNEL_RECORD.delegation, 'the fixture is pointless if the bundle is undelegated')
      .toBeDefined()
    expect(record.delegation).toEqual(KERNEL_RECORD.delegation)
    expect(record.signer).toBe(KERNEL_RECORD.delegation?.delegate)
  })

  it('attaches nothing to a record signed by anyone else', () => {
    // The narrowing that keeps this honest. Attaching the warrant to a foreign record would
    // not open a hole — `accept` answers `delegation-mismatch` — but it would be this page
    // claiming to know something about a record it has never seen.
    const foreign = recordOf({ ...DEFAULT_FORM, signer: 'a'.repeat(64) })

    expect(foreign.delegation).toBeUndefined()
    expect('delegation' in foreign).toBe(false)
  })

})

/**
 * 47-GAPS A21. The form could not express a declaring record: `recordOf` built nine fields and
 * dropped `wantsNetworkReach` and `wantedHosts`, so a declaring record entered there was refused
 * as `bad-signature` by every executor. The page pins an anchor whose private half nobody holds,
 * so this lane signs with a fixture key and pins it, then reads the record exactly as `runJob`
 * does: `nameRecordFromTab`, then `SignedNameResolver.accept`.
 */
describe('A21 — the bring-your-own form carries a reach declaration into the signed record', () => {
  // Seed 54: distinct from every other fixture key in the repository (the list in
  // demo-byo.e2e.test.ts ends at 53), so a mixed-up key reads untrusted-signer, not a pass.
  const priv = new Uint8Array(32).fill(54)
  const pub = toHex(ed25519.getPublicKey(priv))
  const NOW = 1_800_000_000_000
  const signed = signName(priv, {
    name: 'byo-reacher',
    cid: KERNEL_RECORD.cid,
    version: 1,
    expiresAt: NOW + 60_000,
    wantsNetworkReach: true,
    wantedHosts: ['*.cdn.example.org', 'api.example.org'],
  })
  const form = (overrides: Partial<ByoForm> = {}): ByoForm => ({
    ...DEFAULT_FORM,
    name: signed.name,
    cid: signed.cid.toString(),
    moduleCid: signed.cid.toString(),
    version: String(signed.version),
    expiresAt: String(signed.expiresAt),
    signer: signed.signer,
    signature: signed.signature,
    wantsNetworkReach: true,
    wantedHosts: '*.cdn.example.org, api.example.org',
    ...overrides,
  })
  const verdictOf = (entered: ByoForm): string => {
    const decoded = nameRecordFromTab(recordOf(entered))
    if (decoded === null) return 'decoder refused'
    const verdict = new SignedNameResolver([pub]).accept(decoded, NOW)
    return verdict.ok ? 'accepted' : verdict.failure.kind
  }

  it('accepts a declaring record entered through the form, as declaring', () => {
    expect(validity(form())).toEqual({ ok: true })
    const record = recordOf(form())
    expect(record.wantsNetworkReach).toBe(true)
    expect(record.wantedHosts).toEqual(['*.cdn.example.org', 'api.example.org'])
    expect(verdictOf(form())).toBe('accepted')
    // One space or a newline separates entries as well as a comma does.
    expect(verdictOf(form({ wantedHosts: '*.cdn.example.org\napi.example.org' }))).toBe('accepted')
  })

  it('refuses, by name and before dispatch, a list that is not canonical or has no declaration', () => {
    const reordered = validity(form({ wantedHosts: 'api.example.org, *.cdn.example.org' }))
    expect(reordered.ok).toBe(false)
    if (!reordered.ok) {
      expect(reordered.missing).toEqual(['wanted hosts'])
      expect(reordered.reason).toContain('not in canonical form')
      expect(reordered.reason).not.toMatch(/\d/)
    }
    const upper = validity(form({ wantedHosts: 'API.example.org' }))
    expect(upper.ok).toBe(false)
    const undeclared = validity(form({ wantsNetworkReach: false }))
    expect(undeclared.ok).toBe(false)
    if (!undeclared.ok) {
      expect(undeclared.missing).toEqual(['wanted hosts'])
      expect(undeclared.reason).toContain('does not declare network reach')
      expect(undeclared.reason).not.toMatch(/\d/)
    }
  })

  it('leaves a record that declares nothing exactly as it was, with no reach key', () => {
    const plain = recordOf(DEFAULT_FORM)
    expect('wantsNetworkReach' in plain).toBe(false)
    expect('wantedHosts' in plain).toBe(false)
    // Declaring with no host list is a shape a signer may produce, and the form allows it.
    const bare = signName(priv, { name: 'bare', cid: KERNEL_RECORD.cid, version: 1, expiresAt: NOW + 60_000, wantsNetworkReach: true })
    const entered = form({ name: 'bare', signature: bare.signature, wantedHosts: '' })
    expect(validity(entered)).toEqual({ ok: true })
    expect('wantedHosts' in recordOf(entered)).toBe(false)
    expect(verdictOf(entered)).toBe('accepted')
  })

  it('reads the pre-fix form as the refusal A21 recorded', () => {
    // The record as the form built it before A21: both reach fields dropped. The signature
    // covers them, so the record is refused as bad-signature rather than run as non-declaring.
    const { wantsNetworkReach: _w, wantedHosts: _h, ...stripped } = recordOf(form())
    const decoded = nameRecordFromTab(stripped)
    expect(decoded).not.toBeNull()
    const verdict = new SignedNameResolver([pub]).accept(decoded as NonNullable<typeof decoded>, NOW)
    expect(verdict.ok ? 'accepted' : verdict.failure.kind).toBe('bad-signature')
  })
})
