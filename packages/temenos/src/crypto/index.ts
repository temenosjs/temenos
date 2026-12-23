import { decryptWith, encryptWith } from './cipher'
import { type Key, loadKeys } from './keys'

/**
 * Encrypts text with the current key (`ENCRYPTION_KEY`) using AES-256-GCM. The result is a plain
 * string safe to store in a `text` column; it names the key that made it, so a rotated key does not
 * lock old values out. The same text encrypts differently every time.
 *
 * @example
 * import { encrypt } from 'temenos/crypto'
 *
 * const stored = encrypt('+919876543210')
 */
export function encrypt(text: string): string {
  return encryptWith(loadKeys(), text)
}

/**
 * Decrypts what `encrypt()` produced, with the current key or one listed in
 * `ENCRYPTION_KEYS_PREVIOUS`. Throws if the text was changed, was not encrypted by Temenos JS, or was
 * made with a key that is no longer configured.
 */
export function decrypt(stored: string): string {
  return decryptWith(loadKeys(), stored)
}

/**
 * Re-encrypts a value with the current key, for finishing a key rotation: read each row, call this,
 * save it. A value already on the current key is returned unchanged.
 */
export function reencrypt(stored: string): string {
  const [current] = loadKeys() as [Key]
  if (stored.startsWith(`v2:${current.id}:`)) {
    decrypt(stored) // still proves it is readable
    return stored
  }
  return encrypt(decrypt(stored))
}

/**
 * Hashes a password for storage (argon2id, salted, tuned by Bun). Never store the password itself.
 *
 * @example
 * import { hash } from 'temenos/crypto'
 *
 * const stored = await hash(body.password)
 */
export function hash(password: string): Promise<string> {
  return Bun.password.hash(password, { algorithm: 'argon2id' })
}

/**
 * Checks a password against a stored hash. Answers `false`, never throws, for a wrong password or a
 * value that is not a hash. Also reads bcrypt hashes from an older system.
 */
export async function verify(password: string, stored: string): Promise<boolean> {
  try {
    return await Bun.password.verify(password, stored)
  } catch {
    return false
  }
}
