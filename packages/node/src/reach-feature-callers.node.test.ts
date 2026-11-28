import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * CAP-04 (47-18) - every production call of `discoverCandidates` derives its
 * `requiredFeatures` from the job's record through `requiredFeaturesFor`.
 *
 * Read from the source, because no behaviour can carry it: every module this repository
 * ships declares no network reach, so `requiredFeaturesFor` is `[]` at all three callers and
 * deleting the argument at any of them changes nothing a running test can observe. This case
 * is what goes red when a caller drops it, or when a fourth caller is added without it.
 */

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))

/** The production callers, and how many calls each holds. */
const CALLERS: readonly (readonly [string, number])[] = [
  ['packages/node/src/bin/agent.ts', 1],
  ['packages/node/src/bin/bench.ts', 1],
  ['packages/browser/demo/main.ts', 1],
]

/** The text of the first argument of each `discoverCandidates(` call: a balanced `{ ... }`. */
function queriesIn(source: string): string[] {
  const queries: string[] = []
  const call = /discoverCandidates\(\s*\{/g
  for (let match = call.exec(source); match !== null; match = call.exec(source)) {
    const open = match.index + match[0].length - 1
    let depth = 0
    let end = open
    for (; end < source.length; end++) {
      if (source[end] === '{') depth++
      else if (source[end] === '}') {
        depth--
        if (depth === 0) break
      }
    }
    queries.push(source.slice(open, end + 1))
  }
  return queries
}

describe('CAP-04 - every discoverCandidates caller asks for the features its record declares', () => {
  for (const [file, count] of CALLERS) {
    it(`${file} passes requiredFeatures: requiredFeaturesFor(...) in each query`, () => {
      const queries = queriesIn(readFileSync(`${ROOT}${file}`, 'utf8'))
      expect(queries).toHaveLength(count)
      for (const query of queries) expect(query).toMatch(/requiredFeatures: requiredFeaturesFor\(/)
    })
  }

  it('finds no other production caller of discoverCandidates', () => {
    // The census is only as good as its list, so the list is checked against the tree:
    // every tracked non-test `.ts` file under `packages/` that holds a call.
    const tracked = execFileSync('git', ['ls-files', '--', 'packages/*.ts'], { cwd: ROOT, encoding: 'utf8' })
      .split('\n')
      .filter((file) => file.length > 0 && !/\.test\.ts$/.test(file) && !file.endsWith('.d.ts'))
    const found = tracked.filter((file) => queriesIn(readFileSync(`${ROOT}${file}`, 'utf8')).length > 0)
    expect(found.sort()).toStrictEqual(CALLERS.map(([file]) => file).sort())
  })
})
