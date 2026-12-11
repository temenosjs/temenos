import { expect, it } from 'bun:test'
import { createApp } from 'temenos'
import { app, ledger } from './operations'

const get = (a: typeof app, path: string, headers = {}) =>
  a.handle(new Request(`http://localhost${path}`, { headers }))

it('the operations guide behaves as written', async () => {
  expect((await get(app, '/health')).status).toBe(200)
  expect((await get(app, '/ready')).status).toBe(200)
  expect((await get(app, '/metrics')).status).toBe(401)
  const ok = await get(app, '/metrics', { authorization: 'Bearer a-long-random-token-from-env' })
  expect(ok.status).toBe(200)
  expect(await ok.text()).toContain('http_requests_in_flight')

  const withLedger = createApp().use(ledger())
  const ready = (await (await get(withLedger as never, '/ready')).json()) as { checks: unknown[] }
  expect(ready.checks).toEqual([{ plugin: 'ledger', ok: true }])
})
