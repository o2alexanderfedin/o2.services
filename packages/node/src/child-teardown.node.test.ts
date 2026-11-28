import { spawn } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { stopChild } from './child-teardown.ts'

/**
 * 47-GAPS A22: `stopChild` returns only once the child has exited, after a SIGKILL too.
 *
 * The child here ignores SIGTERM, which is the case the 38 old copies got wrong: after their
 * timer sent SIGKILL they resolved in the same tick, while the process was still alive. The
 * reading is taken the instant the helper returns, so a helper that resolves before the exit
 * shows a child with no exit code and no signal yet.
 */
function stubborn(): ReturnType<typeof spawn> {
  // 'pipe' on fd 0, for `orphan-leash.node.test.ts`'s rule on spawn sites.
  return spawn(
    process.execPath,
    ['-e', "process.on('SIGTERM', () => {}); process.stdout.write('ready\\n'); setInterval(() => {}, 1000)"],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  )
}

async function ready(child: ReturnType<typeof spawn>): Promise<void> {
  await new Promise<void>((resolve) => child.stdout?.once('data', () => resolve()))
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe('47-GAPS A22 - a spec teardown waits for the child to exit, after SIGKILL too', () => {
  it('returns with a child that ignored SIGTERM already gone, killed by SIGKILL', async () => {
    const child = stubborn()
    await ready(child)
    const pid = child.pid as number
    try {
      await stopChild(child, { termMs: 200, killMs: 2_000 })
      // Read at once, with no await in between: this is what the caller's next line sees.
      expect({ exitCode: child.exitCode, signalCode: child.signalCode }).toEqual({ exitCode: null, signalCode: 'SIGKILL' })
      expect(alive(pid), `child ${pid} was still running when stopChild returned`).toBe(false)
    } finally {
      // A broken helper must not leave this child behind: it ignores SIGTERM by design.
      if (alive(pid)) process.kill(pid, 'SIGKILL')
    }
  })

  it('returns at once for a child that has already exited', async () => {
    const child = spawn(process.execPath, ['-e', ''], { stdio: ['pipe', 'pipe', 'pipe'] })
    await new Promise<void>((resolve) => child.once('exit', () => resolve()))
    const started = performance.now()
    await stopChild(child, { termMs: 60_000 })
    expect(performance.now() - started).toBeLessThan(1_000)
  })

  it('stops a child that honours SIGTERM without sending SIGKILL', async () => {
    const child = spawn(process.execPath, ['-e', "process.stdout.write('ready\\n'); setInterval(() => {}, 1000)"], {
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    await ready(child)
    await stopChild(child, { termMs: 30_000 })
    expect(child.signalCode).toBe('SIGTERM')
  })
})
