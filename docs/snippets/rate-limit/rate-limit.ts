import { createApp, routes } from 'temenos'

// #region app
const members = routes('/members', { public: true })
  .get('/', () => [])
  // a login attempt: a tight budget, counted per route
  .post('/login', () => ({ ok: true }), { rateLimit: { max: 5, per: '15m' } })
  // a health probe the load balancer hits constantly
  .get('/ping', () => 'pong', { rateLimit: false })

export const app = createApp({
  security: {
    rateLimit: { max: 100, per: '1m' }, // the default is 300 per minute per IP
    trustProxy: true, // one load balancer in front: use the address it wrote
  },
}).use(members)
// #endregion app
