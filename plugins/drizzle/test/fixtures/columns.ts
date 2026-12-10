// A library schema that uses every column helper, written the way a user would.
import { SQL } from 'bun'
import { eq } from 'drizzle-orm'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sql'
import { pgTable, serial, text } from 'drizzle-orm/pg-core'
import { createApp, database, NotFoundException, routes, t } from 'temenos'
import { drizzle } from '../../src'
import {
  audited,
  encrypted,
  money,
  softDelete,
  timestamps,
  updateVersioned,
  version,
} from '../../src/columns'
import { TEST_DATABASE_URL } from './library'

export const KEY = Buffer.alloc(32, 7).toString('base64')

// src/database/schema.ts
export const librarians = pgTable('col_librarians', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
})
export const books = pgTable('col_books', {
  id: serial('id').primaryKey(),
  title: text('title').notNull(),
  fine: money('fine'),
  ...timestamps(),
  ...softDelete(),
  ...version(),
  ...audited(librarians),
})
export const members = pgTable('col_members', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  phone: encrypted('phone', { key: () => KEY }),
})

/** The same table through a column whose key is unusable, to show the error a user would get. */
export const badKeyMembers = pgTable('col_members', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  phone: encrypted('phone', { key: () => 'too-short' }),
})

// src/database/db.ts
export const client = new SQL(TEST_DATABASE_URL)
export const db = database(drizzleClient({ client, schema: { librarians, books, members } }))

// src/modules/books/book.routes.ts
export const bookRoutes = routes('/books')
  .post('/', async ({ body }) => (await db.insert(books).values(body).returning())[0], {
    body: t.Object({ title: t.String() }),
  })
  .patch(
    '/:id',
    async ({ params, body }) =>
      (await db.update(books).set(body).where(eq(books.id, params.id)).returning())[0],
    { params: t.Object({ id: t.Numeric() }), body: t.Object({ title: t.String() }) },
  )

// src/modules/books/book.service.ts
export const bookService = {
  /**
   * Writes only if nobody changed the row in between. The client may send the `version` it read
   * (the usual optimistic-locking flow); without one the service reads the row itself.
   */
  async rename(id: number, title: string, version?: number) {
    if (version !== undefined) return updateVersioned(books, { id, version }, { title })
    const [book] = await db.select().from(books).where(eq(books.id, id))
    if (!book) throw new NotFoundException('Book not found')
    return updateVersioned(books, book, { title })
  },
}

// src/modules/books/book.routes.ts (versioned rename)
export const renameRoutes = routes('/rename').patch(
  '/:id',
  ({ params, body }) => bookService.rename(params.id, body.title, body.version),
  {
    params: t.Object({ id: t.Numeric() }),
    body: t.Object({ title: t.String(), version: t.Optional(t.Integer()) }),
  },
)

// src/app.ts
export const app = createApp().use(drizzle(db)).use(bookRoutes).use(renameRoutes)

export async function resetTables(): Promise<void> {
  await client`drop table if exists col_books, col_members, col_librarians`
  await client`create table col_librarians (id text primary key, name text not null)`
  await client`create table col_books (
    id serial primary key,
    title text not null,
    fine bigint,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    deleted_at timestamptz,
    version integer not null default 1,
    created_by text references col_librarians(id),
    updated_by text references col_librarians(id)
  )`
  await client`create table col_members (id serial primary key, name text not null, phone text)`
  await client`insert into col_librarians (id, name) values ('lib-1', 'Asha'), ('lib-2', 'Ravi')`
}
