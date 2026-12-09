import { type CreateEden, Elysia, t } from 'elysia'

type TObject = ReturnType<typeof t.Object>
type Static<S extends TObject> = S['static']

export const routes = <const Prefix extends string>(prefix: Prefix) =>
  new Elysia({ prefix }).macro({ role: (_r: 'admin' | 'student') => ({}) })

export const Booking = t.Object({ id: t.Number(), slot: t.String() })
export const BookingInput = t.Object({ slot: t.String() })

export const bookingRoutes = routes('/bookings')
  .get('/', () => [{ id: 1, slot: 'a' }], { response: t.Array(Booking) })
  .get('/:id', ({ params }) => ({ id: Number(params.id), slot: 'a' }), { response: Booking })
  .post('/', ({ body }) => ({ id: 2, slot: body.slot }), {
    role: 'student',
    body: BookingInput,
    response: Booking,
  })

type Validation = {
  type: 'validation'
  on: string
  summary?: string
  message?: string
  found?: unknown
  property?: string
  expected?: string
}
type Join<P extends string, S extends string> = `${P}${S}`

/** Hand-written return type: keeps declaration emit small and Eden types exact. */
export type Resource<Prefix extends string, Row extends TObject, Create extends TObject> = Elysia<
  Prefix,
  { decorator: {}; store: {}; derive: {}; resolve: {} },
  { typebox: {}; error: {} },
  { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {} },
  CreateEden<
    Join<Prefix, '/'>,
    {
      get: {
        body: unknown
        params: {}
        query: unknown
        headers: unknown
        response: { 200: Static<Row>[]; 422: Validation }
      }
    }
  > &
    CreateEden<
      Join<Prefix, '/'>,
      {
        post: {
          body: Static<Create>
          params: {}
          query: unknown
          headers: unknown
          response: { 200: Static<Row>; 422: Validation }
        }
      }
    > &
    CreateEden<
      Join<Prefix, '/:id'>,
      {
        get: {
          body: unknown
          params: { id: string }
          query: unknown
          headers: unknown
          response: { 200: Static<Row>; 422: Validation }
        }
      }
    >,
  { derive: {}; resolve: {}; schema: {}; standaloneSchema: {}; response: {} },
  { derive: {}; resolve: {}; schema: {}; standaloneSchema: {}; response: {} }
>

export function resource<
  const Prefix extends string,
  const Row extends TObject,
  const Create extends TObject,
>(prefix: Prefix, opts: { row: Row; create: Create }): Resource<Prefix, Row, Create> {
  const app = new Elysia({ prefix })
    .get('/', () => [] as any, { response: t.Array(opts.row) })
    .get('/:id', () => ({}) as any, { response: opts.row })
    .post('/', ({ body }) => body as any, { body: opts.create, response: opts.row })
  return app as unknown as Resource<Prefix, Row, Create> // reason: hand-written public type
}

export const Instructor = t.Object({ id: t.Number(), name: t.String() })
export const InstructorCreate = t.Object({ name: t.String() })

export const instructorRoutes = resource('/instructors', {
  row: Instructor,
  create: InstructorCreate,
}).post('/:id/deactivate', ({ params }) => ({ ok: true, id: params.id }), {
  response: t.Object({ ok: t.Boolean(), id: t.String() }),
})

export const app = new Elysia().use(bookingRoutes).use(instructorRoutes)
export type App = typeof app
