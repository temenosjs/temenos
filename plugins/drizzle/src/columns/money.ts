import { bigint } from 'drizzle-orm/pg-core'

/**
 * An amount of money as a whole number of the smallest unit (paise), matching `Money` and
 * `rupees()` from `temenos/schemas`. Never a float: `12.50` is stored as `1250`.
 *
 * @example
 * import { pgTable, serial } from 'drizzle-orm/pg-core'
 * import { money } from '@temenosjs/drizzle/columns'
 * import { rupees } from 'temenos/schemas'
 *
 * export const fines = pgTable('fines', {
 *   id: serial('id').primaryKey(),
 *   amount: money('amount').notNull(),
 * })
 *
 * await db.insert(fines).values({ amount: rupees(12.5) }) // 1250
 */
export function money(name: string) {
  return bigint(name, { mode: 'number' })
}
