import { expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { app } from './branches'

// #region test
it('a member of one branch never sees another branch’s books', async () => {
  const t = testApp(app)
  const kochi = await t.as({ id: 'asha', role: 'member', branch: 'kochi' }).books.get()
  expect(kochi.data).toEqual([{ id: 1, title: 'Malgudi Days' }])

  const noBranch = await t.as('ravi').books.get()
  expect(noBranch.error?.value).toMatchObject({ code: 'TENANT_REQUIRED' })
  await t.stop()
})
// #endregion test
