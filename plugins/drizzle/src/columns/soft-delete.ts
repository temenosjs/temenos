import { getTableColumns, isNull, type SQL, type Table } from 'drizzle-orm'
import { timestamp } from 'drizzle-orm/pg-core'

/**
 * Marks rows as deleted instead of removing them: `deletedAt` is `null` while the row is live.
 * `resource()` and `paginate()` hide deleted rows and turn `DELETE` into setting `deletedAt`.
 * Queries you write yourself are never filtered for you — add `notDeleted(table)`.
 *
 * @example
 * import { pgTable, serial, text } from 'drizzle-orm/pg-core'
 * import { softDelete } from '@temenosjs/drizzle/columns'
 *
 * export const members = pgTable('members', {
 *   id: serial('id').primaryKey(),
 *   name: text('name').notNull(),
 *   ...softDelete(),
 * })
 */
export function softDelete() {
  return { deletedAt: timestamp('deleted_at', { withTimezone: true, mode: 'date' }) }
}

/**
 * The `deletedAt` column of `table`, or `undefined` when the table does not use `softDelete()`.
 * This is how the framework decides whether to filter a table; it goes by the `deletedAt` property,
 * so only tables built with `softDelete()` are treated as soft-deletable.
 */
export function softDeleteColumn(table: Table): object | undefined {
  const column = (getTableColumns(table) as Record<string, { name?: string } | undefined>).deletedAt
  return column?.name === 'deleted_at' ? column : undefined
}

/**
 * Keeps deleted rows out of a query you wrote yourself. Returns `undefined` for a table without
 * `softDelete()`, so it is safe to spread into `and(...)`.
 *
 * @example
 * import { and, eq } from 'drizzle-orm'
 * import { notDeleted } from '@temenosjs/drizzle/columns'
 *
 * await db.select().from(members).where(and(eq(members.name, name), notDeleted(members)))
 */
export function notDeleted(table: Table): SQL | undefined {
  const column = softDeleteColumn(table)
  return column ? isNull(column as never) : undefined
}
