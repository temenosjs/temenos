import { drizzle } from '@temenosjs/drizzle'
import {
  audited,
  encrypted,
  money,
  notDeleted,
  softDelete,
  timestamps,
  updateVersioned,
  version,
} from '@temenosjs/drizzle/columns'
import { SQL } from 'bun'
import { eq } from 'drizzle-orm'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sql'
import { pgTable, serial, text } from 'drizzle-orm/pg-core'
import { createApp, database, NotFoundException, routes, t } from 'temenos'

// the key comes from the environment; in an app it is set in .env, not in code
process.env.ENCRYPTION_KEY ??= Buffer.alloc(32, 9).toString('base64')

// #region schema
export const librarians = pgTable('guide_librarians', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
})

export const books = pgTable('guide_col_books', {
  id: serial('id').primaryKey(),
  title: text('title').notNull(),
  fine: money('fine'),
  ...timestamps(), // createdAt, updatedAt
  ...softDelete(), // deletedAt
  ...version(), // version, for updateVersioned()
  ...audited(librarians), // createdBy, updatedBy
})

export const members = pgTable('guide_col_members', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  phone: encrypted('phone'), // ciphertext in the database
})
// #endregion schema

const client = new SQL(
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test',
)
export const db = database(drizzleClient({ client, schema: { librarians, books, members } }))

// #region service
export const bookService = {
  /** The client sends the `version` it read; a later write against it gets 409 STALE_VERSION. */
  async rename(id: number, title: string, version: number) {
    return updateVersioned(books, { id, version }, { title })
  },

  /** Hand-written queries are not filtered for you: add notDeleted(). */
  async listAvailable() {
    return db.select().from(books).where(notDeleted(books))
  },

  async retire(id: number) {
    const [book] = await db
      .update(books)
      .set({ deletedAt: new Date() })
      .where(eq(books.id, id))
      .returning()
    if (!book) throw new NotFoundException('Book not found')
    return book
  },
}
// #endregion service

export const bookRoutes = routes('/books')
  .patch('/:id', ({ params, body }) => bookService.rename(params.id, body.title, body.version), {
    params: t.Object({ id: t.Numeric() }),
    body: t.Object({ title: t.String(), version: t.Integer() }),
  })
  .delete('/:id', ({ params }) => bookService.retire(params.id), {
    params: t.Object({ id: t.Numeric() }),
  })

export const app = createApp().use(drizzle(db)).use(bookRoutes)
export { client }
