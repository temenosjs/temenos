import { treaty } from '@elysiajs/eden'
import type { App } from './app'

// #region client
// In a frontend, import only the type: `import type { App } from '../library-api/src/app'`
export const api = treaty<App>('localhost:3000')

export async function listTitles() {
  const { data, error } = await api.books.get()
  if (error) throw new Error(`Could not load books (${error.status})`)
  return data.map((book) => book.title)
}
// #endregion client
