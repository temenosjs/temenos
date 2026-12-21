import { Database } from 'bun:sqlite'
import { beforeAll, describe, expect, it } from 'bun:test'
import { betterAuth as createAuth } from 'better-auth'
import { createApp } from 'temenos'
import { type AuthRateLimit, betterAuth } from '../src'

const build = (rateLimit?: false | AuthRateLimit) => {
  const auth = createAuth({
    database: new Database(':memory:'),
    emailAndPassword: { enabled: true },
    secret: 'a-very-long-test-secret-value-0123456789',
    baseURL: 'http://localhost',
    logger: { disabled: true },
  })
  const app = createApp({ logger: { level: 'silent' }, security: { trustProxy: true } }).use(
    betterAuth(auth, rateLimit === undefined ? {} : { rateLimit }),
  )
  return { auth, app }
}

const signIn = (
  app: ReturnType<typeof build>['app'],
  email: string,
  address: string,
  password = 'wrong-password',
) =>
  app.handle(
    new Request('http://localhost/api/auth/sign-in/email', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': address },
      body: JSON.stringify({ email, password }),
    }),
  )

describe('login limits', () => {
  let tight: ReturnType<typeof build>
  beforeAll(async () => {
    tight = build({ perAddress: { max: 3, per: '1m' }, perAccount: { max: 2, per: '1m' } })
    await (await tight.auth.$context).runMigrations()
  })

  it('limits one account, whatever address the guesses come from', async () => {
    expect((await signIn(tight.app, 'ann@example.com', '1.0.0.1')).status).toBe(401)
    expect((await signIn(tight.app, 'Ann@Example.com', '1.0.0.2')).status).toBe(401)
    const refused = await signIn(tight.app, 'ann@example.com', '1.0.0.3')
    expect(refused.status).toBe(429)
    expect(((await refused.json()) as { code: string }).code).toBe('RATE_LIMITED')
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0)
  })

  it('limits one address, whatever accounts it tries', async () => {
    const codes = []
    for (const email of ['a@x.io', 'b@x.io', 'c@x.io', 'd@x.io'])
      codes.push((await signIn(tight.app, email, '2.0.0.1')).status)
    expect(codes).toEqual([401, 401, 401, 429])
  })

  it('leaves the other Better Auth routes on the app budget', async () => {
    for (let i = 0; i < 5; i++) {
      const res = await tight.app.handle(
        new Request('http://localhost/api/auth/get-session', {
          headers: { 'x-forwarded-for': '2.0.0.1' },
        }),
      )
      expect(res.status).toBe(200)
      expect(res.headers.get('ratelimit-limit')).toBe('300')
    }
  })

  it('has defaults: 10 a minute per address, 5 per 10 minutes per account', async () => {
    const { app, auth } = build()
    await (await auth.$context).runMigrations()
    const codes = []
    for (let i = 0; i < 6; i++)
      codes.push((await signIn(app, 'raj@example.com', `3.0.0.${i}`)).status)
    expect(codes).toEqual([401, 401, 401, 401, 401, 429])
  })

  it('rateLimit: false leaves the login on the app budget', async () => {
    const { app, auth } = build(false)
    await (await auth.$context).runMigrations()
    for (let i = 0; i < 8; i++)
      expect((await signIn(app, 'kim@example.com', '4.0.0.1')).status).toBe(401)
  })
})
