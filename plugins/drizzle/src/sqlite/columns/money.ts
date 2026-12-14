import { integer } from 'drizzle-orm/sqlite-core'

/**
 * An amount of money as a whole number of the smallest unit (paise), matching `Money` and
 * `rupees()` from `temenos/schemas`. Never a float: `12.50` is stored as `1250`.
 *
 * @example
 * import { integer, sqliteTable } from 'drizzle-orm/sqlite-core'
 * import { money } from '@temenosjs/drizzle/sqlite/columns'
 *
 * export const fines = sqliteTable('fines', {
 *   id: integer('id').primaryKey({ autoIncrement: true }),
 *   amount: money('amount').notNull(),
 * })
 */
export function money(name: string) {
  return integer(name, { mode: 'number' })
}
