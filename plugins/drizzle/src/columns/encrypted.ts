import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { customType } from 'drizzle-orm/pg-core'

/** How a stored value is laid out: `v1:<iv>:<tag>:<ciphertext>`, each part base64. */
const PREFIX = 'v1'
const IV_BYTES = 12
const KEY_BYTES = 32

export interface EncryptedOptions {
  /**
   * Returns the 32-byte key, as base64, hex, or raw bytes. Defaults to `ENCRYPTION_KEY` from the
   * environment. Called on every read and write, so key rotation (Phase 3) can change it.
   */
  key?: () => string | Uint8Array
}

/** Accepts base64, hex or bytes; anything that is not exactly 32 bytes is a configuration error. */
function keyBytes(source: string | Uint8Array | undefined): Buffer {
  if (source === undefined || source === '') {
    throw new Error(
      'encrypted() needs an encryption key. Set ENCRYPTION_KEY (32 bytes, base64) or pass encrypted({ key: () => ... }). Generate one with: openssl rand -base64 32',
    )
  }
  if (typeof source !== 'string') {
    const bytes = Buffer.from(source)
    if (bytes.length !== KEY_BYTES) throw new Error(wrongLength(bytes.length))
    return bytes
  }
  const decoded = /^[0-9a-fA-F]{64}$/.test(source)
    ? Buffer.from(source, 'hex')
    : Buffer.from(source, 'base64')
  if (decoded.length !== KEY_BYTES) throw new Error(wrongLength(decoded.length))
  return decoded
}

const wrongLength = (length: number) =>
  `encrypted() needs a 32-byte key, got ${length} bytes. Generate one with: openssl rand -base64 32`

/**
 * A column encrypted in the database and plain in your code: it reads and writes a normal string,
 * and the stored value is AES-256-GCM ciphertext that cannot be changed without detection.
 *
 * Encrypted values cannot be searched, sorted or indexed in SQL. The key comes from
 * `ENCRYPTION_KEY` (32 bytes, base64) unless you pass one.
 *
 * @example
 * import { pgTable, serial, text } from 'drizzle-orm/pg-core'
 * import { encrypted } from '@temenos/drizzle/columns'
 *
 * export const members = pgTable('members', {
 *   id: serial('id').primaryKey(),
 *   name: text('name').notNull(),
 *   phone: encrypted('phone'),
 * })
 */
export function encrypted(name: string, options: EncryptedOptions = {}) {
  const read = options.key ?? (() => process.env.ENCRYPTION_KEY)
  return customType<{ data: string; driverData: string }>({
    dataType: () => 'text',
    toDriver(value: string): string {
      const iv = randomBytes(IV_BYTES)
      const cipher = createCipheriv('aes-256-gcm', keyBytes(read()), iv)
      const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
      return [
        PREFIX,
        iv.toString('base64'),
        cipher.getAuthTag().toString('base64'),
        body.toString('base64'),
      ].join(':')
    },
    fromDriver(value: string): string {
      const [prefix, iv, tag, body] = value.split(':')
      if (prefix !== PREFIX || !iv || !tag || !body) {
        throw new Error(
          'An encrypted column holds a value this version cannot read. It was written without encrypted(), or by a newer version of Temenos.',
        )
      }
      const decipher = createDecipheriv('aes-256-gcm', keyBytes(read()), Buffer.from(iv, 'base64'))
      decipher.setAuthTag(Buffer.from(tag, 'base64'))
      return Buffer.concat([
        decipher.update(Buffer.from(body, 'base64')),
        decipher.final(),
      ]).toString('utf8')
    },
  })(name)
}
