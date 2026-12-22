import { describe, expect, it } from 'bun:test'
import {
  createApp,
  definePlans,
  definePlugin,
  Payments,
  type PaymentsProvider,
  payments,
  runWithContext,
  type Subscription,
  subscriptions,
} from '../src'
import { TemenosConfigError } from '../src/errors/config-error'
import { combinePayments } from '../src/plugins/payments-choice'
import { testApp } from '../src/testing'

const plans = definePlans({
  branch: { name: 'Branch', price: { INR: 99_900, USD: 1_200 }, every: 'month', trialDays: 14 },
  city: { name: 'City', price: { INR: 999_900 }, every: 'year' },
})

const urls = {
  successUrl: 'https://library.example.com/billing?done',
  cancelUrl: 'https://library.example.com/billing',
}
const sub = (provider: string, id: string): Subscription => ({
  id,
  provider,
  reference: 'library-1',
  plan: 'branch',
  quantity: 1,
  state: 'active',
  access: true,
  amount: 99_900,
  currency: 'INR',
  periodEnd: '2027-01-01T00:00:00.000Z',
  trialEnd: null,
  cancelsAt: null,
  customerId: null,
  checkedAt: '2026-12-22T00:00:00.000Z',
})

let calls: unknown[][] = []
const make = (name: string, webhookPath = `/${name}/webhook`): PaymentsProvider => {
  const log =
    <T>(method: string, answer: (id: string) => T) =>
    async (...args: unknown[]) => {
      calls.push([name, method, ...args])
      return answer(String(args[0]))
    }
  return {
    webhookPath,
    checkout: log('checkout', () => ({ id: `${name}_1`, url: `https://${name}.example.com` })),
    get: log('get', () => null),
    refund: log('refund', () => ({ id: 'r', state: 'pending', amount: 1, currency: 'INR' })),
    subscriptions: {
      start: log('sub.start', () => ({ url: `https://${name}.example.com/sub` })),
      get: log('sub.get', (id) => (id === 'missing' ? null : sub(name, id))),
      change: log('sub.change', (id) => sub(name, id)),
      cancel: log('sub.cancel', (id) => sub(name, id)),
      uncancel: log('sub.uncancel', (id) => sub(name, id)),
      manage: log('sub.manage', () => ({ url: `https://${name}.example.com/manage` })),
    },
  }
}
const plugin = (name: string, implementation = make(name)) =>
  definePlugin({
    name,
    temenos: '^1',
    provides: Payments,
    setup: ({ provide }) => provide(Payments, implementation),
  })()

const build = (...plugins: ReturnType<typeof plugin>[]) => {
  calls = []
  const app = createApp({ logger: { level: 'silent' } })
  for (const p of plugins) app.use(p)
  return app
}
const message = (work: Promise<unknown>) =>
  work.then(
    () => 'no error',
    (error) => (error instanceof TemenosConfigError ? error.message : `other: ${error}`),
  )

describe('definePlans', () => {
  it('gives each plan its key as id, and freezes it', () => {
    expect(plans.branch).toEqual({
      id: 'branch',
      name: 'Branch',
      price: { INR: 99_900, USD: 1_200 },
      every: 'month',
      trialDays: 14,
    })
    expect(Object.isFrozen(plans) && Object.isFrozen(plans.branch.price)).toBe(true)
  })

  it.each([
    [{ 'bad key': { name: 'x', price: { INR: 1 }, every: 'month' } }, 'its key'],
    [{ a: { name: ' ', price: { INR: 1 }, every: 'month' } }, 'name is empty'],
    [{ a: { name: 'x', price: {}, every: 'month' } }, 'at least one currency'],
    [{ a: { name: 'x', price: { inr: 1 }, every: 'month' } }, 'currency code'],
    [{ a: { name: 'x', price: { INR: 9.5 }, every: 'month' } }, 'minor units'],
    [{ a: { name: 'x', price: { INR: 0 }, every: 'month' } }, 'free plan'],
    [{ a: { name: 'x', price: { INR: 1 }, every: 'day' } }, 'every must be'],
    [{ a: { name: 'x', price: { INR: 1 }, every: 'month', trialDays: 900 } }, 'trialDays'],
  ])('refuses %j', (definitions, text) => {
    expect(() => definePlans(definitions as never)).toThrow(text)
  })
})

describe('subscriptions', () => {
  it('start() hands the provider one price, the trial and the quantity', async () => {
    const app = build(plugin('one'))
    const started = await runWithContext(app, () =>
      subscriptions.start({
        plan: plans.branch,
        currency: 'INR',
        reference: 'library-1',
        customerEmail: 'ada@example.com',
        ...urls,
      }),
    )
    expect(started).toEqual({ url: 'https://one.example.com/sub' })
    expect(calls).toEqual([
      [
        'one',
        'sub.start',
        {
          plan: { id: 'branch', name: 'Branch', amount: 99_900, currency: 'INR', every: 'month' },
          quantity: 1,
          trialDays: 14,
          reference: 'library-1',
          customerEmail: 'ada@example.com',
          ...urls,
        },
      ],
    ])
  })

  it('trialDays: 0 skips the trial; a plan with one currency needs none named', async () => {
    const app = build(plugin('one'))
    await runWithContext(app, async () => {
      await subscriptions.start({
        plan: plans.branch,
        currency: 'USD',
        trialDays: 0,
        reference: 'a',
        ...urls,
      })
      await subscriptions.start({ plan: plans.city, reference: 'a', ...urls })
    })
    expect(calls.map((c) => c[2])).toMatchObject([
      { trialDays: 0, plan: { currency: 'USD', amount: 1_200 } },
      { trialDays: 0, plan: { currency: 'INR', every: 'year' } },
    ])
  })

  it.each([
    [{ currency: undefined }, 'say which'],
    [{ currency: 'EUR' }, 'no price in EUR'],
    [{ currency: 'constructor' }, 'no price in constructor'],
    [{ quantity: 0 }, 'quantity'],
    [{ trialDays: 1.5 }, 'trialDays'],
    [{ reference: 'has space' }, 'reference'],
    [{ successUrl: '/billing' }, 'successUrl'],
  ])('start() refuses %j before calling the provider', async (bad, text) => {
    const app = build(plugin('one'))
    const request = { plan: plans.branch, currency: 'INR', reference: 'a', ...urls, ...bad }
    expect(
      await message(runWithContext(app, () => subscriptions.start(request as never))),
    ).toContain(text)
    expect(calls).toEqual([])
  })

  it('change() prices the new plan in the currency the customer pays in', async () => {
    const app = build(plugin('one'))
    await runWithContext(app, () =>
      subscriptions.change('sub_1', { plan: plans.branch, quantity: 3 }),
    )
    expect(calls.at(-1)).toEqual([
      'one',
      'sub.change',
      'sub_1',
      { plan: expect.objectContaining({ amount: 99_900, currency: 'INR' }), quantity: 3 },
    ])
  })

  it('change() refuses nothing to change, and answers 404 for an unknown id', async () => {
    const app = build(plugin('one'))
    await runWithContext(app, async () => {
      expect(await message(subscriptions.change('sub_1', {}))).toContain('a plan, a quantity')
      await expect(subscriptions.change('missing', { plan: plans.city })).rejects.toMatchObject({
        status: 404,
      })
    })
  })

  it('cancel() waits for the period to end unless told otherwise', async () => {
    const app = build(plugin('one'))
    await runWithContext(app, async () => {
      await subscriptions.cancel('sub_1')
      await subscriptions.cancel('sub_1', { now: true })
    })
    expect(calls.map((c) => c[3])).toEqual([{ now: false }, { now: true }])
  })

  it('a provider without subscriptions says so', async () => {
    const { subscriptions: _, ...old } = make('old')
    const app = build(plugin('old', old))
    expect(await message(runWithContext(app, () => subscriptions.get('x')))).toContain(
      'has no subscriptions',
    )
  })
})

describe('two Payments providers in one app', () => {
  const request = { amount: 500, currency: 'INR', reference: 'fine-1', ...urls }

  it('each call goes to the provider it names, which never sees the option', async () => {
    const app = build(plugin('stripe'), plugin('razorpay'))
    await runWithContext(app, async () => {
      await payments.checkout({ ...request, provider: 'razorpay' })
      await payments.refund('x', { amount: 5, provider: 'stripe' })
      expect(await subscriptions.get('sub_1', { provider: 'stripe' })).toMatchObject({
        provider: 'stripe',
      })
      await subscriptions.start({ plan: plans.city, reference: 'a', provider: 'razorpay', ...urls })
    })
    expect(calls.map((c) => c.slice(0, 2).join(' '))).toEqual([
      'razorpay checkout',
      'stripe refund',
      'stripe sub.get',
      'razorpay sub.start',
    ])
    expect(calls[0]?.[2]).toEqual(request)
    expect(calls[1]?.[3]).toEqual({ amount: 5 })
  })

  it('a call that names none, or one that is not installed, is refused', async () => {
    const app = build(plugin('stripe'), plugin('razorpay'))
    await runWithContext(app, async () => {
      expect(await message(payments.checkout(request))).toContain("{ provider: 'stripe' }")
      expect(await message(subscriptions.get('sub_1'))).toContain('several Payments providers')
      expect(await message(payments.get('x', { provider: 'paypal' }))).toContain(
        "Installed: 'stripe', 'razorpay'",
      )
    })
    expect(calls).toEqual([])
  })

  it('two webhooks on one address stop the app from starting', async () => {
    const same = '/payments/webhook'
    const [one, two] = [make('stripe', same), make('razorpay', same)]
    expect(() =>
      combinePayments(
        new Map([
          ['stripe', one],
          ['razorpay', two],
        ]),
      ),
    ).toThrow("razorpay({ prefix: '/payments/razorpay' })")
    const app = build(plugin('stripe', one), plugin('razorpay', two))
    expect((await app.handle(new Request('http://localhost/health'))).status).toBe(500)
  })

  it('a test override stands for both, whichever is named', async () => {
    const app = build(plugin('stripe'), plugin('razorpay'))
    const t = testApp(app, { overrides: [[Payments, make('fake')]] })
    await runWithContext(t, async () => {
      await payments.checkout({ ...request, provider: 'razorpay' })
      await payments.checkout(request)
    })
    expect(calls.map((c) => c[0])).toEqual(['fake', 'fake'])
    await t.stop()
  })
})
