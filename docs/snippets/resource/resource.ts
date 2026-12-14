import { drizzle, resource } from '@temenosjs/drizzle'
import { softDelete, timestamps, version } from '@temenosjs/drizzle/columns'
import { SQL } from 'bun'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sql'
import { boolean, integer, pgTable, serial, text } from 'drizzle-orm/pg-core'
import { createApp, database, t } from 'temenos'

// #region schema
export const books = pgTable('guide_res_books', {
  id: serial('id').primaryKey(),
  title: text('title').notNull(),
  author: text('author').notNull(),
  year: integer('year').notNull(),
  available: boolean('available').notNull().default(true),
  ownerId: text('owner_id').notNull(),
  ...timestamps(),
  ...softDelete(),
  ...version(),
})
// #endregion schema

const client = new SQL(
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test',
)
export const db = database(drizzleClient({ client, schema: { books } }))

// #region routes
// src/modules/books/book.routes.ts
export const bookRoutes = resource(books, {
  access: {
    list: 'auth',
    view: 'auth',
    create: 'auth',
    update: { owner: 'ownerId' }, // only the member who added the book
    delete: 'admin',
  },
  hide: ['ownerId'],
  filter: ['year', 'available'],
  sort: ['title', 'year'],
  search: ['title', 'author'],
}).post(
  // extend it like any Elysia instance
  '/:id/retire',
  async ({ params }) => bookService.retire(params.id),
  { params: t.Object({ id: t.Numeric() }) },
)
// #endregion routes

export const bookService = {
  async retire(id: number) {
    const [book] = await db.update(books).set({ available: false }).returning()
    return { retired: book?.title, id }
  },
}

export const app = createApp().use(drizzle(db)).use(bookRoutes)
export { client }
