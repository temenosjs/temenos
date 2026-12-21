import { expect, it } from 'bun:test'
import { treaty } from '@elysiajs/eden'
import { type AuthUser, createApp, errors, routes, t } from '../../src/index'

type IsAny<T> = 0 extends 1 & T ? true : false
type Eq<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
const ok = <T extends true>(_?: T) => {}

const LoanError = errors({
  ALREADY_BORROWED: [409, 'On loan'],
  LIMIT_REACHED: [409, 'Limit'],
  NOT_YOURS: [403, 'Not yours'],
})

const loans = routes('/loans', { errors: LoanError, tag: 'Loans' })
  .get(
    '/',
    ({ user }) => {
      ok<Eq<typeof user, AuthUser>>()
      return [{ id: 1 }]
    },
    { response: t.Array(t.Object({ id: t.Number() })) },
  )
  .get(
    '/open',
    ({ user }) => {
      // `never`, not `undefined`: an `undefined` here makes Elysia's context intersection collapse
      // `body` and `params` to `never` (ADR-045). Either way `user.id` is an error.
      ok<Eq<typeof user, never>>()
      // @ts-expect-error user is not usable on a route-level public route; use currentUser()
      user.id
      return 'open'
    },
    { public: true },
  )
  .get('/one', () => 1, { errors: LoanError })
  .post('/', ({ body }) => ({ id: 2, bookId: body.bookId }), {
    body: t.Object({ bookId: t.String() }),
    response: t.Object({ id: t.Number(), bookId: t.String() }),
    timeout: '10s',
    cache: { maxAge: 60 },
  })

const app = createApp().use(loans)

it('types every route option', () => {
  const never = () => {
    routes('/o')
      // @ts-expect-error role must be a string
      .get('/a', () => 1, { role: 5 })
      // @ts-expect-error cache needs maxAge
      .get('/b', () => 1, { cache: {} })
      // @ts-expect-error timeout must be a duration
      .get('/c', () => 1, { timeout: '10 seconds' })
      // @ts-expect-error unknown route option
      .get('/d', () => 1, { ratelimit: 1 })
      .get('/e', () => 1, {
        role: ['x', 'y'],
        timeout: 5,
        cache: { maxAge: '1h', vary: ['accept'] },
      })
    // @ts-expect-error unknown module option
    routes('/o', { nope: true })
  }
  expect(typeof never).toBe('function')
})

it('keeps exact Eden types through routes() + createApp().use()', async () => {
  const api = treaty<typeof app>('localhost')
  const list = await api.loans.get()
  ok<Eq<IsAny<typeof list.data>, false>>()
  ok<Eq<typeof list.data, { id: number }[] | null>>()
  const created = await api.loans.post({ bookId: 'b1' })
  ok<Eq<typeof created.data, { id: number; bookId: string } | null>>()
  // @ts-expect-error bookId must be a string
  await api.loans.post({ bookId: 1 })
  expect(true).toBe(true)
})

it('accepts the errors option per route', async () => {
  const api = treaty<typeof app>('localhost')
  const r = await api.loans.one.get()
  ok<Eq<IsAny<typeof r.data>, false>>()
  expect(true).toBe(true)
})

it('gives Eden the module errors as typed codes per status', () => {
  const api = treaty<typeof app>('localhost')
  const check = async () => {
    const r = await api.loans.get()
    if (r.error?.status === 409) {
      ok<Eq<NonNullable<typeof r.error>['value']['code'], 'ALREADY_BORROWED' | 'LIMIT_REACHED'>>()
    }
    if (r.error?.status === 403) ok<Eq<NonNullable<typeof r.error>['value']['code'], 'NOT_YOURS'>>()
  }
  expect(typeof check).toBe('function')
})

// `csrf` only accepts false: there is no way to ask for the check, it is the default
routes('/hooks')
  .post('/a', () => 'ok', { csrf: false })
  // @ts-expect-error csrf: true is not an option; the check is on by default
  .post('/b', () => 'ok', { csrf: true })

// `rateLimit` is a budget, a list of them or `false`; `by` is a closed set or a function. Never
// called: the invalid option would throw at declaration, and only the compiler has to see it.
export const rateLimitOptions = () =>
  routes('/limited')
    .get('/a', () => 'ok', { rateLimit: { max: 5, per: '1m', by: 'user' } })
    .get('/b', () => 'ok', { rateLimit: false })
    .get('/t', () => 'ok', { rateLimit: { max: 5, per: '1m', by: 'tenant' } })
    .get('/k', () => 'ok', {
      rateLimit: [
        { max: ({ apiKey }) => (apiKey ? 100 : 10), per: '1m', by: 'apiKey' },
        { max: 5, per: '1m', by: ({ ip }) => ip, algorithm: 'sliding' },
      ],
    })
    // @ts-expect-error by must be 'ip', 'user', 'apiKey', 'tenant' or a function
    .get('/c', () => 'ok', { rateLimit: { max: 5, per: '1m', by: 'org' } })
    // @ts-expect-error algorithm is 'fixed' or 'sliding'
    .get('/d', () => 'ok', { rateLimit: { max: 5, per: '1m', algorithm: 'bucket' } })
