import { Elysia } from 'elysia'
import { definePlugin, Sms, t } from '../../../src'

/** A fixture plugin: provides the `Sms` contract (keeps messages in memory) and adds routes. */
export const sent: { to: string; template: string }[] = []

export const smsOutbox = definePlugin({
  name: 'sms-outbox',
  options: t.Object({ prefix: t.String({ default: '/sms-outbox' }) }),
  provides: Sms,
  setup: ({ provide }) =>
    provide(Sms, {
      async send(message) {
        sent.push({ to: message.to, template: message.template })
        return { id: `m-${sent.length}` }
      },
    }),
  routes: (options) =>
    new Elysia({ prefix: options.prefix }).get('/', () => ({ count: sent.length }), {
      detail: { security: [] },
    }),
})
