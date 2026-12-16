// The catalog service of the two-service fixture system (MICROSERVICES §18 M1 exit).

import { createApp, currentUser, errors, routes, t } from '../../../../../../src'
import { setAuthProvider } from '../../../../../../src/auth/provider'
import { getContext } from '../../../../../../src/context'
import { callerService } from '../../../../../../src/services'

export const BookError = errors({
  NOT_FOUND: [404, 'No such book'],
  WITHDRAWN: [410, 'The book was withdrawn'],
})

const Book = t.Object({ id: t.String(), title: t.String(), copies: t.Number() })
const books = new Map([
  ['b1', { id: 'b1', title: 'The Dispossessed', copies: 2 }],
  ['b2', { id: 'b2', title: 'Withdrawn Title', copies: 0 }],
])

/** What the fixture's tests turn on: a slow or failing catalog. */
export const behaviour = { delayMs: 0, failWith: 0, calls: 0 }

const bookRoutes = routes('/books', { errors: BookError, public: true })
  .get(
    '/:id',
    async ({ params }) => {
      behaviour.calls++
      if (behaviour.delayMs) await Bun.sleep(behaviour.delayMs)
      if (behaviour.failWith) throw new Response(null, { status: behaviour.failWith })
      const book = books.get(params.id)
      if (!book) throw BookError.NOT_FOUND()
      if (book.copies === 0) throw BookError.WITHDRAWN()
      return book
    },
    { response: Book },
  )
  // who the catalog sees: the user the calling service acts for, and the caller
  .get('/whoami/me', () => ({
    user: currentUser()?.id ?? null,
    caller: callerService(),
    requestId: getContext()?.requestId ?? null,
  }))

const internalRoutes = routes('/internal/books', { internal: true }).post(
  '/:id/reserve',
  ({ params, user }) => ({
    bookId: params.id,
    reservedFor: user?.id ?? null,
    caller: callerService(),
  }),
  {
    response: t.Object({
      bookId: t.String(),
      reservedFor: t.Nullable(t.String()),
      caller: t.Nullable(t.String()),
    }),
  },
)

export function catalogApp() {
  const app = createApp({ service: { name: 'catalog' }, logger: { level: 'silent' } })
    .use(bookRoutes)
    .use(internalRoutes)
  setAuthProvider(app, {
    getSession: (request) => {
      const id = request.headers.get('x-user')
      return id ? { user: { id } as never } : null
    },
  })
  return app
}

export type App = ReturnType<typeof catalogApp>
