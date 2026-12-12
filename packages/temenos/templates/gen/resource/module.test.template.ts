import { expect, it } from 'bun:test'
import { testModule } from 'temenos/testing'
import { {{camel}}Routes } from './{{name}}.routes'

// Add tests that create and read rows once the app has its database tables.
it('needs a login to list {{name}}', async () => {
  const t = testModule({{camel}}Routes)
  expect((await t.request('/{{name}}')).status).toBe(401)
  await t.stop()
})
