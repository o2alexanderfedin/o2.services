import type { ChildProcess } from 'node:child_process'

/**
 * Stop a child process a spec spawned, and return only once it has exited — 47-GAPS A22.
 *
 * **This module is test-only**, on `e2e-browser-launch.ts`'s terms: specs import it by relative
 * path, and it is deliberately not re-exported from `packages/node/src/index.ts`.
 *
 * ## Why one helper and not thirty-eight copies
 *
 * Until 2026-11-22, 38 spec files each carried their own copy of the same teardown: send
 * SIGTERM, and if the child has not exited after 10 s, send SIGKILL **and resolve at once**.
 * A SIGKILL is delivered asynchronously, so the promise resolved while the process could
 * still be running, and the spec's `afterAll` then removed the work directory under it. That
 * was seen as `ENOTEMPTY: directory not empty, rmdir '…/member-at-seed/.datastore'` in
 * `closed-fabric-agents` under disk-write contention, where an agent's own shutdown outlived
 * the 10 s SIGTERM budget (47-GAPS-4-REPORT.md, A22).
 *
 * ## The contract
 *
 * - A child that has already exited returns at once.
 * - Otherwise SIGTERM, which `bin/agent.ts` handles by stopping its node.
 * - After `termMs` with no exit, SIGKILL, and then wait for the exit **again**, for at most
 *   `killMs`. A SIGKILL cannot be caught, so the exit follows; the wait is bounded so that a
 *   teardown can never hang a run.
 * - If even that wait runs out, reject by name, with the pid. A teardown that cannot confirm
 *   the process is gone says so, rather than letting the next line remove a directory a live
 *   process may still write into.
 *
 * `child-teardown.node.test.ts` holds this contract against a child that ignores SIGTERM.
 */
export function stopChild(
  child: ChildProcess,
  options: { readonly termMs?: number; readonly killMs?: number } = {},
): Promise<void> {
  const termMs = options.termMs ?? 10_000
  const killMs = options.killMs ?? 10_000
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    let killTimer: ReturnType<typeof setTimeout> | undefined
    const termTimer = setTimeout(() => {
      child.kill('SIGKILL')
      killTimer = setTimeout(() => {
        reject(
          new Error(
            `child ${String(child.pid)} did not exit within ${killMs} ms of SIGKILL ` +
              `(and ${termMs} ms of SIGTERM before it)`,
          ),
        )
      }, killMs)
    }, termMs)
    child.once('exit', () => {
      clearTimeout(termTimer)
      if (killTimer !== undefined) clearTimeout(killTimer)
      resolve()
    })
    child.kill('SIGTERM')
  })
}
