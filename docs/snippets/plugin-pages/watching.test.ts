import { expect, it } from 'bun:test'
import { ErrorTracker } from 'temenos'
import { testApp } from 'temenos/testing'
import { load } from './test-env'

const { app: traced } = await load(() => import('./opentelemetry'))
const { broken: app } = await load(() => import('./sentry'))
const { app: timed } = await load(() => import('./server-timing'))

// #region sentry
it('an unexpected error reaches the tracker', async () => {
  const seen: unknown[] = []
  const tracker = { capture: (error: unknown) => seen.push(error) }
  const t = testApp(app, { overrides: [[ErrorTracker, tracker]] }) // nothing is sent to Sentry

  expect((await t.client.broken.get()).status).toBe(500)
  expect(seen).toHaveLength(1)
  await t.stop()
})
// #endregion sentry

it('the server timing page behaves as written', async () => {
  const t = testApp(timed)
  const res = await t.request('/loans', {
    method: 'POST',
    user: 'asha',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ loanId: 'l-1' }),
  })
  expect(res.headers.get('server-timing')).toMatch(/handle;dur=.*total;dur=/)
  await t.stop()
})

it('the traced app is an app', () => expect(traced.routes.length).toBeGreaterThan(0))
