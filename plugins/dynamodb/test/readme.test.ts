// The code in this plugin's README, run against DynamoDB Local.
import { afterAll, beforeAll, expect, it } from 'bun:test'
import { DeleteTableCommand } from '@aws-sdk/client-dynamodb'
import { testApp } from 'temenos/testing'
import { outside, reachable } from './fixtures/library'
import { app } from './readme/app'
import { createTables, tables } from './readme/tables'

const dropTables = async () => {
  for (const { TableName } of tables)
    await outside.send(new DeleteTableCommand({ TableName })).catch(() => {})
}
beforeAll(async () => {
  if (!reachable) return
  await dropTables()
  await createTables()
  await createTables() // a second time does no harm
})
afterAll(async () => {
  if (reachable) await dropTables()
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
  const id = crypto.randomUUID() // of this test only
  await send('/loans/books', { id, title: 'Dune' })

  expect((await send('/loans', { bookId: id })).status).toBe(201)
  expect((await send('/loans', { bookId: id })).status).toBe(409)
  await t.stop()
})
// #endregion test

it.skipIf(!reachable)('a duplicate and a missing reference are 409', async () => {
  const t = testApp(app)
  const send = async (path: string, body: unknown) => {
    const res = await t.request(path, {
      method: 'POST',
      user: 'asha',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    return [res.status, ((await res.json()) as { code?: string }).code]
  }
  const book = { id: crypto.randomUUID(), title: 'Emma' }
  await send('/loans/books', book)
  expect(await send('/loans/books', book)).toEqual([409, 'DUPLICATE'])
  expect(await send('/loans/reserve', { bookId: 'none' })).toEqual([409, 'REFERENCE_ERROR'])
  await t.stop()
})
