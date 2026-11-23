/**
 * CAP-01's serving-side gate — a node refuses a task whole when its module declares
 * network reach and the task is dispatched against sovereign data, before
 * `inner.execute` is ever called.
 *
 * `naming.ts`'s `NameRecord.wantsNetworkReach` (Phase 46, plan 01) and its wire form
 * in `protocol.ts` (plan 02) already carry a publisher's signed wish for network
 * reach end to end, from signature to the serving node's own `Task`. Nothing had,
 * until this module, read that field and turned it into a refusal. This is that
 * read.
 *
 * **Composition: the third adapter, between `guardSovereignty` and
 * `guardModuleProvenance`.** Both node factories build the same shape —
 * `fabric-node.ts:2929` and `browser-node.ts:2532` —
 * `guardSovereignty(guardNetworkReach(provenance(abi)), sovereignty)`, where
 * `provenance` is each factory's own closure over `guardModuleProvenance` (or the
 * identity function on a `runs-unsigned-artifacts` node). `guardSovereignty` stays
 * outermost and `provenance` stays innermost, unchanged from before this phase; this
 * guard sits between them.
 *
 * **Why inside `guardSovereignty` and not outside it.** A refusal about the (module,
 * data) pair only means something on the node that is the right node for that data
 * in the first place — and `guardSovereignty` is what has already established that,
 * by the time this guard runs. Running this guard on a node that is not even cleared
 * for the owner would refuse for the wrong reason, or not refuse at all if the
 * sovereignty check had not yet ruled the task out.
 *
 * **Why a separate adapter and not a branch inside `guardModuleProvenance` after
 * `accept()` succeeds.** This check must still apply when `provenance` is the
 * identity wrapper a `runs-unsigned-artifacts` node substitutes for
 * `guardModuleProvenance` — a branch living inside that guard would vanish along
 * with it on exactly the node shape Plan 05's composition tests exercise. A separate
 * adapter composes onto both node shapes unchanged; a branch inside `provenance`
 * would only compose onto one of them.
 *
 * **Reading `task.moduleRecord.wantsNetworkReach` before it is verified is
 * safe only because this guard refuses and never grants.** Nothing below calls
 * `provenance.resolver.accept` or any other verification — it reads a field off
 * whatever record the dispatcher attached to the task, unverified, and acts on it.
 * A forged declaration refuses its own forger, and lying in it wins nothing, because
 * the only thing a lie can produce on this path is an extra refusal of the task the
 * liar dispatched. The moment a grant decision exists that reads this same field,
 * this ordering argument stops holding, and
 * a grant must never be made at a point that reads an unverified record
 * — a grant is exactly the direction in which an unverified read can be turned into
 * a bypass, and refusal is the one direction in which it cannot.
 *
 * **That grant decision now exists (CAP-02, plan 47-13), and it honours the argument
 * above by where it sits, not by anything in this file.** `reach-grant.ts`'s
 * `grantNetworkReach` is composed INSIDE `guardModuleProvenance` on the signed branch
 * of each factory's `provenance` ternary, so it reads the field only from a record the
 * resolver has accepted and whose CID matches the task. This guard still reads the
 * unverified field, still only refuses, and is unchanged. On a node that runs unsigned
 * artifacts the ternary composes `refuseDeclaredReach` instead, which refuses every
 * declaring task, so no grant is reachable there. The refusal arms below beyond the
 * first are the grant adapter's; they live in this union so one exhaustive pair of
 * describe functions covers every network-reach refusal a node can give.
 *
 * The ordering is the entire "before instantiation" claim, restated for this
 * guard's own subject: `inner.execute` for a real `WasmExecutor` is what reaches
 * `WebAssembly.instantiate`, and this function never reaches that line when it
 * refuses — the check happens first, unconditionally, with no code path that calls
 * `inner.execute` before the check completes.
 *
 * Pure module: no platform imports, so it lives in `@o2/core`.
 */

import type { ExecutionOutcome, Executor, Task } from '../ports.ts'
import { describeGuestFetchRefusal } from './guest-fetch.ts'

/**
 * Why a node that verifies modules still cannot grant reach: it was given no reach grants,
 * it runs unsigned artifacts (so there is no verified record to grant from), it holds no
 * certificate and so signs nothing a requestor could name it by, or (47-REVIEW WR-01) it keeps
 * no durable sovereign set, so it cannot refuse a sovereign input a requestor relabelled
 * `public`, and a fetch would carry that input to a third-party host. A capability mismatch,
 * named.
 */
export type ReachNotOfferedWhy = 'no-reach-grants' | 'unsigned-artifacts' | 'holds-no-certificate' | 'forgets-sovereignty'

/** Why a task was refused for the module's declared reach. */
export type NetworkReachRefusal =
  | {
      readonly kind: 'declared-against-sovereign'
      readonly moduleCid: string
      readonly label: 'sovereign'
    }
  /** CAP-02: a grant applies only to a task labelled public; an absent label is never public. */
  | { readonly kind: 'not-public'; readonly moduleCid: string; readonly label: 'sovereign' | 'absent' }
  /** CAP-02: this node offers no network reach at all. */
  | { readonly kind: 'reach-not-offered'; readonly moduleCid: string; readonly why: ReachNotOfferedWhy }
  /**
   * CAP-02: no configured chain grants this module a non-empty effective set. `reasons` are
   * the operator's (one per chain) and never reach the requestor.
   */
  | {
      readonly kind: 'not-granted'
      readonly moduleCid: string
      readonly nodeId: string
      readonly reasons: readonly string[]
    }

/** `text` with every character outside printable ASCII replaced by `?`. */
export function printableAscii(text: string): string {
  return text.replace(/[^\x20-\x7e]/g, '?')
}

const NOT_OFFERED: Readonly<Record<ReachNotOfferedWhy, string>> = {
  'no-reach-grants': 'it was configured with no reach grants',
  'unsigned-artifacts': 'it runs unsigned artifacts, so it has no verified record to grant from',
  'holds-no-certificate': 'it holds no certificate, so a requestor could not name what it fetched',
  'forgets-sovereignty': 'it keeps no durable sovereign set, so it cannot tell a sovereign input relabelled public',
}

/**
 * What the requestor reads. Exhaustive by construction, with no `default` arm — the shape
 * `describeModuleRefusal` already uses, so a new variant is a compile error rather than a
 * silent fallthrough into wording nobody wrote.
 *
 * The `not-granted` arm says only that reach was not granted, so the text is no oracle for
 * the operator's grants: it names no host, no delegation and no key. **It is byte-identical
 * to what a requestor reads when the fetch service refuses a host the grant does not cover**
 * (47-GAPS B12, closed by 47-17): the fetch service's reason, `network reach not granted on
 * <node>`, reaches the requestor through the kernel's `refused-by-node: ` prefix, so this arm
 * builds its text through that same `describeGuestFetchRefusal` arm. Without it, the prefix
 * alone told a requestor whether a grant existed for the module: no chain or an expired one
 * read bare, a chain over the module that missed the host read prefixed. Which of these it
 * was is the operator's to read, in the reach log. Every arm added by CAP-02 is ASCII-only,
 * because the egress tap scans a reply byte for byte against registered payloads.
 */
export function describeNetworkReachRefusal(refusal: NetworkReachRefusal): string {
  switch (refusal.kind) {
    case 'declared-against-sovereign':
      return `module ${refusal.moduleCid} declares network reach (wantsNetworkReach), and the task is labelled sovereign — a module that wants the internet cannot run against sovereign data`
    case 'not-public':
      return (
        `module ${printableAscii(refusal.moduleCid)} declares network reach, and the task is ` +
        (refusal.label === 'absent' ? 'not labelled' : 'labelled sovereign') +
        ': network reach is granted only to a task labelled public'
      )
    case 'reach-not-offered':
      return (
        `module ${printableAscii(refusal.moduleCid)} declares network reach, and this node does not offer it ` +
        `(${refusal.why}: ${NOT_OFFERED[refusal.why]}): capability mismatch`
      )
    case 'not-granted':
      return describeGuestFetchRefusal({
        kind: 'refused-by-node',
        reason: `network reach not granted on ${printableAscii(refusal.nodeId)}`,
      })
  }
}

/**
 * What the operator's reach log reads: the arm, the module and, for `not-granted`, every
 * chain's own reason (which chain, which link, which host). Exhaustive, no `default` arm,
 * ASCII-only.
 */
export function describeNetworkReachRefusalForOperator(refusal: NetworkReachRefusal): string {
  const head = `reach refused (${refusal.kind}) module=${printableAscii(refusal.moduleCid)}`
  switch (refusal.kind) {
    case 'declared-against-sovereign':
      return `${head} label=sovereign`
    case 'not-public':
      return `${head} label=${refusal.label}`
    case 'reach-not-offered':
      return `${head} why=${refusal.why}`
    case 'not-granted':
      return `${head} node=${printableAscii(refusal.nodeId)}: ${refusal.reasons.map(printableAscii).join('; ')}`
  }
}

/**
 * Wrap `inner` so a task is refused whole, before `inner.execute` runs, exactly when
 * its module declares network reach and its label is sovereign.
 *
 * A no-op in every other case: public label with a declaring module, sovereign
 * label with a non-declaring or absent module record, and a task with no label at
 * all all reach `inner.execute` unchanged. There is no config parameter — the rule
 * reads only fields the dispatcher supplied on `task` itself.
 */
export function guardNetworkReach(inner: Executor): Executor {
  return {
    nodeId: inner.nodeId,
    async execute(task: Task): Promise<ExecutionOutcome> {
      if (task.label === 'sovereign' && task.moduleRecord?.wantsNetworkReach === true) {
        const refusal: NetworkReachRefusal = {
          kind: 'declared-against-sovereign',
          moduleCid: task.moduleCid.toString(),
          label: 'sovereign',
        }
        return { ok: false, reason: `network reach refused on ${inner.nodeId}: ${describeNetworkReachRefusal(refusal)}` }
      }
      return inner.execute(task)
    },
  }
}
