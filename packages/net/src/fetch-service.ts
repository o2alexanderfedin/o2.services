/**
 * The one fetch service - CAP-04, the node half.
 *
 * ## One policy, one audit trail (owner decision 2026-11-20, rated costly)
 *
 * Every outbound HTTP request a node makes for a task goes through one object: WASM guests
 * reach it through the `o2.fetch` host import (47-05/10/11), and host-runtime apps (APP-02)
 * reach it through a protocol message. Both are checked against the same operator grant and
 * the same declared host list, and what leaves is recorded by the node's one
 * {@link EgressGuard}, in the same manifest its RPC frames are recorded in. This replaces
 * #61's draft rule 2 for traffic that goes through the node. The service knows nothing about
 * delegations: 47-13's grant adapter builds the {@link FetchScope} and hands it in, so the
 * one policy lives here and the delegation logic lives there.
 *
 * ## The order of the checks, and why nothing leaves before the last one
 *
 * Per request, each a named refusal: the grant has not expired at request time (a grant can
 * expire mid-task); the URL parses; it is HTTPS; it names no port and no userinfo; its host
 * is in the module's declared set; its host is in the operator's granted set; the name
 * resolves only to addresses the operator allows (47-GAPS A15, below). Only then is the
 * request offered to {@link EgressGuard.admitOutbound}, which scans it against the guard's
 * registered sovereign payloads and records it, record before refuse; and only then is the
 * port called, with `redirect: 'error'`, `credentials: 'omit'` and a timeout. The response
 * body is read under {@link MAX_FETCH_RESPONSE_BYTES}, enforced while reading.
 *
 * `redirect: 'error'` and never `'manual'`: on Node `'manual'` hands back a readable 302 with
 * its `location`, and a browser hands back an unreadable `opaqueredirect`, so `'manual'`
 * would be two code paths. `'error'` is one, and a redirect can never take a request off the
 * granted host.
 *
 * ## Who reads what (the audience split)
 *
 * A refusal has two readers. The requestor is told what it may know: an expired grant, an
 * ungranted host and a refused address all read only `network reach not granted on <node>`,
 * so a requestor cannot probe the operator's grant list or the address policy through the
 * refusal text. The kernel prefixes it `refused-by-node: `, and the grant adapter's own
 * not-granted refusal (no chain, or none that covers the module) reads the same prefixed text,
 * byte for byte (47-GAPS B12), so a requestor cannot tell those apart either. The declared host list is public (it is inside the module's signature), so
 * `host-not-declared` may name the host. The operator line carries the host, the grant
 * reference, the expiry and, for an address refusal, the address and the rule.
 *
 * A remote outcome is data, not a refusal: any HTTP status reaches the guest as a response,
 * and a timeout, a redirect, a DNS failure or a network failure reaches it as
 * `{error: 'timeout' | 'network'}`.
 *
 * ## Connect-time pinning (47-GAPS A15, o2 #63)
 *
 * A rule about names is not a rule about addresses. A granted name's DNS owner, or anyone
 * who controls the local resolver, can point it at the operator's own loopback or LAN
 * services, and can change the answer between a check and the connect. So on a tier that
 * can resolve names itself the service asks an {@link AddressPinner} for one checked address
 * before anything leaves, refuses by name when the pinner refuses, and hands the checked
 * address to the port, which connects to exactly that address and never resolves the name
 * again. The pinner and the port are the Node tier's (`packages/node/src/reach-address.ts`):
 * this module is portable and imports no platform module.
 *
 * **The browser tier cannot pin, and does not claim to.** `fetch()` resolves inside the
 * browser and exposes no resolver hook, so a tab passes `'browser-resolves-names'`, and the
 * browser's own Private Network Access rules are the only control there.
 *
 * ## Tier asymmetry, stated rather than hidden
 *
 * CORS binds the browser tier and not the Node tier, so a granted host can be reachable from
 * a `FabricNode` and unreachable from a tab. That reaches the guest as a network failure,
 * never as "not granted": the node did grant it.
 *
 * ## The DNS query itself
 *
 * Resolving a name sends a query to the resolver before the egress record is written. A
 * query carries the host name, which the module already declares in public; it carries no
 * request byte, so no request byte leaves before every check has passed.
 *
 * Pure: no platform import, so it runs unchanged on every tier.
 */

import { MAX_FETCH_RESPONSE_BYTES } from '@o2/core'
import type { FetchStep, GuestFetchRequest, GuestFetchResponse } from '@o2/core'
import type { EgressGuard } from './egress.ts'

/**
 * How long one request may take, in integer milliseconds, through `AbortSignal.timeout`. A
 * configuration choice: half the default task deadline, so a task that fetches once still
 * has time to finish.
 */
export const DEFAULT_FETCH_TIMEOUT_MS = 5_000

/** The one address a request connects to, checked before anything leaves. */
export interface PinnedAddress {
  readonly address: string
  readonly family: 4 | 6
}

/** A pinner's answer: the checked address, or the address it refused and the rule that did. */
export type AddressPin =
  | { readonly ok: true; readonly target: PinnedAddress }
  | { readonly ok: false; readonly address: string; readonly rule: string }

/**
 * Resolves a granted host once and checks every address it resolves to. Throws when the name
 * does not resolve, which the service reports to the guest as a network failure.
 */
export type AddressPinner = (host: string) => Promise<AddressPin>

/**
 * The fetch the service calls. `target` is the checked address on a tier that pins and
 * `null` on one that cannot; a pinning port must refuse a `null` target rather than resolve
 * the name itself. `globalThis.fetch` satisfies this shape and ignores the third argument.
 */
export type FetchPort = (url: string, init: RequestInit, target: PinnedAddress | null) => Promise<Response>

/**
 * What one task may reach, built by the grant adapter (47-13). Hosts are compared exactly as
 * `new URL(url).hostname` gives them: lower-cased, an IDN converted to its A-label form.
 */
export interface FetchScope {
  /** Whether the module's signed host list names `host`. */
  isDeclared(host: string): boolean
  /** Whether the operator's grant names `host`. */
  isGranted(host: string): boolean
  /** The grant's expiry, in integer milliseconds since the epoch. Re-checked per request. */
  readonly expiresAt: number
  /** Which grant this is, for the operator log. Never shown to the requestor. */
  readonly grantRef: string
  /** The node the requestor-facing text names. */
  readonly nodeId: string
}

/** The fields every refusal carries, for the two describe functions. */
interface RefusalBase {
  readonly nodeId: string
  /** The host the request named, or `null` when the URL did not parse. */
  readonly host: string | null
  readonly grantRef: string
  readonly expiresAt: number
}

/** Why a request did not leave, or (for `response-too-large`) why its answer was not delivered. */
export type FetchRefusal =
  | (RefusalBase & { readonly kind: 'grant-expired'; readonly at: number })
  | (RefusalBase & { readonly kind: 'url-malformed' })
  | (RefusalBase & { readonly kind: 'not-https'; readonly scheme: string })
  | (RefusalBase & { readonly kind: 'port-or-userinfo' })
  | (RefusalBase & { readonly kind: 'host-not-declared' })
  | (RefusalBase & { readonly kind: 'host-not-granted' })
  | (RefusalBase & { readonly kind: 'address-not-allowed'; readonly address: string; readonly rule: string })
  | (RefusalBase & { readonly kind: 'egress-refused'; readonly violation: string })
  | (RefusalBase & { readonly kind: 'response-too-large'; readonly limit: number })

/** `text` with every character outside printable ASCII replaced by `?`. */
function printableAscii(text: string): string {
  return text.replace(/[^\x20-\x7e]/g, '?')
}

/**
 * What the requestor reads. ASCII only, for the reason `describeGuestFetchRefusal` gives
 * (the egress tap rewrites a frame carrying the sovereign marker byte). The expired, ungranted
 * and address arms say only that reach was not granted, so the text is no oracle for the
 * operator's grants or address policy.
 */
export function describeFetchRefusalForRequestor(refusal: FetchRefusal): string {
  switch (refusal.kind) {
    case 'grant-expired':
    case 'host-not-granted':
    case 'address-not-allowed':
      return `network reach not granted on ${printableAscii(refusal.nodeId)}`
    case 'url-malformed':
      return 'url-malformed: the fetch URL does not parse'
    case 'not-https':
      return 'not-https: this node fetches over HTTPS only'
    case 'port-or-userinfo':
      return 'port-or-userinfo: a fetch URL may not name a port or userinfo'
    case 'host-not-declared':
      return `host-not-declared: ${printableAscii(refusal.host ?? '')} is not among the hosts the module declares`
    case 'egress-refused':
      return `egress-refused: the request carries the sovereign payload ${printableAscii(refusal.violation)}`
    case 'response-too-large':
      return `response-too-large: the response exceeds the ${refusal.limit}-byte cap`
  }
}

/** What the operator log reads: the host, the grant reference, the expiry, and the detail. */
export function describeFetchRefusalForOperator(refusal: FetchRefusal): string {
  const head =
    `fetch refused (${refusal.kind}) host=${printableAscii(refusal.host ?? '-')} ` +
    `grant=${printableAscii(refusal.grantRef)} expiresAt=${refusal.expiresAt} node=${printableAscii(refusal.nodeId)}`
  switch (refusal.kind) {
    case 'grant-expired':
      return `${head} at=${refusal.at}`
    case 'url-malformed':
    case 'port-or-userinfo':
    case 'host-not-declared':
    case 'host-not-granted':
      return head
    case 'not-https':
      return `${head} scheme=${printableAscii(refusal.scheme)}`
    case 'address-not-allowed':
      return `${head} address=${printableAscii(refusal.address)} rule=${printableAscii(refusal.rule)}`
    case 'egress-refused':
      return `${head} violation=${printableAscii(refusal.violation)}`
    case 'response-too-large':
      return `${head} limit=${refusal.limit}`
  }
}

export interface FetchServiceOptions {
  /** This node's one guard. A second guard would keep a manifest nobody reads. */
  readonly egress: EgressGuard
  readonly port: FetchPort
  /**
   * The Node tier's connect-time pinner, or `'browser-resolves-names'` on the tier that
   * cannot pin. Required, with no default: a pinner left out by omission would be the
   * name-only check 47-GAPS A15 closes.
   */
  readonly pin: AddressPinner | 'browser-resolves-names'
  /** A clock thunk, never a captured number, so an expiry is read at request time. */
  readonly now: () => number
  /** Operator lines kept, newest last; the oldest go. */
  readonly logLimit: number
  /** Integer milliseconds per request. Defaults to {@link DEFAULT_FETCH_TIMEOUT_MS}. */
  readonly timeoutMs?: number
}

const encoder = new TextEncoder()

/**
 * The bytes a request puts on the wire, as the egress record counts and scans them: the
 * request line and the headers as HTTP/1.1 spells them, then the body. Scanned whole, so a
 * registered payload copied into the URL or a header is refused as surely as one in the body.
 */
function outboundBytes(request: GuestFetchRequest, url: string): Uint8Array {
  let head = `${request.method} ${url}\r\n`
  for (const [name, value] of Object.entries(request.headers)) head += `${name}: ${value}\r\n`
  head += '\r\n'
  const headBytes = encoder.encode(head)
  const out = new Uint8Array(headBytes.byteLength + request.body.byteLength)
  out.set(headBytes, 0)
  out.set(request.body, headBytes.byteLength)
  return out
}

/** `{error: 'timeout'}` for an abort or a timeout, `{error: 'network'}` for anything else. */
function remoteFailure(cause: unknown, signal: AbortSignal): Extract<GuestFetchResponse, { readonly error: unknown }> {
  const name = (cause as { name?: unknown } | null)?.name
  if (signal.aborted || name === 'TimeoutError' || name === 'AbortError') return { error: 'timeout' }
  return { error: 'network' }
}

/** `pending`, or the signal's reason once the signal fires first. */
function untilAborted<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    pending.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (cause: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(cause)
      },
    )
  })
}

function headerRecord(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, value] of headers) out[name] = out[name] === undefined ? value : `${out[name]}, ${value}`
  return out
}

/** A step a refusal ends: what the requestor reads. */
function refusedStep(refusal: FetchRefusal): FetchStep {
  return { kind: 'refused', reason: describeFetchRefusalForRequestor(refusal) }
}

/**
 * One per node, built by the factory only when the node can honestly offer network reach
 * (`reachGrants` set, signed artifacts verified, a certificate held).
 */
export class FetchService {
  readonly #egress: EgressGuard
  readonly #port: FetchPort
  readonly #pin: AddressPinner | 'browser-resolves-names'
  readonly #now: () => number
  readonly #logLimit: number
  readonly #timeoutMs: number
  readonly #log: string[] = []

  constructor(options: FetchServiceOptions) {
    this.#egress = options.egress
    this.#port = options.port
    this.#pin = options.pin
    this.#now = options.now
    this.#logLimit = options.logLimit
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS
  }

  /** Every decision this service made, one operator line each, newest last. A copy. */
  get log(): readonly string[] {
    return [...this.#log]
  }

  /**
   * One operator line from outside the service: 47-13's grant decisions, so a node's reach log
   * is one ring in one order under one bound, whoever made the decision.
   */
  note(line: string): void {
    this.#write(line)
  }

  #write(line: string): void {
    this.#log.push(line)
    if (this.#log.length > this.#logLimit) this.#log.splice(0, this.#log.length - this.#logLimit)
  }

  #refuse(refusal: FetchRefusal): FetchStep {
    this.#write(describeFetchRefusalForOperator(refusal))
    return refusedStep(refusal)
  }

  async fetch(request: GuestFetchRequest, scope: FetchScope): Promise<FetchStep> {
    const at = this.#now()
    let parsed: URL | null = null
    try {
      parsed = new URL(request.url)
    } catch {
      parsed = null
    }
    const base = {
      nodeId: scope.nodeId,
      host: parsed?.hostname ?? null,
      grantRef: scope.grantRef,
      expiresAt: scope.expiresAt,
    }
    // Inclusive: a grant is spent at its expiry instant, the same reading `NameRecord` takes.
    if (at >= scope.expiresAt) return this.#refuse({ ...base, kind: 'grant-expired', at })
    if (parsed === null) return this.#refuse({ ...base, kind: 'url-malformed' })
    const url = parsed
    if (url.protocol !== 'https:') return this.#refuse({ ...base, kind: 'not-https', scheme: url.protocol })
    if (url.port !== '' || url.username !== '' || url.password !== '') {
      return this.#refuse({ ...base, kind: 'port-or-userinfo' })
    }
    const host = url.hostname
    if (!scope.isDeclared(host)) return this.#refuse({ ...base, kind: 'host-not-declared' })
    if (!scope.isGranted(host)) return this.#refuse({ ...base, kind: 'host-not-granted' })

    const tag = `host=${printableAscii(host)} grant=${printableAscii(scope.grantRef)}`
    const signal = AbortSignal.timeout(this.#timeoutMs)
    let target: PinnedAddress | null = null
    if (this.#pin !== 'browser-resolves-names') {
      let pinned: AddressPin
      try {
        pinned = await untilAborted(this.#pin(host), signal)
      } catch (cause) {
        const failure = remoteFailure(cause, signal)
        this.#write(`fetch failed (${failure.error}) ${tag} at=resolve`)
        return { kind: 'response', response: failure }
      }
      if (!pinned.ok) {
        return this.#refuse({ ...base, kind: 'address-not-allowed', address: pinned.address, rule: pinned.rule })
      }
      target = pinned.target
    }

    const bytes = outboundBytes(request, url.href)
    const violation = this.#egress.admitOutbound(`https://${host}`, bytes)
    if (violation !== null) return this.#refuse({ ...base, kind: 'egress-refused', violation })

    const init: RequestInit = {
      method: request.method,
      headers: { ...request.headers },
      redirect: 'error',
      credentials: 'omit',
      signal,
      // An empty body is sent as zero bytes by sending none: a browser `fetch` throws on a
      // GET that carries a body, even an empty one.
      ...(request.body.byteLength === 0 ? {} : { body: request.body as Uint8Array<ArrayBuffer> }),
    }
    let response: Response
    try {
      // Raced against the same signal, so a port that ignores `init.signal` still cannot hold a
      // task past its timeout.
      response = await untilAborted(this.#port(url.href, init, target), signal)
    } catch (cause) {
      const failure = remoteFailure(cause, signal)
      this.#write(`fetch failed (${failure.error}) ${tag} bytes=${bytes.byteLength}`)
      return { kind: 'response', response: failure }
    }

    const chunks: Uint8Array[] = []
    let total = 0
    try {
      const reader = response.body?.getReader()
      if (reader !== undefined) {
        for (;;) {
          // 47-REVIEW WR-05: raced against the port call's signal too, so a body that stalls on a
          // port ignoring `init.signal` cannot hold a task (or a host-runtime session, which has
          // no task deadline) past the timeout. The cancel is not awaited: such a port's stream
          // may not settle a cancel either.
          const { done, value } = await untilAborted(reader.read(), signal).catch((cause: unknown) => {
            void reader.cancel().catch(() => {})
            throw cause
          })
          if (done) break
          total += value.byteLength
          // Inclusive limit: exactly the cap is delivered, one byte more is not, and the read
          // stops here rather than draining the rest.
          if (total > MAX_FETCH_RESPONSE_BYTES) {
            // Not awaited, as in the read above (47-REVIEW WR-05): a port that ignores the
            // signal may never settle a cancel.
            void reader.cancel().catch(() => {})
            return this.#refuse({ ...base, kind: 'response-too-large', limit: MAX_FETCH_RESPONSE_BYTES })
          }
          chunks.push(value)
        }
      }
    } catch (cause) {
      const failure = remoteFailure(cause, signal)
      this.#write(`fetch failed (${failure.error}) ${tag} at=body`)
      return { kind: 'response', response: failure }
    }
    const body = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      body.set(chunk, offset)
      offset += chunk.byteLength
    }
    this.#write(`fetch answered ${tag} bytes=${bytes.byteLength} status=${response.status} received=${total}`)
    return {
      kind: 'response',
      response: { status: response.status, headers: headerRecord(response.headers), body },
    }
  }
}
