import { createHash } from 'node:crypto'
import { TemenosConfigError } from '../errors/config-error'

export const KEY_BYTES = 32
export const IV_BYTES = 12
export const PREVIOUS_ENV = 'ENCRYPTION_KEYS_PREVIOUS'
const CURRENT = 'ENCRYPTION_KEY'
const PREVIOUS = 'ENCRYPTION_KEYS_PREVIOUS'

export interface Key {
  readonly bytes: Buffer
  /** The first 8 hex characters of the key's SHA-256: names the key without revealing it. */
  readonly id: string
}

const HOW =
  'Generate one with: openssl rand -base64 32 (base64, or 64 hex characters, 32 bytes either way).'

function toKey(text: string, where: string): Key {
  const trimmed = text.trim()
  const bytes = /^[0-9a-fA-F]{64}$/.test(trimmed)
    ? Buffer.from(trimmed, 'hex')
    : Buffer.from(trimmed, 'base64')
  if (bytes.length !== KEY_BYTES) {
    throw new TemenosConfigError(
      `${where} is not a 32-byte key (it decodes to ${bytes.length} bytes). ${HOW}`,
    )
  }
  return { bytes, id: createHash('sha256').update(bytes).digest('hex').slice(0, 8) }
}

const cached = new Map<string, { raw: string; keys: readonly Key[] }>()

/**
 * The current key first, then the previous ones. Read from the environment, parsed once per value.
 * `ENCRYPTION_KEY` for stored values; another pair of variables for another purpose (messages).
 */
export function loadKeys(
  names: { current: string; previous: string } = { current: CURRENT, previous: PREVIOUS },
): readonly Key[] {
  const current = process.env[names.current]
  const previous = process.env[names.previous] ?? ''
  const raw = `${current ?? ''}\n${previous}`
  const found = cached.get(names.current)
  if (found?.raw === raw) return found.keys
  if (!current) {
    throw new TemenosConfigError(
      `Encryption needs a key: set ${names.current}. ${HOW} Keep it secret and out of the repository.`,
    )
  }
  const keys = [toKey(current, names.current)]
  const old = previous
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
  for (const [i, entry] of old.entries())
    keys.push(toKey(entry, `${names.previous} entry #${i + 1}`))
  cached.set(names.current, { raw, keys })
  return keys
}
