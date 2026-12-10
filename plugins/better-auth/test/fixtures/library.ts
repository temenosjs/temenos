// A library app whose auth is Better Auth, written the way a user would.
import { Database } from 'bun:sqlite'
import { betterAuth as createAuth } from 'better-auth'
import { createApp, currentUser, routes } from 'temenos'
import { betterAuth } from '../../src'

// src/auth/auth.ts — Better Auth is configured the way its own docs describe
export const auth = createAuth({
  database: new Database(':memory:'),
  emailAndPassword: { enabled: true },
  secret: 'a-very-long-test-secret-value-0123456789',
  baseURL: 'http://localhost',
})

export async function migrate(): Promise<void> {
  await (await auth.$context).runMigrations()
}

// src/modules/members/member.routes.ts
export const memberRoutes = routes('/members')
  .get('/me', ({ user }) => ({ id: user.id, email: (user as { email?: string }).email }))
  .get('/admin', () => ({ ok: true }), { role: 'admin' as never })
  .get('/public', () => ({ who: currentUser()?.id ?? null }), { public: true })

// src/app.ts
export const app = createApp({ logger: { level: 'silent' } })
  .use(betterAuth(auth))
  .use(memberRoutes)

/** Signs a user up through Better Auth's own routes and returns the session cookie. */
export async function signUp(email: string): Promise<string> {
  const res = await app.handle(
    new Request('http://localhost/api/auth/sign-up/email', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: 'password1234', name: 'Ann' }),
    }),
  )
  if (res.status !== 200) throw new Error(`sign-up failed: ${res.status} ${await res.text()}`)
  return (res.headers.get('set-cookie') ?? '').split(';')[0] ?? ''
}
