import { expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { app } from './fines'

// #region test
it('a fine is counted in paise and shown in rupees, up to the cap', async () => {
  const t = testApp(app)
  expect((await t.client.fines.quote.get({ query: { daysLate: 3 } })).data).toEqual({
    amount: 750,
    label: '₹7.50',
  })
  expect((await t.client.fines.quote.get({ query: { daysLate: 90 } })).data?.label).toBe('₹100.00')
  await t.stop()
})
// #endregion test
