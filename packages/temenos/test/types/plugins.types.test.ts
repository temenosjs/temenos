import { expect, it } from 'bun:test'
import { treaty } from '@elysiajs/eden'
import { createApp, definePlugin, Mail, routes, Sms, t } from '../../src/index'

type IsAny<T> = 0 extends 1 & T ? true : false
type Eq<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
const ok = <T extends true>(_?: T) => {}

process.env.PAY_KEY = 'pay-key-123456' // the plugin validates its env when it is called

const payments = definePlugin({
  name: 'payments',
  options: t.Object({
    currency: t.String({ default: 'INR' }),
    prefix: t.String({ default: '/payments' }),
  }),
  env: { PAY_KEY: t.String({ secret: true }), PAY_RETRIES: t.Numeric({ default: 2 }) },
  provides: Sms,
  routes: (options) => {
    ok<Eq<typeof options, { currency: string; prefix: string }>>()
    return routes('/payments', { public: true }).get(
      '/',
      () => ({ id: 1, currency: options.currency }),
      {
        response: t.Object({ id: t.Number(), currency: t.String() }),
      },
    )
  },
  setup: ({ options, env, provide, logger }) => {
    ok<Eq<typeof options.currency, string>>()
    ok<Eq<typeof env.PAY_KEY, string>>()
    ok<Eq<typeof env.PAY_RETRIES, number>>()
    logger.info('ready')
    provide(Sms, { send: async ({ to, template }) => (to && template ? undefined : undefined) })
    // @ts-expect-error the implementation must match the contract
    provide(Sms, { send: 'not a function' })
    provide(Mail, {
      // @ts-expect-error `subject` is a string in the Mail contract
      send: async ({ subject }: { subject: number }) => (subject ? undefined : undefined),
    })
  },
})

const app = createApp().use(payments({ currency: 'USD' }))

it('keeps exact Eden types for the routes a plugin adds', async () => {
  const api = treaty<typeof app>('localhost')
  const result = await api.payments.get()
  ok<Eq<IsAny<typeof result.data>, false>>()
  ok<Eq<typeof result.data, { id: number; currency: string } | null>>()
  expect(true).toBe(true)
})

it('types the plugin call', () => {
  const misuse = () => {
    payments({ currency: 'USD' })
    payments()
    // @ts-expect-error unknown option
    payments({ curency: 'USD' })
    // @ts-expect-error wrong type
    payments({ currency: 5 })
    // @ts-expect-error `temenos` must be a string
    definePlugin({ name: 'x', temenos: 1 })
    // @ts-expect-error name is required
    definePlugin({})
    return payments().pluginMeta.name
  }
  expect(typeof misuse).toBe('function')
})
