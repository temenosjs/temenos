import { createApp, routes, t } from 'temenos'

// #region routes
export const coverRoutes = routes('/covers')
  // the app default (below) applies here: a small JSON body
  .post('/', ({ body }) => ({ title: body.title }), {
    body: t.Object({ title: t.String() }),
  })
  // an upload route raises its own limit, and waits longer
  .post('/image', ({ body }) => ({ bytes: body.length }), {
    body: t.String(),
    bodyLimit: '20mb',
    timeout: '2m',
  })

export const app = createApp({ bodyLimit: '256kb' }).use(coverRoutes)
// #endregion routes
