import { datetime } from 'drizzle-orm/mysql-core'

/**
 * Marks rows as deleted instead of removing them: `deletedAt` is `null` while the row is live.
 * `resource()` and `paginate()` hide deleted rows and turn `DELETE` into setting `deletedAt`.
 * Queries you write yourself are never filtered for you — add `notDeleted(table)`.
 *
 * @example
 * import { int, mysqlTable, varchar } from 'drizzle-orm/mysql-core'
 * import { softDelete } from '@temenosjs/drizzle/mysql/columns'
 *
 * export const members = mysqlTable('members', {
 *   id: int('id').autoincrement().primaryKey(),
 *   name: varchar('name', { length: 255 }).notNull(),
 *   ...softDelete(),
 * })
 */
export function softDelete() {
  return { deletedAt: datetime('deleted_at', { mode: 'date', fsp: 3 }) }
}
