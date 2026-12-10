// A library whose books module is one resource() call, written the way a user would.
import { SQL } from 'bun'
import { eq } from 'drizzle-orm'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sql'
import { boolean, integer, pgTable, serial, text } from 'drizzle-orm/pg-core'
import { createApp, database, t } from 'temenos'
import { drizzle } from '../../src'
import { softDelete, timestamps, version } from '../../src/columns'
import { resource } from '../../src/resource'
import { TEST_DATABASE_URL } from './library'

// src/modules/books/book.schema.ts
export const books = pgTable('res_books', {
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

// src/modules/notes/note.schema.ts — no soft delete, no version, no owner
export const notes = pgTable('res_notes', {
  id: serial('id').primaryKey(),
  body: text('body').notNull(),
})

// src/database/db.ts
export const client = new SQL(TEST_DATABASE_URL)
export const db = database(drizzleClient({ client, schema: { books, notes } }))

// src/modules/books/book.routes.ts
export const bookRoutes = resource(books, {
  access: {
    list: 'auth',
    view: 'auth',
    create: 'auth',
    update: { owner: 'ownerId' },
    delete: 'admin',
  },
  hide: ['ownerId'],
  filter: ['year', 'available'],
  sort: ['title', 'year'],
  search: ['title', 'author'],
}).post(
  '/:id/retire',
  async ({ params }) => {
    const [book] = await db
      .update(books)
      .set({ available: false })
      .where(eq(books.id, params.id))
      .returning()
    return { retired: book?.title }
  },
  { params: t.Object({ id: t.Numeric() }) },
)

// src/modules/notes/note.routes.ts — public, read-only, hard delete
export const noteRoutes = resource(notes, {
  access: { list: 'public', view: 'public' },
  operations: ['list', 'view', 'delete'],
})

// src/app.ts
export const app = createApp().use(drizzle(db)).use(bookRoutes).use(noteRoutes)

export async function resetTables(): Promise<void> {
  await client`drop table if exists res_books, res_notes`
  await client`create table res_books (
    id serial primary key, title text not null, author text not null, year integer not null,
    available boolean not null default true, owner_id text not null,
    created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
    deleted_at timestamptz, version integer not null default 1
  )`
  await client`create table res_notes (id serial primary key, body text not null)`
  await client`insert into res_books (title, author, year, owner_id) values
    ('The Great Gatsby', 'F. Scott Fitzgerald', 1925, 'lib-1'),
    ('Mrs Dalloway', 'Virginia Woolf', 1925, 'lib-2'),
    ('Emma', 'Jane Austen', 1815, 'lib-1')`
  await client`insert into res_notes (body) values ('shelf A reorganised')`
}
