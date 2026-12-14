import { customType } from 'drizzle-orm/mysql-core'
import { decrypt, encrypt } from 'temenos/crypto'

/**
 * A column encrypted in the database and plain in your code: it reads and writes a normal string,
 * and the stored value is AES-256-GCM ciphertext that cannot be changed without detection. Stored
 * as `TEXT`. The key is `ENCRYPTION_KEY`; old keys stay readable from `ENCRYPTION_KEYS_PREVIOUS`.
 * Encrypted values cannot be searched, sorted or indexed in SQL.
 *
 * @example
 * import { int, mysqlTable, varchar } from 'drizzle-orm/mysql-core'
 * import { encrypted } from '@temenosjs/drizzle/mysql/columns'
 *
 * export const members = mysqlTable('members', {
 *   id: int('id').autoincrement().primaryKey(),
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
