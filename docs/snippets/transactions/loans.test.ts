import { afterAll, beforeEach, expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { app, client } from './loans'

const reachable = await client`select 1`.then(
  () => true,
  () => false,
)

beforeEach(async () => {
  if (!reachable) return
  await client`drop table if exists guide_tx_books, guide_tx_loans, guide_tx_fines`
  await client`create table guide_tx_books (id integer primary key, available boolean not null default true)`
  await client`create table guide_tx_loans (id serial primary key, member_id text not null, book_id integer not null)`
  await client`create table guide_tx_fines (id serial primary key, member_id text not null, amount integer not null)`
  await client`insert into guide_tx_books (id) values (1)`
})
afterAll(async () => {
  if (reachable) await client`drop table if exists guide_tx_books, guide_tx_loans, guide_tx_fines`
  await client.close()
})

it.skipIf(!reachable)('a book can be borrowed once; the second try writes nothing', async () => {
  const t = testApp(app)
  const first = await t.as('member-1').loans.post({ bookId: 1 })
  expect(first.status).toBe(201)
  const second = await t.as('member-2').loans.post({ bookId: 1 })
  expect(second.status).toBe(409)
  expect(second.error?.value).toMatchObject({ code: 'NOT_AVAILABLE' })
  expect((await client`select count(*)::int as n from guide_tx_loans`)[0].n).toBe(1)
})

it.skipIf(!reachable)('a failed fine is undone; the return still commits', async () => {
  const member = testApp(app).as('member-1')
  const loan = (await member.loans.post({ bookId: 1 })).data as { id: number }
  const res = await member.loans({ id: loan.id }).return.post({ lateDays: 20 }) // fine 1000
  expect(res.data).toEqual({ returned: true, fined: false })
  expect((await client`select available from guide_tx_books`)[0].available).toBe(true)
  expect((await client`select count(*)::int as n from guide_tx_fines`)[0].n).toBe(0)
})
