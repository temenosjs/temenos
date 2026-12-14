import { sql } from 'drizzle-orm'
import { type PgColumn, text } from 'drizzle-orm/pg-core'
import { currentUser } from 'temenos'

/**
 * `createdBy` and `updatedBy`, filled from the logged-in user: `createdBy` when the row is
 * inserted, `updatedBy` on every insert and update. Both are `null` when nobody is logged in
 * (a job, a seed, a script), and both reference the id of the table you pass.
 *
 * The user table's `id` must be text, like `AuthUser['id']`.
 *
 * @example
 * import { pgTable, serial, text } from 'drizzle-orm/pg-core'
 * import { audited, timestamps } from '@temenosjs/drizzle/columns'
 * import { users } from './auth.schema'
 *
 * export const loans = pgTable('loans', {
 *   id: serial('id').primaryKey(),
 *   bookId: text('book_id').notNull(),
 *   ...timestamps(),
 *   ...audited(users),
 * })
 */
export function audited(users: { id: PgColumn }) {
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
