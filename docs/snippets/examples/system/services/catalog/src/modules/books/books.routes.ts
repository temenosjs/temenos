// services/catalog/src/modules/books/books.routes.ts
import { routes, t } from 'temenos'
import { Book, BookError, NewBook } from './books.schema'
import { bookService } from './books.service'

// #region routes
// what people see, through the gateway: anyone may browse, admins (the library staff) add books
export const bookRoutes = routes('/books', { errors: BookError })
  .get('/', () => bookService.list(), { public: true, response: t.Array(Book) })
  .get('/:id', ({ params }) => bookService.get(params.id), {
    public: true,
    params: t.Object({ id: t.String({ format: 'uuid' }) }),
    response: Book,
  })
  .post('/', ({ body }) => bookService.add(body), {
    role: 'admin',
    body: NewBook,
    response: Book,
  })
// #endregion routes
