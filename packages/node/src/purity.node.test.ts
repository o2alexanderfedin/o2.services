import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { blocking, commitScope, pathFormProblems, trackedPaths } from './commit-scope.ts'

/**
 * The portability invariant, enforced structurally.
 *
 * Phase 2's acceptance bar was that adding a real network left `@o2/core`
 * byte-for-byte unchanged. That was true — but "was true once" is worth much less
 * than "cannot quietly stop being true". A single `import { tcp } from
 * '@libp2p/tcp'` in the kernel would compile, pass every Node test, and only fail
 * when someone next builds for a browser.
 *
 * So the rule is checked rather than remembered: the portable packages may not
 * reference a platform. `@o2/node` exists to hold everything that must.
 *
 * ## Scanned across every portable package, blocking on the commit
 *
 * The scan is unchanged and stays whole-package. What narrowed on 2026-08-04 is only what
 * a *commit* is refused for. A forbidden import is an exact, single-path fact — the file
 * that writes the import is the file that has to unwrite it, and no union applies — so
 * narrowing here costs nothing and stops this guard holding an agent editing `@o2/node`
 * for an import somebody else is mid-way through adding to `@o2/core`.
 */

const ROOT = fileURLToPath(new URL('../../..', import.meta.url))

/**
 * The commit these findings are judged against, or `NO_COMMIT_SCOPE` outside a commit.
 *
 * Absence is strict: under `npm test` or a verifier every violation in every portable
 * package blocks, exactly as before.
 */
const SCOPE = commitScope()

/**
 * Packages that must run unchanged in Node, a browser, and a Worker — and must not
 * reference libp2p either, because they also have to work over the in-process
 * transport.
 */
const PORTABLE = ['core', 'net', 'bench', 'demo', 'aot']

/**
 * Packages that may use libp2p but still must not touch a platform.
 *
 * `@o2/libp2p` is the middle tier: both `@o2/node` and `@o2/browser` depend on it, so
 * a `node:` import here would break the browser build.
 */
const DUAL_TARGET = ['libp2p', 'browser']

/**
 * Directories under `packages/<pkg>` that this file scans, beyond `src`.
 *
 * `packages/browser/demo` is the Vite build root — `vite.config.ts` sets
 * `root: './demo'`, so `demo/main.ts` is bundled and served to real tabs. It is
 * shipping browser code by every meaning of the phrase, and until 2026-08-01 nothing
 * here looked at it: a `node:` import there would have broken the demo build and
 * passed this file. Scanning `src` alone was an omission, not a scoping decision, so
 * it is corrected rather than documented.
 *
 * `packages/demo` is a different thing despite the name — a package, scanned through
 * `PORTABLE` like any other.
 */
const EXTRA_ROOTS: Readonly<Record<string, readonly string[]>> = {
  browser: ['demo'],
}

/** Absolute directories to scan for one package. */
function rootsOf(pkg: string): string[] {
  return ['src', ...(EXTRA_ROOTS[pkg] ?? [])].map((dir) => join(ROOT, 'packages', pkg, dir))
}

/** One import rule: what to match, and why it is refused. */
interface Rule {
  readonly pattern: RegExp
  readonly why: string
}

/**
 * Import specifiers a portable package may not reference.
 *
 * `node:` covers builtins under the modern prefix. Bare `fs`/`path`-style
 * builtins are not listed because `verbatimModuleSyntax` plus the repo's ESM-only
 * stance makes them unusable anyway, and listing them would false-positive on any
 * local module with a similar name.
 */
const FORBIDDEN: readonly Rule[] = [
  { pattern: /^node:/, why: 'a Node builtin does not exist in a browser' },
  { pattern: /^libp2p$/, why: 'libp2p belongs behind the Transport port, not in the kernel' },
  { pattern: /^@libp2p\//, why: 'libp2p modules belong in an adapter package' },
  { pattern: /^@chainsafe\//, why: 'libp2p crypto modules belong in an adapter package' },
  { pattern: /^@o2\/node$/, why: 'a portable package must not depend on the Node adapters' },
]

/** The subset of the above that also applies to the dual-target tier. */
const NO_PLATFORM: readonly Rule[] = [
  { pattern: /^node:/, why: 'a Node builtin does not exist in a browser' },
  { pattern: /^@o2\/node$/, why: 'a dual-target package must not depend on the Node adapters' },
]

/**
 * `*.node.test.ts` is exempt, and only that suffix.
 *
 * The suffix is not a comment, it is the gate: `vitest.config.ts` excludes
 * `**​/*.node.test.ts` from the browser project, so such a file never runs anywhere
 * but Node and never reaches a bundle. `@o2/demo` commits a `.wasm` next to the
 * `.wat` it was compiled from, and the test that proves the two match has to read
 * both off disk. Refusing that would not make the package more portable — it would
 * only mean the committed binary went unchecked, which is a worse trade than the one
 * this rule exists to prevent.
 *
 * **This exemption costs no shipping code.** That is a claim about the suffix and
 * nothing else — it does not say the scan reaches everything the project ships, and
 * it must not be read as saying so. What the scan reaches is stated by `PORTABLE`,
 * `DUAL_TARGET` and {@link EXTRA_ROOTS}, and it was wrong for a while: the sentence
 * that used to sit here read as a universal guarantee while `packages/browser/demo`
 * — bundled by Vite and served to visitors — was outside every root.
 */
const NODE_ONLY_SPEC = /\.node\.test\.ts$/

async function sourceFiles(dirs: readonly string[]): Promise<string[]> {
  const found: string[] = []
  for (const dir of dirs) {
    // `readdir` throws for a root that is not there, and that is the wanted
    // behaviour: a scanned root that has been moved must fail by name rather than
    // contribute nothing and let the remaining roots carry an unchanged assertion.
    for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.ts')) continue
      if (NODE_ONLY_SPEC.test(entry.name)) continue
      found.push(join(entry.parentPath, entry.name))
    }
  }
  return found
}

/**
 * Every import/export specifier in a source file.
 *
 * The optional `(` covers `await import('…')`, which the pattern did not reach until
 * 2026-08-01. That was a hole rather than a scoping choice: a portable package could
 * have loaded a Node builtin dynamically and this file would have reported it clean.
 * Five dynamic imports exist across the scanned roots today — `multiformats/cid` in
 * `core/src/reduce.ts` and four in `browser/demo/main.ts` — and none of them is
 * forbidden, so closing the hole changed no verdict. It was found by writing the
 * instrument check below, which is the argument for having one.
 */
function specifiersOf(source: string): string[] {
  const found: string[] = []
  // `from '…'` in imports and re-exports, bare `import '…'`, and `import('…')`.
  const pattern = /(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g
  for (const match of source.matchAll(pattern)) {
    const specifier = match[1]
    if (specifier !== undefined) found.push(specifier)
  }
  return found
}

/**
 * The forbidden imports in one file's source, rendered.
 *
 * Split out from the walk for the reason `mutation-ledger.ts` splits `problemsWith`
 * out of its own scan: every assertion in this file has the form
 * `expect(violations).toEqual([])`, and a `specifiersOf` that returned nothing —
 * after a regex edit, or against a syntax its pattern does not reach — would satisfy
 * all of them at once while reading exactly like a clean repository. A pure function
 * over a string can be handed a planted violation and required to find it, which is
 * the only way `[]` means "looked and saw nothing" rather than "did not look".
 */
function violationsIn(label: string, source: string, rules: readonly Rule[]): string[] {
  const found: string[] = []
  for (const specifier of specifiersOf(source)) {
    for (const { pattern, why } of rules) {
      if (pattern.test(specifier)) found.push(`${label} imports "${specifier}" — ${why}`)
    }
  }
  return found
}

/**
 * Repo-relative POSIX, which is the form `git ls-files` prints and a commit scope holds.
 *
 * `ROOT` carries a trailing slash, so the slice already drops the separator. This is the
 * one expression the whole narrowing depends on being right, and it is factored out so
 * that the round-trip case below reads the same code the findings do rather than a copy
 * of it.
 */
function relativeTo(absolute: string): string {
  return absolute.slice(ROOT.length)
}

/** The manifest of one package, as a path a commit can name. */
function manifestPath(pkg: string): string {
  return `packages/${pkg}/package.json`
}

describe('portability of @o2/core and @o2/net', () => {
  for (const pkg of PORTABLE) {
    it(`@o2/${pkg} references no platform-specific module`, async () => {
      const files = await sourceFiles(rootsOf(pkg))
      expect(files.length).toBeGreaterThan(0)

      const violations: { paths: string[]; line: string }[] = []
      let specifiers = 0
      for (const file of files) {
        const source = readFileSync(file, 'utf8')
        specifiers += specifiersOf(source).length
        const relative = relativeTo(file)
        // One path, exactly: an import is written in one file and removed from that same
        // file. Nothing else participates, so there is no union to take.
        violations.push(
          ...violationsIn(relative, source, FORBIDDEN).map((line) => ({ paths: [relative], line })),
        )
      }

      // The file list being non-empty is not the same as the *specifier* list being
      // non-empty, and it is the specifier list the verdict below is computed from.
      expect(specifiers, `${pkg}: read files but extracted no imports`).toBeGreaterThan(0)
      expect(blocking(`purity/${pkg}`, violations, SCOPE)).toEqual([])
    })

    it(`@o2/${pkg} declares no platform-specific dependency`, () => {
      const manifest = JSON.parse(
        readFileSync(join(ROOT, 'packages', pkg, 'package.json'), 'utf8'),
      ) as { dependencies?: Record<string, string> }

      const offending = Object.keys(manifest.dependencies ?? {})
        .filter((name) => FORBIDDEN.some(({ pattern }) => pattern.test(name)))
        .map((name) => ({ paths: [manifestPath(pkg)], line: name }))
      expect(blocking(`purity/${pkg}/manifest`, offending, SCOPE)).toEqual([])
    })
  }
})

describe('dual-target packages touch no platform', () => {
  for (const pkg of DUAL_TARGET) {
    it(`@o2/${pkg} references no Node builtin`, async () => {
      const files = await sourceFiles(rootsOf(pkg))
      expect(files.length).toBeGreaterThan(0)

      const violations: { paths: string[]; line: string }[] = []
      let specifiers = 0
      for (const file of files) {
        const source = readFileSync(file, 'utf8')
        specifiers += specifiersOf(source).length
        const relative = relativeTo(file)
        violations.push(
          ...violationsIn(relative, source, NO_PLATFORM).map((line) => ({
            paths: [relative],
            line,
          })),
        )
      }
      expect(specifiers, `${pkg}: read files but extracted no imports`).toBeGreaterThan(0)
      expect(blocking(`purity/${pkg}`, violations, SCOPE)).toEqual([])
    })
  }

  it('scans the demo Vite actually bundles, not only packages/browser/src', async () => {
    // `EXTRA_ROOTS` is the whole of what puts `demo/main.ts` in jurisdiction, and a
    // root that quietly stopped resolving would take the file back out while every
    // assertion above stayed green. So the membership is asserted, not assumed.
    const files = await sourceFiles(rootsOf('browser'))
    expect(files.some((file) => file.endsWith('packages/browser/demo/main.ts'))).toBe(true)
  })
})

describe('the kernel does not depend on its adapters', () => {
  /**
   * Phase 2's criterion — "the kernel is byte-for-byte unchanged" — was verified at
   * the time with `git diff --name-only develop -- packages/core` returning empty,
   * and is recorded in `phases/phase-2-real-network/SUMMARY.md`. It is deliberately
   * *not* asserted here as a standing rule: that would forbid legitimate kernel
   * fixes, and it already did — Phase 3's blockstore conformance suite found a real
   * aliasing defect in `MemoryBlockstore` that had to be corrected in `@o2/core`.
   *
   * What endures is the dependency direction. Adapters may depend on the kernel;
   * the kernel may never depend on an adapter. That is what keeps a transport swap
   * a one-package change, and it is checked rather than remembered.
   */
  it('has no dependency edge from @o2/core to any adapter package', () => {
    const manifest = JSON.parse(
      readFileSync(join(ROOT, 'packages', 'core', 'package.json'), 'utf8'),
    ) as { dependencies?: Record<string, string> }

    const deps = Object.keys(manifest.dependencies ?? {})
      .filter((name) => name.startsWith('@o2/'))
      .map((name) => ({ paths: [manifestPath('core')], line: name }))
    expect(blocking('purity/core/dependency-direction', deps, SCOPE)).toEqual([])
  })

  it('is checked into git, so the Phase 2 claim stays reproducible', () => {
    // The verification above is only meaningful against real history. If the
    // kernel were untracked, `git diff` would have trivially returned empty and
    // the Phase 2 criterion would have been vacuously "met".
    const tracked = execFileSync('git', ['ls-files', 'packages/core/src'], {
      cwd: ROOT,
      encoding: 'utf8',
    }).trim()
    expect(tracked.split('\n').filter((f) => f.endsWith('.ts')).length).toBeGreaterThan(5)
  })
})

describe('the scanner can fail — proved against planted source, not assumed', () => {
  /**
   * Every verdict in this file is "no violations", and there are three separate ways
   * to produce that from an instrument that is not working: `specifiersOf`'s regex
   * could stop matching, the rule list could stop being applied, or the two could be
   * wired together wrongly. None of them changes what a passing run looks like.
   *
   * This is the check `vocabulary.node.test.ts` and `disclosure-gate.node.test.ts`
   * both carry and this file did not. The gap mattered: this repository has already
   * shipped a pattern that matched nothing — the disclosure gate's
   * `wrangler pages deploy` — and every absence assertion built on it passed for as
   * long as it existed.
   */
  it('extracts the specifier forms the repository actually writes', () => {
    const source = [
      "import { readFileSync } from 'node:fs'",
      "import type { Foo } from '@o2/core'",
      "export { bar } from './local.ts'",
      "import '@libp2p/peer-id'",
      'const lazy = await import("node:path")',
    ].join('\n')
    expect(specifiersOf(source)).toEqual(['node:fs', '@o2/core', './local.ts', '@libp2p/peer-id', 'node:path'])
  })

  it('finds a planted Node builtin in a portable package', () => {
    const violations = violationsIn('planted.ts', "import { readFile } from 'node:fs/promises'\n", FORBIDDEN)
    expect(violations.length).toBe(1)
    // The refusal has to name the specifier and the reason. "A violation was found"
    // would leave a reader grepping for which import, in a package of hundreds.
    expect(violations[0]).toContain('node:fs/promises')
    expect(violations[0]).toContain('does not exist in a browser')
  })

  it('finds a planted libp2p import in a portable package', () => {
    const violations = violationsIn('planted.ts', "import { tcp } from '@libp2p/tcp'\n", FORBIDDEN)
    expect(violations.length).toBe(1)
    expect(violations[0]).toContain('@libp2p/tcp')
  })

  it('lets the dual-target tier import libp2p while still refusing a builtin', () => {
    // The two rule lists are different, and a test that only ever drove one of them
    // would not notice them being swapped.
    expect(violationsIn('planted.ts', "import { tcp } from '@libp2p/tcp'\n", NO_PLATFORM)).toEqual([])
    expect(violationsIn('planted.ts', "import { join } from 'node:path'\n", NO_PLATFORM).length).toBe(1)
  })

  it('reports nothing for source that imports nothing forbidden', () => {
    // The other direction. A classifier that flagged everything would also turn the
    // planted cases above green while being useless.
    expect(violationsIn('planted.ts', "import { publicNodes } from '@o2/core'\n", FORBIDDEN)).toEqual([])
  })

  it('emits repo-relative POSIX paths that a commit scope can match', async () => {
    // The residual fail-open of narrowing, checked from this guard's end. `relativeTo` is
    // one character away from emitting `/packages/…`: well-formed as a string, matching
    // no commit scope, and every violation in every portable package would then read as
    // somebody else's with no red and no output anywhere.
    //
    // A floor rather than an equality on membership, because `sourceFiles` walks the
    // filesystem rather than the index and a concurrent agent's untracked source file
    // legitimately appears. An equality would redden this guard for a file that is not
    // this commit's — which is the defect being fixed, reintroduced by its own check.
    const tracked = trackedPaths(ROOT)
    const attributable = [
      ...(await sourceFiles(rootsOf('core'))).map(relativeTo),
      ...PORTABLE.map(manifestPath),
      ...DUAL_TARGET.map(manifestPath),
    ]
    expect(pathFormProblems(attributable)).toEqual([])
    expect(attributable.filter((path) => tracked.has(path)).length).toBeGreaterThan(10)
    expect(attributable).toContain('packages/core/package.json')
    expect(attributable.some((path) => path.startsWith('packages/core/src/'))).toBe(true)
  })

  it('does not mistake a type annotation for an import', () => {
    // `packages/browser/demo/main.ts:61` is `let node: BrowserNode | null = null`,
    // which contains `node:` and is not an import of anything. Newly in jurisdiction
    // as of the `demo` root, so the false positive it would have caused is written
    // down here rather than discovered by a confusing red.
    expect(violationsIn('planted.ts', 'let node: BrowserNode | null = null\n', FORBIDDEN)).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// APP-02: no StackBlitz code under packages/ (o2 #61)
// ---------------------------------------------------------------------------

/**
 * The WebContainer API is a proprietary product, and using it in production needs a
 * StackBlitz licence. Keeping it out of this repository keeps O2's own licence track
 * unaffected; the provider that wraps it lives in the separate `o2-webcontainer`
 * repository. "Kept out" is checked here rather than remembered.
 *
 * **The family's names are assembled from parts, and that is load-bearing.** This file is
 * under `packages/` and is scanned like every other tracked file — no path is exempt — so
 * a family specifier written literally anywhere in it, a planted control included, would
 * redden the guard against itself. The variable names avoid the family word too, because a
 * template such as `${NAME}/x` puts the variable's *name* into the source text the scanner
 * reads.
 *
 * **What this cannot see, named (47-GAPS A8).** A specifier computed at runtime, such as
 * `import(name)` with a variable, is undecidable by a text scan and is not reached; nor is a path
 * handed to `new URL('…', import.meta.url)` or `new Worker('…')`, which names a file rather than
 * a package. Everything else 47-06 recorded as a silent pass is now read: a `* from` on the line
 * after `export`, a JSDoc `import('…')` type, `.html` under `packages/`, a manifest at any
 * depth, `overrides`, `resolutions` and bundled dependencies, and `package-lock.json`.
 */
const FAMILY_SCOPES: readonly string[] = [
  ['@', 'web', 'container', '/'].join(''),
  ['@', 'stack', 'blitz', '/'].join(''),
]
const FAMILY_WORD = ['stack', 'blitz'].join('')
const [WC_SCOPE = '', SB_SCOPE = ''] = FAMILY_SCOPES

/**
 * Tracked files under `packages/` this guard reads as source: `.ts`, `.tsx`, `.js`, `.jsx`
 * and their `m`/`c` module forms. The `.mts` forms are not optional: two tracked `.d.mts`
 * files exist, and a declaration file can import a package's types.
 */
const SOURCE_EXTENSION = /\.[cm]?[jt]sx?$/

/**
 * Whether a module specifier, a dependency name, a URL or a lockfile path belongs to the family.
 *
 * A scope counts at the start, or after a `/` (47-GAPS A8, form g): a CDN URL such as
 * `https://esm.sh/<scope>api`, a lockfile key `node_modules/<scope>api` and a `resolutions` key
 * `**​/<scope>api` all name the package after a slash, and `startsWith` alone passed each.
 */
function inFamily(name: string): boolean {
  const lowered = name.toLowerCase()
  return (
    FAMILY_SCOPES.some((scope) => lowered.startsWith(scope) || lowered.includes(`/${scope}`)) ||
    lowered.includes(FAMILY_WORD)
  )
}

/**
 * A source text split into its code and its comment text, line for line, so a family name in
 * prose is not read as code and a JSDoc type import in a comment is still read.
 *
 * Conservative in the direction that matters: only a comment that BEGINS its line is blanked,
 * and code after a `*\/` on such a line is kept. A comment that does not begin its line is
 * scanned as code, which can only produce a visible false red, never a silent pass, and so is a
 * `/*` inside a string such as a `packages/*` glob. `/// <reference types=…>` is kept, because
 * it pulls in a package's types.
 *
 * **Stateful since 2026-11-21 (47-GAPS A8, form a).** This read every line that began with `*`
 * as the inside of a block comment, so `export` on one line and `* from '…'` on the next was
 * blanked and passed silently. A line is now inside a comment only if a block opened at the
 * start of an earlier line and has not closed. A template literal whose own line begins with
 * `//` or `/*` is still read as a comment: a named limit, not a reachable form in this tree.
 */
function splitComments(source: string): { readonly code: string; readonly comments: string } {
  const code: string[] = []
  const comments: string[] = []
  let inBlock = false
  for (const line of source.split('\n')) {
    if (inBlock) {
      const close = line.indexOf('*/')
      if (close === -1) {
        code.push('')
        comments.push(line)
        continue
      }
      inBlock = false
      code.push(line.slice(close + 2))
      comments.push(line.slice(0, close))
      continue
    }
    const trimmed = line.trimStart()
    if (trimmed.startsWith('///') && trimmed.includes('<reference')) {
      code.push(line)
      comments.push('')
    } else if (trimmed.startsWith('//')) {
      code.push('')
      comments.push(line)
    } else if (trimmed.startsWith('/*')) {
      const close = trimmed.indexOf('*/', 2)
      if (close === -1) {
        inBlock = true
        code.push('')
        comments.push(line)
      } else {
        code.push(trimmed.slice(close + 2))
        comments.push(trimmed.slice(0, close))
      }
    } else {
      code.push(line)
      comments.push('')
    }
  }
  return { code: code.join('\n'), comments: comments.join('\n') }
}

/**
 * `from '…'`, bare `import '…'`, `import('…')`, `require('…')`, `require.resolve('…')`,
 * `import.meta.resolve('…')` and a triple-slash type reference — over the whole text, so a
 * specifier a formatter moved to the next line is still reached.
 */
const MODULE_REFERENCE =
  /\b(?:from|import|require|require\.resolve|import\.meta\.resolve)\s*\(?\s*['"`]([^'"`\n]+)['"`]|\/\/\/\s*<reference\s+(?:types|path)\s*=\s*['"]([^'"\n]+)['"]/g

/**
 * A type import written in a comment: JSDoc's `{import('…').X}` in a `.js` or `.mjs` file, which
 * TypeScript resolves and so brings a package's types in (47-GAPS A8, form b). Only `import(`
 * is read in comment text. Prose such as `we never import '…'` or `require('…')` in a comment
 * stays prose.
 */
const COMMENT_TYPE_IMPORT = /\bimport\s*\(\s*['"`]([^'"`\n]+)['"`]\s*\)/g

/** Every match of `pattern` in `text`, with the 1-based line its match starts on. */
function matchesWithLines(text: string, pattern: RegExp): { line: number; specifier: string }[] {
  const found: { line: number; specifier: string }[] = []
  let line = 1
  let counted = 0
  for (const match of text.matchAll(pattern)) {
    for (let at = counted; at < match.index; at++) if (text[at] === '\n') line++
    counted = match.index
    const specifier = match[1] ?? match[2]
    if (specifier !== undefined) found.push({ line, specifier })
  }
  return found
}

/** Every module reference in one source text, with the 1-based line its keyword is on. */
function moduleReferencesOf(source: string): { line: number; specifier: string }[] {
  const { code, comments } = splitComments(source)
  return [...matchesWithLines(code, MODULE_REFERENCE), ...matchesWithLines(comments, COMMENT_TYPE_IMPORT)].sort(
    (a, b) => a.line - b.line,
  )
}

/**
 * The family references in one HTML file (47-GAPS A8, form c): an inline `<script>`'s module
 * references, an import map's keys and targets, and every `src` and `href`. HTML comments are
 * blanked first, line for line.
 */
function htmlFamilyReferencesIn(label: string, html: string): string[] {
  const text = html.replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, ' '))
  const lineAt = (offset: number): number => text.slice(0, offset).split('\n').length
  const found: string[] = []
  for (const match of text.matchAll(/\b(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    const url = match[1] ?? match[2] ?? ''
    if (inFamily(url)) found.push(`${label}:${lineAt(match.index)} loads ${url}`)
  }
  for (const match of text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const attributes = match[1] ?? ''
    const body = match[2] ?? ''
    const bodyLine = lineAt(match.index + match[0].indexOf('>') + 1)
    if (/\btype\s*=\s*["']?importmap/i.test(attributes)) {
      // Every key and every target of the map, read as text: a map that does not parse is
      // still searched, rather than skipped.
      for (const entry of body.matchAll(/"([^"\n]*)"/g)) {
        const line = bodyLine + body.slice(0, entry.index).split('\n').length - 1
        if (inFamily(entry[1] ?? '')) found.push(`${label}:${line} maps ${entry[1]}`)
      }
      continue
    }
    for (const { line, specifier } of moduleReferencesOf(body)) {
      if (inFamily(specifier)) found.push(`${label}:${bodyLine + line - 1} imports ${specifier}`)
    }
  }
  return found
}

/** The family specifiers one source text references, rendered `<path>:<line> imports <specifier>`. */
function familyReferencesIn(label: string, source: string): string[] {
  return moduleReferencesOf(source)
    .filter(({ specifier }) => inFamily(specifier))
    .map(({ line, specifier }) => `${label}:${line} imports ${specifier}`)
}

/** The four maps through which a manifest can bring a package in. */
const DEPENDENCY_MAPS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const

/** The family dependencies one parsed manifest declares, rendered `<manifest> <map> <name>`. */
function familyDependenciesIn(label: string, manifest: unknown): string[] {
  const found: string[] = []
  if (typeof manifest !== 'object' || manifest === null) return found
  for (const map of DEPENDENCY_MAPS) {
    const entries = (manifest as Record<string, unknown>)[map]
    if (typeof entries !== 'object' || entries === null) continue
    for (const [name, range] of Object.entries(entries)) {
      if (inFamily(name)) {
        found.push(`${label} ${map} ${name}`)
      } else if (typeof range === 'string' && inFamily(range.replace(/^npm:/, ''))) {
        // An alias installs the family under an innocent name; the target is in the value.
        found.push(`${label} ${map} ${name} (resolves to ${range})`)
      }
    }
  }
  const record = manifest as Record<string, unknown>
  // 47-GAPS A8, form e. `overrides` (npm) nests: a key is a name, `name@range` or `.`, and a
  // value is a version, an `npm:` alias, a `$name` reference or another map. `resolutions`
  // (yarn) is flat, and its keys are paths. Both install a package as surely as a dependency map.
  const walk = (map: string, path: string, value: unknown): void => {
    if (typeof value === 'string') {
      if (inFamily(value.replace(/^npm:/, ''))) found.push(`${label} ${map} ${path} (resolves to ${value})`)
      return
    }
    if (typeof value !== 'object' || value === null) return
    for (const [key, inner] of Object.entries(value)) {
      const at = path === '' ? key : `${path} > ${key}`
      if (inFamily(key)) found.push(`${label} ${map} ${at}`)
      walk(map, at, inner)
    }
  }
  for (const map of ['overrides', 'resolutions'] as const) walk(map, '', record[map])
  for (const map of ['bundleDependencies', 'bundledDependencies'] as const) {
    const names = record[map]
    if (!Array.isArray(names)) continue
    for (const name of names) if (typeof name === 'string' && inFamily(name)) found.push(`${label} ${map} ${name}`)
  }
  return found
}

/** Every tracked manifest, at any depth (47-GAPS A8, form d): it read the root and `packages/<pkg>/` only. */
function isManifestPath(path: string): boolean {
  return path === 'package.json' || path.endsWith('/package.json')
}

/**
 * The family packages a lockfile installs (47-GAPS A8, form f): every key and every string in
 * it, read as text. A lockfile carries no prose, so this cannot read a description as a
 * dependency, and it reaches each place a package is named: a `packages` key ending in
 * `node_modules/<name>`, a `name`, a `resolved` URL, and each dependency map.
 */
function lockfileFamilyIn(label: string, lock: unknown): string[] {
  const found: string[] = []
  const walk = (path: string, value: unknown): void => {
    if (typeof value === 'string') {
      if (inFamily(value)) found.push(`${label} ${path} = ${value}`)
      return
    }
    if (typeof value !== 'object' || value === null) return
    for (const [key, inner] of Object.entries(value)) {
      const at = path === '' ? key : `${path} > ${key}`
      if (inFamily(key)) found.push(`${label} ${at}`)
      walk(at, inner)
    }
  }
  walk('', lock)
  return found
}

describe('APP-02 - no StackBlitz code under packages/ (o2 #61)', () => {
  it('flags a static import, a dynamic import and a require, each with its line', () => {
    const source = [
      `import { WebContainer } from '${WC_SCOPE}api'`,
      'const unrelated = 1',
      `const lazy = await import("${SB_SCOPE}sdk")`,
      `const sdk = require('${FAMILY_WORD}-sdk')`,
      // A formatter may break a long call, so the specifier can sit on the next line.
      'const split = require(',
      `  '${WC_SCOPE}api'`,
      ')',
      `const tpl = await import(\`${SB_SCOPE}sdk\`)`,
      `export * from '${WC_SCOPE}api'`,
    ].join('\n')
    expect(familyReferencesIn('planted.ts', source)).toEqual([
      `planted.ts:1 imports ${WC_SCOPE}api`,
      `planted.ts:3 imports ${SB_SCOPE}sdk`,
      `planted.ts:4 imports ${FAMILY_WORD}-sdk`,
      `planted.ts:5 imports ${WC_SCOPE}api`,
      `planted.ts:8 imports ${SB_SCOPE}sdk`,
      `planted.ts:9 imports ${WC_SCOPE}api`,
    ])
  })

  it('flags the resolve forms and a triple-slash type reference', () => {
    const source = [
      `const where = require.resolve('${WC_SCOPE}api')`,
      `const url = import.meta.resolve('${SB_SCOPE}sdk')`,
      `/// <reference types="${WC_SCOPE}api" />`,
    ].join('\n')
    expect(familyReferencesIn('planted.ts', source)).toEqual([
      `planted.ts:1 imports ${WC_SCOPE}api`,
      `planted.ts:2 imports ${SB_SCOPE}sdk`,
      `planted.ts:3 imports ${WC_SCOPE}api`,
    ])
  })

  it('flags a specifier containing the family word in any case, not only the two scopes', () => {
    expect(inFamily(`${WC_SCOPE}api`)).toBe(true)
    expect(inFamily(`${SB_SCOPE}sdk`)).toBe(true)
    expect(inFamily(`some-${FAMILY_WORD.toUpperCase()}-wrapper`)).toBe(true)
    expect(inFamily('@o2/core')).toBe(false)
    expect(inFamily('webcontainer-lookalike')).toBe(false)
  })

  it('reports nothing when the family is named only in a comment or a plain string', () => {
    const source = [
      `// we never import '${WC_SCOPE}api' here`,
      '/**',
      ` * nor import { x } from '${SB_SCOPE}sdk'`,
      ' */',
      `/* require('${FAMILY_WORD}') */`,
      `const name = '${WC_SCOPE}api'`,
      `const label = "the ${FAMILY_WORD} provider lives elsewhere"`,
      "import { publicNodes } from '@o2/core'",
    ].join('\n')
    expect(familyReferencesIn('planted.ts', source)).toEqual([])
  })

  it('still sees an import that follows a closed comment on the same line', () => {
    // Blanking comments is the one place this scanner can fail open, so the two forms
    // where code shares a line with a comment are pinned.
    const source = [`/* lead */ import a from '${WC_SCOPE}api'`, ` */ import b from '${SB_SCOPE}sdk'`].join('\n')
    expect(familyReferencesIn('planted.ts', source)).toEqual([
      `planted.ts:1 imports ${WC_SCOPE}api`,
      `planted.ts:2 imports ${SB_SCOPE}sdk`,
    ])
  })

  // ── 47-GAPS A8: the silent passes 47-06 recorded, one case per form ─────────────────────

  it('[A8 a] sees an export or import whose `* from` sits on the next line', () => {
    // Every line starting with `*` used to be read as the inside of a block comment.
    const source = [
      'export',
      `* from '${WC_SCOPE}api'`,
      'import',
      `  * as ns from '${SB_SCOPE}sdk'`,
      '/**',
      ` * a real comment: import { x } from '${WC_SCOPE}api'`,
      ' */',
    ].join('\n')
    expect(familyReferencesIn('planted.ts', source)).toEqual([
      `planted.ts:2 imports ${WC_SCOPE}api`,
      `planted.ts:4 imports ${SB_SCOPE}sdk`,
    ])
  })

  it('[A8 b] sees a JSDoc type import, and still reads comment prose as prose', () => {
    const source = [
      `/** @type {import('${WC_SCOPE}api').WebContainer} */`,
      'let box',
      '/**',
      ` * @param {import("${SB_SCOPE}sdk").Project} project`,
      ' */',
      `// we never import '${WC_SCOPE}api' and never require('${FAMILY_WORD}')`,
    ].join('\n')
    expect(familyReferencesIn('planted.js', source)).toEqual([
      `planted.js:1 imports ${WC_SCOPE}api`,
      `planted.js:4 imports ${SB_SCOPE}sdk`,
    ])
  })

  it('[A8 g] sees the family in a URL specifier, after a slash', () => {
    const source = [
      `import { WebContainer } from 'https://esm.sh/${WC_SCOPE}api@1'`,
      `const lazy = await import('https://cdn.example/npm/${WC_SCOPE}api')`,
    ].join('\n')
    expect(familyReferencesIn('planted.ts', source)).toEqual([
      `planted.ts:1 imports https://esm.sh/${WC_SCOPE}api@1`,
      `planted.ts:2 imports https://cdn.example/npm/${WC_SCOPE}api`,
    ])
    expect(inFamily('https://esm.sh/@o2/core')).toBe(false)
  })

  it('[A8 c] reads an HTML file: inline scripts, an import map, src and href, but not a comment', () => {
    const html = [
      '<!doctype html>',
      '<script type="importmap">',
      `  { "imports": { "wc": "https://esm.sh/${WC_SCOPE}api" } }`,
      '</script>',
      '<script type="module">',
      `  import { WebContainer } from '${WC_SCOPE}api'`,
      '</script>',
      `<script src="https://unpkg.com/${SB_SCOPE}sdk"></script>`,
      `<link rel="modulepreload" href='/vendor/${FAMILY_WORD}.js'>`,
      `<!-- <script src="https://unpkg.com/${WC_SCOPE}api"></script> -->`,
      '<script type="module">import { start } from "./main.ts"</script>',
    ].join('\n')
    expect(htmlFamilyReferencesIn('planted.html', html).sort()).toEqual(
      [
        `planted.html:3 maps https://esm.sh/${WC_SCOPE}api`,
        `planted.html:6 imports ${WC_SCOPE}api`,
        `planted.html:8 loads https://unpkg.com/${SB_SCOPE}sdk`,
        `planted.html:9 loads /vendor/${FAMILY_WORD}.js`,
      ].sort(),
    )
    expect(htmlFamilyReferencesIn('clean.html', '<script type="module" src="./main.ts"></script>')).toEqual([])
  })

  it('finds no family specifier in any tracked source file under packages/', () => {
    const population = [...trackedPaths(ROOT)].filter(
      (path) => path.startsWith('packages/') && SOURCE_EXTENSION.test(path),
    )
    // An empty or truncated walk would pass the verdict below, so the population is
    // asserted first — and this file must be in it, or "no path is exempt" is not true.
    expect(population.length).toBeGreaterThan(500)
    expect(population).toContain('packages/node/src/purity.node.test.ts')
    expect(population).toContain('packages/demo/scripts/compile-kernel.d.mts')

    const findings: { paths: string[]; line: string }[] = []
    let references = 0
    for (const path of population) {
      const absolute = join(ROOT, path)
      // A tracked file deleted in the working tree holds no import; reading it would
      // redden this guard for somebody else's in-flight delete.
      if (!existsSync(absolute)) continue
      const source = readFileSync(absolute, 'utf8')
      references += moduleReferencesOf(source).length
      findings.push(...familyReferencesIn(path, source).map((line) => ({ paths: [path], line })))
    }
    // Files read is not imports read, and the verdict is computed from the imports.
    expect(references, 'read the tree but extracted almost no imports').toBeGreaterThan(1000)
    expect(blocking('purity/app-02/source', findings, SCOPE)).toEqual([])
  })

  it('flags a family name in each dependency map, naming the manifest and the map', () => {
    const planted = {
      dependencies: { [`${WC_SCOPE}api`]: '^1.0.0', '@o2/core': '*' },
      devDependencies: { [`${SB_SCOPE}sdk`]: '^1.0.0' },
      peerDependencies: { [`${FAMILY_WORD}-thing`]: '*' },
      optionalDependencies: { [`${WC_SCOPE}api`]: '*' },
    }
    expect(familyDependenciesIn('planted/package.json', planted)).toEqual([
      `planted/package.json dependencies ${WC_SCOPE}api`,
      `planted/package.json devDependencies ${SB_SCOPE}sdk`,
      `planted/package.json peerDependencies ${FAMILY_WORD}-thing`,
      `planted/package.json optionalDependencies ${WC_SCOPE}api`,
    ])
  })

  it('flags an npm alias whose name is innocent and whose target is in the family', () => {
    // `"sandbox": "npm:<family>@1"` installs the family under another name, so a scan of
    // keys alone would pass it.
    const planted = { dependencies: { sandbox: `npm:${WC_SCOPE}api@^1.0.0` } }
    expect(familyDependenciesIn('planted/package.json', planted)).toEqual([
      `planted/package.json dependencies sandbox (resolves to npm:${WC_SCOPE}api@^1.0.0)`,
    ])
  })

  it('reports nothing for a manifest with no family dependency', () => {
    const clean = { name: '@o2/x', dependencies: { '@o2/core': '*' }, devDependencies: { vitest: '4.1.10' } }
    expect(familyDependenciesIn('planted/package.json', clean)).toEqual([])
  })

  it('[A8 d] counts a manifest at any depth, not only packages/<pkg>/', () => {
    expect(isManifestPath('package.json')).toBe(true)
    expect(isManifestPath('packages/demo/package.json')).toBe(true)
    expect(isManifestPath('packages/demo/fixtures/nested/package.json')).toBe(true)
    expect(isManifestPath('tools/x/package.json')).toBe(true)
    expect(isManifestPath('packages/demo/notpackage.json')).toBe(false)
    expect(isManifestPath('packages/demo/package.json.bak')).toBe(false)
  })

  it('[A8 e] flags the family in overrides, resolutions and bundled dependencies', () => {
    const planted = {
      overrides: {
        [`${WC_SCOPE}api@^1`]: '1.0.0',
        vite: { [`${SB_SCOPE}sdk`]: '1.0.0' },
        sandbox: `npm:${WC_SCOPE}api@1`,
      },
      resolutions: { [`some-tool/${WC_SCOPE}api`]: '1.0.0' },
      bundleDependencies: [`${FAMILY_WORD}-thing`, '@o2/core'],
    }
    expect(familyDependenciesIn('planted/package.json', planted)).toEqual([
      `planted/package.json overrides ${WC_SCOPE}api@^1`,
      `planted/package.json overrides vite > ${SB_SCOPE}sdk`,
      `planted/package.json overrides sandbox (resolves to npm:${WC_SCOPE}api@1)`,
      `planted/package.json resolutions some-tool/${WC_SCOPE}api`,
      `planted/package.json bundleDependencies ${FAMILY_WORD}-thing`,
    ])
    expect(familyDependenciesIn('clean/package.json', { overrides: { vite: { esbuild: '1' } } })).toEqual([])
  })

  it('[A8 f] flags the family in a lockfile, by key, name, resolved URL and dependency map', () => {
    const lock = {
      lockfileVersion: 3,
      packages: {
        '': { name: 'o2', dependencies: { '@o2/core': '*' } },
        [`node_modules/${WC_SCOPE}api`]: {
          version: '1.0.0',
          resolved: `https://registry.npmjs.org/${WC_SCOPE}api/-/api-1.0.0.tgz`,
        },
        'node_modules/innocent': { version: '1.0.0', dependencies: { [`${SB_SCOPE}sdk`]: '^1' } },
      },
    }
    expect(lockfileFamilyIn('planted-lock.json', lock)).toEqual([
      `planted-lock.json packages > node_modules/${WC_SCOPE}api`,
      `planted-lock.json packages > node_modules/${WC_SCOPE}api > resolved = https://registry.npmjs.org/${WC_SCOPE}api/-/api-1.0.0.tgz`,
      `planted-lock.json packages > node_modules/innocent > dependencies > ${SB_SCOPE}sdk`,
    ])
    expect(lockfileFamilyIn('clean-lock.json', { packages: { 'node_modules/vite': { version: '8.1.5' } } })).toEqual([])
  })

  it('finds no family dependency in any tracked package.json, at any depth', () => {
    // 47-GAPS A8, form d: this read the root and `packages/<pkg>/` only.
    const manifests = [...trackedPaths(ROOT)].filter(isManifestPath)
    // Counted a second way, by git's own pathspec, so a filter that dropped a manifest
    // would show as a mismatch rather than as a clean verdict over fewer files.
    const listed = execFileSync('git', ['ls-files', '-z', '--', ':(glob)**/package.json'], {
      cwd: ROOT,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((path) => path.length > 0)
    expect(manifests.length).toBe(listed.length)
    expect(manifests).toContain('package.json')
    expect(manifests.length).toBeGreaterThan(5)

    const findings = manifests.flatMap((path) =>
      familyDependenciesIn(path, JSON.parse(readFileSync(join(ROOT, path), 'utf8')) as unknown).map((line) => ({
        paths: [path],
        line,
      })),
    )
    expect(blocking('purity/app-02/manifest', findings, SCOPE)).toEqual([])
  })

  it('[A8 c] finds no family reference in any tracked .html file under packages/', () => {
    const population = [...trackedPaths(ROOT)].filter((path) => path.startsWith('packages/') && path.endsWith('.html'))
    const listed = execFileSync('git', ['ls-files', '-z', '--', ':(glob)packages/**/*.html'], { cwd: ROOT, encoding: 'utf8' })
      .split('\0')
      .filter((path) => path.length > 0)
    expect(population.length).toBe(listed.length)
    expect(population).toContain('packages/browser/demo/index.html')
    const findings: { paths: string[]; line: string }[] = []
    let scripts = 0
    for (const path of population) {
      const absolute = join(ROOT, path)
      if (!existsSync(absolute)) continue
      const html = readFileSync(absolute, 'utf8')
      scripts += [...html.matchAll(/<script\b/gi)].length
      findings.push(...htmlFamilyReferencesIn(path, html).map((line) => ({ paths: [path], line })))
    }
    // The files hold scripts, so the verdict below was computed over something.
    expect(scripts, 'read the HTML files but found no script element').toBeGreaterThan(0)
    expect(blocking('purity/app-02/html', findings, SCOPE)).toEqual([])
  })

  it('[A8 f] finds no family package in package-lock.json', () => {
    const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8')) as { packages?: Record<string, unknown> }
    // An empty or unparsed lockfile would pass the verdict, so it is shown to hold this tree's
    // install first: 485 entries on 2026-11-21, libp2p among them.
    expect(Object.keys(lock.packages ?? {}).length).toBeGreaterThan(100)
    expect(Object.keys(lock.packages ?? {})).toContain('node_modules/libp2p')
    const findings = lockfileFamilyIn('package-lock.json', lock).map((line) => ({ paths: ['package-lock.json'], line }))
    expect(blocking('purity/app-02/lockfile', findings, SCOPE)).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// The strict-type settings are pinned, because a flag is one edit from gone
// ---------------------------------------------------------------------------

/**
 * Every strict setting `tsconfig.json` carries, asserted by name.
 *
 * **A compiler flag is the cheapest thing in this repository to delete.** Turning one off
 * makes an error disappear, the tree goes green, and nothing anywhere says a rule was
 * dropped — the exact shape this file's own header calls "was true once" being worth much
 * less than "cannot quietly stop being true".
 *
 * Eight were added on 2026-08-27 and each was MEASURED against the tree one at a time before
 * being turned on. Five cost nothing — they pin behaviour the code already had.
 * `noPropertyAccessFromIndexSignature` cost 13 call sites and `allowUnreachableCode: false`
 * cost one; both were paid rather than deferred, and `noUnusedLocals` is deliberately absent
 * with its cost recorded below.
 *
 * The list is a literal on purpose: reading the values out of the file and comparing them to
 * themselves would pass against any file at all.
 */
describe('tsconfig.json keeps every strict-type setting it has paid for', () => {
  const TSCONFIG = readFileSync(join(ROOT, 'tsconfig.json'), 'utf8')

  /** Each flag with the reading that justifies it, so a future reader gets the price too. */
  const REQUIRED: readonly (readonly [string, boolean, string])[] = [
    ['strict', true, 'the family the rest of these extend'],
    ['noUncheckedIndexedAccess', true, 'arr[i] is T | undefined — the single highest-value flag here'],
    ['exactOptionalPropertyTypes', true, 'an optional field cannot be set to undefined explicitly'],
    ['noImplicitOverride', true, 'an override that stops overriding is reported'],
    ['isolatedDeclarations', true, 'every export states its own type; also what lets the build skip the TS API'],
    ['verbatimModuleSyntax', true, 'type imports are erased predictably — load-bearing under node --strip-types'],
    ['noUnusedParameters', true, 'measured 0 errors when added'],
    ['noFallthroughCasesInSwitch', true, 'measured 0'],
    ['noImplicitReturns', true, 'measured 0'],
    ['useUnknownInCatchVariables', true, 'catch (e) is unknown, not any — measured 0'],
    ['erasableSyntaxOnly', true, 'no enums/namespaces/parameter properties — this tree runs .ts directly'],
    ['noPropertyAccessFromIndexSignature', true, 'measured 13 hits, all env vars and parsed JSON; paid'],
    ['allowUnreachableCode', false, 'measured 1 hit, an if (false) yield that bought nothing; paid'],
  ]

  it('is a file with settings in it, so the assertions below are not true of nothing', () => {
    expect(TSCONFIG.length).toBeGreaterThan(200)
    expect(TSCONFIG).toContain('"compilerOptions"')
  })

  for (const [flag, value, why] of REQUIRED) {
    it(`keeps ${flag}: ${String(value)} — ${why}`, () => {
      // Matched with the value, so flipping a `true` to `false` fails rather than passing on
      // the key's mere presence.
      const pattern = new RegExp(`"${flag}"\\s*:\\s*${String(value)}\\b`)
      expect(
        pattern.test(TSCONFIG),
        `tsconfig.json no longer sets "${flag}": ${String(value)}. ${why}. ` +
          'Removing a strict flag makes errors disappear and says nothing — if this was ' +
          'deliberate, delete the row here in the same commit and record the reading.',
      ).toBe(true)
    })
  }

  it('records why noUnusedLocals is NOT set, so its absence is a decision and not a gap', () => {
    // The one flag measured and declined: 22 errors, and unlike the others they are not
    // uniformly defects — several are deliberately-unused bindings in fixtures and planted
    // mutations. Turning it on would mean editing those for a lint benefit `noUnusedParameters`
    // already gives most of. Named here so nobody re-measures it from scratch.
    expect(TSCONFIG).not.toMatch(/"noUnusedLocals"\s*:\s*true/)
  })
})
