import { drizzle, fromTable, paginate } from '@temenosjs/drizzle'
import { softDelete, timestamps } from '@temenosjs/drizzle/columns'
import { SQL } from 'bun'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sql'
import { boolean, integer, pgTable, serial, text } from 'drizzle-orm/pg-core'
import { createApp, database, routes } from 'temenos'
import { listQuery, paginated } from 'temenos/schemas'

export const books = pgTable('guide_list_books', {
  id: serial('id').primaryKey(),
  title: text('title').notNull(),
  author: text('author').notNull(),
  year: integer('year').notNull(),
  available: boolean('available').notNull().default(true),
  ...timestamps(),
  ...softDelete(),
})

const client = new SQL(
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test',
)
export const db = database(drizzleClient({ client, schema: { books } }))

// #region schemas
// The row as the API returns it, and what a client may send to create one.
export const Book = fromTable(books, { omit: ['deletedAt'] })
export const BookCreate = fromTable(books, {
  mode: 'insert',
  omit: ['id', 'createdAt', 'updatedAt', 'deletedAt'],
})
// #endregion schemas

// #region route
// One list of fields for the query schema and the query itself, so they cannot drift apart.
const browsing = {
  filter: ['year', 'available'],
  sort: ['title', 'year'],
  search: ['title', 'author'],
  range: 'createdAt',
} as const

export const bookRoutes = routes('/books').get(
  '/',
  ({ query }) => paginate(books, query, browsing),
  {
    query: listQuery(Book, browsing),
    response: paginated(Book),
  },
)
// GET /books?page=2&limit=10&filter[year]=1925&sort=-title&search=woolf
// #endregion route

export const app = createApp().use(drizzle(db)).use(bookRoutes)
export { client }
