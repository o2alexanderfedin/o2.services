/**
 * APP-02 (o2 #61) - the node side of one host-runtime `MessagePort`.
 *
 * Trusted page code builds a {@link HostRuntimeNode} from a node it started and opens one
 * `HostRuntime` per runtime port. The runtime holds only the other end of the port. Every
 * message from it is parsed by {@link parseHostRuntimeRequest} before any node capability is
 * touched, and app ops go through the node's own `openAppEndpoint` (APP-01), so admission, the
 * message bound and the egress tap apply to a runtime's frames exactly as to the node's.
 *
 * What a runtime can never get through this class: a key (none is in {@link HostRuntimeNode}),
 * a connection object, an `RTCDataChannel`, or a delegation signed for it. The capability object
 * is the whole of what the host can reach, so the boundary is read off one interface.
 *
 * The wire shapes and refusal names are `host-runtime-protocol.ts`'s.
 */

import type { Blockstore, ChainResult, Delegation, FetchSession, PublicKeyHex, RecordIndex, VerifyOptions } from '@o2/core'
import {
  HOST_RUNTIME_MAX_IN_FLIGHT,
  HOST_RUNTIME_PROTOCOL_VERSION,
  describeHostRuntimeRefusal,
  encodeHostRuntimeReply,
  parseHostRuntimeRequest,
} from './host-runtime-protocol.ts'
import type { HostRuntimeOutbound, HostRuntimePort, HostRuntimeRefusal, HostRuntimeRequest } from './host-runtime-protocol.ts'
import { DEFAULT_RPC_TIMEOUT_MS, RpcFailure } from './rpc.ts'
import type { RpcEndpoint } from './rpc.ts'
import type { EgressGuard } from './egress.ts'
import type { SovereignCids } from './sovereign-egress.ts'

/**
 * The node capabilities a host may use, assembled by trusted page code from a started node.
 * Both factories expose each member: `peerId`, `nodeKey`, `certificate?.userKey` (the owner),
 * `openAppEndpoint`, `transport.maxMessageBytes`, `blockstore` (verifies what it fetches),
 * `recordIndex`, and `verifyChain` from `@o2/core` with the page's clock bound in.
 */
export interface HostRuntimeNode {
  readonly peerId: string
  readonly nodeKey: PublicKeyHex
  /** The owner's public key (the certificate's `userKey`), or `null` for a node with no owner. */
  readonly ownerKey: PublicKeyHex | null
  /** APP-01: the node's app endpoint on `protocol`, with its admission, bound and egress tap. */
  openAppEndpoint(protocol: string): Promise<RpcEndpoint>
  /**
   * 47-GAPS B10: the node's `releaseAppEndpoint`. It sends the replies already in flight on
   * `protocol`, then closes the endpoint and gives the id back.
   */
  releaseAppEndpoint(protocol: string): Promise<void>
  /** The node's message bound; an app body or a block larger than this is refused up front. */
  readonly maxMessageBytes: number
  readonly blockstore: Blockstore
  /**
   * 47-REVIEW CR-01: the node's durable sovereign set, the one its peer-facing `block` branch
   * consults (`agent.ts`). Required, so an adapter cannot leave it out: `block.get` of a CID in
   * it is refused by name before the store is read. A node that keeps no durable set
   * (`'forgets-sovereignty-between-jobs'`) cannot tell, so it refuses every `block.get`.
   */
  readonly sovereignCids: SovereignCids | 'forgets-sovereignty-between-jobs'
  /**
   * 47-REVIEW CR-01, the live half: the node's egress guard, whose holds name the payloads of
   * sovereign tasks running now. The peer `block` branch scans its reply against them
   * (`refusedReason`); `block.get` does the same, so bytes held by a running sovereign task are
   * refused while the hold lasts, even when they are not in the durable set.
   */
  readonly egress: Pick<EgressGuard, 'violationIn'>
  readonly recordIndex: RecordIndex
  /** `verifyChain` with the clock supplied by the page, never by the runtime. */
  verifyChain(chain: readonly Delegation[], options: Omit<VerifyOptions, 'now'>): ChainResult
  /**
   * APP-02 / CAP-04 (47-19): the app's fetch session, which trusted page code got from the
   * node's `openReachSession(record)` for the app's signed record. Its fetcher is the node's ONE
   * fetch service, so a runtime's fetch is grant-checked and egress-recorded exactly as a WASM
   * guest's is. Absent (page code attached no record, or the node refused it): every `fetch` is
   * refused as not granted. The runtime cannot set it, and nothing it sends carries a label.
   */
  readonly reach?: FetchSession
  /**
   * #61 rule 3 ("a runtime provider identifies itself; its name and version go into the node's
   * start report and telemetry"): the node's own record of the runtimes it hosts, told each
   * runtime's `hello` as it is accepted. Both factories expose one as `hostedRuntimes`. Required,
   * so an adapter cannot leave a hosted runtime out of the node's record.
   */
  readonly hostedRuntimes: Pick<HostedRuntimes, 'record'>
}

/** What a runtime said about itself in `hello` (#61 rule 3). */
export interface HostRuntimeProvider {
  readonly name: string
  readonly version: string
}

/**
 * #61 rule 3 - the runtimes a node has hosted, by the name and version each gave in `hello`,
 * distinct and oldest first, at most {@link HostedRuntimes.LIMIT}. The node-local half of the
 * rule: a runtime attaches after the node started, so the start row (BROW-01, recorded at
 * construction and served to peers) cannot carry it, and a runtime-supplied string sent to a
 * peer or to the telemetry funnel would be a new disclosure, which is the owner's to rule on
 * (47-GAPS B23). Read by the operator through the node.
 *
 * **AMENDED 2026-11-23 — the owner ruled on B23:** *"add the hosted runtime's name and version
 * to the usage telemetry, length-capped, with the disclosure updated."* {@link observe} is how
 * the telemetry learns of a runtime. The demo page passes each provider to
 * `FunnelReporter.hostedRuntime`, which caps both values (`funnelRuntimeLabel`) and sends them
 * only after consent. `DISCLOSURE` version 9 names both fields and both caps. The start row is
 * unchanged: the ruling names the telemetry, not the start report.
 */
export class HostedRuntimes {
  /** Bounded, because page code may open a runtime per tab or per app, without end. */
  static readonly LIMIT = 16
  readonly #providers: HostRuntimeProvider[] = []
  readonly #observers: ((provider: HostRuntimeProvider) => void)[] = []

  /** Record `provider` once; past the bound the oldest leaves first. */
  record(provider: HostRuntimeProvider): void {
    const seen = this.#providers.some((one) => one.name === provider.name && one.version === provider.version)
    if (seen) return
    this.#providers.push({ name: provider.name, version: provider.version })
    if (this.#providers.length > HostedRuntimes.LIMIT) this.#providers.shift()
    for (const observer of this.#observers) observer({ name: provider.name, version: provider.version })
  }

  /**
   * Tell `observer` about every provider already recorded, oldest first, and then about each
   * new one as it is recorded. A provider recorded a second time is not told again. The replay
   * is there because a runtime can say `hello` before the page wires its telemetry, and a
   * runtime that came first must not be missed. 47-GAPS B23.
   */
  observe(observer: (provider: HostRuntimeProvider) => void): void {
    for (const one of this.#providers) observer({ ...one })
    this.#observers.push(observer)
  }

  /** A copy, oldest first. */
  get providers(): readonly HostRuntimeProvider[] {
    return this.#providers.map((one) => ({ ...one }))
  }
}

/** A result the host replies with, or a refusal with its detail. */
type Outcome =
  | { readonly ok: true; readonly fields: { readonly [k: string]: unknown } }
  | { readonly ok: false; readonly refusal: HostRuntimeRefusal; readonly detail: string }

interface Incoming {
  readonly resolve: (body: Uint8Array<ArrayBuffer>) => void
  readonly reject: (cause: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

function failed(detail: string): Outcome {
  return { ok: false, refusal: 'op-failed', detail }
}

function messageOf(cause: unknown): string {
  if (cause instanceof RpcFailure) return `${cause.detail.kind}: ${cause.message}`
  return cause instanceof Error ? cause.message : String(cause)
}

/** The node side of one runtime port. Construct, and `close` when the runtime goes. */
export class HostRuntime {
  readonly #node: HostRuntimeNode
  readonly #port: HostRuntimePort
  readonly #inFlight = new Set<number>()
  readonly #apps = new Map<string, RpcEndpoint>()
  readonly #incoming = new Map<number, Incoming>()
  readonly #listener: (event: MessageEvent) => void
  readonly #onPortClosed: () => void
  #provider: HostRuntimeProvider | null = null
  #nextIncomingId = 1
  #closed = false
  #released: Promise<void> | null = null

  constructor(node: HostRuntimeNode, port: HostRuntimePort) {
    this.#node = node
    this.#port = port
    this.#listener = (event) => {
      this.#receive(event.data)
    }
    // The runtime closing its end is a close of this host: its requests are refused and the
    // app requests waiting on it are answered at once, not left to time out.
    this.#onPortClosed = () => {
      void this.close()
    }
    port.addEventListener('message', this.#listener)
    port.addEventListener('close', this.#onPortClosed)
    port.start()
  }

  /** The runtime's `hello`, once it has sent one; `null` before. */
  get provider(): HostRuntimeProvider | null {
    return this.#provider
  }

  /**
   * Refuse every outstanding request `closed`, fail every app request the runtime has not
   * answered, post a `stop` event and close the port, all at once. Then release every app id
   * this port opened (47-GAPS B10), and resolve when they are released. Idempotent: a second
   * call returns the same promise.
   *
   * The release comes after the failures, and it drains: the node sends the reply to each app
   * request failed above (`{ error: 'the host runtime closed' }`) before it closes the endpoint.
   * Closing the endpoint at once dropped those replies, and 47-14 measured the remote peer
   * waiting out its 30 s timeout. Once released, the id can be opened again on this node, by a
   * second host or by this runtime reconnecting. A release that fails is not thrown: the
   * runtime is gone, and the node keeps the id until it stops.
   */
  close(): Promise<void> {
    if (this.#released !== null) return this.#released
    for (const id of this.#inFlight) this.#post(this.#refusal(id, 'closed', 'the port is closing'))
    this.#inFlight.clear()
    for (const [, waiting] of this.#incoming) {
      clearTimeout(waiting.timer)
      waiting.reject(new Error('the host runtime closed'))
    }
    this.#incoming.clear()
    const opened = [...this.#apps.keys()]
    this.#apps.clear()
    this.#post({ v: HOST_RUNTIME_PROTOCOL_VERSION, event: 'stop' })
    this.#closed = true
    this.#port.removeEventListener('message', this.#listener)
    this.#port.removeEventListener('close', this.#onPortClosed)
    this.#port.close()
    this.#released = Promise.all(
      opened.map((protocol) => this.#node.releaseAppEndpoint(protocol).catch(() => {})),
    ).then(() => {})
    return this.#released
  }

  #refusal(id: number | null, refusal: HostRuntimeRefusal, detail: string): HostRuntimeOutbound {
    return {
      v: HOST_RUNTIME_PROTOCOL_VERSION,
      id,
      ok: false,
      refusal,
      reason: `${describeHostRuntimeRefusal(refusal)}: ${detail}`,
    }
  }

  #post(message: HostRuntimeOutbound): void {
    if (this.#closed) return
    const encoded = encodeHostRuntimeReply(message)
    this.#port.postMessage(encoded.message, encoded.transfer)
  }

  #receive(data: unknown): void {
    if (this.#closed) return
    const parsed = parseHostRuntimeRequest(data)
    if (!parsed.ok) {
      this.#post(this.#refusal(parsed.id, parsed.refusal, parsed.detail))
      return
    }
    const request = parsed.request
    if (this.#inFlight.has(request.id)) {
      this.#post(this.#refusal(request.id, 'duplicate-id', `id ${request.id}`))
      return
    }
    if (this.#inFlight.size >= HOST_RUNTIME_MAX_IN_FLIGHT) {
      this.#post(this.#refusal(request.id, 'too-many-in-flight', `id ${request.id}`))
      return
    }
    if (this.#provider === null && request.op !== 'hello') {
      this.#post(this.#refusal(request.id, 'hello-required', `op ${request.op}`))
      return
    }
    this.#inFlight.add(request.id)
    void this.#perform(request).then(
      (outcome) => this.#settle(request.id, outcome),
      (cause: unknown) => this.#settle(request.id, failed(messageOf(cause))),
    )
  }

  #settle(id: number, outcome: Outcome): void {
    // Closed meanwhile: `close` already answered this id `closed`.
    if (this.#closed || !this.#inFlight.delete(id)) return
    if (outcome.ok) {
      this.#post({ ...outcome.fields, v: HOST_RUNTIME_PROTOCOL_VERSION, id, ok: true })
    } else {
      this.#post(this.#refusal(id, outcome.refusal, outcome.detail))
    }
  }

  async #perform(request: HostRuntimeRequest): Promise<Outcome> {
    const node = this.#node
    switch (request.op) {
      case 'hello': {
        if (this.#provider !== null) return { ok: false, refusal: 'malformed', detail: 'hello was already sent' }
        this.#provider = { name: request.name, version: request.version }
        node.hostedRuntimes.record(this.#provider)
        return { ok: true, fields: { protocolVersion: HOST_RUNTIME_PROTOCOL_VERSION } }
      }
      case 'whoami':
        return { ok: true, fields: { peerId: node.peerId, nodeKey: node.nodeKey, ownerKey: node.ownerKey } }
      case 'app.open': {
        const rpc = await node.openAppEndpoint(request.protocol)
        if (this.#closed) {
          // Released, not only closed: `close` ran before this id was in `#apps`, so nothing
          // else gives it back (47-GAPS B10).
          await node.releaseAppEndpoint(request.protocol).catch(() => {})
          return failed('the port closed while the endpoint opened')
        }
        this.#apps.set(request.protocol, rpc)
        return { ok: true, fields: {} }
      }
      case 'app.serve': {
        const rpc = this.#apps.get(request.protocol)
        if (rpc === undefined) return { ok: false, refusal: 'app-not-open', detail: request.protocol }
        const protocol = request.protocol
        rpc.serve(async (from, body) => this.#forward(protocol, from, body))
        return { ok: true, fields: {} }
      }
      case 'app.request': {
        const rpc = this.#apps.get(request.protocol)
        if (rpc === undefined) return { ok: false, refusal: 'app-not-open', detail: request.protocol }
        // A body over the bound is refused here, by name, before anything is sent. A body AT the
        // bound passes this check and its frame (the body plus the request envelope) is over the
        // bound, so the receiving node's transport resets the stream before reading the body,
        // and the runtime reads `op-failed` naming that reset: the same bound, applied to the
        // frame (measured in `host-runtime.node.test.ts`).
        if (request.body.byteLength > node.maxMessageBytes) {
          return {
            ok: false,
            refusal: 'body-too-large',
            detail: `${request.body.byteLength} bytes against ${node.maxMessageBytes}`,
          }
        }
        const reply = await rpc.request(request.to, request.body)
        if (reply instanceof Uint8Array) return { ok: true, fields: { body: reply } }
        if (reply !== null && typeof reply === 'object' && !Array.isArray(reply)) {
          const error = (reply as { readonly error?: unknown }).error
          if (typeof error === 'string') return failed(`the remote app failed: ${error.slice(0, 256)}`)
        }
        return failed('the remote app replied with something other than bytes')
      }
      case 'app.reply': {
        const waiting = this.#incoming.get(request.incomingId)
        if (waiting === undefined) {
          return failed(`no unanswered app request ${request.incomingId} (answered, timed out or never sent)`)
        }
        this.#incoming.delete(request.incomingId)
        clearTimeout(waiting.timer)
        waiting.resolve(request.body)
        return { ok: true, fields: {} }
      }
      case 'block.get': {
        // 47-REVIEW CR-01: asked FIRST, before the store, which is a `FetchingBlockstore`: read
        // first, the refusal would depend on whether the block is held. The text is the peer
        // branch's (`agent.ts`) and carries no fact beyond "refused", so a sovereign block and
        // a node that cannot tell read the same.
        const cid = request.cid.toString()
        if (node.sovereignCids === 'forgets-sovereignty-between-jobs' || node.sovereignCids.has(cid)) {
          return { ok: false, refusal: 'refused-by-node', detail: `egress refused: ${cid} on ${node.peerId}` }
        }
        const bytes = await node.blockstore.get(request.cid)
        if (bytes !== undefined && node.egress.violationIn(bytes) !== null) {
          return { ok: false, refusal: 'refused-by-node', detail: `egress refused: ${cid} on ${node.peerId}` }
        }
        return { ok: true, fields: { bytes: bytes ?? null } }
      }
      case 'block.put': {
        if (request.bytes.byteLength > node.maxMessageBytes) {
          return {
            ok: false,
            refusal: 'body-too-large',
            detail: `${request.bytes.byteLength} bytes against ${node.maxMessageBytes}`,
          }
        }
        const cid = await node.blockstore.put(request.bytes)
        return { ok: true, fields: { cid: cid.toString() } }
      }
      case 'providers':
        return { ok: true, fields: { nodeKeys: [...(await node.recordIndex.providers(request.cid))] } }
      case 'recordsFor':
        return { ok: true, fields: { records: (await node.recordIndex.recordsFor(request.nodeKey)) ?? null } }
      case 'fetch': {
        // One text for every not-granted case (47-GAPS B12), the one a guest reads.
        const session = node.reach
        if (session === undefined) {
          return { ok: false, refusal: 'refused-by-node', detail: `network reach not granted on ${node.peerId}` }
        }
        const step = await session.fetch(request.request)
        if (step.kind === 'refused') return { ok: false, refusal: 'refused-by-node', detail: step.reason }
        return { ok: true, fields: { response: step.response } }
      }
      case 'verifyChain': {
        const verdict = node.verifyChain(request.chain as readonly Delegation[], {
          ownerKey: request.ownerKey,
          ownerId: request.ownerId,
          audience: request.audience,
          ability: request.ability as VerifyOptions['ability'],
        })
        return { ok: true, fields: { verdict } }
      }
    }
  }

  /** One inbound app request, handed to the runtime as an `app.incoming` event. */
  async #forward(protocol: string, from: string, body: unknown): Promise<Uint8Array<ArrayBuffer>> {
    if (this.#closed) throw new Error('the host runtime closed')
    if (!(body instanceof Uint8Array)) throw new Error('an app request body is bytes')
    if (this.#incoming.size >= HOST_RUNTIME_MAX_IN_FLIGHT) {
      throw new Error(`the runtime has ${HOST_RUNTIME_MAX_IN_FLIGHT} app requests unanswered`)
    }
    const incomingId = this.#nextIncomingId++
    return new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#incoming.delete(incomingId)
        reject(new Error('the runtime did not answer in time'))
      }, DEFAULT_RPC_TIMEOUT_MS)
      this.#incoming.set(incomingId, { resolve, reject, timer })
      this.#post({ v: HOST_RUNTIME_PROTOCOL_VERSION, event: 'app.incoming', protocol, incomingId, from, body })
    })
  }
}
