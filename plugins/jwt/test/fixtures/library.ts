// A library whose members carry a bearer token, written the way a user would.
import { createApp, currentUser, routes, t } from 'temenos'
import { jwt, sign } from '../../src'

export const SECRET = 'a-very-long-test-secret-value-0123456789'

// src/modules/members/member.routes.ts
export const memberRoutes = routes('/members')
  .get('/me', ({ user }) => ({ id: user.id, role: (user as { role?: string }).role ?? null }))
  .get('/admin', () => ({ ok: true }), { role: 'admin' as never })
  .get('/public', () => ({ who: currentUser()?.id ?? null }), { public: true })

// src/modules/auth/auth.routes.ts — this app issues its own tokens
export const authRoutes = routes('/auth', { public: true }).post(
  '/login',
  async ({ body }) => ({
    token: await sign({ sub: body.id, role: body.role }, { secret: SECRET, expiresIn: '15m' }),
  }),
  { body: t.Object({ id: t.String(), role: t.String() }) },
)

// src/app.ts
export const app = createApp({ logger: { level: 'silent' } })
  .use(jwt({ secret: SECRET }))
  .use(memberRoutes)
  .use(authRoutes)
