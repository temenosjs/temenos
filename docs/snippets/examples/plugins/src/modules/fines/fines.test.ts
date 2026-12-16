import { afterEach, expect, it } from 'bun:test'
import { createHmac } from 'node:crypto'
import { Payments, type PaymentsProvider } from 'temenos'
import { testApp } from 'temenos/testing'
import { reachable } from '../../../test/setup'

const { app } = await import('../../app')
const { db } = await import('../../database/db')
const { books, loans } = await import('../../database/schema')

let stop: (() => Promise<void>) | undefined
afterEach(async () => {
  await stop?.()
  stop = undefined
})

// #region test
// no real Stripe in tests: a stand-in that answers like a provider would
const checkouts: string[] = []
const fakePayments: PaymentsProvider = {
  async checkout(request) {
    checkouts.push(request.reference)
    return { id: 'cs_test_1', url: 'https://checkout.example.com/cs_test_1' }
  },
  get: async () => null,
  refund: async () => {
    throw new Error('not used')
  },
}

it.skipIf(!reachable)('a late book is fined once, and paying marks it paid', async () => {
  const t = testApp(app, { database: 'rollback', overrides: [[Payments, fakePayments]] })
  stop = () => t.stop()
  await t.ready() // the rows below join the test transaction
  const asha = t.as({ id: 'asha', role: 'member' })
  expect((await asha.fines.get()).data).toEqual([])

  const [book] = await db
    .insert(books)
    .values({ title: 'The Guide', author: 'R. K. Narayan', isbn: '9780143039648' })
    .returning()
  await db.insert(loans).values({ bookId: book?.id ?? 0, memberId: 'asha', dueOn: '2026-01-01' })

  await t.queue.run('overdue-fines') // the 06:00 job, now
  await t.queue.run('overdue-fines') // a second run fines nobody twice
  const [fine] = (await asha.fines.get()).data ?? []
  expect(fine).toMatchObject({ amount: 5000, paid: false })

  const pay = await asha.fines({ id: fine?.id ?? 0 }).pay.post()
  expect(pay.data).toEqual({ url: 'https://checkout.example.com/cs_test_1' })

  // Stripe calls the webhook the plugin mounted; it checks the signature, then emits PaymentSucceeded
  const paid = await stripeCalls(t, {
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_test_1',
        client_reference_id: checkouts[0],
        payment_status: 'paid',
        amount_total: 5000,
        currency: 'inr',
      },
    },
  })
  expect(paid.ok).toBe(true)
  await t.events.flush()
  expect((await asha.fines.get()).data?.[0]?.paid).toBe(true)
  expect((await asha.fines({ id: fine?.id ?? 0 }).pay.post()).status).toBe(409)
})
// #endregion test

/** Sends a webhook signed the way Stripe signs it, with the secret in STRIPE_WEBHOOK_SECRET. */
function stripeCalls(t: ReturnType<typeof testApp>, event: object) {
  const body = JSON.stringify({ id: `evt_${Date.now()}`, ...event })
  const time = Math.floor(Date.now() / 1000)
  const v1 = createHmac('sha256', process.env.STRIPE_WEBHOOK_SECRET ?? '')
    .update(`${time}.${body}`)
    .digest('hex')
  return t.request('/payments/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'stripe-signature': `t=${time},v1=${v1}` },
    body,
  })
}
