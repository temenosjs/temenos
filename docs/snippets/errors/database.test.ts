import { afterAll, beforeAll, expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { app, client } from './database'

const reachable = await client`select 1`.then(
  () => true,
  () => false,
)

beforeAll(async () => {
  if (!reachable) return
  await client`drop table if exists guide_err_loans, guide_err_members`
  await client`create table guide_err_members (id serial primary key, email text not null unique)`
  await client`create table guide_err_loans (id serial primary key, member_id integer not null references guide_err_members(id), book_id integer not null, constraint guide_one_loan_per_book unique (book_id))`
})
afterAll(async () => {
  if (reachable) await client`drop table if exists guide_err_loans, guide_err_members`
  await client.close()
})

it.skipIf(!reachable)('maps constraint violations to error codes', async () => {
  const t = testApp(app).as('librarian-1')
  const ann = (await t.members.post({ email: 'ann@example.com' })).data as { id: number }

  const duplicate = await t.members.post({ email: 'ann@example.com' })
  expect(duplicate.status).toBe(409)
  expect(duplicate.error?.value).toMatchObject({ code: 'DUPLICATE', field: 'email' })

  const missing = await t.loans.post({ memberId: 999, bookId: 1 })
  expect(missing.error?.value).toMatchObject({ code: 'REFERENCE_ERROR', field: 'memberId' })

  await t.loans.post({ memberId: ann.id, bookId: 1 })
  const taken = await t.loans.post({ memberId: ann.id, bookId: 1 })
  expect(taken.error?.value).toMatchObject({ code: 'ALREADY_BORROWED' })
})
