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
 * The one other path to a grant is {@link reachSessionForRecord} (47-19), for an app a host
 * runtime runs: it has no task, so it calls the node's resolver itself (the instance provenance
 * uses) and grants only from a record that resolver accepted. The rule is the same.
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
import type { NameRecord, ResolveResult } from '../naming.ts'
import type { ExecutionOutcome, Executor, Task } from '../ports.ts'
import { hostMatchesPattern, intersectHostPatterns } from '../reach-hosts.ts'
import type { FetchSession, FetchSessions, FetchStep, GuestFetchRequest } from './guest-fetch.ts'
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

/**
 * 47-GAPS B22 - whether some chain could ever grant `host`: a pattern of the chain's granted
 * set (the intersection over its links' `hosts`, as `checkChain` folds it) matches it. Shape
 * only: no signature, audience, subject or expiry is read, because the question is asked at
 * start about the operator's own address listing, and a listed host no chain could grant is a
 * typo, not a grant that lapsed. A chain with a link that carries no `hosts` grants nothing.
 */
export function chainsCouldGrantHost(chains: readonly (readonly Delegation[])[], host: string): boolean {
  return chains.some((chain) => {
    if (chain.some((link) => link.hosts === undefined)) return false
    const [first, ...onward] = chain
    const granted = onward.reduce((set, link) => intersectHostPatterns(set, link.hosts ?? []), first?.hosts ?? [])
    return granted.some((pattern) => hostMatchesPattern(host, pattern))
  })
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
  /**
   * 47-REVIEW WR-03: whether the node still sends fetches, read at every request of a task's
   * session, as an app session reads it. Once the node is stopping a guest's fetch is refused
   * with the one not-granted text (47-GAPS B12), and the operator's log says why.
   */
  readonly live: () => boolean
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
      const live = options.live
      options.sessions.open(fresh, {
        fetch: async (request) => {
          if (!live()) {
            log({ at: now(), detail: printableAscii(`reach refused module=${moduleCid} node=${nodeId}: the node is stopping`) })
            return { kind: 'refused', reason: `network reach not granted on ${printableAscii(nodeId)}` }
          }
          return fetcher(request, scope)
        },
      })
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

/**
 * Why {@link reachSessionForRecord} opened no session. Every arm is a name page code can act on;
 * the detail behind it is in the operator's reach log only.
 */
export type ReachSessionRefusal =
  /** This node offers no network reach at all (the same three reasons a task reads). */
  | 'reach-not-offered'
  /** The node's resolver did not accept the record: no pinned anchor signed it, or it expired. */
  | 'provenance'
  /** The record verifies and declares no network reach, so there is nothing to grant. */
  | 'declares-no-reach'
  /** No configured chain grants the record a non-empty effective set. */
  | 'not-granted'
  /** The node is stopping, so it opens no session and sends nothing more for one it opened. */
  | 'node-stopping'

/** A session over the node's one fetch service, or why there is none. */
export type ReachSessionResult =
  | { readonly ok: true; readonly session: FetchSession }
  | { readonly ok: false; readonly refusal: ReachSessionRefusal; readonly reason: string }

export interface ReachSessionForRecordOptions {
  /** The app's signed record, attached by trusted page code. Untrusted until `accept` takes it. */
  readonly record: NameRecord
  /** The node's own `SignedNameResolver.accept`: the same resolver provenance uses for tasks. */
  readonly accept: (record: NameRecord, now: number) => ResolveResult
  readonly offer: ReachOffer
  readonly nodeKey: PublicKeyHex
  readonly nodeId: string
  readonly now: () => number
  readonly log: (entry: ReachLogEntry) => void
  /** Whether the node still serves sessions: read at open and again at every request. */
  readonly live: () => boolean
}

/**
 * APP-02 / CAP-04 (47-19) - the app-session path through {@link verifyReachGrant}.
 *
 * An app that a host runtime runs has no task, so it cannot pass through
 * {@link grantNetworkReach}. Trusted page code attaches the app's signed `NameRecord` instead,
 * and this builds a session from it by the same rules a task gets:
 *
 * 1. the node offers reach at all (`offer`), else `reach-not-offered`;
 * 2. the node's own resolver accepts the record (`accept`, the instance provenance uses), else
 *    `provenance`. A grant is never decided from an unverified record;
 * 3. the record declares network reach, else `declares-no-reach`;
 * 4. a chain covers it, read by {@link verifyReachGrant} with the record's own CID as the module
 *    CID, else `not-granted`.
 *
 * **The label is public by construction.** There is no label input: a runtime cannot carry one
 * and page code cannot pass one, so the only label an app session has is the one this function
 * fixes. A sovereign app has no fetch path at all.
 *
 * **A session outlives a task, so two checks run at every request**, not only at open: the
 * record's own expiry (an expired record is no longer one the resolver would accept) and
 * `live()` (a stopped node sends nothing). The grant's expiry is the scope's, read by the fetch
 * service at every request as for a task. Each such refusal gives the requestor the one
 * not-granted text and the operator a line saying which.
 *
 * Every refusal gives the requestor the requestor text a task gets (47-GAPS B12: every
 * not-granted case reads `refused-by-node: network reach not granted on <node>`) and writes the
 * operator text to the reach log. Record-derived strings pass through `printableAscii` first,
 * because the record is untrusted until the resolver accepts it.
 */
export function reachSessionForRecord(options: ReachSessionForRecordOptions): ReachSessionResult {
  const { record, offer, nodeId, now, log, live } = options
  // Read defensively: the record is page-attached and unverified until `accept` takes it.
  const offered: unknown = record
  const cid = printableAscii(typeof offered === 'object' && offered !== null ? String(record.cid) : '-')
  const notGrantedText = describeNetworkReachRefusal({ kind: 'not-granted', moduleCid: cid, nodeId, reasons: [] })
  const refuse = (refusal: ReachSessionRefusal, reason: string, detail: string): ReachSessionResult => {
    log({ at: now(), detail: printableAscii(`reach refused (${refusal}) app=${cid} node=${nodeId}: ${detail}`) })
    return { ok: false, refusal, reason }
  }

  if (!live()) return refuse('node-stopping', notGrantedText, 'the node is stopping')
  if (!offer.offered) {
    return refuse(
      'reach-not-offered',
      requestorReason({ kind: 'reach-not-offered', moduleCid: cid, why: offer.why }, nodeId),
      `why=${offer.why}`,
    )
  }
  const accepted = options.accept(record, now())
  if (!accepted.ok) return refuse('provenance', notGrantedText, `${accepted.failure.kind}: ${accepted.reason}`)
  if (record.wantsNetworkReach !== true) {
    return refuse('declares-no-reach', notGrantedText, 'the record declares no network reach')
  }
  const verdict = verifyReachGrant({
    record,
    moduleCid: record.cid.toString(),
    chains: offer.chains,
    operatorKey: offer.operatorKey,
    nodeKey: options.nodeKey,
    nodeId,
    now,
  })
  if (!verdict.ok) {
    log({
      at: now(),
      detail: describeNetworkReachRefusalForOperator({ kind: 'not-granted', moduleCid: cid, nodeId, reasons: verdict.reasons }),
    })
    return { ok: false, refusal: 'not-granted', reason: notGrantedText }
  }

  const { scope, effective } = verdict
  log({
    at: now(),
    detail: printableAscii(
      `reach granted app=${cid} grant=${scope.grantRef} hosts=${effective.join(',')} ` +
        `expiresAt=${scope.expiresAt} node=${nodeId}`,
    ),
  })
  const fetcher = offer.fetcher
  const stepRefused = (detail: string): FetchStep => {
    log({ at: now(), detail: printableAscii(`reach refused app=${cid} node=${nodeId}: ${detail}`) })
    return { kind: 'refused', reason: `network reach not granted on ${printableAscii(nodeId)}` }
  }
  return {
    ok: true,
    session: {
      fetch: async (request) => {
        if (!live()) return stepRefused('the node is stopping')
        const at = now()
        // Inclusive, as `NameRecord` reads it: a record is spent at its expiry instant.
        if (at >= record.expiresAt) return stepRefused(`the record expired at ${record.expiresAt}`)
        return fetcher(request, scope)
      },
    },
  }
}
