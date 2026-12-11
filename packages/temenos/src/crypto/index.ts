import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { TemenosConfigError } from '../errors/config-error'
import { IV_BYTES, type Key, loadKeys, PREVIOUS_ENV as PREVIOUS } from './keys'

function open(key: Key, iv: Buffer, tag: Buffer, body: Buffer): string {
  const decipher = createDecipheriv('aes-256-gcm', key.bytes, iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8')
}

const b64 = (value: string) => Buffer.from(value, 'base64')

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
  const [key] = loadKeys() as [Key]
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', key.bytes, iv)
  const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
  return [
    'v2',
    key.id,
    iv.toString('base64'),
    cipher.getAuthTag().toString('base64'),
    body.toString('base64'),
  ].join(':')
}

/**
 * Decrypts what `encrypt()` produced, with the current key or one listed in
 * `ENCRYPTION_KEYS_PREVIOUS`. Throws if the text was changed, was not encrypted by Temenos, or was
 * made with a key that is no longer configured.
 */
export function decrypt(stored: string): string {
  const parts = stored.split(':')
  const keys = loadKeys()
  const unreadable = () =>
    new Error('This value could not be decrypted: the key is wrong or the stored text was changed.')
  if (parts[0] === 'v2' && parts.length === 5) {
    const [, id, iv, tag, body] = parts as [string, string, string, string, string]
    const key = keys.find((k) => k.id === id)
    if (!key) {
      throw new Error(
        `This value was encrypted with key ${id}, which is not configured. Add that key to ${PREVIOUS} (comma separated) to read it.`,
      )
    }
    try {
      return open(key, b64(iv), b64(tag), b64(body))
    } catch {
      throw unreadable()
    }
  }
  // the first format carried no key id: try each key in turn
  if (parts[0] === 'v1' && parts.length === 4) {
    const [, iv, tag, body] = parts as [string, string, string, string]
    for (const key of keys) {
      try {
        return open(key, b64(iv), b64(tag), b64(body))
      } catch {}
    }
    throw unreadable()
  }
  throw new Error(
    'decrypt() cannot read this value: it was not written by encrypt(), or by a newer version of Temenos.',
  )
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
