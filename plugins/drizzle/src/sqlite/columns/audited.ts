import { sql } from 'drizzle-orm'
import { type SQLiteColumn, text } from 'drizzle-orm/sqlite-core'
import { currentUser } from 'temenos'

/**
 * `createdBy` and `updatedBy`: the id of the signed-in user who inserted and last changed the row,
 * filled in for you (`null` outside a request). Both reference your users table.
 *
 * @example
 * import { integer, sqliteTable } from 'drizzle-orm/sqlite-core'
 * import { audited, timestamps } from '@temenosjs/drizzle/sqlite/columns'
 *
 * export const loans = sqliteTable('loans', {
 *   id: integer('id').primaryKey({ autoIncrement: true }),
 *   ...timestamps(),
 *   ...audited(users),
 * })
 */
export function audited(users: { id: SQLiteColumn }) {
  const who = () => currentUser()?.id ?? sql`null`
  return {
    createdBy: text('created_by')
      .references(() => users.id)
      .$defaultFn(who),
    updatedBy: text('updated_by')
      .references(() => users.id)
      .$onUpdateFn(who),
  }
}
