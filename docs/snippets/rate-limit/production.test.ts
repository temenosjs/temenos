import { expect, it } from 'bun:test'
import { app, gates } from './production'

const call = (path: string, tenant: string) =>
  app.handle(new Request(`http://localhost${path}`, { headers: { 'x-tenant': tenant } }))

it('the tenant quota counts on routes with their own budget', async () => {
  const res = await call('/loans/export', 'acme')
  expect(res.status).toBe(200)
  // the tenant quota (1000) has more left than the export budget (99), so the export's is shown
  expect(res.headers.get('ratelimit-limit')).toBe('100')
})

it('an export of everything costs 20', async () => {
  const res = await call('/loans/export?all=1', 'globex')
  expect(res.headers.get('ratelimit-remaining')).toBe('80')
})

it('no more than two reports at once for one tenant', async () => {
  const first = call('/reports/', 'initech')
  const second = call('/reports/', 'initech')
  await Bun.sleep(5)
  const third = await call('/reports/', 'initech')
  expect(third.status).toBe(429)
  for (const open of gates.splice(0)) open()
  expect((await first).status).toBe(200)
  expect((await second).status).toBe(200)
})
