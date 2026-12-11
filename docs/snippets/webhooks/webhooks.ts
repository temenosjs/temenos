import { createApp, routes, t, verifyWebhook } from 'temenos'

// in a real app: env.STRIPE_WEBHOOK_SECRET, env.RESEND_WEBHOOK_SECRET
export const STRIPE_SECRET = 'whsec_example_stripe_secret'
export const RESEND_SECRET = `whsec_${Buffer.from('example-resend-signing-key').toString('base64')}`

export const settled: string[] = []

// #region routes
// `public: true` because the signature, not a login, is what lets a provider in
export const paymentRoutes = routes('/payments', { public: true })
  .post(
    '/stripe',
    ({ body }) => {
      settled.push(body.id)
      return { received: true }
    },
    {
      webhook: verifyWebhook('stripe', STRIPE_SECRET),
      body: t.Object({ id: t.String(), type: t.String() }),
    },
  )
  // two secrets while one is being rotated; a longer window for a slow provider
  .post('/mail', () => ({ received: true }), {
    webhook: verifyWebhook('standard', [RESEND_SECRET], { tolerance: '10m' }),
  })
// #endregion routes

export const app = createApp().use(paymentRoutes)
