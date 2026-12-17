import { expect, it } from 'bun:test'
import { createHmac } from 'node:crypto'
import { testApp } from 'temenos/testing'
import { app, paid, STRIPE_SECRET } from './stripe-events'

const body = JSON.stringify({
  id: 'evt_1',
  type: 'checkout.session.completed',
  data: { object: { client_reference_id: 'fine-42' } },
})
// what Stripe sends: each delivery is signed again, with its own timestamp
const delivery = (at: number) => ({
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    'stripe-signature': `t=${at},v1=${createHmac('sha256', STRIPE_SECRET).update(`${at}.${body}`).digest('hex')}`,
  },
  body,
})

// #region test
it('an event Stripe sends twice settles the fine once', async () => {
  const t = testApp(app)
  const now = Math.floor(Date.now() / 1000)
  expect((await t.request('/webhooks/stripe', delivery(now - 60))).status).toBe(201)
  expect((await t.request('/webhooks/stripe', delivery(now))).status).toBe(201) // the retry
  await t.queue.run('settle-fine')
  expect(paid).toEqual(['fine-42'])
  await t.stop()
})
// #endregion test
