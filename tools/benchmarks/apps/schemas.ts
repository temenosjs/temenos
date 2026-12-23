// The schemas of the Elysia and Temenos variants, which both validate with TypeBox.
// Elysia 1.4.32 answers 500 to `t.Numeric()` in a path parameter on Bun's own router, so its variant
// checks a string of digits and converts it, which is also faster than turning that router off.
import { t } from 'elysia'

export const Member = {
  params: t.Object({ id: t.Numeric() }),
  query: t.Object({ loans: t.Numeric() }),
}
export const Loan = {
  body: t.Object({ title: t.String({ minLength: 1 }), days: t.Integer({ minimum: 1 }) }),
}
export const digits = t.Object({ id: t.String({ pattern: '^[0-9]+$' }) })
export const BookId = { params: t.Object({ id: t.Numeric() }) }
export const BookPage = { query: t.Object({ page: t.Optional(t.Numeric()) }) }
