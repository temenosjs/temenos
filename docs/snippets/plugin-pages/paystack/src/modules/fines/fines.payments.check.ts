// #region test
// src/modules/fines/fines.payments.test.ts
import { expect, it } from 'bun:test'
import { emit, PaymentSucceeded, Payments, type PaymentsProvider, runWithContext } from 'temenos'
import { testApp } from 'temenos/testing'
import { app } from '../../app'
import { fines } from './fines.payments'

const fake: PaymentsProvider = {
  checkout: async ({ reference }) => ({ id: 'pay_1', url: `https://pay.example.com/${reference}` }),
  get: async () => null,
  refund: async () => {
    throw new Error('not used')
  },
}

it('a paid fine is marked paid', async () => {
  const t = testApp(app, { overrides: [[Payments, fake]] })
  const started = await t.request('/fines/7/pay', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'asha@example.com' }),
  })
  expect(await started.json()).toEqual({ url: 'https://pay.example.com/fine-7' })

  const paid = { paymentId: 'pay_1', reference: 'fine-7', amount: 25_000, currency: 'NGN' }
  await runWithContext(t, () => emit(PaymentSucceeded, { ...paid, provider: 'paystack' }))
  await t.events.flush()
  expect(fines.get(7)?.paid).toBe(true)
  await t.stop()
})
// #endregion test
