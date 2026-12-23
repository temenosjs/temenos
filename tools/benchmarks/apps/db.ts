// The table and the Drizzle client all variants share, so their queries are the same.
import { SQL } from 'bun'
import { drizzle } from 'drizzle-orm/bun-sql'
import { integer, pgTable, serial, text } from 'drizzle-orm/pg-core'

export const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgres://temenos:temenos@127.0.0.1:15429/temenos_test'

export const client = new SQL({ url: DATABASE_URL, max: 10 })

export const books = pgTable('benchmark_books', {
  id: serial('id').primaryKey(),
  title: text('title').notNull(),
  author: text('author').notNull(),
  year: integer('year').notNull(),
})

export const db = drizzle({ client })

export async function seed(): Promise<void> {
  await client`drop table if exists benchmark_books`
  await client`create table benchmark_books (
    id serial primary key, title text not null, author text not null, year integer not null)`
  await client`insert into benchmark_books (title, author, year)
    select 'Book ' || g, 'Author ' || (g % 200), 1900 + (g % 120) from generate_series(1, 10000) g`
  await client`drop table if exists benchmark_loans`
  await client`create table benchmark_loans (
    id serial primary key, member_id text not null, title text not null, days integer not null)`
  await client`vacuum analyze benchmark_books`
}

export async function dropTables(): Promise<void> {
  await client`drop table if exists benchmark_books, benchmark_loans`
}
