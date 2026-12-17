import { cache, createApp, job, queue, routes, t, verifyWebhook } from 'temenos'

export const STRIPE_SECRET = 'whsec_example_stripe_secret' // env.STRIPE_WEBHOOK_SECRET
export const paid: string[] = []

// #region stripe
// the work: mark the fine paid, mail a receipt. Retried on its own if it fails
export const settleFine = job('settle-fine', async (p: { fineId: string }) => {
  paid.push(p.fineId)
})

export const stripeRoutes = routes('/webhooks', { public: true }).post(
  '/stripe',
  async ({ body }) => {
    // Stripe sends an event again until it gets a 2xx, for up to 3 days: count each id once
    if ((await cache.increment(`stripe-event:${body.id}`, { ttl: '3d' })) > 1)
      return { received: true }
    if (body.type === 'checkout.session.completed')
      await queue.add(settleFine, { fineId: body.data.object.client_reference_id })
    return { received: true } // answered in milliseconds, so Stripe never times out
  },
  {
    webhook: verifyWebhook('stripe', STRIPE_SECRET), // a forged or stale call is refused first
    body: t.Object({
      id: t.String(),
      type: t.String(),
      data: t.Object({ object: t.Object({ client_reference_id: t.String() }) }),
    }),
  },
)
// #endregion stripe

export const app = createApp().use(settleFine).use(stripeRoutes)
