import { afterAll, expect, it } from 'bun:test'
import { catalogDb, reachable } from '../../../../../test/setup'

if (catalogDb) process.env.DATABASE_URL = catalogDb
const { app } = await import('../../app')
const { testApp } = await import('temenos/testing')

const t = testApp(app)
afterAll(() => t.stop())

it.skipIf(!reachable)('the stock route answers other services only', async () => {
  // no service token: refused, even though the route needs no login
  const res = await t.request('/internal/books/1/stock')
  expect(res.status).toBe(401)
  expect(await res.json()).toMatchObject({ code: 'SERVICE_TOKEN_REQUIRED' })
  // the public catalogue is unchanged
  expect((await t.client.books({ id: 1 }).get()).data).toMatchObject({ title: 'Malgudi Days' })
})
