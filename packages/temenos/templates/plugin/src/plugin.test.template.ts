import { expect, it } from 'bun:test'
import { createApp } from 'temenos'
import { testApp } from 'temenos/testing'
import { {{camel}} } from './index'

it('serves its status route under the prefix', async () => {
  const t = testApp(createApp().use({{camel}}({ prefix: '/custom' })))
  const response = await t.request('/custom/status')
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ plugin: '{{name}}', ok: true })
  await t.stop()
})

it('rejects an option it does not know', () => {
  expect(() => {{camel}}({ nope: 1 } as never)).toThrow('unknown option')
})
