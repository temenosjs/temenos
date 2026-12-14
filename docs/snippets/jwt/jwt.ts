import { jwt, sign } from '@temenosjs/jwt'
import { createApp, routes, t } from 'temenos'

const SECRET = 'a-very-long-test-secret-value-0123456789'

// #region app
// src/app.ts — tokens this app signs itself
export const app = createApp()
  .use(jwt({ secret: SECRET }))
  .use(memberRoutes())
  .use(authRoutes())

// …or an identity provider that signs with a key pair:
// app.use(jwt({ jwks: 'https://issuer.example.com/.well-known/jwks.json', issuer, audience }))
// #endregion app

// #region login
// src/modules/auth/auth.routes.ts — `sub` is the id, and any other claim rides along
function authRoutes() {
  return routes('/auth', { public: true }).post(
    '/login',
    async ({ body }) => ({
      token: await sign({ sub: body.id, role: 'member' }, { secret: SECRET, expiresIn: '15m' }),
    }),
    { body: t.Object({ id: t.String() }) },
  )
}
// #endregion login

function memberRoutes() {
  return routes('/members')
    .get('/me', ({ user }) => ({ id: user.id }))
    .get('/admin', () => ({ ok: true }), { role: 'admin' })
}
