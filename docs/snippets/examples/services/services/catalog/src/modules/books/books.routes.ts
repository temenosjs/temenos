import { resource } from '@temenosjs/drizzle'
import { errors, routes, t } from 'temenos'
import { books } from './books.schema'
import { booksService } from './books.service'

// #region routes
// services/catalog/src/modules/books/books.routes.ts
// the public catalogue, as before
export const booksRoutes = resource(books, {
  prefix: '/books',
  access: { list: 'public', view: 'public', create: 'admin', update: 'admin', delete: 'admin' },
  search: ['title', 'author'],
})

export const StockError = errors({ BOOK_NOT_FOUND: [404, 'No such book in the catalogue'] })

// only the other services of the system may call these: not in /docs, no login
export const stockRoutes = routes('/internal/books', { internal: true, errors: StockError }).get(
  '/:id/stock',
  async ({ params }) => {
    const book = await booksService.stock(params.id)
    if (!book) throw StockError.BOOK_NOT_FOUND()
    return book
  },
  {
    params: t.Object({ id: t.Numeric() }),
    response: t.Object({ id: t.Integer(), title: t.String(), copies: t.Integer() }),
  },
)
// #endregion routes
