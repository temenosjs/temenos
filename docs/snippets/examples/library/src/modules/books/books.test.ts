import { afterEach, expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { reachable } from '../../../test/setup'

const { app } = await import('../../app')

let stop: (() => Promise<void>) | undefined
afterEach(async () => {
  await stop?.()
  stop = undefined
})

const librarian = { id: 'librarian-1', role: 'admin' } as const

it.skipIf(!reachable)('anyone browses; only a librarian adds; an ISBN is added once', async () => {
  const t = testApp(app, { database: 'rollback' })
  stop = () => t.stop()
  const book = { title: 'The Blue Umbrella', author: 'Ruskin Bond', isbn: '9788129115508' }

  expect((await t.as({ id: 'asha', role: 'member' }).books.post(book)).status).toBe(403)
  expect((await t.as(librarian).books.post(book)).status).toBe(201)

  const list = await t.request('/books?filter[author]=Ruskin%20Bond&search=umbrella')
  expect(await list.json()).toMatchObject({ data: [book], meta: { total: 1 } })

  // the unique column answers 409 on its own. Last in the test: a failed statement ends the
  // rolled-back test transaction, so nothing after it could reach the database
  const again = await t.as(librarian).books.post(book)
  expect(again.status).toBe(409)
  expect(again.error?.value).toMatchObject({ code: 'DUPLICATE', field: 'isbn' })
})
