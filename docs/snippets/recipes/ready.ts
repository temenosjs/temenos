import { createApp, definePlugin } from 'temenos'

export const catalogue = { up: true } // the service you depend on

// #region ready
// a plugin that only reports: /ready answers 503 while the catalogue is down,
// so the load balancer stops sending traffic here and nobody restarts the process
export const catalogueHealth = definePlugin({
  name: 'catalogue',
  setup: () => {},
  health: async () => catalogue.up, // a cheap call in a real app, such as a ping
})

export const app = createApp().use(catalogueHealth())
// #endregion ready
