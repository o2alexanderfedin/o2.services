import { MAX_FETCH_RESPONSE_BYTES } from '@o2/core'
import type { FetchStep, GuestFetchRequest, Transport } from '@o2/core'
import { describe, expect, it } from 'vitest'
import { EgressGuard } from './egress.ts'
import {
  DEFAULT_FETCH_TIMEOUT_MS,
  FetchService,
  describeFetchRefusalForOperator,
  describeFetchRefusalForRequestor,
} from './fetch-service.ts'
import type { AddressPinner, FetchPort, FetchRefusal, FetchScope, PinnedAddress } from './fetch-service.ts'

/**
 * CAP-04 - every request is checked before it leaves (plan 47-12, Task 2).
 *
 * The subject is `FetchService`'s policy over a recording fake port and a guard over a
 * transport that sends nowhere. The real TLS socket is `reach-fetch.node.test.ts`'s; here the
 * question is only what reaches the port, what reaches the manifest, and what each audience
 * reads.
 */

const NODE_ID = 'node-under-test'
const GRANT_REF = 'grant-ref-7f3a'
const HOST = 'reach.o2.test'
const OTHER = 'other.o2.test'
const LOOPBACK: PinnedAddress = { address: '127.0.0.1', family: 4 }

function silentTransport(): Transport {
  return { localId: NODE_ID, peers: [], onMessage: () => () => {}, send: async () => {} }
}

interface PortCall {
  readonly url: string
  readonly init: RequestInit
  readonly target: PinnedAddress | null
}

/** A port that records every call and answers with `answer`. */
function recordingPort(answer: (call: PortCall) => Promise<Response> = async () => new Response('ok')): {
  readonly port: FetchPort
  readonly calls: PortCall[]
} {
  const calls: PortCall[] = []
  return {
    calls,
    port: (url, init, target) => {
      const call = { url, init, target }
      calls.push(call)
      return answer(call)
    },
  }
}

function scope(options: { declared?: readonly string[]; granted?: readonly string[]; expiresAt?: number } = {}): FetchScope {
  const declared = options.declared ?? [HOST]
  const granted = options.granted ?? [HOST]
  return {
    isDeclared: (host) => declared.includes(host),
    isGranted: (host) => granted.includes(host),
    expiresAt: options.expiresAt ?? Date.now() + 3_600_000,
    grantRef: GRANT_REF,
    nodeId: NODE_ID,
  }
}

function get(url: string, extra: Partial<GuestFetchRequest> = {}): GuestFetchRequest {
  return { url, method: 'GET', headers: {}, body: new Uint8Array(), ...extra }
}

const pinsLoopback: AddressPinner = async () => ({ ok: true, target: LOOPBACK })

function service(options: {
  port: FetchPort
  egress?: EgressGuard
  pin?: AddressPinner | 'browser-resolves-names'
  now?: () => number
  logLimit?: number
  timeoutMs?: number
}): { readonly fetch: FetchService; readonly egress: EgressGuard } {
  const egress = options.egress ?? new EgressGuard(silentTransport(), 'alice')
  const fetch = new FetchService({
    egress,
    port: options.port,
    pin: options.pin ?? pinsLoopback,
    now: options.now ?? (() => Date.now()),
    logLimit: options.logLimit ?? 64,
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  })
  return { fetch, egress }
}

function reasonOf(step: FetchStep): string {
  if (step.kind !== 'refused') throw new Error(`expected a refusal, got ${JSON.stringify(step)}`)
  return step.reason
}

function bytesOf(step: FetchStep): Uint8Array {
  if (step.kind !== 'response' || 'error' in step.response) throw new Error(`expected a response, got ${JSON.stringify(step)}`)
  return step.response.body
}

const NOT_GRANTED = `network reach not granted on ${NODE_ID}`

describe('CAP-04 - every request is checked before it leaves', () => {
  describe('each refusal arm, before the port', () => {
    const arms: readonly { name: string; request: GuestFetchRequest; scope: FetchScope; starts: string }[] = [
      { name: 'an expired grant', request: get(`https://${HOST}/`), scope: scope({ expiresAt: Date.now() - 1 }), starts: NOT_GRANTED },
      { name: 'an http URL', request: get(`http://${HOST}/`), scope: scope(), starts: 'not-https:' },
      { name: 'an ftp URL', request: get(`ftp://${HOST}/`), scope: scope(), starts: 'not-https:' },
      { name: 'a URL naming a port', request: get(`https://${HOST}:8443/`), scope: scope(), starts: 'port-or-userinfo:' },
      { name: 'a URL naming userinfo', request: get(`https://user@${HOST}/`), scope: scope(), starts: 'port-or-userinfo:' },
      { name: 'a host not declared', request: get(`https://${OTHER}/`), scope: scope(), starts: 'host-not-declared:' },
      { name: 'a URL that does not parse', request: get('not a url'), scope: scope(), starts: 'url-malformed:' },
    ]
    for (const arm of arms) {
      it(`refuses ${arm.name}: the port is never called and the manifest gains nothing`, async () => {
        const { port, calls } = recordingPort()
        let pinned = 0
        const { fetch, egress } = service({
          port,
          pin: async () => {
            pinned += 1
            return { ok: true, target: LOOPBACK }
          },
        })
        const step = await fetch.fetch(arm.request, arm.scope)
        expect(reasonOf(step).startsWith(arm.starts)).toBe(true)
        expect(calls).toEqual([])
        expect(pinned).toBe(0)
        expect(egress.manifest.entries).toEqual([])
        expect(fetch.log).toHaveLength(1)
      })
    }

    // Its own case rather than an arm of the loop above, so the mutation ledger (FS2) can name
    // it by a title that exists in source.
    it('refuses a host the module declares and the operator did not grant, before the port and the manifest', async () => {
      const { port, calls } = recordingPort()
      const { fetch, egress } = service({ port })
      const step = await fetch.fetch(get(`https://${OTHER}/`), scope({ declared: [HOST, OTHER], granted: [HOST] }))
      expect(reasonOf(step)).toBe(NOT_GRANTED)
      expect(calls).toEqual([])
      expect(egress.manifest.entries).toEqual([])
      expect(fetch.log.at(-1)).toContain('(host-not-granted)')
    })

    it('reads an expiry inclusively: refused at the expiry instant, sent one millisecond before it', async () => {
      const expiresAt = 1_000_000
      const { port, calls } = recordingPort()
      const at = { now: expiresAt }
      const { fetch } = service({ port, now: () => at.now })
      expect(reasonOf(await fetch.fetch(get(`https://${HOST}/`), scope({ expiresAt })))).toBe(NOT_GRANTED)
      expect(calls).toHaveLength(0)
      at.now = expiresAt - 1
      expect((await fetch.fetch(get(`https://${HOST}/`), scope({ expiresAt }))).kind).toBe('response')
      expect(calls).toHaveLength(1)
    })
  })

  describe('the audience split', () => {
    for (const [name, request, s] of [
      ['an ungranted host', get(`https://${OTHER}/`), scope({ declared: [HOST, OTHER], granted: [HOST] })],
      ['an expired grant', get(`https://${OTHER}/`), scope({ declared: [OTHER], granted: [OTHER], expiresAt: Date.now() - 1 })],
    ] as const) {
      it(`tells the requestor only that reach was not granted for ${name}, and the operator the host and the grant`, async () => {
        const { port } = recordingPort()
        const { fetch } = service({ port })
        const reason = reasonOf(await fetch.fetch(request, s))
        expect(reason).toBe(NOT_GRANTED)
        expect(reason).not.toContain(OTHER)
        expect(reason).not.toContain(GRANT_REF)
        const line = fetch.log.at(-1) ?? ''
        expect(line).toContain(`host=${OTHER}`)
        expect(line).toContain(`grant=${GRANT_REF}`)
        expect(line).toContain(`expiresAt=${s.expiresAt}`)
      })
    }

    it('refuses an address the pinner refuses with the same requestor text, and the operator line names the address and the rule', async () => {
      const { port, calls } = recordingPort()
      const { fetch, egress } = service({
        port,
        pin: async () => ({ ok: false, address: '10.0.0.7', rule: 'private 10.0.0.0/8' }),
      })
      const reason = reasonOf(await fetch.fetch(get(`https://${HOST}/`), scope()))
      expect(reason).toBe(NOT_GRANTED)
      expect(reason).not.toContain('10.0.0.7')
      expect(reason).not.toContain(HOST)
      expect(calls).toEqual([])
      expect(egress.manifest.entries).toEqual([])
      const line = fetch.log.at(-1) ?? ''
      expect(line).toContain('(address-not-allowed)')
      expect(line).toContain('address=10.0.0.7')
      expect(line).toContain('rule=private 10.0.0.0/8')
      expect(line).toContain(`grant=${GRANT_REF}`)
    })

    it('renders every requestor text in printable ASCII, and never the grant reference', () => {
      const base = { nodeId: NODE_ID, host: HOST, grantRef: GRANT_REF, expiresAt: 5 }
      const all: readonly FetchRefusal[] = [
        { ...base, kind: 'grant-expired', at: 9 },
        { ...base, kind: 'url-malformed' },
        { ...base, kind: 'not-https', scheme: 'http:' },
        { ...base, kind: 'port-or-userinfo' },
        { ...base, kind: 'host-not-declared' },
        { ...base, kind: 'host-not-granted' },
        { ...base, kind: 'address-not-allowed', address: '127.0.0.1', rule: 'loopback 127.0.0.0/8' },
        { ...base, kind: 'egress-refused', violation: 'alice-row' },
        { ...base, kind: 'response-too-large', limit: MAX_FETCH_RESPONSE_BYTES },
      ]
      for (const refusal of all) {
        const text = describeFetchRefusalForRequestor(refusal)
        expect(text).toMatch(/^[\x20-\x7e]+$/)
        expect(text).not.toContain(GRANT_REF)
        expect(describeFetchRefusalForOperator(refusal)).toContain(`grant=${GRANT_REF}`)
      }
    })
  })

  describe('connect-time pinning (47-GAPS A15), as the service sees it', () => {
    it('asks the pinner once per request and hands the port the address it checked, so a second answer is never asked for', async () => {
      // The first answer is public, the second would be private. The service must connect to
      // the first and never ask again: a rebinding resolver gets one question per request.
      const answers: PinnedAddress[] = [
        { address: '93.184.216.34', family: 4 },
        { address: '127.0.0.1', family: 4 },
      ]
      let asked = 0
      const { port, calls } = recordingPort()
      const { fetch } = service({
        port,
        pin: async () => ({ ok: true, target: answers[asked++] as PinnedAddress }),
      })
      await fetch.fetch(get(`https://${HOST}/`), scope())
      expect(asked).toBe(1)
      expect(calls.map((call) => call.target)).toEqual([{ address: '93.184.216.34', family: 4 }])
    })

    it('reports a name that does not resolve as a network failure, and nothing is recorded or sent', async () => {
      const { port, calls } = recordingPort()
      const { fetch, egress } = service({
        port,
        pin: async () => {
          throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' })
        },
      })
      expect(await fetch.fetch(get(`https://${HOST}/`), scope())).toEqual({ kind: 'response', response: { error: 'network' } })
      expect(calls).toEqual([])
      expect(egress.manifest.entries).toEqual([])
    })

    it("passes a null target on the tier that cannot pin", async () => {
      const { port, calls } = recordingPort()
      const { fetch } = service({ port, pin: 'browser-resolves-names' })
      await fetch.fetch(get(`https://${HOST}/`), scope())
      expect(calls.map((call) => call.target)).toEqual([null])
    })
  })

  describe('sovereign bytes in a request', () => {
    const payload = new TextEncoder().encode('alice-sovereign-row-0042')

    for (const [where, request] of [
      ['the body', get(`https://${HOST}/up`, { method: 'POST', body: Uint8Array.from([1, 2, ...payload, 3]) })],
      ['a header', get(`https://${HOST}/up`, { headers: { 'x-row': new TextDecoder().decode(payload) } })],
    ] as const) {
      it(`refuses a registered payload in ${where}: one manifest entry carries the violation, the port is not called`, async () => {
        const egress = new EgressGuard(silentTransport(), 'alice')
        const hold = egress.guard('alice-row', payload)
        try {
          const { port, calls } = recordingPort()
          const { fetch } = service({ port, egress })
          const reason = reasonOf(await fetch.fetch(request, scope()))
          expect(reason).toBe('egress-refused: the request carries the sovereign payload alice-row')
          expect(calls).toEqual([])
          expect(egress.manifest.entries).toHaveLength(1)
          expect(egress.manifest.entries[0]).toMatchObject({ to: `https://${HOST}`, violation: 'alice-row' })
          expect(egress.manifest.violations).toEqual(['alice-row'])
          expect(egress.manifest.totalBytes).toBe(0)
        } finally {
          hold.release()
        }
      })
    }
  })

  describe('remote outcomes are data', () => {
    it('delivers a 404 as a response', async () => {
      const { port } = recordingPort(async () => new Response('missing', { status: 404 }))
      const { fetch } = service({ port })
      const step = await fetch.fetch(get(`https://${HOST}/gone`), scope())
      expect(step).toMatchObject({ kind: 'response', response: { status: 404 } })
      expect(new TextDecoder().decode(bytesOf(step))).toBe('missing')
    })

    it('delivers an AbortError as a timeout', async () => {
      const { port } = recordingPort(async () => {
        throw new DOMException('aborted', 'AbortError')
      })
      const { fetch } = service({ port })
      expect(await fetch.fetch(get(`https://${HOST}/`), scope())).toEqual({ kind: 'response', response: { error: 'timeout' } })
    })

    it('delivers a TypeError, as redirect: error raises on a 302, as a network failure', async () => {
      const { port } = recordingPort(async () => {
        throw new TypeError('fetch failed', { cause: new Error('unexpected redirect') })
      })
      const { fetch, egress } = service({ port })
      expect(await fetch.fetch(get(`https://${HOST}/redirect`), scope())).toEqual({ kind: 'response', response: { error: 'network' } })
      // The request left, so it is on the record, whatever came back.
      expect(egress.manifest.entries).toHaveLength(1)
    })

    it('times out through AbortSignal.timeout on a port that never answers', async () => {
      const { port, calls } = recordingPort(
        (call) =>
          new Promise<Response>((_resolve, reject) => {
            call.init.signal?.addEventListener('abort', () => reject(call.init.signal?.reason), { once: true })
          }),
      )
      const { fetch } = service({ port, timeoutMs: 20 })
      expect(await fetch.fetch(get(`https://${HOST}/hold`), scope())).toEqual({ kind: 'response', response: { error: 'timeout' } })
      expect(calls).toHaveLength(1)
    })

    it('a port that ignores the signal still cannot hold the task past its timeout', async () => {
      const { port } = recordingPort(() => new Promise<Response>(() => {}))
      const { fetch } = service({ port, timeoutMs: 20 })
      expect(await fetch.fetch(get(`https://${HOST}/hold`), scope())).toEqual({ kind: 'response', response: { error: 'timeout' } })
    })

    it('[47-REVIEW WR-05] a port whose body stalls and ignores the signal still cannot hold the task past its timeout', async () => {
      // Headers arrive, one byte of body, then nothing: the body never ends and nothing in the
      // stream listens to `init.signal`.
      const { port } = recordingPort(
        () =>
          Promise.resolve(
            new Response(
              new ReadableStream<Uint8Array>({
                start(controller) {
                  controller.enqueue(new Uint8Array([0x61]))
                },
                pull: () => new Promise<void>(() => {}),
              }),
            ),
          ),
      )
      const { fetch } = service({ port, timeoutMs: 20 })
      expect(await fetch.fetch(get(`https://${HOST}/drip`), scope())).toEqual({ kind: 'response', response: { error: 'timeout' } })
    }, 2_000)

    it('sends redirect: error, credentials: omit and a signal on every request', async () => {
      const { port, calls } = recordingPort()
      const { fetch } = service({ port })
      await fetch.fetch(get(`https://${HOST}/`), scope())
      expect(calls[0]?.init).toMatchObject({ redirect: 'error', credentials: 'omit', method: 'GET' })
      expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal)
      expect(Number.isInteger(DEFAULT_FETCH_TIMEOUT_MS)).toBe(true)
    })
  })

  describe('the response cap, enforced while reading', () => {
    const CHUNK = 65_536

    /** A body of `total` bytes in `CHUNK` pieces that counts its pulls and notices a cancel. */
    function countedBody(total: number | 'endless'): { body: ReadableStream<Uint8Array>; pulls: () => number; cancelled: () => boolean } {
      let pulls = 0
      let sent = 0
      let cancelled = false
      const body = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            pulls += 1
            const left = total === 'endless' ? CHUNK : total - sent
            if (left <= 0) {
              controller.close()
              return
            }
            const n = Math.min(CHUNK, left)
            sent += n
            controller.enqueue(new Uint8Array(n).fill(7))
          },
          cancel() {
            cancelled = true
          },
        },
        { highWaterMark: 0 },
      )
      return { body, pulls: () => pulls, cancelled: () => cancelled }
    }

    it('delivers a body of exactly MAX_FETCH_RESPONSE_BYTES', async () => {
      const counted = countedBody(MAX_FETCH_RESPONSE_BYTES)
      const { port } = recordingPort(async () => new Response(counted.body))
      const { fetch } = service({ port })
      expect(bytesOf(await fetch.fetch(get(`https://${HOST}/big`), scope())).byteLength).toBe(MAX_FETCH_RESPONSE_BYTES)
    })

    it('refuses one byte more by name, and stops reading at the cap', async () => {
      const counted = countedBody('endless')
      const { port } = recordingPort(async () => new Response(counted.body))
      const { fetch } = service({ port })
      const reason = reasonOf(await fetch.fetch(get(`https://${HOST}/endless`), scope()))
      expect(reason).toBe(`response-too-large: the response exceeds the ${MAX_FETCH_RESPONSE_BYTES}-byte cap`)
      expect(counted.cancelled()).toBe(true)
      // The cap is 16 chunks; the 17th crosses it and is the last one read.
      expect(counted.pulls()).toBeLessThanOrEqual(MAX_FETCH_RESPONSE_BYTES / CHUNK + 2)
    })

    it('refuses MAX_FETCH_RESPONSE_BYTES + 1 exactly', async () => {
      const counted = countedBody(MAX_FETCH_RESPONSE_BYTES + 1)
      const { port } = recordingPort(async () => new Response(counted.body))
      const { fetch } = service({ port })
      expect(reasonOf(await fetch.fetch(get(`https://${HOST}/plus-one`), scope())).startsWith('response-too-large:')).toBe(true)
    })
  })

  describe('[probe CAP-04/empty]', () => {
    it('a service that never fetches leaves no fetch entry in the manifest', () => {
      const { port } = recordingPort()
      const { egress } = service({ port })
      expect(egress.manifest.entries).toEqual([])
    })

    it('sends an empty request body as zero bytes, and an empty response body reaches the guest as zero bytes', async () => {
      const { port, calls } = recordingPort(async () => new Response(null, { status: 204 }))
      const { fetch, egress } = service({ port })
      const step = await fetch.fetch(get(`https://${HOST}/empty`, { method: 'POST' }), scope())
      expect(calls[0]?.init.body).toBeUndefined()
      expect(bytesOf(step).byteLength).toBe(0)
      expect(egress.manifest.entries[0]?.bytes).toBe(new TextEncoder().encode(`POST https://${HOST}/empty\r\n\r\n`).byteLength)
    })
  })

  describe('[probe CAP-04/encoding]', () => {
    it('compares the WHATWG hostname: lower-cased, and an IDN as its A-label', async () => {
      const seen: string[] = []
      const s: FetchScope = { ...scope(), isDeclared: (host) => (seen.push(host), true), isGranted: () => true }
      const { port } = recordingPort()
      const { fetch } = service({ port })
      await fetch.fetch(get('https://REACH.O2.TEST/'), s)
      await fetch.fetch(get('https://bücher.o2.test/'), s)
      expect(seen).toEqual(['reach.o2.test', 'xn--bcher-kva.o2.test'])
    })

    it('counts a body in raw bytes, not in characters', async () => {
      const body = new TextEncoder().encode('éé')
      expect(body.byteLength).toBe(4)
      const { port } = recordingPort()
      const { fetch, egress } = service({ port })
      await fetch.fetch(get(`https://${HOST}/b`, { method: 'PUT', body }), scope())
      const head = new TextEncoder().encode(`PUT https://${HOST}/b\r\n\r\n`).byteLength
      expect(egress.manifest.entries).toEqual([{ to: `https://${HOST}`, bytes: head + 4 }])
    })
  })

  describe('the operator log', () => {
    it('writes one line per decision and keeps the newest logLimit of them', async () => {
      const { port } = recordingPort()
      const { fetch } = service({ port, logLimit: 3 })
      expect(fetch.log).toEqual([])
      for (let i = 0; i < 5; i++) await fetch.fetch(get(`https://${OTHER}/${i}`), scope())
      expect(fetch.log).toHaveLength(3)
      await fetch.fetch(get(`https://${HOST}/last`), scope())
      expect(fetch.log).toHaveLength(3)
      expect(fetch.log.at(-1)).toContain('fetch answered host=reach.o2.test')
      expect(fetch.log[0]).toContain('(host-not-declared)')
    })
  })
})
