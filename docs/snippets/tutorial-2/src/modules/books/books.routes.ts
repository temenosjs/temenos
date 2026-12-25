// #region routes
// src/modules/books/books.routes.ts: unchanged from part 1, except `errors`
import { routes, t } from 'temenos'
import { Book, BookError, NewBook } from './books.schema'
import { booksService } from './books.service'

export const booksRoutes = routes('/books', { tag: 'Books', errors: BookError })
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
