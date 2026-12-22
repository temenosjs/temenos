import { createApp, routes, t, verifyWebhook } from 'temenos'

export const handled: unknown[] = []

export const receiver = (WEBHOOK_SECRET: string) => {
  // #region receiver
  const hooks = routes('/hooks', { public: true }).post(
    '/library',
    ({ body }) => {
      handled.push(body.data)
      return { received: true }
    },
    {
      webhook: verifyWebhook('standard', WEBHOOK_SECRET), // the whole whsec_… string
      body: t.Object({ type: t.String(), timestamp: t.String(), data: t.Any() }),
    },
  )
  // #endregion receiver
  return createApp().use(hooks)
}
