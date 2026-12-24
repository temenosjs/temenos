// The table, the pool and the queries every framework shares. The same Drizzle queries as the other
// variants: over Bun's own client on Bun, and over Postgres.js on Node, which was 17 to 35% faster
// there than `pg`.
import { asc, eq } from 'drizzle-orm'
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'
import { integer, pgTable, serial, text } from 'drizzle-orm/pg-core'

const url = process.env.DATABASE_URL ?? 'postgres://temenos:temenos@127.0.0.1:15429/temenos_test'

export const books = pgTable('benchmark_books', {
  id: serial('id').primaryKey(),
  title: text('title').notNull(),
  author: text('author').notNull(),
  year: integer('year').notNull(),
})
export const loans = pgTable('benchmark_loans', {
  id: serial('id').primaryKey(),
  memberId: text('member_id').notNull(),
  title: text('title').notNull(),
  days: integer('days').notNull(),
})

type Database = PgDatabase<PgQueryResultHKT>
async function connect(): Promise<Database> {
  if (process.versions.bun) {
    const { drizzle: onBun } = await import('drizzle-orm/bun-sql')
    const { SQL } = await import('bun')
    return onBun({ client: new SQL({ url, max: 10 }) }) as unknown as Database
  }
  const { drizzle: onNode } = await import('drizzle-orm/postgres-js')
  const { default: postgres } = await import('postgres')
  return onNode({ client: postgres(url, { max: 10 }) }) as unknown as Database
}
const db = await connect()

export async function findBook(id: number) {
  const [book] = await db.select().from(books).where(eq(books.id, id))
  return book
}
export async function bookPage(page: number) {
  const data = await db
    .select()
    .from(books)
    .orderBy(asc(books.id))
    .limit(20)
    .offset((page - 1) * 20)
  return { data, page }
}
export const borrow = (memberId: string, loan: { title: string; days: number }) =>
  db.transaction(async (tx) => {
    const [saved] = await tx
      .insert(loans)
      .values({ memberId, title: loan.title, days: loan.days })
      .returning()
    return { title: saved.title, days: saved.days }
  })
