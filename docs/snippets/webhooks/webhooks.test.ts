import { expect, it } from 'bun:test'
import { createHmac } from 'node:crypto'
import { app, STRIPE_SECRET, settled } from './webhooks'

const body = JSON.stringify({ id: 'evt_1', type: 'payment.succeeded' })
const stripeRequest = (secret: string, at = Math.floor(Date.now() / 1000)) => {
  const signature = createHmac('sha256', secret).update(`${at}.${body}`).digest('hex')
  return new Request('http://localhost/payments/stripe', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'stripe-signature': `t=${at},v1=${signature}` },
    body,
  })
}

it('the webhooks guide behaves as written', async () => {
  // forged
  const forged = await app.handle(stripeRequest('whsec_someone_else'))
  expect(forged.status).toBe(401)
  expect(((await forged.json()) as { code: string }).code).toBe('INVALID_SIGNATURE')
  expect(settled).toEqual([])

  // genuine
  expect((await app.handle(stripeRequest(STRIPE_SECRET))).status).toBe(201)
  expect(settled).toEqual(['evt_1'])

  // too old, and replayed
  const old = await app.handle(stripeRequest(STRIPE_SECRET, Math.floor(Date.now() / 1000) - 3600))
  expect(((await old.json()) as { code: string }).code).toBe('WEBHOOK_EXPIRED')
  const at = Math.floor(Date.now() / 1000) - 5
  expect((await app.handle(stripeRequest(STRIPE_SECRET, at))).status).toBe(201)
  const replay = await app.handle(stripeRequest(STRIPE_SECRET, at))
  expect(((await replay.json()) as { code: string }).code).toBe('WEBHOOK_REPLAYED')
})
