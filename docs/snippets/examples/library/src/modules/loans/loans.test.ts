import { afterEach, expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { reachable } from '../../../test/setup'

// after the setup above has set the environment the app reads
const { app } = await import('../../app')

let stop: (() => Promise<void>) | undefined
afterEach(async () => {
  await stop?.()
  stop = undefined
})

// #region test
// src/modules/loans/loans.test.ts: runs against Postgres, and every test is rolled back
const librarian = { id: 'librarian-1', role: 'admin' } as const
const asha = { id: 'asha', role: 'member' } as const
const ravi = { id: 'ravi', role: 'member' } as const

it.skipIf(!reachable)('the last copy goes to one member; returning it frees it', async () => {
  const t = testApp(app, { database: 'rollback' })
  stop = () => t.stop()

  const added = await t.as(librarian).books.post({
    title: 'Malgudi Days',
    author: 'R. K. Narayan',
    isbn: '9780143039655',
    copies: 1,
  })
  const bookId = added.data?.id ?? 0

  const first = await t.as(asha).loans.post({ bookId })
  expect(first.status).toBe(201)

  const second = await t.as(ravi).loans.post({ bookId })
  expect(second.status).toBe(409)
  expect(second.error?.value).toMatchObject({ code: 'NO_COPY_LEFT' })

  // Ravi cannot return Asha's loan; Asha can, and then Ravi gets the book
  const loanId = first.data?.id ?? 0
  expect((await t.as(ravi).loans({ id: loanId }).return.post()).status).toBe(404)
  expect((await t.as(asha).loans({ id: loanId }).return.post()).status).toBe(201)
  expect((await t.as(ravi).loans.post({ bookId })).status).toBe(201)
})
// #endregion test

it.skipIf(!reachable)('a member borrows at most 3 books, and sees only their own', async () => {
  const t = testApp(app, { database: 'rollback' })
  stop = () => t.stop()
  const ids: number[] = []
  for (const n of [1, 2, 3, 4]) {
    const res = await t
      .as(librarian)
      .books.post({ title: `Book ${n}`, author: 'Ruskin Bond', isbn: `97801430000${n}` })
    ids.push(res.data?.id ?? 0)
  }
  for (const bookId of ids.slice(0, 3)) {
    expect((await t.as(asha).loans.post({ bookId })).status).toBe(201)
  }
  const fourth = await t.as(asha).loans.post({ bookId: ids[3] ?? 0 })
  expect(fourth.error?.value).toMatchObject({ code: 'LIMIT_REACHED' })

  expect((await t.as(asha).loans.get()).data).toHaveLength(3)
  expect((await t.as(ravi).loans.get()).data).toHaveLength(0)
  expect((await t.client.loans.get()).status).toBe(401)
})
