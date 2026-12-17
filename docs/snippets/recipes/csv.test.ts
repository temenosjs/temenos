import { expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { app } from './csv'

// #region test
it('an admin downloads the loans as a CSV file', async () => {
  const t = testApp(app)
  const res = await t.request('/reports/loans.csv', { user: { id: 'lib-1', role: 'admin' } })
  expect(res.headers.get('content-disposition')).toBe('attachment; filename="loans.csv"')
  expect(await res.text()).toBe(
    'id,member,title,due on\n1,Asha,Malgudi Days,2026-12-24\n2,Ravi,"Swami and Friends, a novel",2026-12-28',
  )
  expect((await t.request('/reports/loans.csv', { user: 'asha' })).status).toBe(403)
  await t.stop()
})
// #endregion test
