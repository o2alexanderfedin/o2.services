import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { stripComments } from './strip-comments.ts'

/**
 * 47-GAPS A14, owner ruling 2026-11-22: every spec that starts an agent process runs in the
 * serial `agents` lane, exactly once, and no spec is dropped by the move.
 *
 * ## What this reads, and why it does not read the config's own list
 *
 * The lanes are read from **vitest itself** (`vitest list --project <name> --filesOnly`), so
 * what is checked is what a run collects, not what the config says it means to collect.
 * The spawners are found by this file's **own** detector, over comment-stripped source, so a
 * rule in `vitest.config.ts` that drifts from it reddens here rather than agreeing with
 * itself. A third reading is a measurement: the files seen starting `bin/agent.ts` when every
 * `node` spec was run alone with a spawn-logging preload, on 2026-11-22.
 */

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const VITEST = join(ROOT, 'node_modules', '.bin', 'vitest')

/** Measured 2026-11-22, not derived: every node spec run alone, spawns of `bin/agent.ts` logged. */
const SEEN_STARTING_AN_AGENT: readonly string[] = [
  'admission-agents',
  'agent-handshake',
  'bench-fabric',
  'bench-process-ladder',
  'capability-dispatch',
  'certificate-verification',
  'checkpoint-agents',
  'churn-agents',
  'closed-fabric-agents',
  'coverage-agents',
  'discovery-agents',
  'egress-refusal',
  'enrollment-cost',
  'enrollment',
  'enrolment-needs-no-reservation',
  'identity-at-rest',
  'late-combine',
  'orphan-leash',
  'owner-domain-agents',
  'peer-dial',
  'quorum-agents',
  'relay-admission',
  'reservation-exhaustion',
  'result-signature',
  'signed-artifact',
  'sovereign-aggregation',
  'sovereignty-placement',
  'speculation-agents',
  'tree-reduce-agents',
  'two-process',
].map((name) => `packages/node/src/${name}.node.test.ts`)

/** The files one project collects, as repo-relative paths. */
function collected(project: string): readonly string[] {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) {
    // A nested run must not inherit this run's worker identity or its unit-only switch.
    if (key.startsWith('VITEST') || key === 'O2_UNIT_ONLY' || key === 'NODE_OPTIONS') continue
    env[key] = value
  }
  const out = execFileSync(VITEST, ['list', '--project', project, '--filesOnly'], {
    cwd: ROOT,
    env,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  return out
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.endsWith('.test.ts'))
    .map((line) => line.slice(line.indexOf('packages/')))
    .sort()
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules') continue
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) walk(path, out)
    else out.push(path)
  }
  return out
}

/** Every `packages/<pkg>/src` spec a node-environment lane should collect. */
const POPULATION: readonly string[] = walk(join(ROOT, 'packages'))
  .map((path) => path.slice(ROOT.length))
  .filter((path) => /^packages\/[^/]+\/src\/.*\.test\.ts$/.test(path))
  .filter((path) => !/\.(browser|e2e|perf)\.test\.ts$/.test(path))
  .sort()

/** This file's own reading of "starts an agent process", over code with comments removed. */
function startsAnAgent(path: string): boolean {
  if (!path.endsWith('.node.test.ts')) return false
  const code = stripComments(readFileSync(join(ROOT, path), 'utf8'))
  const namesTheAgent = /new URL\(\s*['"]\.\/bin\/agent\.ts['"]/.test(code)
  const spawns = /\bspawn\(/.test(code)
  const usesProcessFabric = /\bprocessFabric\b[^\n]*from '\.\/bench-fabric\.ts'|from '\.\/bench-fabric\.ts'[\s\S]*\bprocessFabric\(/.test(code)
  return (namesTheAgent && spawns) || usesProcessFabric
}

describe('47-GAPS A14 - every spec that starts an agent is in the agents lane, exactly once', () => {
  const node = collected('node')
  const agents = collected('agents')

  it('collects each node-environment spec in exactly one of the two lanes, and drops none', () => {
    expect(node.filter((path) => agents.includes(path)), 'in both lanes, so it runs twice').toEqual([])
    const union = new Set([...node, ...agents])
    expect(POPULATION.filter((path) => !union.has(path)), 'in neither lane, so it never runs').toEqual([])
    expect([...union].filter((path) => !POPULATION.includes(path))).toEqual([])
  })

  it('puts every spec that starts an agent in the agents lane, and nothing else there', () => {
    const spawners = POPULATION.filter(startsAnAgent)
    expect(spawners.length).toBeGreaterThan(25)
    expect(spawners.filter((path) => !agents.includes(path)), 'starts an agent but runs in the node lane').toEqual([])
    expect(agents.filter((path) => !spawners.includes(path)), 'in the agents lane but starts no agent').toEqual([])
  })

  it('holds every file measured starting bin/agent.ts on 2026-11-22', () => {
    expect(SEEN_STARTING_AN_AGENT.filter((path) => !agents.includes(path))).toEqual([])
  })
}, 60_000)
