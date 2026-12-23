import { expect, it } from 'bun:test'
import { createApp } from 'temenos'
import { app, debuggable, ledger } from './operations'

const get = (a: typeof app, path: string, headers = {}) =>
  a.handle(new Request(`http://localhost${path}`, { headers }))

it('the operations guide behaves as written', async () => {
  expect((await get(app, '/health')).status).toBe(200)
  expect((await get(app, '/ready')).status).toBe(200)
  expect((await get(app, '/metrics')).status).toBe(401)
  const ok = await get(app, '/metrics', { authorization: 'Bearer a-long-random-token-from-env' })
  expect(ok.status).toBe(200)
  expect(await ok.text()).toContain('http_requests_in_flight')

  expect((await get(debuggable, '/heap')).status).toBe(401)
  const heap = await get(debuggable, '/heap', {
    authorization: 'Bearer another-long-random-token-of-32-chars',
  })
  expect(await heap.json()).toMatchObject({ types: expect.any(Array), objects: expect.any(Number) })

  const withLedger = createApp().use(ledger())
  const ready = (await (await get(withLedger as never, '/ready')).json()) as { checks: unknown[] }
  expect(ready.checks).toEqual([{ plugin: 'ledger', ok: true }])
})
