import { readFile } from 'node:fs/promises'
import { SEED_BYTES } from '@o2/libp2p'

/**
 * Read a user seed file: the 32 raw bytes `--user-key <path>` names on `bin/agent.ts` and,
 * since 47-GAPS B24, on `bin/seed.ts`.
 *
 * One reader for both binaries, so a seed and an agent refuse the same files for the same
 * reasons. It was `bin/agent.ts`'s own function until the owner ruled on 2026-11-23 that
 * relays and seeds hold certificates too; a copy in the second binary would have been a
 * second rule for a field a provider signs.
 *
 * **It never mints a key.** A missing or wrong-length file is a refusal, because the bytes
 * become `NodeCertificate.userKey` and `operatorId`, and a placeholder there names a user
 * nobody controls. The bytes are copied out of Node's `Buffer` pool rather than handed on as a
 * view into a shared slab.
 *
 * Returns the refusal text rather than exiting, so each binary keeps its own `refuse` and its
 * own prefix on stderr. `flag` names the option, because `bin/agent.ts` reads two flags here.
 */
export async function readUserSeedFile(
  path: string,
  flag: string,
): Promise<Uint8Array | { readonly refusal: string }> {
  let raw: Buffer
  try {
    raw = await readFile(path)
  } catch (cause) {
    return { refusal: `${flag} ${path} could not be read: ${cause instanceof Error ? cause.message : String(cause)}` }
  }
  if (raw.length !== SEED_BYTES) {
    return { refusal: `${flag} ${path} holds ${String(raw.length)} bytes, expected exactly ${String(SEED_BYTES)}` }
  }
  const seed = new Uint8Array(SEED_BYTES)
  seed.set(raw)
  return seed
}
