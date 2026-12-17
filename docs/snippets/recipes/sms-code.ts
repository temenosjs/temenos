import { randomInt } from 'node:crypto'
import { jwt, sign } from '@temenosjs/jwt'
import { cache, createApp, errors, routes, sms, t } from 'temenos'
import { hash, verify } from 'temenos/crypto'
import { Phone } from 'temenos/schemas'

const SECRET = 'a-very-long-test-secret-value-0123456789' // env.JWT_SECRET in a real app

// #region code
export const CodeError = errors({
  WRONG_CODE: [401, 'The code is wrong or has expired'],
  TOO_MANY_TRIES: [429, 'Too many wrong codes: ask for a new one'],
})

export const codeRoutes = routes('/login/code', { public: true, errors: CodeError })
  // 1. send a code: 6 digits, kept as a hash for 10 minutes
  .post(
    '/',
    async ({ body }) => {
      const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
      await cache.set(`code:${body.phone}`, await hash(code), { ttl: '10m' })
      await sms.queue({ to: body.phone, template: 'login-code', variables: { code } })
      return { sent: true }
    },
    { body: t.Object({ phone: Phone({ country: 'IN' }) }), rateLimit: { max: 3, per: '15m' } },
  )
  // 2. check it: 5 tries per code, then the code is gone
  .post(
    '/verify',
    async ({ body }) => {
      const key = `code:${body.phone}`
      const stored = await cache.get<string>(key)
      if (!stored) throw CodeError.WRONG_CODE()
      if ((await cache.increment(`tries:${body.phone}`, { ttl: '10m' })) > 5) {
        await cache.delete(key)
        throw CodeError.TOO_MANY_TRIES()
      }
      if (!(await verify(body.code, stored))) throw CodeError.WRONG_CODE()
      await cache.delete(key) // a code works once
      return { token: await sign({ sub: body.phone }, { secret: SECRET, expiresIn: '1h' }) }
    },
    {
      body: t.Object({
        phone: Phone({ country: 'IN' }),
        code: t.String({ pattern: '^[0-9]{6}$' }),
      }),
    },
  )
// #endregion code

export const app = createApp()
  .use(jwt({ secret: SECRET }))
  .use(codeRoutes)
