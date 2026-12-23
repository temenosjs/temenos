// The code in this plugin's README, run against MongoDB.
import { afterAll, beforeAll, expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { app } from './readme/app'
import { client } from './readme/db'

const raw = client.db('temenos_mongo_readme')
const reachable = await raw.command({ ping: 1 }).then(
  () => true,
  () => false,
)
beforeAll(async () => {
  if (!reachable) return
  await raw.dropDatabase()
  for (const name of ['books', 'loans']) await raw.createCollection(name)
})
afterAll(async () => {
  if (reachable) await raw.dropDatabase()
  await client.close()
})

// #region test
it.skipIf(!reachable)('lends a book once', async () => {
  const t = testApp(app)
  const send = (path: string, body: unknown) =>
    t.request(path, {
      method: 'POST',
      user: 'asha',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  await send('/loans/books', { title: 'Dune', isbn: '9780441013593' })

  expect((await send('/loans', { bookId: '9780441013593' })).status).toBe(201)
  expect((await send('/loans', { bookId: '9780441013593' })).status).toBe(409)
  await t.stop()
})
// #endregion test
