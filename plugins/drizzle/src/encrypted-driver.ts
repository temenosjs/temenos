import { decrypt, encrypt } from 'temenos/crypto'

/**
 * Marks the conversion of an `encrypted()` column, so the audit log never stores its plain value.
 * A registered symbol: each entry point of this package is bundled on its own, so the functions
 * below exist more than once and cannot be compared by identity.
 */
const ENCRYPTED = Symbol.for('temenos.encryptedColumn')

export const encryptValue = Object.assign((value: string): string => encrypt(value), {
  [ENCRYPTED]: true,
})

export const decryptValue = (value: string): string => decrypt(value)

/** Whether a Drizzle column was made by `encrypted()`. */
export function isEncrypted(column: unknown): boolean {
  // `mapTo` is a custom column's `toDriver`
  const mapTo = (column as { mapTo?: { [ENCRYPTED]?: boolean } }).mapTo
  return typeof mapTo === 'function' && (mapTo as { [ENCRYPTED]?: boolean })[ENCRYPTED] === true
}
