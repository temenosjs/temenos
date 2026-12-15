// The loans service calls catalog and members over HTTP, typed through their exported App types.
import { treaty } from '@elysiajs/eden'
import type { App as CatalogApp } from '@spike-ms/catalog'
import type { App as MembersApp } from '@spike-ms/members'
import { createApp, errors, routes, t } from 'temenos'

export const LoanError = errors({
  BOOK_NOT_FOUND: [404, 'Book not found'],
  BOOK_UNAVAILABLE: [409, 'Book is on loan'],
  MEMBER_CANNOT_BORROW: [403, 'Member cannot borrow'],
})

// what `service<CatalogApp>('catalog')` would wrap (timeouts, retries, tokens come later, M1)
export const catalog = treaty<CatalogApp>(process.env.CATALOG_URL ?? 'localhost:3001')
export const members = treaty<MembersApp>(process.env.MEMBERS_URL ?? 'localhost:3002')

export const loanRoutes = routes('/loans', { errors: LoanError, tag: 'Loans' }).post(
  '/',
  async ({ body }) => {
    const standing = await members.members({ id: body.memberId }).standing.get()
    if (standing.error) throw LoanError.MEMBER_CANNOT_BORROW()
    if (!standing.data.canBorrow) throw LoanError.MEMBER_CANNOT_BORROW()

    const { data: book, error } = await catalog.books({ id: body.bookId }).get()
    if (error?.status === 404 && error.value.code === 'NOT_FOUND') throw LoanError.BOOK_NOT_FOUND()
    if (error) throw error.value
    if (!book.available) throw LoanError.BOOK_UNAVAILABLE()
    return { loanId: `l-${body.bookId}-${body.memberId}`, title: book.title }
  },
  {
    public: true,
    body: t.Object({ memberId: t.String(), bookId: t.String() }),
    response: t.Object({ loanId: t.String(), title: t.String() }),
  },
)

export const app = createApp({ ops: { ready: false } }).use(loanRoutes)
export type App = typeof app
