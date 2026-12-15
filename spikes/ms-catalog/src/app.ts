// A small catalog service, written the way a Temenos service would be.
import { createApp, errors, routes, t } from 'temenos'

export const CatalogError = errors({
  NOT_FOUND: [404, 'Book not found'],
  WITHDRAWN: [409, 'Book is withdrawn'],
})

const Book = t.Object({ id: t.String(), title: t.String(), available: t.Boolean() })

const books = new Map([
  ['b-1', { id: 'b-1', title: 'Dune', available: true }],
  ['b-2', { id: 'b-2', title: 'Emma', available: false }],
])

export const bookRoutes = routes('/books', { errors: CatalogError, tag: 'Books' })
  .get('/', () => [...books.values()], { public: true, response: t.Array(Book) })
  .get(
    '/:id',
    ({ params }) => {
      const book = books.get(params.id)
      if (!book) throw CatalogError.NOT_FOUND()
      return book
    },
    { public: true, response: Book },
  )
  .post(
    '/:id/withdraw',
    ({ params }) => {
      if (params.id === 'b-2') throw CatalogError.WITHDRAWN()
      return { id: params.id, withdrawn: true }
    },
    { public: true },
  )

export const app = createApp({ ops: { ready: false } }).use(bookRoutes)
export type App = typeof app
