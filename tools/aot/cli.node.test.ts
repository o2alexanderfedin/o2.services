import { execFileSync, spawn, spawnSync } from 'node:child_process'
import type { SpawnSyncReturns } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { sha256 } from '@o2/core'
import { describeKeyFailure, translationCid } from '@o2/aot'
import type { TranslationKey } from '@o2/aot'
import { blockCid } from '@o2/net'
import {
  classifyEntry,
  describeArgFailure,
  describeEntryVerdict,
  parseAotArgs,
  publishArtifact,
  type EntryVerdict,
} from './cli.ts'
import {
  ELFCONV_IMAGE_TAG,
  IMAGE_RESOLVE_CAP_MS,
  LIFT_TARGET,
  normalizeRepository,
  readTargetFeatures,
  resolveImage,
} from './lift.ts'
import {
  ACCEPTABLE_ARTIFACT,
  FOREIGN_DIGESTS,
  MATCHING_DIGEST,
  cleanupStubs,
  emitDigests,
  stubDir,
  stubDocker,
  stubLift,
  writeAcceptableElf,
} from './stubs.ts'
import { HELLO_GUEST_C, buildGuest, cleanupGuests, guestDir } from './echo-guest.ts'

/**
 * The invocation in the README has to be the invocation that works.
 *
 * `npm run aot:lift -- ./hello` — the documented one, the one with no `--out` —
 * printed usage and exited 1 for the whole life of the tool, because the filter that
 * strips `--out` and its value from the positional arguments used `indexOf`'s `-1`
 * sentinel as if it were an index and dropped `argv[0]` whenever `--out` was absent.
 * The default output path underneath it had never executed.
 *
 * Nothing caught it because there was nothing to catch it with: parsing read
 * `process.argv` directly and answered by calling `process.exit`, so the only probe
 * available was a subprocess. {@link parseAotArgs} returns a value now, and these are
 * the six invocations it has to get right.
 *
 * ## Two halves of the entry guard
 *
 * `cli.ts` both exports the parser and *is* a program, so it only runs `main()` when
 * `argv[1]` is itself. The negative half of that guard is asserted by this file
 * existing: were it removed, importing `./cli.ts` on the line above would run a real
 * container lift against vitest's own argv, and no test below would get the chance to
 * run. The positive half — that the guard still fires when the file is genuinely the
 * program — needs a subprocess, and gets one at the bottom.
 */

describe('the input binary is found wherever --out is not', () => {
  it('defaults the output path to the input path plus .wasm when --out is absent', () => {
    // The regression. `['./hello']` produced no input at all, so this default was
    // unreachable code.
    expect(parseAotArgs(['./hello'])).toEqual({
      ok: true,
      input: './hello',
      out: './hello.wasm',
    })
  })

  it('takes the output path from --out when it follows the input', () => {
    expect(parseAotArgs(['./hello', '--out', 'artifact.wasm'])).toEqual({
      ok: true,
      input: './hello',
      out: 'artifact.wasm',
    })
  })

  it('takes the output path from --out when it precedes the input', () => {
    // The one arrangement the broken filter handled correctly, kept because it is
    // the arrangement that made the bug look impossible.
    expect(parseAotArgs(['--out', 'artifact.wasm', './hello'])).toEqual({
      ok: true,
      input: './hello',
      out: 'artifact.wasm',
    })
  })

  it('does not treat the value of --out as the input binary', () => {
    // The failure this pins is silent rather than loud: lifting `artifact.wasm`
    // instead of `./hello` would run, and would produce a wrong artifact.
    const args = parseAotArgs(['--out', 'artifact.wasm', './hello'])
    expect(args.ok && args.input).toBe('./hello')
  })

  it('carries neither an image nor a docker when neither flag was given', () => {
    // The regression the module comment is about, re-asserted after the parser was
    // rewritten around a consumed-index set. `toEqual` ignores an explicitly
    // `undefined` property, so this is checked by key rather than by value below.
    const args = parseAotArgs(['./hello'])
    expect(args).toEqual({ ok: true, input: './hello', out: './hello.wasm' })
    // An absent flag must leave the property *absent*, not present and `undefined`:
    // `main` spreads these into `LiftOptions`, and under `exactOptionalPropertyTypes`
    // an explicit `undefined` is a different value from an omitted key.
    expect(args.ok && Object.hasOwn(args, 'image')).toBe(false)
    expect(args.ok && Object.hasOwn(args, 'docker')).toBe(false)
  })

  it('takes an image from --image standing before the positional argument', () => {
    // The arrangement that made the original `-1` defect look impossible, applied to
    // the flag this plan adds: a value-flag first, the input second.
    expect(parseAotArgs(['--image', 'o2-local/elfconv:borrowed', './hello'])).toEqual({
      ok: true,
      input: './hello',
      out: './hello.wasm',
      image: 'o2-local/elfconv:borrowed',
    })
  })

  it('reads three value-flags in one invocation without losing the input', () => {
    // No arrangement of the old index arithmetic handled this: it looked for one flag
    // by `indexOf` and filtered two indices. Three flags is where a second sentinel
    // would have had to be invented.
    expect(
      parseAotArgs(['./hello', '--docker', '/tmp/stub/docker', '--out', 'a.wasm', '--image', 'x']),
    ).toEqual({
      ok: true,
      input: './hello',
      out: 'a.wasm',
      docker: '/tmp/stub/docker',
      image: 'x',
    })
  })

  it('takes the argument after a value-flag as its value, even when that looks like a flag', () => {
    // `--out --image ./hello` is a user error either way, and what it must not do is
    // mean two things at once. The old `argv[outAt + 1]` took the next argument
    // whatever it was; the pass that replaced it steps over the value it consumed, so
    // `--image` here is a path and not a second flag. Asserted because the alternative
    // — re-reading a consumed argument — is silent: it would consume `./hello` as
    // `--image`'s value and report no input at all.
    expect(parseAotArgs(['--out', '--image', './hello'])).toEqual({
      ok: true,
      input: './hello',
      out: '--image',
    })
  })

  it('can be pointed at a docker that is not Docker', () => {
    // The half of the refusal proof that lives in the parser. The other half is the
    // subprocess at the bottom of this file: were `main` to stop forwarding this, the
    // spawned CLI would reach the real `docker` and the exit code would change.
    expect(parseAotArgs(['./hello', '--docker', '/tmp/x/docker'])).toEqual({
      ok: true,
      input: './hello',
      out: './hello.wasm',
      docker: '/tmp/x/docker',
    })
  })
})

describe('an unusable command line is refused by name rather than by exit code', () => {
  it('reports no input when there are no arguments at all', () => {
    expect(parseAotArgs([])).toEqual({ ok: false, failure: { kind: 'no-input' } })
  })

  it('reports no input when --out consumed the only two arguments', () => {
    expect(parseAotArgs(['--out', 'artifact.wasm'])).toEqual({
      ok: false,
      failure: { kind: 'no-input' },
    })
  })

  it('reports a missing value when --out is the last argument', () => {
    // Edited by the failure rename, not by a behaviour change: the invocation and its
    // verdict are what they were, and the failure now says *which* flag rather than
    // there being one failure kind per flag. The old kind's name is deliberately not
    // written here — a grep for it across `tools/aot/` is what shows the rename reached
    // every site, and a comment quoting it would read as a site that was missed.
    expect(parseAotArgs(['./hello', '--out'])).toEqual({
      ok: false,
      failure: { kind: 'missing-flag-value', flag: '--out' },
    })
  })

  it('refuses a value-less --image and a value-less --docker by name', () => {
    // One failure kind carrying the flag, rather than three near-identical kinds.
    // Three names that mean the same thing is how a reader stops being able to tell
    // them apart, which is the property the `ArgFailure` doc says naming exists for.
    expect(parseAotArgs(['./hello', '--image'])).toEqual({
      ok: false,
      failure: { kind: 'missing-flag-value', flag: '--image' },
    })
    expect(parseAotArgs(['./hello', '--docker'])).toEqual({
      ok: false,
      failure: { kind: 'missing-flag-value', flag: '--docker' },
    })
  })

  it('reports no input when --image consumed the only two arguments', () => {
    // The flag and its value are consumed, leaving no positional — exactly what
    // `['--out', 'artifact.wasm']` does above. A parser that consumed only the flag
    // would report the *value* as the input binary and lift `x`.
    expect(parseAotArgs(['--image', 'x'])).toEqual({
      ok: false,
      failure: { kind: 'no-input' },
    })
  })

  it('refuses a flag standing where the input binary should be', () => {
    // Accepting it would hand `--verbose` to the container as a path, and the error
    // would arrive minutes later wearing docker's face rather than this tool's.
    expect(parseAotArgs(['--verbose', './hello'])).toEqual({
      ok: false,
      failure: { kind: 'flag-in-input-position', argument: '--verbose' },
    })
  })

  it('says something different for each of the three ways it can refuse', () => {
    // A distinctness check rather than a prose check: the point of naming the
    // failures is that a reader can tell them apart, and three identical strings
    // would satisfy every assertion above.
    const said = [
      describeArgFailure({ kind: 'no-input' }),
      describeArgFailure({ kind: 'missing-flag-value', flag: '--out' }),
      describeArgFailure({ kind: 'flag-in-input-position', argument: '--verbose' }),
    ]
    expect(new Set(said).size).toBe(3)
    expect(said.every((line) => line.trim() !== '')).toBe(true)
  })

  it('names the flag whose value was missing, rather than naming --out for all three', () => {
    // What the rename is for. One kind now covers three flags, so a sentence that
    // still said `--out` would send a reader to the argument they got right.
    expect(describeArgFailure({ kind: 'missing-flag-value', flag: '--image' })).toContain('--image')
    expect(describeArgFailure({ kind: 'missing-flag-value', flag: '--docker' })).toContain(
      '--docker',
    )
    expect(describeArgFailure({ kind: 'missing-flag-value', flag: '--image' })).not.toContain(
      '--out',
    )
  })
})

describe('the file is a program as well as a module', () => {
  const CLI = fileURLToPath(new URL('./cli.ts', import.meta.url))

  it('prints usage and exits 1 when it is run with no arguments', () => {
    // Anti-vacuity for the entry guard. Every assertion above passes just as well
    // with `main()` never wired up at all, and a lifter that exits 0 having done
    // nothing is the worst outcome available. No container is reached: an unusable
    // command line is refused before `liftElf` is called.
    const run = spawnSync(process.execPath, ['--experimental-strip-types', CLI], {
      encoding: 'utf8',
    })
    expect(run.status).toBe(1)
    expect(run.stderr).toContain('usage: npm run aot:lift --')
    // The two flags a person has to be told about to reach the image refusal from a
    // command line at all. A flag the parser accepts and the usage line hides is a
    // flag only whoever wrote it knows exists.
    expect(run.stderr).toContain('--image')
    expect(run.stderr).toContain('--docker')
  })

  it('runs when reached through a symlink that spells the same file differently', () => {
    // The case `realpathSync` was introduced for, and the one that makes the guard
    // more than a string compare. Through the link `argv[1]` is the link's own path,
    // which is not `import.meta.url` — node resolves symlinks when it loads, so the
    // module's URL is the real path. Exit 1 with usage is `main()` having run.
    const dir = mkdtempSync(join(tmpdir(), 'o2-cli-link-'))
    const link = join(dir, 'o2-lift')
    symlinkSync(CLI, link)
    const run = spawnSync(process.execPath, ['--experimental-strip-types', link], {
      encoding: 'utf8',
    })
    expect(run.status).toBe(1)
    expect(run.stderr).toContain('usage: npm run aot:lift --')
  })
})

/**
 * The guard's third answer, which used to be spelled as its second.
 *
 * `invokedAsCommand` was `try { … } catch { return false }`, and `false` means "this
 * file was imported, do nothing" — so every way `realpathSync` can fail produced a
 * process that ran, printed nothing, and exited 0. That is the outcome `cli.ts`'s own
 * docblock calls the worst available, produced by the guard written to prevent it.
 *
 * `classifyEntry` takes its `realpath` as a parameter because this arm cannot be
 * provoked from a real filesystem *here*: node had to resolve `argv[1]` to load
 * anything at all, so by the time the check runs the path has already resolved once.
 * The conditions the finding names — a dangling `node_modules/.bin` entry, `ELOOP`,
 * `EACCES` or `ENOTDIR` on a component, a cwd unlinked under a relative `argv[1]` —
 * all arrive between those two moments. Injecting the throw is what makes the arm
 * reachable at all, and an arm no test can reach is an arm no test can show still
 * fires.
 */
describe('a guard that cannot tell does not answer "no"', () => {
  const MODULE_URL = new URL('./cli.ts', import.meta.url).href
  const CLI = fileURLToPath(new URL('./cli.ts', import.meta.url))

  const throwing = (code: string) => (): string => {
    const error: NodeJS.ErrnoException = new Error(`ENOENT: no such file or directory, ${code}`)
    error.code = code
    throw error
  }

  it('reports undecidable, not another-module, when the path cannot be resolved', () => {
    // The reddening assertion. Against the old guard this whole arm did not exist and
    // the answer was `false`, which the entry point read as "stay inert" and exited 0.
    const verdict = classifyEntry('/some/dangling/link', MODULE_URL, throwing('ENOENT'))
    expect(verdict.kind).toBe('undecidable')
  })

  it('carries the reason the comparison failed rather than only that it did', () => {
    const verdict = classifyEntry('/some/dangling/link', MODULE_URL, throwing('ELOOP'))
    expect(verdict.kind === 'undecidable' && verdict.detail).toContain('ELOOP')
    expect(verdict.kind === 'undecidable' && verdict.entry).toBe('/some/dangling/link')
  })

  it('says it lifted nothing, and does not say the file was imported', () => {
    // Refusal *text*, not merely kind. The defect was a reader being told nothing at
    // all; being told the wrong thing — that this was an ordinary import — would be
    // the same defect wearing a message.
    const text = describeEntryVerdict(
      classifyEntry('/some/dangling/link', MODULE_URL, throwing('ENOENT')),
    )
    expect(text).toContain('could not establish')
    expect(text).toContain('/some/dangling/link')
    expect(text).not.toContain('did nothing')
    expect(text).toMatch(/nothing was lifted/)
  })

  it('never reaches realpath when argv[1] already spells this module', () => {
    // The syscall that can fail is not on the path that does not need it. A throwing
    // `realpath` here would fail this case if the order were reversed.
    const verdict = classifyEntry(CLI, MODULE_URL, throwing('EACCES'))
    expect(verdict.kind).toBe('this-module')
  })

  it('still resolves a symlink through realpath when the spelling differs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'o2-cli-link-'))
    const link = join(dir, 'o2-lift')
    symlinkSync(CLI, link)
    expect(classifyEntry(link, MODULE_URL).kind).toBe('this-module')
  })

  it('is inert for a file that genuinely is something else', () => {
    // The `false` that must survive: importing this module has to stay a no-op, and
    // `another-module` is the only answer that keeps it one.
    const verdict = classifyEntry('/usr/bin/node', MODULE_URL, (path) => path)
    expect(verdict.kind).toBe('another-module')
  })

  it('treats a process with no entry script as an import, not as a failure', () => {
    expect(classifyEntry(undefined, MODULE_URL).kind).toBe('no-entry')
  })

  it('says something different for each of the four answers', () => {
    const every: readonly EntryVerdict[] = [
      { kind: 'this-module' },
      { kind: 'another-module', entry: '/x' },
      { kind: 'no-entry' },
      { kind: 'undecidable', entry: '/x', detail: 'ELOOP' },
    ]
    const said = every.map(describeEntryVerdict)
    expect(new Set(said).size).toBe(4)
    for (const line of said) {
      expect(line.length).toBeGreaterThan(10)
      expect(line).not.toContain('[object')
    }
  })

  it('resolves this very module through the same comparison the program uses', () => {
    // Anti-vacuity: every assertion above would also pass against a `classifyEntry`
    // that never matched anything, since the entry point only *runs* on `this-module`.
    expect(classifyEntry(fileURLToPath(MODULE_URL), MODULE_URL).kind).toBe('this-module')
    expect(pathToFileURL(CLI).href).toBe(MODULE_URL)
  })
})

// ---------------------------------------------------------------------------
// The two halves of AOT-02's criterion, driven through the program a person runs
// ---------------------------------------------------------------------------

/** The labels `describeLift` puts the two CIDs behind. Written down twice on purpose. */
const KEY_CID_LABEL = 'translation key cid: '
const ARTIFACT_CID_LABEL = 'artifact cid: '

/**
 * The CID on the line carrying `label`, or `undefined` if there is no such line.
 *
 * **Off its label, never off the whole of stdout.** Both CIDs the CLI prints are
 * CIDv1/dag-cbor/sha-256, so both render `bafyrei…` and a `/bafy[a-z0-9]+/` match cannot
 * tell them apart — it passes just as well with the two swapped, which is precisely the
 * mutation this phase plants. A shape match here would not be a measurement.
 *
 * The labels live in this file rather than in `stubs.ts` because the labels are what is
 * under test: `describeLift` writing them and this file reading them is the agreement,
 * and an agreement stated once in a shared constant is an agreement nothing checks.
 */
function cidOnLine(stdout: string, label: string): string | undefined {
  const line = stdout.split('\n').find((text) => text.trim().startsWith(label))
  return line === undefined ? undefined : line.trim().slice(label.length).trim()
}

/** Hex of a multihash's bytes, the spelling `liftElf` writes into `inputDigest`. */
function toHex(bytes: Uint8Array): string {
  let out = ''
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0')
  return out
}

/**
 * The five `meta.txt` versions this file hands the stub, so it can recompute the key.
 *
 * Written down here rather than imported: `stubs.ts` keeps its defaults module-private,
 * and a test that recomputed an expected CID from a constant it could not see would be
 * asserting that two copies of one value agree. These are passed *in*, so the expected
 * key is built from what this file gave the container and not from what the container
 * happens to default to.
 *
 * None of them is blank and none of them is the literal `unknown`: a blank one is
 * refused as `blank-version` and would make the emission case assert a failure path by
 * accident.
 */
const STUB_TOOLCHAIN: Readonly<Record<string, string>> = {
  clang: 'Debian clang version 16.0.6 (++20230710042027+7cbf1a259152)',
  'wasi-sdk': 'wasi-sdk-20.0',
  wasmedge: 'wasmedge version 0.13.5',
  'elfconv-commit': 'f4c1d2ab9e7350b6c8d4e1f209a3b5c7d8e9f012',
  'elflift-sha256': '9f8e7d6c5b4a39281706f5e4d3c2b1a09876543210fedcba9876543210fedcba',
}

/**
 * Whether this host has the toolchain image, by the same probe `lift.node.test.ts` uses.
 *
 * Copied and not imported. The two files gate on the same fact and must be able to
 * disagree about it — a shared gate is one place for "the image is here" to become
 * wrong for both.
 */
function imageIsPresent(): boolean {
  try {
    execFileSync('docker', ['image', 'inspect', ELFCONV_IMAGE_TAG, '--format', '{{.Id}}'], {
      stdio: ['ignore', 'ignore', 'ignore'],
      timeout: 60_000,
    })
    return true
  } catch {
    return false
  }
}

const HAVE_IMAGE = imageIsPresent()

/**
 * A borrowed name, and a name the operator is shown — through the real program.
 *
 * Everything above this line is a function called in-process. Both halves of AOT-02's
 * second criterion are about *the command a person types*: "the CLI prints that CID to
 * the operator", and "pointing the CLI at a re-tagged image is refused". A parser spec
 * cannot reach either — `parseAotArgs` returning `{docker: '/tmp/x'}` says nothing about
 * whether `main` forwards it, and `resolveImage`'s own spec proves the refusal exists in
 * a function nobody could reach from a command line until this plan.
 *
 * ## Two budgets, and why the case timeouts are explicit
 *
 * Each case here spawns a node process that loads the whole lift module graph and then
 * spawns a stub `docker`. `liftElf` caps `docker image inspect` at `IMAGE_RESOLVE_CAP_MS`
 * (60 s) when the caller passes no `timeoutMs`, which `main` does not. Vitest's default
 * case budget is 5 s, so the framework's timer would be the first to fire and the case
 * would die with nothing to report — the same defect `lift.node.test.ts` records against
 * its own `CASE_BUDGET_MS`. The explicit budgets below are configuration, not
 * measurement: they exist so that whichever timer fires is the one that knows why.
 */
describe('the command a person types names what it produced, and refuses a borrowed name', () => {
  const CLI = fileURLToPath(new URL('./cli.ts', import.meta.url))
  /**
   * The borrowed name, made unique to this process.
   *
   * **The repository half is the subject and is fixed; the tag half is not, and sharing it
   * was a defect.** A tag is global state inside the Docker daemon, not state inside this
   * run, so a fixed `:borrowed` is one name that every concurrent run of this suite on the
   * host writes to and deletes. Two of them interleave as: both `docker tag` (the second
   * silently succeeding, because tagging is idempotent), both set `borrowedTagExists`, the
   * first `afterAll` removes the tag, and the second throws
   * `Error: Command failed: docker rmi o2-local/elfconv:borrowed` — reddening a file for a
   * reason that has nothing to do with the code it tests. Measured on 2026-08-05 by running
   * two `--project node` suites at once: one run passed 151/151, the other failed here.
   * That is the same shape as the `git status` snapshot specs, and this repository already
   * treats concurrent agents on one host as the normal condition.
   *
   * `process.pid` removes the sharing rather than tolerating it, so neither run can see or
   * delete the other's tag and the `afterAll` keeps its assertion that cleanup did not cost
   * the host the six gigabytes. Nothing here reads the tag: every assertion in this case is
   * over `RepoDigests`, which are keyed by **repository** — `o2-local/elfconv@sha256:…` —
   * and the repository is what makes the name borrowed.
   */
  const BORROWED_TAG = `o2-local/elfconv:borrowed-${process.pid}`
  let borrowedTagExists = false

  /** The subject: 192 bytes the pre-screen accepts. Nothing here reaches a real lifter. */
  const elfPath = writeAcceptableElf()

  const runCli = (args: readonly string[]): SpawnSyncReturns<string> =>
    spawnSync(process.execPath, ['--experimental-strip-types', CLI, ...args], {
      encoding: 'utf8',
    })

  it(
    'prints the CID it emitted, on its own labelled line, to whoever ran the command',
    async () => {
      /**
       * **The exit code is 2, and 2 is the success here.**
       *
       * `cli.ts`'s own docblock records that `0` is `clean`, `2` is translated with
       * reservations, and that a build script checking only for zero would read
       * "translated, but addresses will abort if reached" as success. A real
       * glibc-static input always lands on `2`, so a case asserting `0` on a happy path
       * would fail on a correct run.
       *
       * **A stub lift, though, is `clean` by default, and that was measured rather than
       * assumed.** `stubLift()` writes `undecoded-callsites=0` and an empty
       * `undecoded.txt`, which `readUndecoded` reads as a probe that ran and found
       * nothing — verdict `clean`, exit 0. So this case *arranges* the reservation it
       * asserts: three counted call sites with no address recovered is the
       * `counted-only` probe, which is a genuine reservation and the only one reachable
       * through this harness, since the stub always writes an empty address file. The
       * verdict is therefore the driver's own, not a number this case wrote down.
       */
      const docker = stubLift({ meta: { ...STUB_TOOLCHAIN, 'undecoded-callsites': '3' } })
      const out = join(stubDir('o2-cli-emit-'), 'artifact.wasm')

      const run = runCli([elfPath, '--docker', docker.path, '--out', out])
      expect(run.status, run.stderr).toBe(2)

      // The bytes really were written, so the CIDs below name something that exists.
      const written = new Uint8Array(readFileSync(out))
      expect([...written]).toEqual([...ACCEPTABLE_ARTIFACT])

      /**
       * The expected key, **recomputed rather than pinned.**
       *
       * A literal CID here would be a second conformance vector with none of
       * `CONFORMANCE_CID`'s documented discipline behind it, and it would have to be
       * regenerated every time a fixture value moved — which is how a vector stops
       * being checked and starts being copied out of the failure output. Every input is
       * one this case handed over or read: the ELF's own bytes, the digest the stub
       * answers `image inspect` with, the five versions in {@link STUB_TOOLCHAIN}, and
       * the feature set read out of the artifact's own `target_features` section.
       */
      const features = readTargetFeatures(ACCEPTABLE_ARTIFACT)
      expect(features.ok).toBe(true)
      if (!features.ok) return
      const digest = await sha256.digest(new Uint8Array(readFileSync(elfPath)))
      const key: TranslationKey = {
        inputDigest: toHex(digest.bytes),
        target: LIFT_TARGET,
        toolchain: { 'elfconv-image': MATCHING_DIGEST, ...STUB_TOOLCHAIN },
        features: features.features.required,
      }
      const named = await translationCid(key)
      expect(named.ok, named.ok ? '' : describeKeyFailure(named.failure)).toBe(true)
      if (!named.ok) return

      const keyLine = cidOnLine(run.stdout, KEY_CID_LABEL)
      const artifactLine = cidOnLine(run.stdout, ARTIFACT_CID_LABEL)
      expect(keyLine, `no "${KEY_CID_LABEL}" line in:\n${run.stdout}`).toBeDefined()
      expect(artifactLine, `no "${ARTIFACT_CID_LABEL}" line in:\n${run.stdout}`).toBeDefined()

      // The operator is shown the key the pipeline built, not a CID of something else.
      expect(keyLine).toBe(named.cid.toString())
      // …and the artifact line is the content hash of the file the CLI just wrote —
      // computed here from bytes read back off disk, by the same function
      // `FetchingBlockstore` verifies a fetched block with.
      expect(artifactLine).toBe((await blockCid(written)).toString())
      // …and the two are not each other. This is what kills "print the artifact CID
      // where the key CID belongs" at the CLI level; the renderer-level kill is in
      // `lift.node.test.ts`, and both are needed because `main` could print its own line.
      expect(keyLine).not.toBe(artifactLine)
    },
    180_000,
  )

  it(
    'refuses an image whose digests name another repository, and starts no container',
    () => {
      // No elfconv image required, which is the point: the refusal is measurable on a
      // host that has never pulled six gigabytes. The stub answers `image inspect` with
      // two digests from somewhere else — the shape a re-tag leaves behind.
      const docker = stubDocker(emitDigests(FOREIGN_DIGESTS))
      const out = join(stubDir('o2-cli-refuse-'), 'artifact.wasm')

      const run = runCli([elfPath, '--docker', docker.path, '--out', out])
      expect(run.status).toBe(1)
      // What was wanted and what was found, both, so the refusal can be debugged
      // without re-running docker by hand.
      expect(run.stderr).toContain('ghcr.io/yomaytk/elfconv')
      expect(run.stderr).toContain(FOREIGN_DIGESTS[0])

      // The assertion neither the exit code nor stderr can make. An exit code cannot
      // distinguish "refused before starting anything" from "started a container and
      // then failed"; the log can. One invocation, and it is the inspect.
      const log = docker.invocations()
      expect(log).toHaveLength(1)
      expect(log[0]).toContain('image inspect')
      expect(log.join('\n')).not.toContain('run ')
    },
    180_000,
  )

  it(
    'inspects the image the operator named, so --image reaches the driver at all',
    () => {
      // The forwarding proof that needs no image on the host. The stub logs its own
      // argv, so the tag typed on the command line is either in that log or `main`
      // dropped the flag — and no assertion on an exit code could tell the difference,
      // because a lift of the *default* image through this stub is refused too.
      const docker = stubDocker(emitDigests(FOREIGN_DIGESTS))
      const out = join(stubDir('o2-cli-named-'), 'artifact.wasm')

      const run = runCli([elfPath, '--image', BORROWED_TAG, '--docker', docker.path, '--out', out])
      expect(run.status).toBe(1)

      const log = docker.invocations()
      expect(log).toHaveLength(1)
      expect(log[0]).toContain(`image inspect ${BORROWED_TAG}`)
      // …and the refusal names what *this* invocation asked for, not the default tag.
      expect(run.stderr).toContain(BORROWED_TAG)
    },
    180_000,
  )

  it.skipIf(!HAVE_IMAGE)(
    'refuses a real `docker tag` of the elfconv image, and admits the canonical name from the same bytes',
    async () => {
      /**
       * **This case used to record the opposite verdict. It is kept as one case, with the
       * measurement that produced that verdict intact, because the old reading was not
       * wrong about what it measured — it was wrong about what it concluded.**
       *
       * What it said, verbatim, and what is now falsified:
       *
       * > "The two calls are therefore indistinguishable from this data, and **no predicate
       * > over it can refuse the borrowed name while admitting the real one**, because both
       * > are being shown identical bytes."
       *
       * Every clause of that about `RepoDigests` still measures true, and the first two
       * blocks below still assert it: `docker tag` gives the borrowed repository an entry of
       * its own, and because `RepoDigests` is a property of the image **ID** the canonical
       * name then answers with a byte-identical list. What was wrong is the scope of "this
       * data". `RepoDigests` was the only field the earlier pass reasoned over, and the
       * image record has another one.
       *
       * **`Identity`.** Docker 29 / containerd-image-store data, reporting where the content
       * was *obtained* rather than what it has been *named*. Measured on this host on
       * 2026-08-18, Docker Server 29.4.0 / containerd v2.2.2:
       *
       *     $ docker image inspect ghcr.io/yomaytk/elfconv:arm64 --format '{{json .Identity}}'
       *     {"Pull":[{"Repository":"ghcr.io/yomaytk/elfconv"}]}
       *     $ docker tag ghcr.io/yomaytk/elfconv:arm64 o2-retag-probe/elfconv:borrowed
       *     $ docker image inspect o2-retag-probe/elfconv:borrowed --format '{{json .Identity}}'
       *     {"Pull":[{"Repository":"ghcr.io/yomaytk/elfconv"}]}     # unmoved
       *
       * **And the resolution of the apparent paradox is that the predicate is not over the
       * data alone.** The data really is identical for both names — this case asserts that
       * of `Identity` too, not just of `RepoDigests`. The predicate is over the data **and
       * the name the caller asked for**: the requested repository must appear among the
       * repositories the content was pulled under. `ghcr.io/yomaytk/elfconv` does;
       * `docker.io/o2-local/elfconv` does not. One call refused, one admitted, from one set
       * of bytes — which is exactly the thing the sentence above said could not exist.
       *
       * **The false-refusal cost, which is what killed the `every`-`RepoDigests` repair, was
       * measured rather than argued.** The rule was run against all 16 images on this host
       * on 2026-08-18: 11 genuinely-pulled images all admitted (after normalising the
       * reference the way Docker does — `alpine` is `docker.io/library/alpine` in
       * `Identity`, and skipping that step alone refuses 9 of the 11), 4 locally-built
       * images refused, correctly, as having no repository another host could resolve, and 1
       * image reporting no `Identity` at all, which is admitted and carries
       * `IMAGE_PROVENANCE_BLIND_SPOT`. Zero false refusals.
       *
       * **If the first two blocks below ever fail, the refusal has become reachable through
       * `RepoDigests` again and this driver has two independent mechanisms rather than one.**
       * If the `Identity` blocks fail, this host's Docker stopped reporting provenance and
       * the driver falls back to admitting-with-a-blind-spot; the clause would then be
       * unmeasured on that host, and unmeasured is not met.
       */
      execFileSync('docker', ['tag', ELFCONV_IMAGE_TAG, BORROWED_TAG], {
        stdio: ['ignore', 'ignore', 'ignore'],
        timeout: 60_000,
      })
      borrowedTagExists = true

      const inspectField = (tag: string, field: string): string =>
        execFileSync('docker', ['image', 'inspect', tag, '--format', `{{json (index . "${field}")}}`], {
          encoding: 'utf8',
          timeout: 60_000,
        }).trim()

      const repoDigestsOf = (tag: string): string[] =>
        execFileSync('docker', ['image', 'inspect', tag, '--format', '{{join .RepoDigests "\\n"}}'], {
          encoding: 'utf8',
          timeout: 60_000,
        })
          .split('\n')
          .map((line) => line.trim())
          .filter((line) => line.includes('@sha256:'))

      // ---- Block 1: `RepoDigests` after a re-tag. Unchanged, and still the reason a
      // predicate over it alone cannot do this job.
      const digests = repoDigestsOf(BORROWED_TAG)
      expect(digests.some((digest) => digest.startsWith('ghcr.io/yomaytk/elfconv@'))).toBe(true)
      expect(digests.some((digest) => digest.startsWith('o2-local/elfconv@'))).toBe(true)

      // ---- Block 2: and the canonical name is shown the very same list, which is what
      // makes an `every`-must-match rule a false refusal of the correct image.
      const canonicalDigests = repoDigestsOf(ELFCONV_IMAGE_TAG)
      expect(canonicalDigests).toEqual(digests)
      const canonicalRepository = ELFCONV_IMAGE_TAG.slice(0, ELFCONV_IMAGE_TAG.lastIndexOf(':'))
      expect(canonicalDigests.some((digest) => digest.startsWith(`${canonicalRepository}@`))).toBe(true)
      expect(canonicalDigests.every((digest) => digest.startsWith(`${canonicalRepository}@`))).toBe(false)

      // ---- Block 3: `Identity` is identical for both names too — asserted, so nobody can
      // read the refusal below as "the borrowed name was shown different bytes" — and it
      // names only the repository the content was really pulled from.
      const borrowedIdentity = inspectField(BORROWED_TAG, 'Identity')
      const canonicalIdentity = inspectField(ELFCONV_IMAGE_TAG, 'Identity')
      expect(borrowedIdentity).toBe(canonicalIdentity)
      expect(borrowedIdentity).toContain('ghcr.io/yomaytk/elfconv')
      expect(borrowedIdentity).not.toContain('o2-local/elfconv')

      // ---- Block 4: the pair. Same host, same bytes, same moment, opposite outcomes.
      expect(normalizeRepository('o2-local/elfconv')).toBe('docker.io/o2-local/elfconv')

      const borrowed = await resolveImage(BORROWED_TAG, 'docker', IMAGE_RESOLVE_CAP_MS)
      expect(borrowed.ok).toBe(false)
      if (borrowed.ok) return
      expect(borrowed.failure.kind).toBe('image-name-not-pulled')
      if (borrowed.failure.kind !== 'image-name-not-pulled') return
      // The refusal names what was asked for and what was actually pulled, so it can be
      // acted on without re-running docker by hand.
      expect(borrowed.failure.repository).toBe('docker.io/o2-local/elfconv')
      expect(borrowed.failure.pulled).toContain('ghcr.io/yomaytk/elfconv')

      const canonical = await resolveImage(ELFCONV_IMAGE_TAG, 'docker', IMAGE_RESOLVE_CAP_MS)
      expect(canonical.ok, canonical.ok ? '' : JSON.stringify(canonical.failure)).toBe(true)
      if (!canonical.ok) return
      expect(canonical.reference.startsWith('ghcr.io/yomaytk/elfconv@sha256:')).toBe(true)
      // …and it is recorded as provenance-checked, so no blind spot is attached to a lift
      // whose name really was verified. The `unknown` arm is what a daemon with no
      // `Identity` gets, and it is covered by the stub cases in `lift.node.test.ts`.
      expect(canonical.provenance).toBe('pulled')

      // ---- Block 5: through the program, which is the criterion's own sentence. The exit
      // code is readable here in a way it was not before: the refusal happens before any
      // container is started, so `1` cannot be the container aborting on this case's
      // 192-byte subject the way it was when the borrowed name was adopted.
      const out = join(stubDir('o2-cli-retag-'), 'artifact.wasm')
      const run = runCli([elfPath, '--image', BORROWED_TAG, '--out', out])
      expect(run.status, run.stderr).toBe(1)
      expect(run.stderr).toContain('never pulled anything under docker.io/o2-local/elfconv')
      expect(run.stderr).toContain('ghcr.io/yomaytk/elfconv')
      // The old adoption line, asserted absent. This exact string is what the 2026-08-05
      // verification quoted as "that sentence *is* the criterion's failure"; the borrowed
      // name never becomes the toolchain's identity now, so it is never printed.
      expect(run.stderr).not.toContain('image o2-local/elfconv@sha256:')
    },
    300_000,
  )

  afterAll(() => {
    if (borrowedTagExists) {
      execFileSync('docker', ['rmi', BORROWED_TAG], {
        stdio: ['ignore', 'ignore', 'ignore'],
        timeout: 120_000,
      })
      // `rmi` on a tag of an image that carries other tags removes the *tag*. Asserted
      // rather than trusted: cleaning up after this case must not cost the host the six
      // gigabytes every integration test in `lift.node.test.ts` is gated on.
      expect(() =>
        execFileSync('docker', ['image', 'inspect', ELFCONV_IMAGE_TAG, '--format', '{{.Id}}'], {
          stdio: ['ignore', 'ignore', 'ignore'],
          timeout: 60_000,
        }),
      ).not.toThrow()
    }
    cleanupStubs()
  })
})

// ---------------------------------------------------------------------------
// AOT-02 — the mismatch report, through the program a person runs
// ---------------------------------------------------------------------------

/**
 * The second half of AOT-02's cache-key clause, and the half that did not exist.
 *
 * `describeKey`'s docblock has always read *"Human-readable, for a build log and for a
 * mismatch report"*, and there was no mismatch report: nothing in the tree held two
 * `TranslationKey`s at once and nothing persisted one, so a consumer had no way to ask
 * whether the artifact it received came out of the translation its publisher signed.
 *
 * The owner's decision of 2026-08-18 was that the **signed artifact record** carries it.
 * `NameRecord.translationKeyCid` is inside the signature; `--publish-as` writes it;
 * `--against-record` reads it back and holds it beside a fresh lift's key.
 *
 * ## Why this is driven through spawned CLI runs rather than through `vouchedTranslation`
 *
 * `lift.node.test.ts` holds the function's three answers directly, which is the cheap
 * reading. What that cannot say is whether the *program* signs the key, writes it into
 * the file, reads that file back, and refuses on disagreement — four steps that live in
 * `main` and in `naming.ts`'s codec, none of them reachable from a call to the predicate.
 * The re-tag work of 2026-08-18 made the same argument for the same reason, one section
 * up: *"a parser spec cannot reach either"*.
 *
 * **No Docker.** `stubLift` writes the artifact and a `meta.txt` this file supplies, so
 * the two runs below differ in exactly one toolchain version and therefore in exactly one
 * translation key — which is the whole arrangement the mismatch needs.
 */
describe('AOT-02 — a lift is checked against the translation key its publisher signed', () => {
  const CLI = fileURLToPath(new URL('./cli.ts', import.meta.url))

  /** 64 lowercase hex. Any value works: nothing here pins a signer. */
  const SIGNING_KEY = '11'.repeat(32)

  const runCli = (args: readonly string[]): SpawnSyncReturns<string> =>
    spawnSync(process.execPath, ['--experimental-strip-types', CLI, ...args], {
      encoding: 'utf8',
    })

  /**
   * One lift through the real CLI, optionally publishing, optionally checking.
   *
   * `clang` is the knob: it is one of the five versions that go into the translation key,
   * so two runs differing only in it produce two different keys over identical bytes —
   * which is the case the requirement is about and the one a byte comparison cannot see.
   */
  const lift = (options: {
    readonly slug: string
    readonly clang: string
    readonly publishTo?: string
    readonly against?: string
  }): { readonly run: SpawnSyncReturns<string>; readonly out: string } => {
    // Written per call rather than once for the describe: the section above ends in
    // `afterAll(cleanupStubs)`, which removes every stub directory — including the one a
    // describe-body `writeAcceptableElf()` would have put this file in, before any case
    // here runs. Measured, not guessed: the first version of this block failed with
    // `subject could not be read: ENOENT` on all three cases.
    const elfPath = writeAcceptableElf()
    const docker = stubLift({ meta: { ...STUB_TOOLCHAIN, clang: options.clang } })
    const out = join(stubDir(options.slug), 'artifact.wasm')
    const run = runCli([
      elfPath,
      '--docker',
      docker.path,
      '--out',
      out,
      ...(options.publishTo === undefined
        ? []
        : ['--publish-as', 'demo/lifted', '--signing-key', SIGNING_KEY, '--record-out', options.publishTo]),
      ...(options.against === undefined ? [] : ['--against-record', options.against]),
    ])
    return { run, out }
  }

  it(
    'signs the translation key into the record, and accepts a lift that reproduces it',
    () => {
      const recordPath = join(stubDir('o2-cli-vouch-'), 'artifact.record.json')
      const published = lift({ slug: 'o2-cli-vouch-lift-', clang: 'clang 16.0.6', publishTo: recordPath })
      expect(published.run.status, published.run.stderr).toBe(0)

      // (1) The key really is in the file, and it is the key the CLI printed — not a
      // second CID, and not the artifact's. Read off the record rather than off stdout,
      // because the file is what a consumer receives.
      const record: unknown = JSON.parse(readFileSync(recordPath, 'utf8'))
      expect(typeof record === 'object' && record !== null).toBe(true)
      const fields = record as Record<string, unknown>
      const signedKey = fields['translationKeyCid']
      expect(typeof signedKey).toBe('string')
      expect(signedKey).toBe(cidOnLine(published.run.stdout, KEY_CID_LABEL))
      // …and it is not the artifact CID. Both render `bafyrei…`, so this is the assertion
      // that kills "sign the artifact CID into the translation field".
      expect(signedKey).not.toBe(fields['cid'])

      // (2) A second lift of the same bytes under the same toolchain reproduces the key,
      // and the CLI says so rather than staying silent — silence is what a check that
      // never ran also produces.
      const again = lift({
        slug: 'o2-cli-vouch-again-',
        clang: 'clang 16.0.6',
        against: recordPath,
      })
      expect(again.run.status, again.run.stderr).toBe(0)
      expect(again.run.stdout).toContain('translation key agrees with the record for "demo/lifted"')
      expect(again.run.stdout).toContain(String(signedKey))
    },
    240_000,
  )

  it(
    'refuses a lift whose toolchain differs, over bytes the record vouches for exactly',
    () => {
      const recordPath = join(stubDir('o2-cli-mismatch-'), 'artifact.record.json')
      const published = lift({
        slug: 'o2-cli-mismatch-lift-',
        clang: 'clang 16.0.6',
        publishTo: recordPath,
      })
      expect(published.run.status, published.run.stderr).toBe(0)

      const other = lift({
        slug: 'o2-cli-mismatch-other-',
        // One version different. Everything else — the input ELF, the target, the image
        // digest, the feature set, and therefore the artifact bytes — is identical.
        clang: 'clang 17.0.1',
        against: recordPath,
      })
      expect(other.run.status, other.run.stdout).toBe(1)

      // **The load-bearing reading: the artifact CID is UNCHANGED and the lift is still
      // refused.** `stubLift` writes the same bytes both times, so the record vouches for
      // exactly the artifact this run produced — a `cid-mismatch` could not fire here, and
      // a byte comparison would report agreement. This is the case the translation key
      // exists for.
      expect([...new Uint8Array(readFileSync(other.out))]).toEqual([...ACCEPTABLE_ARTIFACT])

      // Both keys are named. Neither is the artifact CID, and they are not each other.
      const record = JSON.parse(readFileSync(recordPath, 'utf8')) as Record<string, unknown>
      const producedKey = cidOnLine(other.run.stdout, KEY_CID_LABEL)
      expect(producedKey).toBeDefined()
      expect(producedKey).not.toBe(record['translationKeyCid'])
      expect(other.run.stderr).toContain(String(record['translationKeyCid']))
      expect(other.run.stderr).toContain(String(producedKey))
      // …and this side's key is rendered, not merely named, so the operator can see what
      // differs on the half that is in hand. `describeKey`'s second stated purpose.
      expect(other.run.stderr).toContain('clang 17.0.1')
      expect(other.run.stderr).toContain(LIFT_TARGET)
      // The record's own name, so an operator knows which record was consulted.
      expect(other.run.stderr).toContain('demo/lifted')
    },
    240_000,
  )

  it(
    'says a record carrying no translation key is nothing to compare against, not a mismatch',
    async () => {
      // Every record signed before 2026-08-18 is this one, including the demo's committed
      // kernel records — so the arm is reachable by ordinary use rather than by corruption,
      // and it must not be reported as "these are two different translations".
      const bare = await publishArtifact(ACCEPTABLE_ARTIFACT, {
        name: 'demo/unlifted',
        signingKey: SIGNING_KEY,
      })
      expect(bare.ok, bare.ok ? '' : bare.reason).toBe(true)
      if (!bare.ok) return
      expect(bare.record.translationKeyCid).toBeUndefined()

      const recordPath = join(stubDir('o2-cli-bare-'), 'bare.record.json')
      writeFileSync(recordPath, bare.text)

      const checked = lift({ slug: 'o2-cli-bare-lift-', clang: 'clang 16.0.6', against: recordPath })
      expect(checked.run.status, checked.run.stdout).toBe(1)
      expect(checked.run.stderr).toContain('carries no translation key')
      expect(checked.run.stderr).toContain('demo/unlifted')
      // The two arms must not read alike: this is the distinction they exist to draw.
      expect(checked.run.stderr).not.toContain('this lift produced')
    },
    240_000,
  )

  afterAll(cleanupStubs)
})

/**
 * 47.2-GAPS G2 — a lift killed from outside removes the container it started.
 *
 * Seen three times in 47.2-01 and 47.2-09: after `aot-dispatch.node.test.ts`'s lifts were
 * killed (`spawnSync`'s timeout sends SIGTERM), their `o2-lift-*` containers kept running for
 * 10-24 minutes and loaded the VM, because only `liftElf`'s own timeout removes a container.
 * `cli.ts` now removes the container on SIGTERM, SIGINT and SIGHUP and exits 128 + the signal.
 *
 * The first case runs on any host, with a stub `docker` whose `run` stands for the container
 * and whose `rm` ends it. The second reads the real `docker ps` and runs only where the elfconv
 * image is present. Each removes only the one container it saw its own CLI name.
 */
describe('a lift killed from outside removes its container (47.2-GAPS G2)', () => {
  const CLI = fileURLToPath(new URL('./cli.ts', import.meta.url))
  /** A bound for a stub that answers at once, or a container that starts in seconds. */
  const WITHIN_MS = 60_000

  afterAll(cleanupGuests)

  interface Killed {
    readonly container: string
    readonly code: number | null
    readonly signal: NodeJS.Signals | null
    readonly stderr: string
  }

  /** Spawn the CLI, wait for it to name its container and for `ready`, SIGTERM it, wait for the exit. */
  async function killAfterContainer(
    args: readonly string[],
    ready: (container: string) => boolean,
  ): Promise<Killed> {
    const child = spawn(process.execPath, ['--experimental-strip-types', CLI, ...args], {
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    let stderr = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
    })
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
      child.on('close', (code, signal) => {
        resolve({ code, signal })
      })
    })
    try {
      const deadline = Date.now() + WITHIN_MS
      let container: string | undefined
      while (Date.now() < deadline) {
        container = /container (o2-lift-[0-9a-f-]+)/.exec(stderr)?.[1]
        if (container !== undefined && ready(container)) break
        container = undefined
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      if (container === undefined) throw new Error(`the CLI never started a container; stderr: ${stderr}`)
      child.kill('SIGTERM')
      const { code, signal } = await exited
      return { container, code, signal, stderr }
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }
  }

  it('[G2] removes the container it started when it is sent SIGTERM, and exits 143', async () => {
    const dir = stubDir('o2-g2-')
    const pidFile = join(dir, 'run.pid')
    const docker = stubDocker(
      'case "$1" in\n' +
        `  image) printf '%s\\n' '${MATCHING_DIGEST}'; exit 0 ;;\n` +
        `  run) echo $$ > '${pidFile}'; exec sleep 60 ;;\n` +
        `  rm) kill "$(cat '${pidFile}')" 2>/dev/null; exit 0 ;;\n` +
        '  *) exit 0 ;;\n' +
        'esac',
    )
    const killed = await killAfterContainer(
      [writeAcceptableElf(), '--out', join(dir, 'artifact.wasm'), '--docker', docker.path],
      () => existsSync(pidFile),
    )
    expect(killed.code, killed.stderr).toBe(143)
    expect(docker.invocations()).toContain(`rm --force ${killed.container}`)
    // The stand-in for the container is gone: `rm` ended it, as the daemon ends a container.
    const pid = Number(readFileSync(pidFile, 'utf8').trim())
    expect(() => process.kill(pid, 0)).toThrow()
  }, 2 * WITHIN_MS)

  it.skipIf(!HAVE_IMAGE)(
    '[G2] leaves no o2-lift container in docker ps after a real lift is sent SIGTERM',
    async () => {
      const dir = guestDir('o2-g2-real-')
      const elf = buildGuest(HELLO_GUEST_C, dir, 'hello')
      const running = (name: string): string =>
        execFileSync('docker', ['ps', '-a', '--filter', `name=^/${name}$`, '--format', '{{.Names}} {{.Status}}'], {
          encoding: 'utf8',
        }).trim()
      const killed = await killAfterContainer([elf, '--out', join(dir, 'hello.wasm')], (name) =>
        running(name).includes('Up'),
      )
      try {
        expect(killed.code, killed.stderr).toBe(143)
        // Read right after the exit: the CLI exits only once `docker rm --force` returned.
        expect(running(killed.container)).toBe('')
      } finally {
        // Read first, then cleaned: a red run (TDG2s planted) must not leave its own container.
        if (running(killed.container) !== '') {
          execFileSync('docker', ['rm', '--force', killed.container], { stdio: 'ignore' })
        }
      }
    },
    4 * WITHIN_MS + 300_000,
  )
})

/**
 * 47.2-GAPS G16 — an in-process `liftElf` whose process dies removes its container.
 *
 * Seen twice in 47.2-10: `lift.node.test.ts` killed under GNU `timeout` with a real lift in
 * flight left its `o2-lift-*` container up 14 and 2 minutes later. GNU `timeout` sends SIGTERM
 * to its whole process group, and the `docker run` client forwards it to a container whose
 * `bash` ignores it. G2's handler is in `cli.ts`, and an in-process lift never reaches it.
 * `liftElf` now removes the container itself when its caller did not take the name: on SIGTERM,
 * SIGINT, SIGHUP and on `exit`.
 *
 * Each case runs a fixture spec in a vitest process of its own (a fork worker, as the aot lane
 * runs lifts), with a stub `docker` whose `run` stands for the container and ignores SIGTERM as
 * the real client's container does, and whose `rm` ends it.
 */
describe('an in-process lift whose process dies removes its container (47.2-GAPS G16)', () => {
  const LIFT = fileURLToPath(new URL('./lift.ts', import.meta.url))
  const VITEST = fileURLToPath(new URL('../../node_modules/vitest/vitest.mjs', import.meta.url))
  const WITHIN_MS = 60_000

  afterAll(cleanupStubs)

  interface Fixture {
    readonly docker: ReturnType<typeof stubDocker>
    readonly pidFile: string
    readonly run: (onStarted?: (pid: number) => void) => Promise<{ code: number | null; output: string }>
  }

  /** A fixture spec calling `liftElf` in `where` (`test` or `beforeAll`), and its vitest run. */
  function fixture(where: 'test' | 'beforeAll'): Fixture {
    const dir = stubDir('o2-g16-')
    const pidFile = join(dir, 'run.pid')
    const docker = stubDocker(
      'case "$1" in\n' +
        `  image) printf '%s\\n' '${MATCHING_DIGEST}'; exit 0 ;;\n` +
        `  run) trap '' TERM INT HUP; echo $$ > '${pidFile}'; exec sleep 60 ;;\n` +
        `  rm) kill -KILL "$(cat '${pidFile}')" 2>/dev/null; exit 0 ;;\n` +
        '  *) exit 0 ;;\n' +
        'esac',
    )
    const lift = `await liftElf(${JSON.stringify(writeAcceptableElf())}, { docker: ${JSON.stringify(docker.path)} })`
    writeFileSync(
      join(dir, 'g16.test.ts'),
      // `test` and `beforeAll` as globals: the fixture's directory has no `node_modules` to
      // resolve `vitest` from.
      `import { liftElf } from ${JSON.stringify(pathToFileURL(LIFT).href)}\n` +
        (where === 'beforeAll'
          ? `beforeAll(async () => { ${lift} }, 5_000)\ntest('after the hook', () => {})\n`
          : `test('lifts', async () => { ${lift} }, 120_000)\n`),
    )
    writeFileSync(join(dir, 'vitest.config.mjs'), `export default { test: { include: ['g16.test.ts'], pool: 'forks', globals: true } }\n`)
    return {
      docker,
      pidFile,
      run: async (onStarted) => {
        // Its own process group, so a group kill reaches the worker as `timeout`'s does.
        const child = spawn(process.execPath, [VITEST, 'run', '--root', dir, '--config', join(dir, 'vitest.config.mjs')], {
          cwd: dir,
          detached: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        let output = ''
        child.stdout.setEncoding('utf8').on('data', (chunk: string) => (output += chunk))
        child.stderr.setEncoding('utf8').on('data', (chunk: string) => (output += chunk))
        const closed = new Promise<number | null>((resolve) => child.on('close', (code) => resolve(code)))
        try {
          if (onStarted !== undefined) {
            const deadline = Date.now() + WITHIN_MS
            while (!existsSync(pidFile) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100))
            if (!existsSync(pidFile)) throw new Error(`the fixture never started its container; output: ${output}`)
            onStarted(child.pid as number)
          }
          return { code: await closed, output }
        } finally {
          if (child.exitCode === null && child.signalCode === null) process.kill(-(child.pid as number), 'SIGKILL')
        }
      },
    }
  }

  /**
   * Whether the stand-in for the container is still running 5 s on; ends it if so. Polled, not
   * read once: a killed stand-in stays a zombie until the orphan is reaped.
   */
  async function standInAlive(pidFile: string): Promise<boolean> {
    if (!existsSync(pidFile)) return false
    const pid = Number(readFileSync(pidFile, 'utf8').trim())
    const deadline = Date.now() + 5_000
    while (Date.now() < deadline) {
      try {
        process.kill(pid, 0)
      } catch {
        return false
      }
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    process.kill(pid, 'SIGKILL')
    return true
  }

  it('[G16] removes the container when its process group is sent SIGTERM, as GNU timeout does', async () => {
    const f = fixture('test')
    const { output } = await f.run((pgid) => process.kill(-pgid, 'SIGTERM'))
    const removed = f.docker.invocations().filter((line) => /^rm --force o2-lift-[0-9a-f-]+$/.test(line))
    expect(removed, output).toHaveLength(1)
    expect(await standInAlive(f.pidFile)).toBe(false)
  }, 2 * WITHIN_MS)

  it('[G16] removes the container when the hook that started the lift times out and the worker ends', async () => {
    const f = fixture('beforeAll')
    const { code, output } = await f.run()
    expect(output).toContain('Hook timed out in 5000ms')
    expect(code).not.toBe(0)
    // The premise: the lift had started its container when the hook gave up on it.
    expect(existsSync(f.pidFile), output).toBe(true)
    const removed = f.docker.invocations().filter((line) => /^rm --force o2-lift-[0-9a-f-]+$/.test(line))
    expect(removed, output).toHaveLength(1)
    expect(await standInAlive(f.pidFile)).toBe(false)
  }, 2 * WITHIN_MS)
})
