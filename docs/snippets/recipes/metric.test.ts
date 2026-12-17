import { expect, it } from 'bun:test'
import { resetMetrics, testApp } from 'temenos/testing'
import { app } from './metric'

// #region test
it('each loan is counted on /metrics, by branch', async () => {
  resetMetrics()
  const t = testApp(app)
  await t.as('asha').loans.post({ branch: 'kochi' })
  await t.as('ravi').loans.post({ branch: 'kochi' })

  const scrape = await t.request('/metrics', {
    headers: { authorization: 'Bearer a-long-random-token-from-env' },
  })
  expect(await scrape.text()).toContain('library_loans_opened_total{branch="kochi"} 2')
  await t.stop()
})
// #endregion test
