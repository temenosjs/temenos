import { expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { app, catalogue } from './ready'

// #region test
it('/ready follows the catalogue, /health does not', async () => {
  const t = testApp(app)
  expect((await t.request('/ready')).status).toBe(200)

  catalogue.up = false
  expect((await t.request('/ready')).status).toBe(503)
  expect((await t.request('/health')).status).toBe(200) // the process itself is fine
  await t.stop()
})
// #endregion test
