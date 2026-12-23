import { Elysia } from 'elysia'
import { createApp, routes } from 'temenos'

// #region plain
// An ordinary Elysia plugin, written the way Elysia's own docs show.
const status = new Elysia({ prefix: '/status' }).get('/', () => ({ up: true }), {
  detail: { hide: true },
})

// A Temenos JS module is an Elysia instance too, so Elysia's own methods work on it.
const loanRoutes = routes('/loans', { tag: 'Loans' }).get('/count', () => ({ count: 0 }))

export const app = createApp().use(status).use(loanRoutes)
// #endregion plain
