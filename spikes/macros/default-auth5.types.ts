import { Elysia } from 'elysia'
import { routes } from './default-auth5'
import type { User } from './macros'

type Eq<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
const ok = <T extends true>(_?: T) => {}

const mod = routes('/t')
  .get('/private', ({ user }) => {
    ok<Eq<typeof user, User>>()
    return 'x'
  })
  .get(
    '/open',
    ({ user }) => {
      ok<Eq<typeof user, undefined>>()
      // @ts-expect-error user is undefined on public routes (use currentUser())
      user.id
      return 'x'
    },
    { public: true },
  )

// composes through .use() into a root app, still typed
new Elysia().use(mod)

// option typing (macros.ts): role is checked against User['role'], rateLimit shape is enforced
import { routes as r1 } from './macros'

r1('/o')
  // @ts-expect-error unknown role
  .get('/x', () => 1, { role: 'nope' })
  // @ts-expect-error rateLimit needs max/per
  .get('/y', () => 1, { rateLimit: { max: 1 } })
  .get('/z', () => 1, { role: ['admin', 'student'], rateLimit: { max: 5, per: 60, by: 'user' } })
