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

export const BookingError = {
  SLOT_TAKEN: [409, 'This slot was just booked'],
  TOO_LATE: [409, 'Cancel at least 24 hours before'],
  NO_SLOT: [404, 'No such slot'],
} as const

// Approach A: errors injected into `response` per status (what routes()/macro would generate)
export const app = new Elysia({ prefix: '/bookings' })
  .post(
    '/',
    ({ status }) =>
      status(409, { statusCode: 409, error: 'Conflict', message: 'x', code: 'SLOT_TAKEN' }),
    {
      response: {
        200: t.Object({ id: t.Number() }),
        409: t.Union([errBody('SLOT_TAKEN'), errBody('TOO_LATE')]),
        404: errBody('NO_SLOT'),
      },
    },
  )
  .get('/:id', () => ({ id: 1 }), { response: { 200: t.Object({ id: t.Number() }) } })

export { errSchema }
export type App = typeof app
