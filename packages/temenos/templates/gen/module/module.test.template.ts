import { expect, it } from 'bun:test'
import { testModule } from 'temenos/testing'
import { {{camel}}Routes } from './{{name}}.routes'

it('lists {{name}} for a logged-in user', async () => {
  const t = testModule({{camel}}Routes)
  const response = await t.request('/{{name}}', { user: 'u1' })
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual([])
  await t.stop()
})

it('needs a login', async () => {
  const t = testModule({{camel}}Routes)
  expect((await t.request('/{{name}}')).status).toBe(401)
  await t.stop()
})
