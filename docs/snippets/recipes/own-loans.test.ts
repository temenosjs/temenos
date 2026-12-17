import { expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { app } from './own-loans'

// #region test
it('a member sees only their own loans; an admin sees any', async () => {
  const t = testApp(app)
  expect((await t.as('asha').loans.get()).data?.map((l) => l.id)).toEqual([1])
  expect((await t.as('asha').loans({ id: 1 }).get()).status).toBe(200)
  expect((await t.as('asha').loans({ id: 2 }).get()).status).toBe(404) // Ravi's
  expect((await t.as({ id: 'lib-1', role: 'admin' }).loans({ id: 2 }).get()).status).toBe(200)
  await t.stop()
})
// #endregion test
