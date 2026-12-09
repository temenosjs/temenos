import { expect, it } from 'bun:test'
import { treaty } from '@elysiajs/eden'
import { Elysia, t } from 'elysia'
import { createApp } from '../../src/index'

type IsAny<T> = 0 extends 1 & T ? true : false
type Eq<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
const ok = <T extends true>(_?: T) => {}

const loans = new Elysia({ prefix: '/loans' })
  .get('/', () => [{ id: 1, bookId: 'b1' }], {
    response: t.Array(t.Object({ id: t.Number(), bookId: t.String() })),
  })
  .post('/', ({ body }) => ({ id: 2, bookId: body.bookId }), {
    body: t.Object({ bookId: t.String() }),
    response: t.Object({ id: t.Number(), bookId: t.String() }),
  })

const app = createApp({ timezone: 'Asia/Kolkata' }).use(loans)
export type App = typeof app

it('keeps the full Eden types through createApp().use(module)', async () => {
  const api = treaty<App>('localhost')
  const list = await api.loans.get()
  ok<Eq<IsAny<typeof list.data>, false>>()
  ok<Eq<typeof list.data, { id: number; bookId: string }[] | null>>()
  const created = await api.loans.post({ bookId: 'b1' })
  ok<Eq<typeof created.data, { id: number; bookId: string } | null>>()
  // @ts-expect-error bookId must be a string
  await api.loans.post({ bookId: 1 })
  // @ts-expect-error unknown route
  await api.nothing.get()
  expect(app).toBeDefined()
})

it('rejects unknown options at compile time', () => {
  // @ts-expect-error typo in the option name
  const typo = () => createApp({ timezon: 'UTC' })
  // @ts-expect-error unknown top-level option
  const unknown = () => createApp({ nope: true })
  void typo
  void unknown
})
