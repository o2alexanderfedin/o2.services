/**
 * CAP-02 - the grant decision: whether this node lets a task's verified module reach the
 * HTTPS hosts it declares, and on what scope.
 *
 * ## Where it sits, and why that is the whole security argument
 *
 * `network-reach-guard.ts` reads `wantsNetworkReach` off a record nobody has verified yet, and
 * its docblock says that is safe only while the read can produce nothing but a refusal: "the
 * moment a grant decision exists that reads this same field, this ordering argument stops
 * holding". This module is that grant decision, so it is composed where the argument does
 * hold: **inside** `guardModuleProvenance`, on the signed branch of each factory's
 * `provenance` ternary. By the time {@link grantNetworkReach}'s `execute` runs, the record has
 * been accepted against a pinned anchor and its CID equals the task's. A grant is never
 * decided from an unverified record.
 *
 * On a node that runs unsigned artifacts, `provenance` is not a guard at all, so there is no
 * verified record to grant from. That branch composes {@link refuseDeclaredReach} instead: a
 * declaring task is refused by name, and no grant code is reachable from it.
 *
 * ## The locked rulings carried here (47-CONTEXT.md, owner decisions at plan time)
 *
 * - A grant applies only when `task.label === 'public'`. An absent label is never public.
 * - A reach chain is checked by `verifyChain` with `ownerKey` and `ownerId` both the operator's
 *   key hex, `audience` this node's key, and ability `'reach'`.
 * - Every link carries `hosts`, and the granted set is the intersection over all links, so an
 *   onward link can narrow and never widen.
 * - Link 0 names a subject, and every link that names one must match the verified record:
 *   `{ moduleCid }` equal to the task's CID string, or `{ publisher }` equal to
 *   `record.delegation?.root ?? record.signer`. An onward link may narrow by subject.
 * - The effective reach is the declared patterns matched together with the granted ones. A
 *   declaring task whose effective set is empty is refused before it runs.
 * - The refusal splits by audience: the requestor reads only that network reach was not
 *   granted on this node; the operator's reach log holds which chain failed and why.
 *
 * ## Encoding (probe CAP-02/encoding)
 *
 * Keys and CIDs are compared as exact strings: hex keys as signed, the CID by its canonical
 * string. Host patterns are compared in CAP-03's canonical form, which `verifyChain` and the
 * record codec have already enforced, and are never folded or repaired here.
 *
 * ## Concurrency (probe CAP-02/concurrency)
 *
 * Each granted dispatch opens its own session on a **fresh** task object, which no dispatcher
 * ever holds, and closes it in a `finally`. The session is therefore never shared between two
 * dispatches of one task, and a dispatcher cannot forge it by building a task. The clock is a
 * thunk read at every request, so a grant that expires mid-task refuses the next request.
 *
 * Pure module: no platform imports, so it lives in `@o2/core`.
 */

import { verifyChain } from '../capability.ts'
import type { Delegation, PublicKeyHex } from '../capability.ts'
import type { NameRecord } from '../naming.ts'
import type { ExecutionOutcome, Executor, Task } from '../ports.ts'
import { hostMatchesPattern, intersectHostPatterns } from '../reach-hosts.ts'
import type { FetchSessions, FetchStep, GuestFetchRequest } from './guest-fetch.ts'
import {
  describeNetworkReachRefusal,
  describeNetworkReachRefusalForOperator,
  printableAscii,
} from './network-reach-guard.ts'
import type { NetworkReachRefusal, ReachNotOfferedWhy } from './network-reach-guard.ts'

/**
 * CAP-04 - the feature string a node publishes in its signed `CapabilityRecord.features`
 * exactly when it offers network reach, that is, exactly when it built a fetch service
 * (`reachGrants` configured, signed artifacts verified, a certificate held). A requestor that
 * needs reach asks for it through `discoverExecutors`' `requiredFeatures`, which already
 * excludes a node missing it as `missing-features`.
 *
 * Owner decisions 2026-11-20: under trap-and-replay every engine supplies the guest's waiting
 * mechanism, so the feature follows only from the fetch service's existence, never from an
 * engine probe; and it is additive: a node with no fetch service publishes no feature and
 * signs the capability payload it signed before the string existed. The refusal that agrees
 * with an absent feature is {@link refuseDeclaredReach}'s and `grantNetworkReach`'s
 * `reach-not-offered`.
 */
export const NETWORK_REACH_FEATURE = 'network-reach'

/**
 * What one task may reach. Structurally identical to `@o2/net`'s `FetchScope`, and defined
 * here because `@o2/core` imports no other `@o2` package.
 */
export interface ReachScope {
  /** Whether the module's signed host list names `host`. */
  isDeclared(host: string): boolean
  /** Whether the grant names `host` and has not expired, read from the clock at each call. */
  isGranted(host: string): boolean
  /** The grant's expiry, integer milliseconds since the epoch. */
  readonly expiresAt: number
  /** Which grant this is, for the operator log. Never shown to the requestor. */
  readonly grantRef: string
  /** The node the requestor-facing text names. */
  readonly nodeId: string
}

/** Sends one guest request under a scope: the node's one fetch service. */
export type ReachFetcher = (request: GuestFetchRequest, scope: ReachScope) => Promise<FetchStep>

/** One operator line about a grant decision. */
export interface ReachLogEntry {
  readonly at: number
  readonly detail: string
}

/** The verdict of {@link verifyReachGrant}. */
export type ReachGrantVerdict =
  | { readonly ok: true; readonly scope: ReachScope; readonly effective: readonly string[] }
  /** One operator reason per configured chain, or one reason when none is configured. */
  | { readonly ok: false; readonly reasons: readonly string[] }

export interface VerifyReachGrantInput {
  /** A record `guardModuleProvenance` has accepted for this task. */
  readonly record: NameRecord
  /** The task's module CID, as its canonical string. */
  readonly moduleCid: string
  readonly chains: readonly (readonly Delegation[])[]
  /** The operator's key hex: the chain root and the `ownerId` of every link. */
  readonly operatorKey: PublicKeyHex
  /** This node's key hex: where every chain must end. */
  readonly nodeKey: PublicKeyHex
  readonly nodeId: string
  /** A clock thunk, read once to verify and again at every `isGranted`. */
  readonly now: () => number
}

/** The chain's own reason, or the scope it grants. */
function checkChain(
  chain: readonly Delegation[],
  index: number,
  input: VerifyReachGrantInput,
  declared: readonly string[],
): { readonly ok: true; readonly effective: readonly string[]; readonly expiresAt: number; readonly grantRef: string } | { readonly ok: false; readonly reason: string } {
  const at = input.now()
  const tag = `chain ${index}`
  const verified = verifyChain(chain, {
    ownerKey: input.operatorKey,
    ownerId: input.operatorKey,
    audience: input.nodeKey,
    ability: 'reach',
    now: at,
  })
  if (!verified.ok) return { ok: false, reason: `${tag}: ${verified.reason}` }

  const publisher = input.record.delegation?.root ?? input.record.signer
  let granted: readonly string[] | null = null
  for (let i = 0; i < chain.length; i++) {
    const link = chain[i] as Delegation
    if (link.hosts === undefined) return { ok: false, reason: `${tag}: link ${i} carries no hosts` }
    if (link.subject === undefined) {
      if (i === 0) return { ok: false, reason: `${tag}: link 0 names no subject` }
    } else if ('moduleCid' in link.subject) {
      if (link.subject.moduleCid !== input.moduleCid) {
        return { ok: false, reason: `${tag}: link ${i} names module ${link.subject.moduleCid}, not ${input.moduleCid}` }
      }
    } else if (link.subject.publisher !== publisher) {
      return { ok: false, reason: `${tag}: link ${i} names publisher ${link.subject.publisher}, not ${publisher}` }
    }
    granted = granted === null ? link.hosts : intersectHostPatterns(granted, link.hosts)
  }

  const grantedHosts = granted ?? []
  const effective = intersectHostPatterns(declared, grantedHosts)
  if (effective.length === 0) {
    return {
      ok: false,
      reason:
        `${tag}: grants [${grantedHosts.join(', ')}] and the module declares [${declared.join(', ')}], ` +
        'so the effective set is empty',
    }
  }
  const first = chain[0] as Delegation
  return { ok: true, effective, expiresAt: verified.expiresAt, grantRef: `${tag} sig ${first.signature.slice(0, 16)}` }
}

/**
 * Decide a grant from a verified record and the operator's chains. Pure: a function of its
 * input and the clock thunk. The first chain that covers the module grants; the scope is that
 * chain's alone (one reference, one expiry), never a union across chains.
 */
export function verifyReachGrant(input: VerifyReachGrantInput): ReachGrantVerdict {
  if (input.chains.length === 0) return { ok: false, reasons: ['no reach chain is configured on this node'] }
  const declared = input.record.wantedHosts ?? []
  const reasons: string[] = []
  for (const [index, chain] of input.chains.entries()) {
    const checked = checkChain(chain, index, input, declared)
    if (!checked.ok) {
      reasons.push(printableAscii(checked.reason))
      continue
    }
    const { effective, expiresAt, grantRef } = checked
    const now = input.now
    const scope: ReachScope = {
      isDeclared: (host) => declared.some((pattern) => hostMatchesPattern(host, pattern)),
      isGranted: (host) => now() < expiresAt && effective.some((pattern) => hostMatchesPattern(host, pattern)),
      expiresAt,
      grantRef,
      nodeId: input.nodeId,
    }
    return { ok: true, scope, effective }
  }
  return { ok: false, reasons }
}

/** Whether a node offers reach, and with what. */
export type ReachOffer =
  | {
      readonly offered: true
      readonly operatorKey: PublicKeyHex
      readonly chains: readonly (readonly Delegation[])[]
      readonly fetcher: ReachFetcher
    }
  | { readonly offered: false; readonly why: ReachNotOfferedWhy }

export interface GrantNetworkReachOptions {
  readonly offer: ReachOffer
  readonly nodeKey: PublicKeyHex
  readonly nodeId: string
  /** The node's one session store, shared with the executors that run the guest. */
  readonly sessions: FetchSessions
  readonly now: () => number
  /** The operator's reach log. */
  readonly log: (entry: ReachLogEntry) => void
}

/** The requestor's reason. A not-granted refusal reads exactly as the fetch service's does. */
function requestorReason(refusal: NetworkReachRefusal, nodeId: string): string {
  const text = describeNetworkReachRefusal(refusal)
  return refusal.kind === 'not-granted' ? text : `network reach refused on ${nodeId}: ${text}`
}

function refuseWith(
  refusal: NetworkReachRefusal,
  nodeId: string,
  now: () => number,
  log: (entry: ReachLogEntry) => void,
): ExecutionOutcome {
  log({ at: now(), detail: describeNetworkReachRefusalForOperator(refusal) })
  return { ok: false, reason: requestorReason(refusal, nodeId) }
}

/**
 * Wrap `inner` so a task whose verified module declares network reach runs only with a grant.
 *
 * Compose ONLY inside `guardModuleProvenance` (see the module docblock). A task whose module
 * declares nothing reaches `inner.execute` unchanged, as the same object. A declaring task is
 * checked in order: label public, reach offered, a chain grants a non-empty effective set.
 * Each failure is refused before `inner.execute`; on success the task runs on a fresh object
 * with a session open for exactly that call.
 */
export function grantNetworkReach(inner: Executor, options: GrantNetworkReachOptions): Executor {
  const { offer, nodeId, now, log } = options
  return {
    nodeId: inner.nodeId,
    async execute(task: Task): Promise<ExecutionOutcome> {
      const record = task.moduleRecord
      if (record?.wantsNetworkReach !== true) return inner.execute(task)
      const moduleCid = task.moduleCid.toString()

      if (task.label !== 'public') {
        const label = task.label === 'sovereign' ? 'sovereign' : 'absent'
        return refuseWith({ kind: 'not-public', moduleCid, label }, nodeId, now, log)
      }
      if (!offer.offered) {
        return refuseWith({ kind: 'reach-not-offered', moduleCid, why: offer.why }, nodeId, now, log)
      }

      const verdict = verifyReachGrant({
        record,
        moduleCid,
        chains: offer.chains,
        operatorKey: offer.operatorKey,
        nodeKey: options.nodeKey,
        nodeId,
        now,
      })
      if (!verdict.ok) {
        return refuseWith({ kind: 'not-granted', moduleCid, nodeId, reasons: verdict.reasons }, nodeId, now, log)
      }

      const { scope, effective } = verdict
      log({
        at: now(),
        detail: printableAscii(
          `reach granted module=${moduleCid} grant=${scope.grantRef} hosts=${effective.join(',')} ` +
            `expiresAt=${scope.expiresAt} node=${nodeId}`,
        ),
      })
      const fresh: Task = { ...task }
      const fetcher = offer.fetcher
      options.sessions.open(fresh, { fetch: (request) => fetcher(request, scope) })
      try {
        return await inner.execute(fresh)
      } finally {
        options.sessions.close(fresh)
      }
    },
  }
}

export interface RefuseDeclaredReachOptions {
  readonly why: ReachNotOfferedWhy
  readonly nodeId: string
  readonly now: () => number
  readonly log: (entry: ReachLogEntry) => void
}

/**
 * The unsigned branch's adapter: a declaring task is refused by name, a non-declaring one
 * passes through unchanged. No grant code is reachable from here.
 */
export function refuseDeclaredReach(inner: Executor, options: RefuseDeclaredReachOptions): Executor {
  return {
    nodeId: inner.nodeId,
    async execute(task: Task): Promise<ExecutionOutcome> {
      if (task.moduleRecord?.wantsNetworkReach !== true) return inner.execute(task)
      return refuseWith(
        { kind: 'reach-not-offered', moduleCid: task.moduleCid.toString(), why: options.why },
        options.nodeId,
        options.now,
        options.log,
      )
    },
  }
}
