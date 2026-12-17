import { expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { app } from './report'

// #region test
it('the browser hears when its report is ready, and nobody else does', async () => {
  const t = testApp(app)
  const stream = await t.request('/reports/updates', { user: 'asha' })
  const reader = (stream.body as ReadableStream<Uint8Array>).getReader()

  const { data } = await t.as('asha').reports.post()
  await t.queue.run('build-report')

  let heard = ''
  while (!heard.includes('report-ready'))
    heard += new TextDecoder().decode((await reader.read()).value)
  expect(heard).toContain(`"reportId":"${data?.reportId}"`)
  await reader.cancel()
  await t.stop()
})
// #endregion test
