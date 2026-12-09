import { Elysia, t } from 'elysia'

const errBody = <const C extends string>(code: C) =>
  t.Object({
    statusCode: t.Number(),
    error: t.String(),
    message: t.String(),
    code: t.Literal(code),
    requestId: t.Optional(t.String()),
  })

/** Per-status schema for a union of codes. */
const errSchema = (codes: readonly [string, ...string[]]) =>
  codes.length === 1 ? errBody(codes[0]) : t.Union(codes.map((c) => errBody(c)) as any)

export const LoanError = {
  ALREADY_BORROWED: [409, 'This book is already on loan'],
  OVERDUE_LOANS: [409, 'Return overdue loans first'],
  BOOK_NOT_FOUND: [404, 'No such book'],
} as const

// Approach A: errors injected into `response` per status (what routes()/macro would generate)
export const app = new Elysia({ prefix: '/loans' })
  .post(
    '/',
    ({ status }) =>
      status(409, { statusCode: 409, error: 'Conflict', message: 'x', code: 'ALREADY_BORROWED' }),
    {
      response: {
        200: t.Object({ id: t.Number() }),
        409: t.Union([errBody('ALREADY_BORROWED'), errBody('OVERDUE_LOANS')]),
        404: errBody('BOOK_NOT_FOUND'),
      },
    },
  )
  .get('/:id', () => ({ id: 1 }), { response: { 200: t.Object({ id: t.Number() }) } })

export { errSchema }
export type App = typeof app
