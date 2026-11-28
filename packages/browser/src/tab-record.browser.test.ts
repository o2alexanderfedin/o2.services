import { MemoryBlockstore, SignedNameResolver, publicNodes, signName, submitJob } from '@o2/core'
import type { ExecutionOutcome, Executor, JobSpec, NameRecord, Task } from '@o2/core'
import { CID } from 'multiformats/cid'
import { describe, expect, it } from 'vitest'
import { nameRecordFromTab } from './tab-api.ts'
import type { TabNameRecord } from './tab-api.ts'

/**
 * 47-GAPS A10 - a module's reach declaration crosses into a tab and is read there as declared.
 *
 * `TabNameRecord` carried neither `wantsNetworkReach` nor `wantedHosts`, and the page's
 * field-by-field rebuild dropped both. Both are inside the signature (`payloadOf` in
 * `@o2/core`'s `naming.ts`), so a declaring record arrived as one that no longer matched it.
 * The page now reads the record through `nameRecordFromTab`, which is `decodeNameRecord`.
 *
 * Each case takes the record across a real `structuredClone`, the boundary `page.evaluate`
 * applies, in the shape the e2e harnesses build (`{ ...record, cid: record.cid.toString() }`).
 * Then it asks the two questions that decide what happens to a job: does the resolver every
 * executor runs accept it, and does `submitJob` classify it as declaring.
 */

const MODULE_CID = CID.parse('bafyreidykglsfhoixmivffc5uwhcgshx4j465xwqntbmu43nb2dzqwfvae')
const PUBLISHER = new Uint8Array(32).fill(0x4a)
const NOW = Date.now()

const REACHING = signName(PUBLISHER, {
  name: 'reacher',
  cid: MODULE_CID,
  version: 1,
  expiresAt: NOW + 3_600_000,
  wantsNetworkReach: true,
  wantedHosts: ['api.example.com', '*.cdn.example.org'],
})
const PLAIN = signName(PUBLISHER, { name: 'reacher', cid: MODULE_CID, version: 1, expiresAt: NOW + 3_600_000 })

/** The record as a harness hands it to `page.evaluate`, after the clone that call applies. */
function acrossTheBoundary(record: NameRecord): TabNameRecord {
  return structuredClone({ ...record, cid: record.cid.toString() } as TabNameRecord)
}

/** An executor that answers every shard, as `submit.test.ts`'s `honest` does. */
function honest(nodeId: string): Executor {
  return {
    nodeId,
    async execute(task: Task): Promise<ExecutionOutcome> {
      return {
        ok: true,
        output: { shard: task.partitionIndex },
        fuelUsed: 100,
        execMs: 0,
        hostCalls: 0,
        peakMemoryPages: 0,
        attestation: 'signed-by-nobody',
      }
    },
  }
}

function specFor(record: NameRecord): JobSpec {
  const executors = ['a', 'b', 'c'].map(honest)
  return {
    moduleCid: MODULE_CID,
    moduleRecord: record,
    shards: [{ value: { n: 0 }, label: 'public' }],
    executors,
    nodes: publicNodes(executors),
    redundancy: 3,
    onQuorumShortfall: 'runs-at-available-redundancy',
  }
}

describe('47-GAPS A10 - a TabNameRecord carries the reach declaration, signed and verified', () => {
  it('reads a declaring record back as declaring: the resolver accepts it and submitJob returns network-attested', async () => {
    // The precondition, asserted: the signed record holds both fields, in canonical order.
    expect(REACHING.wantsNetworkReach).toBe(true)
    expect(REACHING.wantedHosts).toEqual(['*.cdn.example.org', 'api.example.com'])

    const read = nameRecordFromTab(acrossTheBoundary(REACHING))
    expect(read).not.toBeNull()
    if (read === null) return
    expect(read.wantsNetworkReach).toBe(true)
    expect(read.wantedHosts).toEqual(REACHING.wantedHosts)
    expect(read.cid.equals(MODULE_CID)).toBe(true)
    expect(new SignedNameResolver([REACHING.signer]).accept(read, Date.now())).toEqual({ ok: true, cid: MODULE_CID })

    const reaching = await submitJob(specFor(read), new MemoryBlockstore(), { checkpoints: 'checkpoints-nothing' })
    expect(reaching.ok).toBe(true)
    if (!reaching.ok) return
    expect(reaching.job.shards.map((shard) => shard.verification.status)).toEqual(['network-attested'])

    // The paired control: the same publisher, module and name, not declaring. The only fact
    // that differs is the declaration, and the class follows it.
    const plain = nameRecordFromTab(acrossTheBoundary(PLAIN))
    expect(plain).not.toBeNull()
    if (plain === null) return
    expect(plain.wantsNetworkReach).toBeUndefined()
    expect(new SignedNameResolver([PLAIN.signer]).accept(plain, Date.now()).ok).toBe(true)
    const control = await submitJob(specFor(plain), new MemoryBlockstore(), { checkpoints: 'checkpoints-nothing' })
    expect(control.ok).toBe(true)
    if (!control.ok) return
    expect(control.job.shards.map((shard) => shard.verification.status)).toEqual(['agreed'])
  })

  it('refuses a declaring record whose declaration was stripped on the way, as bad-signature', () => {
    // What the page did before A10, run rather than read from the code: both reach fields
    // gone, every other field intact. Fail-closed wherever a signature is checked.
    const { wantsNetworkReach: _reach, wantedHosts: _hosts, ...stripped } = acrossTheBoundary(REACHING)
    const read = nameRecordFromTab(stripped)
    expect(read).not.toBeNull()
    if (read === null) return
    const verdict = new SignedNameResolver([REACHING.signer]).accept(read, Date.now())
    expect(verdict.ok).toBe(false)
    expect(verdict.ok ? null : verdict.failure.kind).toBe('bad-signature')
  })

  it('refuses a host list that is not canonical, and a host list without the declaration, rather than repairing either', () => {
    const sent = acrossTheBoundary(REACHING)
    // Reordered: the same set, a different payload from the one signed.
    expect(nameRecordFromTab({ ...sent, wantedHosts: [...(sent.wantedHosts ?? [])].reverse() })).toBeNull()
    // Hosts without `wantsNetworkReach: true`.
    const { wantsNetworkReach: _reach, ...hostsOnly } = sent
    expect(nameRecordFromTab(hostsOnly)).toBeNull()
    // The unmodified record decodes, so the two nulls above are about the field, not the record.
    expect(nameRecordFromTab(sent)).not.toBeNull()
  })
})
