import { bigint } from 'drizzle-orm/mysql-core'

/**
 * An amount of money as a whole number of the smallest unit (paise), matching `Money` and
 * `rupees()` from `temenos/schemas`. Never a float: `12.50` is stored as `1250`.
 *
 * @example
 * import { int, mysqlTable } from 'drizzle-orm/mysql-core'
 * import { money } from '@temenosjs/drizzle/mysql/columns'
 *
 * export const fines = mysqlTable('fines', {
 *   id: int('id').autoincrement().primaryKey(),
 *   amount: money('amount').notNull(),
 * })
 */
export function money(name: string) {
  return bigint(name, { mode: 'number' })
}
