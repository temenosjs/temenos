import { customType } from 'drizzle-orm/sqlite-core'
import { decryptValue, encryptValue } from '../../encrypted-driver'

/**
 * A column encrypted in the database and plain in your code: it reads and writes a normal string,
 * and the stored value is AES-256-GCM ciphertext that cannot be changed without detection. Stored
 * as `TEXT`. The key is `ENCRYPTION_KEY`; old keys stay readable from `ENCRYPTION_KEYS_PREVIOUS`.
 * Encrypted values cannot be searched, sorted or indexed in SQL.
 *
 * @example
 * import { integer, sqliteTable } from 'drizzle-orm/sqlite-core'
 * import { encrypted } from '@temenosjs/drizzle/sqlite/columns'
 *
 * export const members = sqliteTable('members', {
 *   id: integer('id').primaryKey({ autoIncrement: true }),
 *   phone: encrypted('phone'),
 * })
 */
export function encrypted(name: string) {
  return customType<{ data: string; driverData: string }>({
    dataType: () => 'text',
    toDriver: encryptValue,
    fromDriver: decryptValue,
  })(name)
}
