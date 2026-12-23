import { cache, routes, t } from 'temenos'

const rows = [{ id: 'b1', title: 'Dune' }]
export const reads = { count: 0 }
const bookService = {
  async list() {
    reads.count++
    return rows
  },
  async add(title: string) {
    const book = { id: `b${rows.length + 1}`, title }
    rows.push(book)
    return book
  },
}

// #region routes
// src/modules/books/catalog.routes.ts
export const catalogRoutes = routes('/catalog')
  // read from the database at most once in 10 minutes, however many people ask
  .get('/', () => cache.wrap('catalog', () => bookService.list(), { ttl: '10m' }), {
    public: true,
  })
  .post(
    '/',
    async ({ body }) => {
      const book = await bookService.add(body.title)
      await cache.delete('catalog') // the next reader gets the new list
      return book
    },
    { body: t.Object({ title: t.String() }), role: 'admin' },
  )
// #endregion routes
