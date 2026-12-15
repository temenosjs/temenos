import { expect, it } from 'bun:test'
import { routes, t, verifyWebhook } from '../../src/index'

type IsAny<T> = 0 extends 1 & T ? true : false
type Eq<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
const ok = <T extends true>(_?: T) => {}

// the handler of a webhook route sees the validated body, typed
export const typed = () =>
  routes('/payments', { public: true }).post(
    '/stripe',
    ({ body, user }) => {
      ok<Eq<typeof body, { type: string }>>()
      ok<Eq<typeof user, never>>()
      return { type: body.type }
    },
    { webhook: verifyWebhook('stripe', 'whsec_x'), body: t.Object({ type: t.String() }) },
  )

// in a module that is not public, `user` is unusable and the body is still typed
export const inPrivateModule = () =>
  routes('/payments').post(
    '/stripe',
    ({ body, user }) => {
      ok<Eq<typeof body, { type: string }>>()
      ok<Eq<typeof user, never>>()
      return { type: body.type }
    },
    { webhook: verifyWebhook('stripe', 'whsec_x'), body: t.Object({ type: t.String() }) },
  )

it('has a typed body in the handler', () => {
  expect(typeof typed).toBe('function')
  ok<IsAny<ReturnType<typeof typed>> extends true ? false : true>()
})

// only verifyWebhook makes a guard (0.3.0): a hand-made object is refused
export const handMade = () =>
  routes('/payments', { public: true }).post('/stripe', () => 'ok', {
    // @ts-expect-error a WebhookGuard comes from verifyWebhook()
    webhook: { provider: 'stripe' },
  })

// a secret known only later is passed as a function
export const lazy = () =>
  routes('/payments', { public: true }).post('/stripe', () => 'ok', {
    webhook: verifyWebhook('stripe', () => process.env.STRIPE_WEBHOOK_SECRET ?? ''),
  })
