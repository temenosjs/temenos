import { expect, it } from 'bun:test'
import { treaty } from '@elysiajs/eden'
import { app } from './factories'

// Runtime must match the hand-written `Resource` type: same routes exist and validate.
const api = treaty(app)

it('routes() factory serves typed routes through Eden', async () => {
  const r = await api.loans.post({ bookId: 's' })
  expect(r.data).toEqual({ id: 2, bookId: 's' })
})
it('resource() routes exist at runtime for every route the type declares', async () => {
  expect((await api.books.get()).status).toBe(200)
  expect((await api.books({ id: '1' }).get()).status).not.toBe(404) // stub handler returns {}
  expect((await api.books.post({ name: 'n' })).status).not.toBe(404)
  expect((await api.books({ id: '7' }).retire.post()).data).toEqual({ ok: true, id: '7' })
})
it('resource() validates the body', async () => {
  // @ts-expect-error wrong body on purpose
  expect((await api.books.post({ name: 1 })).status).toBe(422)
})
