// src/modules/books/books.routes.ts
import { routes, t } from 'temenos'
import { Book, NewBook } from './books.schema'
import { booksService } from './books.service'

// #region routes
export const booksRoutes = routes('/books', { tag: 'Books' })
  .get('/', () => booksService.list(), { public: true, response: t.Array(Book) })
  .post('/', ({ body }) => booksService.add(body), {
    role: 'admin',
    body: NewBook,
    response: Book,
  })
  .post('/:id/borrow', ({ params }) => booksService.borrow(params.id), {
    params: t.Object({ id: t.Numeric() }),
    response: Book,
  })
// #endregion routes
