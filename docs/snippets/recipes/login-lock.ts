import { cache, createApp, errors, routes, t } from 'temenos'
import { hash, verify } from 'temenos/crypto'
import { Email } from 'temenos/schemas'

// a table in a real app
export const accounts = new Map<string, string>() // email -> password hash
export const addAccount = async (email: string, password: string) =>
  accounts.set(email, await hash(password))

// #region lock
export const LoginError = errors({
  WRONG_LOGIN: [401, 'The email or the password is wrong'],
  LOCKED: [429, 'Too many wrong passwords: try again in 15 minutes'],
})

export const loginRoutes = routes('/login', { public: true, errors: LoginError }).post(
  '/',
  async ({ body }) => {
    // counted per account, so trying many addresses does not help an attacker
    const failures = `login-failures:${body.email}`
    if (((await cache.get<number>(failures)) ?? 0) >= 5) throw LoginError.LOCKED()

    const stored = accounts.get(body.email)
    if (!stored || !(await verify(body.password, stored))) {
      await cache.increment(failures, { ttl: '15m' }) // the window starts at the first failure
      throw LoginError.WRONG_LOGIN()
    }
    await cache.delete(failures)
    return { ok: true } // issue a token or a session here
  },
  // and per address: 20 tries in 15 minutes, whatever the account
  { body: t.Object({ email: Email(), password: t.String() }), rateLimit: { max: 20, per: '15m' } },
)
// #endregion lock

export const app = createApp().use(loginRoutes)
