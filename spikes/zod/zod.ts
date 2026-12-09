import { openapi } from '@elysiajs/openapi'
import { Elysia, t } from 'elysia'
import * as z from 'zod'

/**
 * Zod -> JSON Schema for OpenAPI. `z.toJSONSchema` throws/warns on `z.date()`, which empties the
 * operation's `responses`; map dates to ISO strings (what Elysia serializes) and never throw.
 */
export const toJsonSchema = (schema: z.ZodType) =>
  z.toJSONSchema(schema, {
    io: 'input',
    unrepresentable: 'any',
    override: ({ zodSchema, jsonSchema }) => {
      if (zodSchema._zod.def.type === 'date') {
        jsonSchema.type = 'string'
        jsonSchema.format = 'date-time'
      }
    },
  })

export const LoanInput = z
  .object({
    bookId: z.string().min(3).meta({ description: 'Book to borrow', example: 'bk_123' }),
    days: z.number().int().min(1).max(30).default(14),
    memberPhone: z.string().meta({ pii: true }),
  })
  .meta({ id: 'LoanInput', title: 'Loan input' })

export const Loan = z.object({
  id: z.number(),
  bookId: z.string(),
  dueAt: z.date(),
  status: z.enum(['active', 'returned']),
})

export const ListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  q: z.string().optional(),
})

export const app = new Elysia()
  .use(openapi({ mapJsonSchema: { zod: toJsonSchema } }))
  .get('/loans', ({ query }) => ({ page: query.page, q: query.q ?? null }), { query: ListQuery })
  .get('/loans/:id', ({ params }) => ({ id: params.id }), {
    params: z.object({ id: z.coerce.number() }),
  })
  .post(
    '/loans',
    ({ body }) => ({
      id: 1,
      bookId: body.bookId,
      dueAt: new Date('2026-02-01T00:00:00Z'),
      status: 'active' as const,
      secret: 'x',
    }),
    { body: LoanInput, response: Loan },
  )
  // mixed: TypeBox and Zod in one app
  .post('/mixed', ({ body }) => body, {
    body: t.Object({ n: t.Number() }),
    response: z.object({ n: z.number() }),
  })
export type App = typeof app
