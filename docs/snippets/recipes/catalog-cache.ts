import { cache, createApp, routes, t } from 'temenos'

export const books = [{ id: 1, title: 'Malgudi Days' }] // a table in a real app
export let queries = 0
const popular = async () => {
  queries++ // the slow query
  return books.slice(0, 10)
}

// #region cache
const Book = t.Object({ id: t.Number(), title: t.String() })

export const catalogRoutes = routes('/catalog', { tag: 'Catalog' })
  // computed at most once every 5 minutes, however many members ask
  .get('/popular', () => cache.wrap('catalog:popular', popular, { ttl: '5m' }), {
    public: true,
    response: t.Array(Book),
  })
  // a change clears it, so nobody waits 5 minutes to see a new book
  .post(
    '/',
    async ({ body }) => {
      const book = { id: books.length + 1, title: body.title }
      books.push(book)
      await cache.delete('catalog:popular')
      return book
    },
    { role: 'admin', body: t.Object({ title: t.String() }), response: Book },
  )
// #endregion cache

export const app = createApp().use(catalogRoutes)
