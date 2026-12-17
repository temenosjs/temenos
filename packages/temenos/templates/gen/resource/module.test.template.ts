import { expect, it } from 'bun:test'
import { testModule } from 'temenos/testing'
import { {{camel}}Routes } from './{{name}}.routes'

// Add tests that create and read rows once the app has its database tables.
// @if auth=none
it('checks a new {{name}} before it reaches the database', async () => {
  const t = testModule({{camel}}Routes)
  const res = await t.request('/{{name}}', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  })
  expect(res.status).toBe(400)
  await t.stop()
})
// @else
it('needs a login to list {{name}}', async () => {
  const t = testModule({{camel}}Routes)
  expect((await t.request('/{{name}}')).status).toBe(401)
  await t.stop()
})
// @end
