import { expect, it } from 'bun:test'
import { emit, PaymentSucceeded, Payments, type PaymentsProvider, runWithContext } from 'temenos'
import { testApp } from 'temenos/testing'
import { fineService } from './modules/fines/fines.payments'
import { load } from './test-env'

const { app: razorpayApp } = await load(() => import('./razorpay'))
const { app, app: stripeApp } = await load(() => import('./stripe'))

// #region test
const asked: { amount: number; reference: string }[] = []
const fakePayments: PaymentsProvider = {
  checkout: async ({ amount, reference }) => {
    asked.push({ amount, reference })
    return { id: 'pay-1', url: 'https://pay.example/1' }
  },
  get: async () => null,
  refund: async (id) => ({ id, state: 'succeeded', amount: 0, currency: 'INR' }),
}

it('a fine is paid when the provider says so', async () => {
  const t = testApp(app, { overrides: [[Payments, fakePayments]] })
  const { data } = await t.as('asha').fines({ id: '7' }).pay.post()
  expect(data?.url).toBe('https://pay.example/1')

  // what the plugin emits when the provider calls the webhook
  const { amount, reference } = asked[0] ?? { amount: 0, reference: '' }
  const event = { paymentId: 'pay-1', provider: 'stripe', currency: 'INR', amount, reference }
  await runWithContext(app, () => emit(PaymentSucceeded, event))
  await t.events.flush()
  expect((await t.as('asha').fines({ id: '7' }).pay.post()).status).toBe(404) // nothing left to pay
  await t.stop()
})
// #endregion test

it('the other page: only your own fine, and the reference names it', async () => {
  for (const each of [stripeApp, razorpayApp]) {
    await fineService.reopen('7')
    asked.length = 0
    const t = testApp(each, { overrides: [[Payments, fakePayments]] })
    expect((await t.as('ravi').fines({ id: '7' }).pay.post()).status).toBe(404)
    expect((await t.as('asha').fines({ id: '7' }).pay.post()).status).toBe(201)
    expect(asked[0]?.amount).toBe(25_000)
    expect(asked[0]?.reference).toMatch(/^fine-7-\d+$/)
    await t.stop()
  }
})
