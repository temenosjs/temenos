import { Elysia, t } from 'elysia'

const E = <const C extends string>(code: C) =>
  t.Object({
    statusCode: t.Number(),
    error: t.String(),
    message: t.String(),
    code: t.Literal(code),
  })

/** errors macro: documents/types extra error statuses from the module's `errors` object. */
export const app = new Elysia({ prefix: '/b' })
  .macro({
    loanErrors: {
      response: {
        409: t.Union([E('ALREADY_BORROWED'), E('OVERDUE_LOANS')]),
        404: E('BOOK_NOT_FOUND'),
      },
    },
  })
  .post('/', () => ({ id: 1 }), {
    loanErrors: true,
    body: t.Object({ bookId: t.String() }),
    response: t.Object({ id: t.Number() }),
  })
export type App = typeof app
