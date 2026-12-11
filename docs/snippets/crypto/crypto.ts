import { createApp, routes, t, UnauthorizedException } from 'temenos'
import { decrypt, encrypt, hash, reencrypt, verify } from 'temenos/crypto'

// the keys come from the environment; in an app they are set in .env, not in code
process.env.ENCRYPTION_KEY ??= Buffer.alloc(32, 4).toString('base64')

// #region login
const accounts = new Map<string, { passwordHash: string; apiToken: string }>()

export const members = routes('/members', { public: true })
  .post(
    '/',
    async ({ body }) => {
      accounts.set(body.email, {
        passwordHash: await hash(body.password), // never store the password itself
        apiToken: encrypt(`tok-${body.email}`), // readable again, unlike a hash
      })
    },
    { body: t.Object({ email: t.String(), password: t.String() }) },
  )
  .post(
    '/login',
    async ({ body }) => {
      const account = accounts.get(body.email)
      // the same answer for "no such member" and "wrong password"
      if (!account || !(await verify(body.password, account.passwordHash))) {
        throw new UnauthorizedException('Wrong email or password')
      }
      return { token: decrypt(account.apiToken) }
    },
    { body: t.Object({ email: t.String(), password: t.String() }) },
  )
// #endregion login

// #region rotate
/** After moving the old key to ENCRYPTION_KEYS_PREVIOUS: bring every stored value to the new key. */
export function rotate(stored: string[]): string[] {
  return stored.map((value) => reencrypt(value))
}
// #endregion rotate

export const app = createApp().use(members)
