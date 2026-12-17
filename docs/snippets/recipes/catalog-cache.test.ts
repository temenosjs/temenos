import { expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { app, queries } from './catalog-cache'

// #region test
it('the popular list is computed once, and again after a change', async () => {
  const t = testApp(app)
  await t.client.catalog.popular.get()
  await t.client.catalog.popular.get()
  expect(queries).toBe(1)

  await t.as({ id: 'lib-1', role: 'admin' }).catalog.post({ title: 'The Guide' })
  expect((await t.client.catalog.popular.get()).data).toHaveLength(2)
  expect(queries).toBe(2)
  await t.stop()
})
// #endregion test
