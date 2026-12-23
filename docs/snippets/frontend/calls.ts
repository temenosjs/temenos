// #region calls
import { type ApiData, isApiError, unwrap } from 'temenos/frontend'
import { api } from './api'

/** What a route answers with, for a prop or a piece of state. */
export type Book = ApiData<ReturnType<typeof api.books>['get']>

/** `unwrap()` gives the data, or throws an ApiError. */
export async function title(id: string) {
  const book = await unwrap(api.books({ id }).get())
  return book.title
}

/** `isApiError()` asks for one code. */
export async function titleOrNone(id: string) {
  try {
    return await title(id)
  } catch (error) {
    if (isApiError(error, 'NOT_FOUND')) return 'No such book'
    throw error
  }
}

/** Without `unwrap()`: `data` or `error`, with the codes this route documents. */
export async function borrow(bookId: string) {
  const { data, error } = await api.loans.post({ bookId })
  if (error?.status === 409) return error.value.message // code is 'ALREADY_BORROWED'
  if (error?.status === 400) return error.value.fields.map((field) => field.path).join(', ')
  return data ? 'Borrowed' : 'Something went wrong'
}
// #endregion calls
