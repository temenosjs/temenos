// The code in this plugin's README, run against Postgres.
import { afterAll, beforeAll, expect, it } from 'bun:test'
import { Pool } from 'pg'
import { testApp } from 'temenos/testing'
import { app } from './readme/app'
import { db } from './readme/db'

const pool = new Pool({
  connectionString: (db.options as { url: string }).url,
  options: '-c search_path=typeorm_readme',
})
const reachable = await pool.query('select 1').then(
  () => true,
  () => false,
)
beforeAll(async () => {
  if (!reachable) return
  await pool.query('drop schema if exists typeorm_readme cascade; create schema typeorm_readme')
  await pool.query(`create table books (id serial primary key, title text not null,
    isbn text not null unique, available boolean not null default true)`)
  await pool.query(`create table loans (id serial primary key, member_id text not null,
    book_id integer not null references books(id))`)
  // the statement in the README
  const readme = await Bun.file(new URL('../README.md', import.meta.url)).text()
  await pool.query(/```sql\n([\s\S]*?)```/.exec(readme)?.[1] ?? '')
})
afterAll(async () => {
  if (reachable) await pool.query('drop schema if exists typeorm_readme cascade')
  await pool.end()
  if (db.isInitialized) await db.destroy()
})

// #region test
it.skipIf(!reachable)('lends a book once', async () => {
  const t = testApp(app, { database: 'rollback' }) // undone at the end of the test
  const send = (path: string, body: unknown) =>
    t.request(path, {
      method: 'POST',
      user: 'asha',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  const added = await send('/loans/books', { title: 'Dune', isbn: '1' })
  const { id } = (await added.json()) as { id: number }

  expect((await send('/loans', { bookId: id })).status).toBe(201)
  expect((await send('/loans', { bookId: id })).status).toBe(409)
  await t.stop()
})
// #endregion test
