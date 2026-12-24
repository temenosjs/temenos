import { createApp } from 'temenos'
import { booksRoutes } from './modules/books/books.routes'

// #region app
export const app = createApp({ docs: { title: 'Library API' } }).use(booksRoutes)

// The type a frontend imports for a typed client.
export type App = typeof app
// #endregion app
