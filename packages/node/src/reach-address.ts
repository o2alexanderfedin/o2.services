/**
 * Connect-time pinning for the Node tier's fetch service - 47-GAPS A15, o2 #63.
 *
 * ## The defect this closes
 *
 * The fetch service (`@o2/net`'s `fetch-service.ts`) checks names: a request leaves only for a
 * host the module declares and the operator grants. A name is not an address. Resolved by the
 * operating system resolver at connect time, a granted name can be pointed by its DNS owner,
 * or by anyone who controls the local resolver, at the operator's own loopback or LAN
 * services, and the answer can change between any check and the connect (DNS rebinding).
 * No rule about names closes that.
 *
 * ## What this module does instead
 *
 * - {@link createAddressPinner} resolves the name **once**, checks **every** address it
 *   resolves to, and answers one checked address or the address it refused and the rule that
 *   refused it. The service calls it before the egress record is written, so a refused
 *   address leaves no manifest entry and is reported with the audience split: the requestor
 *   reads "not granted", the operator line names the host, the address and the rule.
 * - {@link createPinnedHttpsPort} connects to **exactly** that address. It passes the
 *   address as the socket's host, so `node:net` never calls a resolver, and it passes the
 *   name as `servername`, so SNI and the certificate check stay on the name. A second DNS
 *   answer has nowhere to go: nothing here asks a second question.
 *
 * ## The policy (the owner's model)
 *
 * Only a few explicitly configured hosts are real, for enterprise integration. So:
 *
 * - **A host the operator lists addresses for** may resolve only to those addresses or
 *   ranges, and a private, loopback or link-local address is allowed exactly when it is
 *   listed. Enterprise integration often targets such addresses, which is why listing one
 *   is an operator decision rather than a refusal.
 * - **A host with no listing** may resolve only to publicly routable addresses:
 *   {@link NON_PUBLIC_RANGES} is refused, for IPv4 and IPv6, and an IPv4-mapped IPv6 address
 *   (`::ffff:127.0.0.1`, also spelled `::ffff:7f00:1`) is read as the IPv4 address it maps,
 *   because `node:net`'s `BlockList` matches an IPv4 rule against both spellings (measured,
 *   Node 24.22.0).
 *
 * ## Why `node:https` and not the global `fetch`
 *
 * The global `fetch` takes no resolver hook. Its dispatcher can take one, but only through the
 * `undici` package, which no workspace manifest declares, and this plan installs nothing.
 * `node:https.request` takes the address and the server name separately, needs no dependency,
 * and was proved against a verified handshake by 47-01's harness (R3). The port honours what
 * the service asks of every tier: a 3xx is rejected as a `TypeError` and never followed (the
 * `redirect: 'error'` reading), `init.signal` aborts the socket, no cookie jar exists to send
 * (`credentials: 'omit'`), and the body is a stream, so the service's cap is enforced while
 * reading rather than after buffering.
 *
 * ## What is not covered
 *
 * The browser tier cannot pin: `fetch()` resolves inside the browser. Its Private Network
 * Access rules are the only control there, and `BrowserNodeOptions.reachGrants` takes no
 * address list, so a tab cannot be configured to claim a check it cannot make.
 */

import { lookup } from 'node:dns/promises'
import { request as httpsRequest } from 'node:https'
import type { IncomingHttpHeaders } from 'node:http'
import { BlockList, isIP } from 'node:net'
import { Readable } from 'node:stream'
import { foldListedHost, listedHostGrantRefusal } from '@o2/net'
import type { AddressPin, AddressPinner, FetchPort, PinnedAddress } from '@o2/net'
import type { Delegation } from '@o2/core'

/** One refused range: the CIDR and the name an operator line prints. */
export interface NamedRange {
  readonly cidr: string
  readonly name: string
}

/**
 * Every range a host with no listing may not resolve to. First match names the rule, so the
 * narrower IPv6 entries come before `::/96`.
 */
export const NON_PUBLIC_RANGES: readonly NamedRange[] = [
  { cidr: '0.0.0.0/8', name: 'this network' },
  { cidr: '10.0.0.0/8', name: 'private' },
  { cidr: '100.64.0.0/10', name: 'shared address space (CGNAT)' },
  { cidr: '127.0.0.0/8', name: 'loopback' },
  { cidr: '169.254.0.0/16', name: 'link-local' },
  { cidr: '172.16.0.0/12', name: 'private' },
  { cidr: '192.0.0.0/24', name: 'IETF protocol assignments' },
  { cidr: '192.0.2.0/24', name: 'documentation' },
  { cidr: '192.88.99.0/24', name: '6to4 relay anycast' },
  { cidr: '192.168.0.0/16', name: 'private' },
  { cidr: '198.18.0.0/15', name: 'benchmarking' },
  { cidr: '198.51.100.0/24', name: 'documentation' },
  { cidr: '203.0.113.0/24', name: 'documentation' },
  { cidr: '224.0.0.0/4', name: 'multicast' },
  { cidr: '240.0.0.0/4', name: 'reserved' },
  { cidr: '::1/128', name: 'loopback' },
  { cidr: '::/128', name: 'unspecified' },
  { cidr: '::/96', name: 'IPv4-compatible (deprecated)' },
  { cidr: '64:ff9b::/96', name: 'NAT64 (embedded IPv4 not checked)' },
  { cidr: '64:ff9b:1::/48', name: 'NAT64 local use' },
  { cidr: '100::/64', name: 'discard' },
  { cidr: '2001::/23', name: 'IETF protocol assignments' },
  { cidr: '2001:db8::/32', name: 'documentation' },
  // 47-REVIEW IN-04: RFC 9637's second IPv6 documentation range.
  { cidr: '3fff::/20', name: 'documentation' },
  { cidr: '2002::/16', name: '6to4 (embedded IPv4 not checked)' },
  { cidr: 'fc00::/7', name: 'unique local' },
  { cidr: 'fe80::/10', name: 'link-local' },
  { cidr: 'fec0::/10', name: 'site-local (deprecated)' },
  { cidr: 'ff00::/8', name: 'multicast' },
]

/** Thrown at start when an operator's address listing does not parse. A config error, named. */
export class ReachAddressConfigError extends Error {
  /**
   * `entry` is the address entry that does not parse, or (47-REVIEW WR-02) why the host key
   * itself can never be looked up.
   */
  constructor(host: string, entry: string | { readonly reason: string }) {
    super(
      typeof entry === 'string'
        ? `reachGrants.addresses[${JSON.stringify(host)}]: ${JSON.stringify(entry)} is not an IP address or CIDR range`
        : `reachGrants.addresses[${JSON.stringify(host)}] ${entry.reason}`,
    )
    this.name = 'ReachAddressConfigError'
  }
}

function familyOf(address: string): 'ipv4' | 'ipv6' | null {
  const version = isIP(address)
  return version === 4 ? 'ipv4' : version === 6 ? 'ipv6' : null
}

/** A `BlockList` holding `entry`, an address or `address/prefix`; `null` when it does not parse. */
function listOf(entry: string): BlockList | null {
  const slash = entry.indexOf('/')
  const address = slash === -1 ? entry : entry.slice(0, slash)
  const family = familyOf(address)
  if (family === null) return null
  const list = new BlockList()
  if (slash === -1) {
    list.addAddress(address, family)
    return list
  }
  const prefixText = entry.slice(slash + 1)
  const prefix = Number(prefixText)
  const max = family === 'ipv4' ? 32 : 128
  if (!/^\d{1,3}$/.test(prefixText) || prefix > max) return null
  list.addSubnet(address, prefix, family)
  return list
}

const NON_PUBLIC: readonly { readonly list: BlockList; readonly rule: string }[] = NON_PUBLIC_RANGES.map((range) => {
  const list = listOf(range.cidr)
  if (list === null) throw new Error(`NON_PUBLIC_RANGES holds an unparseable range ${range.cidr}`)
  return { list, rule: `${range.name} ${range.cidr}` }
})

/**
 * The rule that makes `address` not publicly routable, or `null` when it is public. Exported
 * for the classifier's table test; the pinner is the production caller.
 */
export function nonPublicRule(address: string): string | null {
  const family = familyOf(address)
  if (family === null) return 'not an IP address'
  for (const range of NON_PUBLIC) if (range.list.check(address, family)) return range.rule
  return null
}

/** One resolved address, as `dns.lookup` with `all: true` answers it. */
export interface ResolvedAddress {
  readonly address: string
  readonly family: number
}

export type Resolve = (host: string) => Promise<readonly ResolvedAddress[]>

/** The operating system resolver, every answer, in the order it gave them. */
const systemResolve: Resolve = (host) => lookup(host, { all: true, order: 'verbatim' })

export interface AddressPinnerOptions {
  /**
   * Per host, the addresses or CIDR ranges it may resolve to. A listed host may resolve to
   * nothing else; an unlisted host may resolve only to public addresses.
   */
  readonly addresses?: Readonly<Record<string, readonly string[]>>
  /** The resolver. Defaults to the operating system's; a test injects a hermetic one. */
  readonly resolve?: Resolve
}

/**
 * 47-GAPS B22 - refuse, at start and by name, an address listing that names a host no chain
 * could grant (`listedHostGrantRefusal`). Called by `FabricNode.start` before anything is
 * acquired, whether or not the node will build a fetch service, so a programmatic listing is
 * held to the rule the agent's file decoder applies. A key the pinner could never be asked for
 * is refused for that first, by the decoder's own rule.
 */
export function refuseUngrantedListing(
  addresses: Readonly<Record<string, readonly string[]>>,
  chains: readonly (readonly Delegation[])[],
): void {
  for (const key of Object.keys(addresses)) {
    const folded = foldListedHost(key)
    if (!folded.ok) throw new ReachAddressConfigError(key, { reason: folded.reason })
    const why = listedHostGrantRefusal(folded.host, chains)
    if (why !== null) throw new ReachAddressConfigError(key, { reason: why })
  }
}

/**
 * The Node tier's pinner. Throws {@link ReachAddressConfigError} at construction, so a node
 * with a malformed listing does not start.
 */
export function createAddressPinner(options: AddressPinnerOptions = {}): AddressPinner {
  const listed = new Map<string, readonly BlockList[]>()
  for (const [key, entries] of Object.entries(options.addresses ?? {})) {
    // 47-REVIEW WR-02: the key folded to the host the pinner is asked for, by the decoder's own
    // rule, so a programmatic listing that never passed the file decoder is held to it too.
    const folded = foldListedHost(key)
    if (!folded.ok) throw new ReachAddressConfigError(key, { reason: folded.reason })
    const host = folded.host
    if (listed.has(host)) {
      throw new ReachAddressConfigError(key, { reason: `names ${JSON.stringify(host)}, which an earlier key already names` })
    }
    listed.set(
      host,
      entries.map((entry) => {
        const list = listOf(entry)
        if (list === null) throw new ReachAddressConfigError(host, entry)
        return list
      }),
    )
  }
  const resolve = options.resolve ?? systemResolve

  return async (host: string): Promise<AddressPin> => {
    // `new URL` keeps the brackets on an IPv6 literal host. A literal is checked as the
    // address it is and never resolved: `node:net` would not resolve it either.
    const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
    const answers: readonly ResolvedAddress[] =
      familyOf(bare) === null ? await resolve(bare) : [{ address: bare, family: isIP(bare) }]
    const first = answers[0]
    if (first === undefined) return { ok: false, address: '-', rule: 'the name resolved to no address' }
    const allowed = listed.get(host)
    for (const answer of answers) {
      const family = familyOf(answer.address)
      if (family === null) return { ok: false, address: answer.address, rule: 'not an IP address' }
      if (allowed !== undefined) {
        if (!allowed.some((list) => list.check(answer.address, family))) {
          return { ok: false, address: answer.address, rule: `not among the addresses the operator configured for ${host}` }
        }
        continue
      }
      const rule = nonPublicRule(answer.address)
      if (rule !== null) return { ok: false, address: answer.address, rule: `not publicly routable: ${rule}` }
    }
    const target: PinnedAddress = { address: first.address, family: isIP(first.address) === 6 ? 6 : 4 }
    return { ok: true, target }
  }
}

function responseHeaders(headers: IncomingHttpHeaders): Headers {
  const out = new Headers()
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue
    for (const one of Array.isArray(value) ? value : [value]) out.append(name, one)
  }
  return out
}

function requestHeaders(init: RequestInit): Record<string, string> {
  const out: Record<string, string> = {}
  new Headers(init.headers).forEach((value, name) => {
    out[name] = value
  })
  return out
}

/** Statuses a `Response` must carry with no body. */
const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304])

export interface PinnedHttpsPortOptions {
  /** Trust roots in place of the system's. Only a test harness with its own CA sets this. */
  readonly ca?: readonly string[]
  /** The remote TCP port. 443, unless a test harness supplies its loopback server's port. */
  readonly tcpPort?: number
}

/**
 * The Node tier's port: HTTPS to exactly the pinned address, with SNI and the certificate
 * check on the name. Refuses a `null` target rather than resolving the name itself.
 */
export function createPinnedHttpsPort(options: PinnedHttpsPortOptions = {}): FetchPort {
  return (input, init, target) =>
    new Promise<Response>((resolve, reject) => {
      if (target === null) {
        reject(new TypeError('fetch failed', { cause: new Error('no checked address: this port does not resolve names') }))
        return
      }
      if (init.redirect !== 'error') {
        reject(new TypeError('fetch failed', { cause: new Error('this port follows no redirect: pass redirect: error') }))
        return
      }
      const url = new URL(input)
      const signal = init.signal ?? undefined
      if (signal?.aborted) {
        reject(signal.reason)
        return
      }
      const name = url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname
      const body = init.body === undefined || init.body === null ? undefined : Buffer.from(init.body as Uint8Array)
      const req = httpsRequest(
        {
          // The checked address, never the name: `node:net` calls no resolver for an IP.
          host: target.address,
          family: target.family,
          port: options.tcpPort ?? 443,
          path: `${url.pathname}${url.search}`,
          method: init.method ?? 'GET',
          // SNI and the certificate check stay on the name. An IP-literal host has no server
          // name to send (RFC 6066 forbids one), and is then checked against the address.
          ...(isIP(name) === 0 ? { servername: name } : {}),
          ...(options.ca === undefined ? {} : { ca: [...options.ca] }),
          agent: false,
          // A body is framed by its length, whatever the method. `node:http` frames a GET body
          // neither by length nor by chunks, so without this a GET carrying a body reached the
          // server unframed and was read as the start of a second request (400). Found by
          // 47-13's WASI case at a real node, whose fixture sends a GET with a 17-byte body.
          headers: {
            ...requestHeaders(init),
            host: url.host,
            ...(body === undefined ? {} : { 'content-length': String(body.byteLength) }),
          },
        },
        (res) => {
          const status = res.statusCode ?? 0
          if (status >= 300 && status < 400) {
            res.destroy()
            reject(new TypeError('fetch failed', { cause: new Error(`unexpected redirect ${status}`) }))
            return
          }
          const nullBody = NULL_BODY_STATUSES.has(status) || init.method === 'HEAD'
          if (nullBody) res.resume()
          try {
            resolve(
              new Response(nullBody ? null : (Readable.toWeb(res) as ReadableStream<Uint8Array>), {
                status,
                statusText: res.statusMessage ?? '',
                headers: responseHeaders(res.headers),
              }),
            )
          } catch (cause) {
            res.destroy()
            reject(new TypeError('fetch failed', { cause }))
          }
        },
      )
      const onAbort = (): void => {
        req.destroy(signal?.reason instanceof Error ? signal.reason : undefined)
        reject(signal?.reason)
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      req.on('close', () => signal?.removeEventListener('abort', onAbort))
      req.on('error', (err) => reject(new TypeError('fetch failed', { cause: err })))
      req.end(body)
    })
}
