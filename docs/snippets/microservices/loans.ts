import { createApp, errors, routes, t } from 'temenos'
import { service } from 'temenos/services'

export const LoanError = errors({
  BOOK_NOT_FOUND: [404, 'No such book in the catalog'],
})

// #region client
// services/loans/src/clients.ts: one client per service, shared by every module
// in a workspace the catalog's package exports its source: '@library/catalog'
import type { App as CatalogApp } from './catalog'

export const catalog = service<CatalogApp>('catalog')
// #endregion client

// #region call
// services/loans/src/modules/loans/loans.routes.ts
export const loanRoutes = routes('/loans', { errors: LoanError }).post(
  '/',
  async ({ body, user }) => {
    const { data: book, error } = await catalog.books({ id: body.bookId }).get()
    if (error?.status === 404) throw LoanError.BOOK_NOT_FOUND() // error.value.code is 'NOT_FOUND'
    if (error) throw error // the catalog failed: 503 (or 502 when it refused)

    const reserved = await catalog.internal.books({ id: book.id }).reserve.post()
    if (reserved.error) throw reserved.error
    return { memberId: user.id, title: book.title, reservedFor: reserved.data.for }
  },
  { body: t.Object({ bookId: t.String() }) },
)
// #endregion call

export const app = createApp({ service: { name: 'loans' } }).use(loanRoutes)
