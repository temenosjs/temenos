// The code in this plugin's README, run against MongoDB.
import { afterAll, beforeAll, expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { app } from './readme/app'
import { db } from './readme/db'

const reachable = await db.asPromise().then(
  () => true,
  () => false,
)
beforeAll(async () => {
  if (!reachable) return
  await db.dropDatabase()
  await Promise.all(Object.values(db.models).map((model) => model.syncIndexes()))
})
afterAll(async () => {
  if (reachable) await db.dropDatabase()
  await db.close()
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
  const { id } = (await added.json()) as { id: string }

  expect((await send('/loans', { bookId: id })).status).toBe(201)
  expect((await send('/loans', { bookId: id })).status).toBe(409)
  await t.stop()
})
// #endregion test
