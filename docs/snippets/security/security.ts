import { createApp, routes } from 'temenos'

// #region app
const loans = routes('/loans')
  .get('/', () => [])
  .post('/', () => ({ ok: true }))
  // a payment provider calls this with a cookie it did not get from a browser
  .post('/callback', () => ({ ok: true }), { csrf: false })

export const app = createApp({
  security: {
    // in a real app: origins: env.CORS_ORIGINS
    cors: { origins: ['https://app.example.com'], credentials: true },
    headers: { 'x-frame-options': 'SAMEORIGIN' },
  },
}).use(loans)
// #endregion app
