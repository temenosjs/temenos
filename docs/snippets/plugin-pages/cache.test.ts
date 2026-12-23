import { expect, it } from 'bun:test'
import { testApp, withEnv } from 'temenos/testing'
import { reads } from './modules/books/catalog.routes'
import { load } from './test-env'

const { app: kvApp } = await load(() => import('./cloudflare-kv'))
const { app: memcachedApp } = await load(() => import('./memcached'))
// empty, as the page says for `.env.test`: with an address, the plugin connects even in a test
const { app, app: redisApp } = await withEnv({ REDIS_URL: '' }, () => import('./redis'))

const admin = { id: 'desk-1', role: 'admin' } as never

// #region test
it('keeps the list until a book is added', async () => {
  const t = testApp(app) // the cache is in memory: no server needed
  await t.client.catalog.get()
  expect(await t.cache.get('catalog')).toHaveLength(1)

  await t.as(admin).catalog.post({ title: 'Emma' })
  expect(await t.cache.get('catalog')).toBeUndefined()
  await t.stop()
})
// #endregion test

it('every cache page behaves as written', async () => {
  for (const each of [redisApp, memcachedApp, kvApp]) {
    const t = testApp(each)
    reads.count = 0
    await t.client.catalog.get()
    await t.client.catalog.get()
    expect(reads.count).toBe(1)
    await t.as(admin).catalog.post({ title: 'Persuasion' })
    const after = await t.client.catalog.get()
    expect(after.data?.at(-1)?.title).toBe('Persuasion')
    expect((await t.as('asha').catalog.post({ title: 'No' })).status).toBe(403)
    await t.stop()
  }
})
