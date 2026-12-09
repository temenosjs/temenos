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
    bookingErrors: {
      response: { 409: t.Union([E('SLOT_TAKEN'), E('TOO_LATE')]), 404: E('NO_SLOT') },
    },
  })
  .post('/', () => ({ id: 1 }), {
    bookingErrors: true,
    body: t.Object({ slot: t.String() }),
    response: t.Object({ id: t.Number() }),
  })
export type App = typeof app
