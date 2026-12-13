import { createApp } from 'temenos'
import { bookRoutes } from './books.routes'

// #region app
export const app = createApp({ docs: { title: 'Library API' } }).use(bookRoutes)

// The type a frontend imports for a typed client.
export type App = typeof app
// #endregion app
