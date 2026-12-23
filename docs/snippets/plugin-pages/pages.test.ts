import { expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { load } from './test-env'

it('the job dashboard page behaves as written', async () => {
  const { app } = await load(() => import('./jobs-dashboard'))
  const t = testApp(app)
  expect((await t.request('/admin/jobs')).status).toBe(401)
  const authorization = `Basic ${btoa('any:local-only-password')}`
  expect((await t.request('/admin/jobs', { headers: { authorization } })).status).toBe(200)
  await t.stop()
})

it('the outgoing webhooks page is an app with the routes it names', async () => {
  const { app } = await load(() => import('./webhooks'))
  const paths = app.routes.map((r) => r.path)
  expect(paths.some((path) => path.startsWith('/webhooks'))).toBe(true)
})

it('the options of the development tools are accepted', async () => {
  const { editor, preview } = await import('./config/tools.config')
  expect([editor.tools, preview.tools].map((list) => list?.length)).toEqual([1, 1])
})
