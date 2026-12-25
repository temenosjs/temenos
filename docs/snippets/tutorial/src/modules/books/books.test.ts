// src/modules/books/books.test.ts
import { beforeEach, expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { app } from '../../app'
import { booksService } from './books.service'

beforeEach(() => booksService.reset())

// #region test
it('lets an admin add a book and a member borrow it once', async () => {
  const t = testApp(app)

  // anyone can read the list
  expect((await t.client.books.get()).data).toEqual([])

  // a member cannot add books, an admin can
  expect((await t.as('member-1').books.post({ title: 'Emma', author: 'Jane Austen' })).status).toBe(
    403,
  )
  const admin = t.as({ id: 'lib-1', role: 'admin' })
  const added = await admin.books.post({ title: 'Emma', author: 'Jane Austen' })
  expect(added.status).toBe(201)
  expect(added.data).toEqual({ id: 1, title: 'Emma', author: 'Jane Austen', available: true })

  // borrowing needs a login, and works once
  expect((await t.client.books({ id: 1 }).borrow.post()).status).toBe(401)
  const member = t.as('member-1')
  expect((await member.books({ id: 1 }).borrow.post()).data).toMatchObject({ available: false })

  const again = await t.as('member-2').books({ id: 1 }).borrow.post()
  expect(again.status).toBe(409)
  expect(again.error?.value).toMatchObject({ code: 'CONFLICT' })
})

it('answers 404 for a book that does not exist', async () => {
  const t = testApp(app)
  const missing = await t.as('member-1').books({ id: 99 }).borrow.post()
  expect(missing.status).toBe(404)
  expect(missing.error?.value).toMatchObject({ code: 'NOT_FOUND', message: 'Book 99 not found' })
})

it('rejects a body that does not match the schema', async () => {
  const t = testApp(app)
  const bad = await t.as({ id: 'lib-1', role: 'admin' }).books.post({ title: '', author: 'x' })
  expect(bad.status).toBe(400)
  expect(bad.error?.value).toMatchObject({ code: 'VALIDATION_FAILED' })
})
// #endregion test
