// Test helper for the examples, not shown in the docs: gives an example its own database and
// creates the tables that `tmn db generate` and `tmn db migrate` would create in a real app.
import { SQL } from 'bun'

const admin =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'

/** Creates database `name` if needed, runs `ddl` in it, and returns its URL (or null when Postgres is down). */
export async function exampleDatabase(name: string, ddl: string): Promise<string | null> {
  const url = new URL(admin)
  url.pathname = `/${name}`
  const server = new SQL(admin, { max: 1 })
  try {
    const [found] = await server`select 1 from pg_database where datname = ${name}`
    if (!found) await server.unsafe(`create database ${name}`)
  } catch {
    return null
  } finally {
    await server.close()
  }
  const sql = new SQL(url.toString(), { max: 1 })
  await sql.unsafe(ddl)
  await sql.close()
  return url.toString()
}

export const BOOKS = `
  create table books (
    id serial primary key, title text not null, author text not null, isbn text not null unique,
    copies integer not null default 1,
    created_at timestamptz not null default now(), updated_at timestamptz not null default now());`

export const LOANS = `
  create table loans (
    id serial primary key, book_id integer not null references books(id), member_id text not null,
    due_on date not null, returned_at timestamptz,
    created_at timestamptz not null default now(), updated_at timestamptz not null default now());`
