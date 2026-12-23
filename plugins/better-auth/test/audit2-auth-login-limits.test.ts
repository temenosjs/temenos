import { Database } from 'bun:sqlite'
import { beforeAll, describe, expect, it } from 'bun:test'
import { betterAuth as createAuth } from 'better-auth'
import { emailOTP, username } from 'better-auth/plugins'
import { createApp } from 'temenos'
import { betterAuth } from '../src'

const mails: string[] = []

const build = () => {
  const auth = createAuth({
    database: new Database(':memory:'),
    emailAndPassword: { enabled: true },
    secret: 'a-very-long-test-secret-value-0123456789',
    baseURL: 'http://localhost',
    logger: { disabled: true },
    rateLimit: { enabled: false },
    plugins: [
      username(),
      emailOTP({
        async sendVerificationOTP({ email }) {
          mails.push(email)
        },
      }),
    ],
  })
  const app = createApp({ logger: { level: 'silent' }, security: { trustProxy: true } }).use(
    betterAuth(auth, {
      rateLimit: { perAddress: { max: 50, per: '1m' }, perAccount: { max: 2, per: '1m' } },
    }),
  )
  return { auth, app }
}

let address = 0
/** Every request comes from another address, so only the account budget can refuse it. */
const post = (
  app: ReturnType<typeof build>['app'],
  path: string,
  body: string,
  type = 'application/json',
) =>
  app.handle(
    new Request(`http://localhost/api/auth${path}`, {
      method: 'POST',
      headers: {
        'content-type': type,
        'x-forwarded-for': `10.1.${++address >> 8}.${address & 255}`,
      },
      body,
    }),
  )

describe('the account budget of betterAuth()', () => {
  let made: ReturnType<typeof build>
  beforeAll(async () => {
    made = build()
    await (await made.auth.$context).runMigrations()
    await made.auth.api.signUpEmail({
      body: { email: 'raj@example.com', password: 'a-good-password', name: 'Raj', username: 'raj' },
    })
  })

  it('counts a form-encoded sign-in under the account it is for', async () => {
    const form = 'email=ann%40example.com&password=wrong-password'
    const type = 'application/x-www-form-urlencoded'
    const codes = []
    for (let i = 0; i < 3; i++)
      codes.push((await post(made.app, '/sign-in/email', form, type)).status)
    expect(codes.slice(0, 2)).not.toContain(429)
    expect(codes[2]).toBe(429)
  })

  it('counts a form and a JSON sign-in for one account together', async () => {
    const type = 'application/x-www-form-urlencoded'
    await post(made.app, '/sign-in/email', 'email=kim%40example.com&password=wrong-password', type)
    await post(
      made.app,
      '/sign-in/email',
      JSON.stringify({ email: 'kim@example.com', password: 'x' }),
    )
    const third = await post(
      made.app,
      '/sign-in/email',
      'email=other%40example.com&password=wrong&email=KIM%40example.com',
      type,
    )
    expect(third.status).toBe(429)
  })

  it('counts a username sign-in under the username, whatever other fields come with it', async () => {
    const codes = []
    for (let i = 0; i < 3; i++)
      codes.push(
        (
          await post(
            made.app,
            '/sign-in/username',
            JSON.stringify({
              username: 'raj',
              password: 'wrong-password',
              email: `other${i}@x.io`,
            }),
          )
        ).status,
      )
    expect(codes).toEqual([401, 401, 429])
  })

  it('counts requests whose account cannot be read in one shared bucket', async () => {
    const codes = []
    for (const body of ['{"email":7}', 'not json', '{"password":"x"}'])
      codes.push((await post(made.app, '/sign-in/email', body)).status)
    expect(codes.slice(0, 2)).not.toContain(429)
    expect(codes[2]).toBe(429)
    // an account that can be read still has its own budget
    const fine = await post(
      made.app,
      '/sign-in/email',
      JSON.stringify({ email: 'lee@example.com', password: 'wrong-password' }),
    )
    expect(fine.status).toBe(401)
  })

  it('leaves a route with no account in its body on the address budget', async () => {
    for (let i = 0; i < 4; i++) {
      const res = await post(made.app, '/sign-in/social', JSON.stringify({ provider: 'nobody' }))
      expect(res.status).not.toBe(429)
    }
  })

  it('limits the reset mails one account can be sent, on every route that sends one', async () => {
    mails.length = 0
    const codes = []
    for (let i = 0; i < 4; i++)
      codes.push(
        (
          await post(
            made.app,
            '/forget-password/email-otp',
            JSON.stringify({ email: 'raj@example.com' }),
          )
        ).status,
      )
    expect(codes).toEqual([200, 200, 429, 429])
    expect(mails.length).toBe(2)
  })
})
