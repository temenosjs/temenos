import { afterAll, beforeAll, expect, it } from 'bun:test'
import { SQL } from 'bun'

process.env.STRIPE_SECRET_KEY ??= 'sk_test_example'
process.env.STRIPE_WEBHOOK_SECRET ??= 'whsec_example'

import {
  emit,
  Payments,
  type PaymentsProvider,
  runWithContext,
  type Subscription,
  SubscriptionChanged,
  SubscriptionPaymentFailed,
  type SubscriptionRequest,
} from 'temenos'
import { testApp } from 'temenos/testing'

// read after the variables above are set
const { app, client, reminded } = await import('./membership')

const url =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'
const reachable = await new SQL(url)`select 1`.then(
  () => true,
  () => false,
)

beforeAll(async () => {
  if (!reachable) return
  await client`drop table if exists memberships`
  await client`create table memberships (id text primary key, member_id text not null, provider text not null, plan text not null, state text not null, access boolean not null, period_end text, cancels_at text, customer_id text, checked_at text not null)`
})
afterAll(async () => {
  if (reachable) await client`drop table if exists memberships`
  await client.close()
})

// #region fake
// a stand-in for the provider: it remembers what was asked and answers like Stripe would
const started: SubscriptionRequest[] = []
const membership: Subscription = {
  id: 'sub_1',
  provider: 'stripe',
  reference: 'asha',
  plan: 'reader',
  quantity: 1,
  state: 'trialing',
  access: true,
  amount: 19_900,
  currency: 'INR',
  periodEnd: '2027-01-05T00:00:00.000Z',
  trialEnd: '2027-01-05T00:00:00.000Z',
  cancelsAt: null,
  customerId: 'cus_1',
  checkedAt: '2026-12-22T10:00:00.000Z',
}
const fakePayments: PaymentsProvider = {
  checkout: () => Promise.reject(new Error('not used')),
  get: async () => null,
  refund: () => Promise.reject(new Error('not used')),
  subscriptions: {
    async start(request) {
      started.push(request)
      return { url: 'https://checkout.example.com/1' }
    },
    get: async () => membership,
    change: async (_id, { plan }) => ({ ...membership, plan: plan?.id ?? membership.plan }),
    cancel: async () => ({ ...membership, cancelsAt: membership.periodEnd }),
    uncancel: async () => membership,
    manage: async () => ({ url: 'https://billing.example.com/1' }),
  },
}
// #endregion fake

// #region test
it.skipIf(!reachable)('a member subscribes, changes plan, cancels and loses access', async () => {
  const t = testApp(app, { database: 'rollback', overrides: [[Payments, fakePayments]] })
  await t.ready()
  const asha = t.as({ id: 'asha', role: 'member' })

  // what the plugin does when the provider calls its webhook
  const hear = async (now: Partial<Subscription> = {}) => {
    await runWithContext(t, () => emit(SubscriptionChanged, { ...membership, ...now }))
    await t.events.flush()
  }

  // starting only gives a page to go to: nobody has access yet
  expect((await asha.membership.post({ plan: 'reader' })).data).toEqual({
    url: 'https://checkout.example.com/1',
  })
  expect(started[0]).toMatchObject({ reference: 'asha', trialDays: 14 })
  expect((await asha.membership.delete()).status).toBe(402)

  // the webhook says the trial began
  await hear()
  expect((await asha.membership.post({ plan: 'family' })).status).toBe(409)
  expect((await asha.membership.patch({ plan: 'family' })).data).toEqual({ plan: 'family' })
  const cancelled = await asha.membership.delete()
  expect(new Date(cancelled.data?.cancelsAt ?? 0)).toEqual(new Date('2027-01-05T00:00:00Z'))

  // it ended, and an older event that arrives late does not bring it back
  await hear({ state: 'ended', access: false, checkedAt: '2027-01-05T00:00:01.000Z' })
  await hear()
  expect((await asha.membership.delete()).status).toBe(402)

  // a second time there is no trial, and Stripe reuses the customer
  await asha.membership.post({ plan: 'reader' })
  expect(started[1]).toMatchObject({ trialDays: 0, customerId: 'cus_1' })
  await t.stop()
})
// #endregion test

it.skipIf(!reachable)('a declined renewal sends the member to the card page', async () => {
  const t = testApp(app, { database: 'rollback', overrides: [[Payments, fakePayments]] })
  await t.ready()
  await runWithContext(t, () =>
    emit(SubscriptionPaymentFailed, {
      subscriptionId: 'sub_1',
      provider: 'stripe',
      reference: 'asha',
      plan: 'reader',
      amount: 19_900,
      currency: 'INR',
      retryAt: null,
    }),
  )
  await t.events.flush()
  expect(reminded).toEqual(['asha https://billing.example.com/1'])
  await t.stop()
})
