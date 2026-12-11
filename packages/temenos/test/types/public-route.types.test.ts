import { expect, it } from 'bun:test'
import { type AuthUser, routes, t } from '../../src/index'

type Eq<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
const ok = <T extends true>(_?: T) => {}

// Route-level `public: true` must not damage the rest of the handler's context. It used to turn
// `body` and `params` into `never` (ADR-043), because the macro's `user: undefined` clashed with
// the module's `user: AuthUser`.
export const publicRoutes = () =>
  routes('/loans')
    .post(
      '/',
      ({ body, user }) => {
        ok<Eq<typeof body, { bookId: string }>>()
        ok<Eq<typeof user, never>>()
        return { id: body.bookId }
      },
      { public: true, body: t.Object({ bookId: t.String() }) },
    )
    .get(
      '/:id',
      ({ params, user }) => {
        ok<Eq<typeof params, { id: string }>>()
        ok<Eq<typeof user, never>>()
        return { id: params.id }
      },
      { public: true },
    )
    .get(
      '/search',
      ({ query, user }) => {
        ok<Eq<typeof query, { q: string }>>()
        ok<Eq<typeof user, never>>()
        return query.q
      },
      { public: true, query: t.Object({ q: t.String() }) },
    )
    // a login-required route next to them keeps its user
    .get(
      '/mine',
      ({ user }) => {
        ok<Eq<typeof user, AuthUser>>()
        return user.id
      },
      {},
    )

it('compiles', () => {
  expect(typeof publicRoutes).toBe('function')
})
