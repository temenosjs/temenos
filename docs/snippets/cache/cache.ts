import { cache, createApp, routes, t } from 'temenos'

const listBooks = async () => [{ id: 'b1', title: 'Dune' }]

// #region wrap
export const catalogRoutes = routes('/catalog', { public: true })
  .get('/', () =>
    // computed once a minute, whatever the number of callers
    cache.wrap('catalog', () => listBooks(), { ttl: 60 }),
  )
  .post(
    '/borrow',
    async ({ body }) => {
      // a counter that lives 10 minutes from its first hit: at most 3 borrows each
      const count = await cache.increment(`borrows:${body.memberId}`, { ttl: 600 })
      if (count > 3) return { allowed: false }
      return { allowed: true }
    },
    { body: t.Object({ memberId: t.String() }) },
  )
// #endregion wrap

export const app = createApp().use(catalogRoutes)
