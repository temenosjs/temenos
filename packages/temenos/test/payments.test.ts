import { describe, expect, it } from 'bun:test'
import { createApp, definePlugin, Payments, payments, routes } from '../src'
import { TemenosConfigError } from '../src/errors/config-error'

const quiet = { logger: { level: 'silent' as const } }
const request = {
  amount: 25_000,
  currency: 'INR',
  reference: 'fine-7',
  successUrl: 'https://library.example.com/paid',
  cancelUrl: 'https://library.example.com/fines',
}

const calls: string[] = []
const fake = definePlugin({
  name: 'fake-payments',
  temenos: '^1',
  provides: Payments,
  setup: ({ provide }) =>
    provide(Payments, {
      async checkout(r) {
        calls.push(`checkout ${r.reference}`)
        return { id: 'chk_1', url: 'https://pay.example.com/chk_1' }
      },
      async get(id) {
        return id === 'chk_1'
          ? { id, reference: 'fine-7', state: 'paid', amount: 25_000, currency: 'INR' }
          : null
      },
      async refund(id, options) {
        calls.push(`refund ${id} ${options.amount ?? 'all'}`)
        return { id: 're_1', state: 'succeeded', amount: options.amount ?? 25_000, currency: 'INR' }
      },
    }),
})()

const build = (withProvider: boolean) => {
  const app = createApp(quiet)
  if (withProvider) app.use(fake)
  return app.use(
    routes('/t').post(
      '/go',
      async ({ query }) => {
        try {
          const body = JSON.parse(query.body ?? '{}') as Record<string, unknown>
          if (query.op === 'refund') return await payments.refund('chk_1', body)
          if (query.op === 'get') return (await payments.get('chk_1')) ?? null
          return await payments.checkout({ ...request, ...body })
        } catch (error) {
          return { error: error instanceof TemenosConfigError ? error.message : String(error) }
        }
      },
      { public: true },
    ),
  )
}
const go = async (app: ReturnType<typeof build>, op: string, body: object = {}) =>
  (await (
    await app.handle(
      new Request(
        `http://localhost/t/go?op=${op}&body=${encodeURIComponent(JSON.stringify(body))}`,
        {
          method: 'POST',
          headers: { origin: 'http://localhost' },
        },
      ),
    )
  ).json()) as Record<string, unknown>

describe('payments', () => {
  it('passes a valid checkout, get and refund to the provider', async () => {
    const app = build(true)
    expect(await go(app, 'checkout')).toEqual({ id: 'chk_1', url: 'https://pay.example.com/chk_1' })
    expect(await go(app, 'get')).toMatchObject({ state: 'paid' })
    expect(await go(app, 'refund', { amount: 500 })).toMatchObject({ amount: 500 })
    expect(calls).toContain('checkout fine-7')
    expect(calls).toContain('refund chk_1 500')
  })

  it.each([
    [{ amount: 1.5 }, 'amount'],
    [{ amount: 0 }, 'amount'],
    [{ currency: 'inr' }, 'currency'],
    [{ reference: '' }, 'reference'],
    [{ reference: 'x'.repeat(41) }, 'reference'],
    [{ reference: 'has space' }, 'reference'],
    [{ successUrl: '/relative' }, 'successUrl'],
    [{ cancelUrl: 'javascript:alert(1)' }, 'cancelUrl'],
  ])('refuses %j before calling the provider', async (bad, field) => {
    calls.length = 0
    const result = await go(build(true), 'checkout', bad)
    expect(String(result.error)).toContain(field)
    expect(calls).toEqual([])
  })

  it('refuses a refund amount that is not whole minor units', async () => {
    expect(String((await go(build(true), 'refund', { amount: 0.5 })).error)).toContain('amount')
  })

  it('with no provider the error says how to add one', async () => {
    expect(String((await go(build(false), 'checkout')).error)).toContain('tmn add stripe')
  })
})
