import { expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { exampleDatabase } from '../examples/test-database'
import { load } from './test-env'

const { app } = await load(() => import('./drizzle'))

const reachable = await exampleDatabase(
  'plugin_pages',
  `drop table if exists loans, books, outbox_events;
  create table books (id serial primary key, title text not null, isbn text not null unique,
    available boolean not null default true);
  create table loans (id serial primary key, member_id text not null,
    book_id integer not null references books(id));
  create table outbox_events (id text primary key, name text not null, payload jsonb not null,
    request_id text, user_id text, tenant_id text, created_at timestamptz not null default now(),
    attempts integer not null default 0, next_attempt_at timestamptz not null default now(),
    locked_until timestamptz, delivered_at timestamptz, failed_at timestamptz, last_error text,
    done jsonb not null default '[]');`,
)

// #region test
it.skipIf(!reachable)('lends a book once', async () => {
  const t = testApp(app, { database: 'rollback' }) // undone at the end of the test
  const asha = t.as('asha')
  const book = await asha.books.post({ title: 'Dune', isbn: '9780441013593' })
  const bookId = book.data?.id ?? 0

  expect((await asha.loans.post({ bookId })).status).toBe(201)
  expect((await asha.loans.post({ bookId })).status).toBe(409)
  await t.stop()
})
// #endregion test

it.skipIf(!reachable)('names the field a duplicate is in', async () => {
  const t = testApp(app, { database: 'rollback' })
  const asha = t.as('asha')
  await asha.books.post({ title: 'Dune', isbn: '1' })
  const again = await asha.books.post({ title: 'Dune', isbn: '1' })
  expect(again.status).toBe(409)
  expect(again.error?.value).toMatchObject({ code: 'DUPLICATE', field: 'isbn' })
  await t.stop()
})
