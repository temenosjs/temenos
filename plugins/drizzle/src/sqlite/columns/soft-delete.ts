import { integer } from 'drizzle-orm/sqlite-core'

/**
 * Marks rows as deleted instead of removing them: `deletedAt` is `null` while the row is live.
 * `resource()` and `paginate()` hide deleted rows and turn `DELETE` into setting `deletedAt`.
 * Queries you write yourself are never filtered for you — add `notDeleted(table)`.
 *
 * @example
 * import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
 * import { softDelete } from '@temenosjs/drizzle/sqlite/columns'
 *
 * export const members = sqliteTable('members', {
 *   id: integer('id').primaryKey({ autoIncrement: true }),
 *   name: text('name').notNull(),
 *   ...softDelete(),
 * })
 */
export function softDelete() {
  return { deletedAt: integer('deleted_at', { mode: 'timestamp_ms' }) }
}
