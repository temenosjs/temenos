import { customType } from 'drizzle-orm/pg-core'
import { decrypt, encrypt } from 'temenos/crypto'

/**
 * A column encrypted in the database and plain in your code: it reads and writes a normal string,
 * and the stored value is AES-256-GCM ciphertext that cannot be changed without detection.
 *
 * The key is `ENCRYPTION_KEY` (32 bytes, base64 or hex); old keys stay readable from
 * `ENCRYPTION_KEYS_PREVIOUS`, so a key can be rotated without locking rows out (see `temenos/crypto`).
 * Encrypted values cannot be searched, sorted or indexed in SQL.
 *
 * @example
 * import { pgTable, serial, text } from 'drizzle-orm/pg-core'
 * import { encrypted } from '@temenosjs/drizzle/columns'
 *
 * export const members = pgTable('members', {
 *   id: serial('id').primaryKey(),
 *   name: text('name').notNull(),
 *   phone: encrypted('phone'),
 * })
 */
export function encrypted(name: string) {
  return customType<{ data: string; driverData: string }>({
    dataType: () => 'text',
    toDriver: (value: string): string => encrypt(value),
    fromDriver: (value: string): string => decrypt(value),
  })(name)
}
