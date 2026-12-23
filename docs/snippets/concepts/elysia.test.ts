import { expect, it } from 'bun:test'
import { Elysia } from 'elysia'
import { routes } from 'temenos'
import { testApp } from 'temenos/testing'
import { app } from './elysia'

it('a plain Elysia plugin and a Temenos JS module mount the same way', async () => {
  expect(routes('/x')).toBeInstanceOf(Elysia)
  const t = testApp(app)
  expect(await (await t.request('/status')).json()).toEqual({ up: true })
  // the Temenos JS module keeps its default: it needs a login
  expect((await t.request('/loans/count')).status).toBe(401)
  expect(await (await t.request('/loans/count', { user: 'member-1' })).json()).toEqual({ count: 0 })
  await t.stop()
})
