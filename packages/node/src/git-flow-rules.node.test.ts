import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * The git-flow rules, exercised rather than read.
 *
 * ## Why this file exists at all
 *
 * Until 2026-08-26 these rules lived inline in `.githooks/pre-commit`, and nothing could
 * reach them: a hook runs only during a commit, so the only way to learn what it accepted
 * was to attempt one and watch. That is not a testable shape, and the consequence was
 * measurable — the naming rule had been a *warning* since it was written, and forty-four of
 * the repository's 108 branches carried names it warned about and admitted anyway.
 *
 * The rules moved to `.githooks/git-flow-rules.sh`, which takes its subject as arguments so
 * this file can run it directly. Every case below is the script itself deciding, not a
 * reimplementation of it agreeing with itself.
 *
 * ## What is NOT held here, stated so nobody reads more into a green run
 *
 * That git *invokes* these hooks. `pre-commit` and `pre-merge-commit` are wired by
 * `core.hooksPath`, and this file asserts that wiring and that both files are executable —
 * but a spec cannot make git run a hook without performing the commit it guards. The
 * invocation was watched by hand instead, and the readings are in the commit that added it.
 */

const RULES = fileURLToPath(new URL('../../../.githooks/git-flow-rules.sh', import.meta.url))

/** The script's verdict on one question: `true` for allowed, `false` for refused. */
function decides(args: readonly string[]): boolean {
  try {
    execFileSync('bash', [RULES, ...args], { stdio: 'pipe' })
    return true
  } catch {
    return false
  }
}

/** What the script printed while refusing — its message is half of what it is for. */
function refusalText(args: readonly string[]): string {
  try {
    execFileSync('bash', [RULES, ...args], { stdio: 'pipe' })
    return ''
  } catch (error) {
    const e: unknown = error
    if (typeof e === 'object' && e !== null && 'stderr' in e) {
      const { stderr } = e as { stderr: unknown }
      return stderr instanceof Buffer ? stderr.toString() : String(stderr)
    }
    return ''
  }
}

describe('the git-flow rules are reachable, and they are rules rather than advice', () => {
  it('is wired as the hooks path and both hooks are executable', () => {
    // **Resolved rather than compared as a string, and that is not pedantry.** The first
    // version of this case asserted the literal `.githooks` and went red against
    // `/Volumes/.../o2.services/.githooks` — git had stored an ABSOLUTE path. Which form is
    // stored matters below; what this line asserts is only that it points here.
    const configured = execFileSync('git', ['config', 'core.hooksPath'], {
      encoding: 'utf8',
    }).trim()
    const root = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
    }).trim()
    expect(resolve(root, configured)).toBe(join(root, '.githooks'))
    for (const hook of ['pre-commit', 'pre-merge-commit', 'git-flow-rules.sh']) {
      const path = fileURLToPath(new URL(`../../../.githooks/${hook}`, import.meta.url))
      expect(existsSync(path), `${hook} is missing`).toBe(true)
      // A hook git cannot execute is a hook that silently does nothing, which is the one
      // failure mode a reader would never notice.
      expect(statSync(path).mode & 0o111, `${hook} is not executable`).not.toBe(0)
    }
  })

  /**
   * **A clone gets no enforcement until something wires it, and that was measured here.**
   *
   * `core.hooksPath` lives in `.git/config`, which is not part of the repository — so a
   * fresh clone has hooks on disk and nothing pointing git at them. Every rule in this file
   * would be inert and the tree would look identical. The `prepare` script is what closes
   * it: npm runs it on a plain `npm install`, which is the first thing anybody does.
   *
   * It ends in `|| true` deliberately. A clone without git, or an install from a tarball,
   * would otherwise fail on a line that is about discipline rather than about the build —
   * and the case above is what catches the wiring being absent, so the silence is covered.
   */
  it('wires a fresh clone through npm rather than assuming a machine already knows', () => {
    const pkg: unknown = JSON.parse(
      readFileSync(fileURLToPath(new URL('../../../package.json', import.meta.url)), 'utf8'),
    )
    expect(typeof pkg === 'object' && pkg !== null && 'scripts' in pkg).toBe(true)
    if (typeof pkg !== 'object' || pkg === null || !('scripts' in pkg)) return
    const { scripts } = pkg as { scripts: Record<string, unknown> }
    expect(scripts['prepare']).toBe('git config core.hooksPath .githooks || true')
  })

  /**
   * The prefixes the work actually produces, all of them.
   *
   * `fix`, `chore`, `docs` and `test` are NOT git-flow's own four and are here because the
   * branches were: fifteen, thirteen, twelve and one of them on 2026-08-26. A list that
   * excluded them would be the old warning again, wearing a refusal's clothes.
   */
  const ALLOWED_PREFIXES = [
    'feature',
    'release',
    'hotfix',
    'bugfix',
    'support',
    'fix',
    'chore',
    'docs',
    'test',
  ] as const

  for (const prefix of ALLOWED_PREFIXES) {
    it(`admits ${prefix}/<name>`, () => {
      expect(decides(['check-name', `${prefix}/something-descriptive`])).toBe(true)
    })
  }

  it("admits the harness's own branch shape, which no person types", () => {
    expect(decides(['check-name', 'worktree-agent-a0b0d6213ce31a7b4'])).toBe(true)
  })

  it('refuses a prefix nobody declared, and says how to rename', () => {
    expect(decides(['check-name', 'wip/quick-thing'])).toBe(false)
    expect(refusalText(['check-name', 'wip/quick-thing'])).toContain('git branch -m')
  })

  it('refuses a bare name with no prefix at all', () => {
    expect(decides(['check-name', 'my-branch'])).toBe(false)
  })

  it('refuses a prefix with nothing after it', () => {
    // `feature/` is a prefix, not a branch. Admitting it would let the rule pass on a name
    // that says nothing about the work.
    expect(decides(['check-name', 'feature/'])).toBe(false)
  })

  it('refuses a harness-shaped name that is not the harness shape', () => {
    // The suffix is hex in every one this repository has produced. Matching loosely would
    // turn one exception into a free prefix anybody could reach for.
    expect(decides(['check-name', 'worktree-agent-not-hex'])).toBe(false)
  })
})

describe('merge direction — the rule the missing hook could not apply', () => {
  it('lets main take develop', () => {
    expect(decides(['check-merge', 'main', 'develop'])).toBe(true)
  })

  for (const source of ['hotfix/1.2.3', 'release/2.0.0']) {
    it(`lets main take ${source}`, () => {
      expect(decides(['check-merge', 'main', source])).toBe(true)
    })
  }

  for (const source of ['feature/anything', 'chore/anything', 'fix/anything']) {
    it(`refuses main taking ${source}`, () => {
      expect(decides(['check-merge', 'main', source])).toBe(false)
    })
  }

  it('names the route rather than only refusing', () => {
    expect(refusalText(['check-merge', 'main', 'feature/x'])).toContain('THROUGH develop')
  })

  it('lets develop take a topic branch', () => {
    expect(decides(['check-merge', 'develop', 'feature/x'])).toBe(true)
  })

  it('refuses develop taking main, because that inverts the flow', () => {
    // **This case carries the rule, and the HOOK cannot carry it.** In a healthy tree
    // `git merge-base main develop` is develop, so merging main into develop is a
    // fast-forward — and git does not invoke `pre-merge-commit` for one. Watched on
    // 2026-08-26: the merge printed `Already up to date.`, made a commit, exited 0, and the
    // hook never ran; `--no-ff` did not change it. The rule is still right and still fires
    // the moment the two have genuinely diverged, which is the only time the merge would
    // carry content. See `check_merge` for why `reference-transaction`, which could catch
    // the fast-forward, is deliberately not used.
    expect(decides(['check-merge', 'develop', 'main'])).toBe(false)
  })

  it('names the merge source from the environment, which is where a merge hook finds it', () => {
    // Measured on git 2.33.0: `MERGE_HEAD` does not exist yet when `pre-merge-commit` runs,
    // and `GITHEAD_<sha>=<name>` does. The first version of `merge_source` read only
    // MERGE_HEAD, gave up on every merge, and let two forbidden ones through while a green
    // spec said the rules were sound.
    const named = execFileSync('bash', [RULES, 'merge-source'], {
      encoding: 'utf8',
      env: { ...process.env, GITHEAD_0123456789abcdef: 'feature/from-the-environment' },
    }).trim()
    expect(named).toBe('feature/from-the-environment')
  })

  it('leaves topic-to-topic merges alone', () => {
    // A branch merging another branch is ordinary work and is not this rule's subject.
    expect(decides(['check-merge', 'feature/a', 'feature/b'])).toBe(true)
    expect(decides(['check-merge', 'fix/a', 'develop'])).toBe(true)
  })
})

/**
 * 47-GAPS A16 (o2 #65): with no `node_modules/.bin/vitest` the hook refuses the commit and names
 * the fix. Before this it printed a skip notice and exited 0, so on 2026-11-20 five commits went
 * in with no guard run at all.
 *
 * **A copy of the hook, run against a fake root**, because this checkout's own `node_modules`
 * must not be touched. The fake root is a real repository on a `feature/` branch with one commit
 * and one staged file, so the hook gets past its branch rules and its empty-index exit, and the
 * only thing that differs between the three cases is the runner and the skip flag. A refusal
 * read from an exit code alone would also be produced by an unborn branch, which `git init`
 * leaves; the text is read too.
 *
 * ## The per-case budget, and the measurement it comes from (47.1-GAPS G4, 2026-11-21)
 *
 * These four cases ran on vitest's default 5000 ms and timed out in three node lanes in a row
 * (47.1-05: 7623 ms, 12202 ms and 5749 ms on three different cases). They take 0.3 s to 0.9 s
 * alone. The cost is not CPU and not the hook. Each case builds a fake root: `mkdtemp`,
 * `git init`, three copies, a commit, and `rm` at the end. That is about 40 file creations, and
 * file creation is what slows down under another process's disk writes. Measured with a probe
 * that repeats `fakeRoot` and `runHook` with a mark per phase, beside a spawn calibration
 * (20 x `git --version`) in the same run:
 *
 * | contention | spawn calibration | `init` | `seed` | `hook` | `rm` | case, with runner |
 * |------------|-------------------|--------|--------|--------|------|-------------------|
 * | none (load 8) | 465 ms | 81 ms | 95 ms | 540 ms | 6 ms | 0.74 s to 0.86 s |
 * | 128 CPU burners (load 77 to 86) | 788 ms | | | | | 1.33 s to 1.35 s |
 * | 16 writers, 4 MiB + fsync each in a loop | 477 ms | 0.7 s to 1.4 s | 0.6 s to 1.1 s | 0.7 s to 1.1 s | 0.1 s to 0.8 s | 2.8 s to 3.1 s |
 * | 64 such writers | 475 ms to 516 ms | 0.3 s to 12.0 s | 0.5 s to 11.4 s | 2.1 s to 2.7 s | 4.1 s to 5.7 s | 7.8 s to 25.8 s |
 *
 * So the spawn cost barely moves, CPU contention costs 1.7 times, and disk-write contention
 * costs up to 30 times, almost all of it in the phases that create and remove files. Setting
 * `core.fsync=none` on the fake root's git calls did not change the 16-writer reading, so it is
 * the file creation and not the flush. Nothing in a case waits on a timer or a peer, so the
 * slow case is a correct case on a slow disk.
 *
 * The spec itself, alone, with 64 writers running: with the budget planted back to 5000 ms,
 * all four cases went red with `Test timed out in 5000ms.` after 21.1 s to 29.9 s each; with
 * the budget in, the next run was green, the cases taking 18.6 s to 25.1 s, `real 94.07`,
 * `user 1.99`, `sys 2.01` (a ratio of 0.04: the process waited, it did not compute).
 *
 * `A16_CASE_BUDGET_MS` is 60 s: twice the worst of those readings (29.9 s), and five times
 * the worst lane reading (12.2 s). A hook that hangs, for example on a prompt, still fails,
 * at 60 s. The readings are in 47-GAPS-4-REPORT.md, G4.
 */
const A16_CASE_BUDGET_MS = 60_000

describe('47-GAPS A16 (#65) - the pre-commit hook refuses a commit whose guards have no runner', () => {
  const HOOK = fileURLToPath(new URL('../../../.githooks/pre-commit', import.meta.url))
  const GUARD_SCRIPT = fileURLToPath(new URL('../../../scripts/cheap-guards.sh', import.meta.url))

  /** The parent's environment with every git and guard variable removed. */
  function cleanEnv(extra: Readonly<Record<string, string>> = {}): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {}
    for (const [key, value] of Object.entries(process.env)) {
      if (key.startsWith('GIT_') || key.startsWith('O2_')) continue
      env[key] = value
    }
    return { ...env, ...extra }
  }

  function fakeRoot(withRunner: boolean): string {
    const root = mkdtempSync(join(tmpdir(), 'o2-a16-hook-'))
    // `core.hooksPath` points at the fake root's own, empty hook directory, so the seed commit
    // below runs no hook from this checkout or from a global setting.
    const git = (...args: string[]): void => {
      execFileSync('git', ['-c', `core.hooksPath=${join(root, '.git', 'hooks')}`, ...args], {
        cwd: root,
        env: cleanEnv(),
        stdio: 'pipe',
      })
    }
    git('init', '-q', '-b', 'feature/a16-fake-root')
    git('config', 'user.email', 'a16@o2.test')
    git('config', 'user.name', 'a16')
    mkdirSync(join(root, '.githooks'))
    copyFileSync(HOOK, join(root, '.githooks', 'pre-commit'))
    copyFileSync(RULES, join(root, '.githooks', 'git-flow-rules.sh'))
    mkdirSync(join(root, 'scripts'))
    copyFileSync(GUARD_SCRIPT, join(root, 'scripts', 'cheap-guards.sh'))
    if (withRunner) {
      // A stub runner that says it ran: the control reads that line, so a pass cannot come
      // from the hook stopping before the guards.
      mkdirSync(join(root, 'node_modules', '.bin'), { recursive: true })
      const stub = join(root, 'node_modules', '.bin', 'vitest')
      writeFileSync(stub, '#!/bin/bash\necho "stub vitest $*"\nexit 0\n')
      chmodSync(stub, 0o755)
    }
    writeFileSync(join(root, 'seed.txt'), 'seed\n')
    git('add', 'seed.txt')
    git('commit', '-q', '-m', 'seed')
    writeFileSync(join(root, 'staged.txt'), 'staged\n')
    git('add', 'staged.txt')
    return root
  }

  function runHook(root: string, extra: Readonly<Record<string, string>> = {}): { status: number | null; text: string } {
    const run = spawnSync('bash', [join(root, '.githooks', 'pre-commit')], {
      cwd: root,
      env: cleanEnv(extra),
      encoding: 'utf8',
    })
    return { status: run.status, text: `${run.stdout}${run.stderr}` }
  }

  function withRoot(withRunner: boolean, body: (root: string) => void): void {
    const root = fakeRoot(withRunner)
    try {
      body(root)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  it('refuses with no node_modules, naming npm ci and O2_SKIP_GUARDS=1', () => {
    withRoot(false, (root) => {
      expect(existsSync(join(root, 'node_modules'))).toBe(false)
      const { status, text } = runHook(root)
      expect(status, text).toBe(1)
      expect(text).toContain('node_modules/.bin/vitest')
      expect(text).toContain('commit is refused')
      expect(text).toContain('npm ci')
      expect(text).toContain('O2_SKIP_GUARDS=1')
      expect(text).not.toContain('cheap guards passed')
    })
  }, A16_CASE_BUDGET_MS)

  it('still lets a stated O2_SKIP_GUARDS=1 through, so the refusal is about the runner', () => {
    withRoot(false, (root) => {
      const { status, text } = runHook(root, { O2_SKIP_GUARDS: '1' })
      expect(status, text).toBe(0)
      expect(text).toContain('O2_SKIP_GUARDS=1')
    })
  }, A16_CASE_BUDGET_MS)

  it('runs the guards when the runner is there, so the refusal above is not the branch rules', () => {
    withRoot(true, (root) => {
      const { status, text } = runHook(root)
      expect(status, text).toBe(0)
      expect(text).toContain('stub vitest run --project node')
      expect(text).toContain('cheap guards passed')
    })
  }, A16_CASE_BUDGET_MS)

  it('refuses in cheap-guards.sh too, which CI calls without the hook', () => {
    withRoot(false, (root) => {
      const run = spawnSync('bash', [join(root, 'scripts', 'cheap-guards.sh')], {
        cwd: root,
        env: cleanEnv(),
        encoding: 'utf8',
      })
      expect(run.status, `${run.stdout}${run.stderr}`).toBe(1)
      expect(run.stderr).toContain('npm ci')
    })
  }, A16_CASE_BUDGET_MS)
})
