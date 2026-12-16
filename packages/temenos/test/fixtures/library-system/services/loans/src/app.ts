// The loans service of the two-service fixture system: calls catalog through service().

import { createApp, errors, routes, t } from '../../../../../../src'
import { setAuthProvider } from '../../../../../../src/auth/provider'
import { service } from '../../../../../../src/services'
import type { App as CatalogApp } from '../../catalog/src/app'

export const LoanError = errors({
  BOOK_NOT_FOUND: [404, 'No such book in the catalog'],
})

const catalog = service<CatalogApp>('catalog', {
  timeout: '200ms',
  retry: false,
  breaker: { failures: 2, resetAfter: '1s' },
})

const loanRoutes = routes('/loans', { errors: LoanError })
  .post(
    '/',
    async ({ body, user }) => {
      const { data: book, error } = await catalog.books({ id: body.bookId }).get()
      if (error?.status === 404) throw LoanError.BOOK_NOT_FOUND()
      if (error) throw error
      const { data: reserved, error: refused } = await catalog.internal
        .books({ id: book.id })
        .reserve.post()
      if (refused) throw refused
      return { memberId: user.id, title: book.title, reservedFor: reserved.reservedFor }
    },
    { body: t.Object({ bookId: t.String() }) },
  )
  // the raw answer of a catalog call, for the tests to look at
  .get('/probe/:id', async ({ params }) => {
    const { data, error, status } = await catalog.books({ id: params.id }).get()
    return { status, data, error: error ? error.value : null }
  })
  .get('/whoami', async () => {
    const { data } = await catalog.books.whoami.me.get()
    return data
  })

export function loansApp() {
  const app = createApp({ service: { name: 'loans' }, logger: { level: 'silent' } }).use(loanRoutes)
  setAuthProvider(app, {
    getSession: (request) => {
      const id = request.headers.get('x-user')
      return id ? { user: { id } as never } : null
    },
  })
  return app
}

export type App = ReturnType<typeof loansApp>
