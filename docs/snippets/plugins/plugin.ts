import { createApp, definePlugin, routes, Sms, t } from 'temenos'

// #region plugin
export const sent: string[] = []

export const textLocal = definePlugin({
  name: 'text-local',
  temenos: '>=0.0.0', // the Temenos JS versions this plugin works with
  options: t.Object({
    sender: t.String({ default: 'LIBRARY' }),
    prefix: t.String({ default: '/sms' }),
  }),
  provides: Sms, // this plugin implements the Sms contract
  routes: (options) =>
    routes(options.prefix, { tag: 'SMS', public: true }).get('/sender', () => ({
      sender: options.sender,
    })),
  setup: ({ options, provide }) => {
    // the app now has an `sms` provider
    provide(Sms, {
      send: async ({ to, template }) => {
        sent.push(`${options.sender}:${to}:${template}`)
        return undefined
      },
    })
  },
  onStop: ({ logger }) => logger.info('sms plugin stopped'),
})
// #endregion plugin

// #region app
export const app = createApp().use(textLocal({ sender: 'READ' }))
// #endregion app
