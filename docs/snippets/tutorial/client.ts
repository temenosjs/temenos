// #region client
import { treaty } from '@elysiajs/eden'
// only the type; in a frontend next to the API the path is '../library-api/src/app'
import type { App } from './src/app'

export const api = treaty<App>('localhost:3000')

export async function listTitles() {
  const { data, error } = await api.books.get()
  if (error) throw new Error(`Could not load books (${error.status})`)
  return data.map((book) => book.title)
}
// #endregion client
