// A small library app on SQLite, built three ways: bun:sqlite on a file, bun:sqlite in memory, libsql on a file.
import { Database as BunDatabase } from 'bun:sqlite'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createClient } from '@libsql/client'
import { sql } from 'drizzle-orm'
import { drizzle as bunDrizzle } from 'drizzle-orm/bun-sqlite'
import { drizzle as libsqlDrizzle } from 'drizzle-orm/libsql'
import { integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { createApp, database, routes, t, transaction } from 'temenos'
import { drizzle, filesTable, outboxTable, resource } from '../../src/sqlite'
import { softDelete, timestamps, version } from '../../src/sqlite/columns'

export type Kind = 'bun-file' | 'bun-memory' | 'libsql-file'
export const KINDS: Kind[] = ['bun-file', 'bun-memory', 'libsql-file']

export const members = sqliteTable(
  'sq_members',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    email: text('email').notNull(),
    name: text('name').notNull(),
    ...timestamps(),
    ...softDelete(),
    ...version(),
  },
  (table) => [uniqueIndex('sq_members_email_uq').on(table.email)],
)
export const loans = sqliteTable('sq_loans', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  memberId: integer('member_id')
    .notNull()
    .references(() => members.id),
  bookId: integer('book_id').notNull(),
})
export const outboxEvents = outboxTable('sq_outbox')
export const files = filesTable('sq_files')
const schema = { members, loans }

const DDL = [
  `create table sq_members (id integer primary key autoincrement, email text not null, name text not null,
    created_at integer not null default (cast(unixepoch('subsec') * 1000 as integer)),
    updated_at integer not null default (cast(unixepoch('subsec') * 1000 as integer)),
    deleted_at integer, version integer not null default 1)`,
  'create unique index sq_members_email_uq on sq_members (email)',
  `create table sq_loans (id integer primary key autoincrement, member_id integer not null references sq_members(id), book_id integer not null)`,
  `create table sq_outbox (id text primary key, name text not null, payload text not null, request_id text, user_id text,
    created_at integer not null default (cast(unixepoch('subsec') * 1000 as integer)), attempts integer not null default 0,
    next_attempt_at integer not null default (cast(unixepoch('subsec') * 1000 as integer)), locked_until integer,
    delivered_at integer, failed_at integer, last_error text, done text not null default '[]')`,
  `create table sq_files (key text primary key, size integer not null, content_type text not null, private integer not null default 1,
    pii integer not null default 0, owner_type text, owner_id text,
    created_at integer not null default (cast(unixepoch('subsec') * 1000 as integer)), confirmed_at integer)`,
]

/** A fresh database with its tables, wrapped, with the app on top of it. */
export async function makeSqlite(kind: Kind) {
  const dir = mkdtempSync(join(tmpdir(), 'temenos-sqlite-'))
  const path = join(dir, 'test.db')
  const raw =
    kind === 'libsql-file'
      ? libsqlDrizzle(createClient({ url: `file:${path}` }), { schema })
      : bunDrizzle(new BunDatabase(kind === 'bun-file' ? path : ':memory:'), { schema })
  // the schema is made on the raw client, before the plugin switches foreign keys on
  for (const statement of DDL) await raw.run(sql.raw(statement))
  // typed as bun:sqlite's client for all three: the queries are the same, and a union would not call
  const db = database(raw) as unknown as ReturnType<typeof bunDrizzle<typeof schema>>

  const memberRoutes = resource(members, {
    access: {
      list: 'public',
      view: 'public',
      create: 'public',
      update: 'public',
      delete: 'public',
    },
    prefix: '/members',
    filter: ['name'],
    sort: ['name', 'createdAt'],
    search: ['name', 'email'],
  })
  const loanRoutes = routes('/loans').post(
    '/',
    ({ body }) =>
      transaction(async () => {
        const [row] = await db.insert(loans).values(body).returning()
        return row as never
      }),
    { body: t.Object({ memberId: t.Number(), bookId: t.Number() }) },
  )
  const app = createApp()
    .use(drizzle(db, { outbox: outboxEvents, files }))
    .use(memberRoutes)
    .use(loanRoutes)
  return { app, db, raw, path }
}
