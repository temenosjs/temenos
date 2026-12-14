import { sql } from 'drizzle-orm'
import { type MySqlColumn, varchar } from 'drizzle-orm/mysql-core'
import { currentUser } from 'temenos'

/**
 * `createdBy` and `updatedBy`: the id of the signed-in user who inserted and last changed the row,
 * filled in for you (`null` outside a request). Both reference your users table, whose `id` must
 * be a `VARCHAR` of at most 255 characters.
 *
 * @example
 * import { int, mysqlTable, varchar } from 'drizzle-orm/mysql-core'
 * import { audited, timestamps } from '@temenosjs/drizzle/mysql/columns'
 *
 * export const loans = mysqlTable('loans', {
 *   id: int('id').autoincrement().primaryKey(),
 *   ...timestamps(),
 *   ...audited(users),
 * })
 */
export function audited(users: { id: MySqlColumn }) {
  const who = () => currentUser()?.id ?? sql`null`
  return {
    createdBy: varchar('created_by', { length: 255 })
      .references(() => users.id)
      .$defaultFn(who),
    updatedBy: varchar('updated_by', { length: 255 })
      .references(() => users.id)
      .$onUpdateFn(who),
  }
}
