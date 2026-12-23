import { expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { db, reachable } from './fixtures/tables8'
import { appOf, longest, slow } from './readme'

// #region test
it.skipIf(!reachable)('lends a book once', async () => {
  const t = testApp(appOf(), { database: 'rollback' }) // undone at the end of the test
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
  expect(slow()).toBeDefined()
  await t.stop()
})
// #endregion test

it.skipIf(!reachable)('runs SQL through the client', async () => {
  await db.orm.public.Book.create({ title: 'A Tale of Two Cities, annotated', isbn: 'raw-1' })
  expect(await longest(1)).toEqual([{ title: 'A Tale of Two Cities, annotated' }])
})
