/**
 * APP-02 (o2 #61) - the in-tree reference provider: a plain module Web Worker with no runtime.
 *
 * #61's first acceptance criterion asks for a provider that uses a node through the
 * host-runtime protocol alone. This is that provider. It holds no node object, no connection
 * and no key. Its only path to the node is ONE `MessagePort` end, which its page hands it once.
 * The node's side of that port is a `HostRuntime` (`@o2/net`), which parses every message
 * before it acts.
 *
 * **Test support, so no production module imports it.** Specs build it from its URL
 * (`new Worker(new URL('./host-runtime.worker.ts', import.meta.url), { type: 'module' })`):
 * `host-runtime.browser.test.ts` against a real `BrowserNode` on three engines, and
 * `packages/node/src/host-runtime.e2e.test.ts` against a remote peer over real tabs. The
 * reachability guard's orphan-module register names it beside `ORPHAN_MODULE_CEILING`, and the
 * entry closes when an in-tree page or provider loads it by URL.
 *
 * It runs no app code. The page tells it, over the Worker's own channel, what to do next:
 *
 * - `{ kind: 'port', port }` (the port in the transfer list): the one port to the node. The
 *   Worker answers `{ kind: 'ready' }`.
 * - `{ kind: 'ask', ask, op, fields }`: the Worker builds the v1 envelope itself,
 *   `{ v: HOST_RUNTIME_PROTOCOL_VERSION, id, op, ...fields }` with an id of its own, posts it
 *   on the port, and reports the node's reply as `{ kind: 'answer', ask, reply }`.
 *
 * An event the host starts (`app.incoming`, `stop`) is reported as `{ kind: 'event', message }`.
 * The page decides what to answer, by sending another `ask` (an `app.reply`). The Worker
 * answers nothing on its own, so what reaches the node is exactly what the page asked for.
 */

import { HOST_RUNTIME_PROTOCOL_VERSION } from '@o2/net'

/** What the page sends the Worker. Plain data, and one port. */
type Command =
  | { readonly kind: 'port'; readonly port: MessagePort }
  | {
      readonly kind: 'ask'
      readonly ask: number
      readonly op: string
      readonly fields: { readonly [field: string]: unknown }
    }

/** What the Worker reports to the page. */
type Report =
  | { readonly kind: 'ready' }
  | { readonly kind: 'answer'; readonly ask: number; readonly reply: unknown }
  | { readonly kind: 'event'; readonly message: unknown }
  | { readonly kind: 'error'; readonly detail: string }

/** The scope a module Worker runs in, narrowed to what this file uses. */
interface WorkerScope {
  postMessage(message: Report): void
  addEventListener(type: 'message', listener: (event: MessageEvent<Command>) => void): void
}

/**
 * The provider's side of the port. `id` is the Worker's own, one per request, so replies are
 * matched by it and may arrive in any order (the protocol promises no order across ids).
 */
function provide(scope: WorkerScope): void {
  let port: MessagePort | null = null
  let nextId = 0
  const waiting = new Map<number, number>()

  const onNodeMessage = (event: MessageEvent): void => {
    const message = event.data as { readonly id?: unknown; readonly event?: unknown }
    if (typeof message.event === 'string') {
      scope.postMessage({ kind: 'event', message })
      return
    }
    const id = message.id
    const ask = typeof id === 'number' ? waiting.get(id) : undefined
    if (ask === undefined) {
      scope.postMessage({ kind: 'error', detail: `a reply to no request of this Worker: ${String(id)}` })
      return
    }
    waiting.delete(id as number)
    scope.postMessage({ kind: 'answer', ask, reply: message })
  }

  scope.addEventListener('message', (event) => {
    const command = event.data
    if (command.kind === 'port') {
      if (port !== null) {
        scope.postMessage({ kind: 'error', detail: 'this Worker already holds its port' })
        return
      }
      port = command.port
      port.addEventListener('message', onNodeMessage)
      port.start()
      scope.postMessage({ kind: 'ready' })
      return
    }
    if (port === null) {
      scope.postMessage({ kind: 'error', detail: 'no port yet' })
      return
    }
    const id = nextId++
    waiting.set(id, command.ask)
    port.postMessage({ ...command.fields, v: HOST_RUNTIME_PROTOCOL_VERSION, id, op: command.op })
  })
}

// Guarded so importing this module outside a Worker is harmless. A window also has a
// `postMessage`, so the guard is the Worker scope itself, not that method.
if (typeof (globalThis as { WorkerGlobalScope?: unknown }).WorkerGlobalScope !== 'undefined') {
  provide(self as unknown as WorkerScope)
}
