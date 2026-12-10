// A browsable catalogue: fromTable for the schemas, listQuery + paginate for the list route.
import { SQL } from 'bun'
import { eq } from 'drizzle-orm'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sql'
import { boolean, integer, pgTable, serial, text } from 'drizzle-orm/pg-core'
import { createApp, database, NotFoundException, routes, t } from 'temenos'
import { listQuery, paginated } from 'temenos/schemas'
import { drizzle } from '../../src'
import { softDelete, timestamps } from '../../src/columns'
import { fromTable } from '../../src/from-table'
import { paginate } from '../../src/paginate'
import { TEST_DATABASE_URL } from './library'

// src/database/schema.ts
export const books = pgTable('cat_books', {
  id: serial('id').primaryKey(),
  title: text('title').notNull(),
  author: text('author').notNull(),
  year: integer('year').notNull(),
  available: boolean('available').notNull().default(true),
  ...timestamps(),
  ...softDelete(),
})

// src/database/db.ts
export const client = new SQL(TEST_DATABASE_URL)
export const db = database(drizzleClient({ client, schema: { books } }))

// src/modules/books/book.schema.ts
export const Book = fromTable(books, { omit: ['deletedAt'] })
export const BookCreate = fromTable(books, {
  mode: 'insert',
  omit: ['id', 'createdAt', 'updatedAt', 'deletedAt'],
})

/** One list of fields for both the query schema and the query itself. */
export const browsing = {
  filter: ['year', 'available'],
  sort: ['title', 'year'],
  search: ['title', 'author'],
  range: 'createdAt',
} as const

// src/modules/books/book.routes.ts
export const bookRoutes = routes('/books')
  .get('/', ({ query }) => paginate(books, query, browsing), {
    query: listQuery(Book, browsing),
    response: paginated(Book),
  })
  .get(
    '/mine',
    ({ query }) => paginate(books, query, { ...browsing, where: eq(books.year, 1925) }),
    {
      query: listQuery(Book, browsing),
    },
  )
  .post('/', async ({ body }) => (await db.insert(books).values(body).returning())[0], {
    body: BookCreate,
  })
  .delete(
    '/:id',
    async ({ params }) => {
      const [book] = await db
        .update(books)
        .set({ deletedAt: new Date() })
        .where(eq(books.id, params.id))
        .returning()
      if (!book) throw new NotFoundException('Book not found')
      return book
    },
    { params: t.Object({ id: t.Numeric() }) },
  )

// src/app.ts
export const app = createApp().use(drizzle(db)).use(bookRoutes)

export async function resetTables(): Promise<void> {
  await client`drop table if exists cat_books`
  await client`create table cat_books (
    id serial primary key, title text not null, author text not null, year integer not null,
    available boolean not null default true,
    created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
    deleted_at timestamptz
  )`
  await client`insert into cat_books (title, author, year, available) values
    ('The Great Gatsby', 'F. Scott Fitzgerald', 1925, true),
    ('Mrs Dalloway', 'Virginia Woolf', 1925, false),
    ('Emma', 'Jane Austen', 1815, true),
    ('Walden', 'Henry David Thoreau', 1854, true),
    ('Beloved', 'Toni Morrison', 1987, true),
    ('Dune', 'Frank Herbert', 1965, false)`
}
