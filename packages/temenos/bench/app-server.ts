// A small database-backed app (books on Postgres) served two ways, to measure what the framework
// costs when handlers do real work: MODE=temenos (createApp, defaults on) or MODE=plain (Elysia).
// Both run the same queries through the same Drizzle client; only the layers around them differ.
import { SQL } from 'bun'
import { count, eq } from 'drizzle-orm'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sql'
import { integer, pgTable, serial, text } from 'drizzle-orm/pg-core'
import { Elysia, t } from 'elysia'
import { drizzle } from '../../../plugins/drizzle/src'
import { createApp, database, routes, transaction } from '../src'

const URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'
const client = new SQL({ url: URL, max: 10 })
const books = pgTable('bench_books', {
  id: serial('id').primaryKey(),
  title: text('title').notNull(),
  year: integer('year').notNull(),
})
const raw = drizzleClient({ client })

await client`create table if not exists bench_books (id serial primary key, title text not null, year integer not null)`
const [{ n }] = await client`select count(*)::int as n from bench_books`
if (n < 1000) {
  await client`insert into bench_books (title, year) select 'Book ' || g, 1900 + (g % 120) from generate_series(1, 1000) g`
}

// every run starts from the same 1000 rows, so the POST rounds of one run do not slow the next
await client`delete from bench_books where id > 1000`
await client`vacuum analyze bench_books`

const Body = t.Object({ title: t.String({ minLength: 1 }), year: t.Integer() })
const Book = t.Object({ id: t.Number(), title: t.String(), year: t.Number() })
const Page = t.Object({
  data: t.Array(Book),
  meta: t.Object({ page: t.Number(), pageSize: t.Number(), total: t.Number() }),
})

const off = new Set((process.env.OFF ?? '').split(',').filter(Boolean))
const PORT = Number(process.env.PORT ?? 3114)

if (process.env.MODE?.startsWith('temenos')) {
  // temenos-raw: the same app, but the handlers query the unwrapped client (no `database()` proxy)
  const wrapped = database(raw)
  const db = process.env.MODE === 'temenos-raw' ? raw : wrapped
  const bookRoutes = routes('/books', { public: true })
    .get(
      '/:id',
      async ({ params }) => {
        const [row] = await db
          .select()
          .from(books)
          .where(eq(books.id, Number(params.id)))
        return row as never
      },
      { params: t.Object({ id: t.String() }), response: Book, public: true },
    )
    .get(
      '/',
      async ({ query }) => {
        const page = query.page ?? 1
        const data = await db
          .select()
          .from(books)
          .orderBy(books.id)
          .limit(20)
          .offset((page - 1) * 20)
        const [{ total }] = await db.select({ total: count() }).from(books)
        return { data, meta: { page, pageSize: 20, total } }
      },
      { query: t.Object({ page: t.Optional(t.Numeric()) }), response: Page, public: true },
    )
    .post(
      '/',
      ({ body }) =>
        transaction(async () => {
          const [row] = await db.insert(books).values(body).returning()
          return row as never
        }),
      { body: Body, response: Book, public: true },
    )
  createApp({
    logger: { level: 'silent' },
    docs: { enabled: false },
    security: {
      // counted, but never answers 429 during the run; OFF=rate,headers,csrf switches features off
      rateLimit: off.has('rate') ? false : { max: 1e9, per: '1h' },
      ...(off.has('headers') ? { headers: false as const } : {}),
      ...(off.has('csrf') ? { csrf: false as const } : {}),
    },
  })
    .use(drizzle(wrapped))
    .use(bookRoutes)
    .listen(PORT)
} else {
  new Elysia()
    .get(
      '/books/:id',
      async ({ params }) => {
        const [row] = await raw
          .select()
          .from(books)
          .where(eq(books.id, Number(params.id)))
        return row as never
      },
      { params: t.Object({ id: t.String() }), response: Book },
    )
    .get(
      '/books',
      async ({ query }) => {
        const page = query.page ?? 1
        const data = await raw
          .select()
          .from(books)
          .orderBy(books.id)
          .limit(20)
          .offset((page - 1) * 20)
        const [{ total }] = await raw.select({ total: count() }).from(books)
        return { data, meta: { page, pageSize: 20, total } }
      },
      { query: t.Object({ page: t.Optional(t.Numeric()) }), response: Page },
    )
    .post(
      '/books',
      ({ body }) =>
        raw.transaction(async (tx) => {
          const [row] = await tx.insert(books).values(body).returning()
          return row as never
        }),
      { body: Body, response: Book },
    )
    .listen(PORT)
}
console.log('ready')
