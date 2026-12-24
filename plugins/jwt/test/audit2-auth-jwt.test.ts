import { describe, expect, it } from 'bun:test'
import { createHmac } from 'node:crypto'
import { createApp, definePlugin, type LogRecord, routes, setLogLevel } from 'temenos'
import { jwt, sign } from '../src'

const SECRET = 'a-shared-secret-that-is-long-enough-0123456789'

const b64 = (text: string) => Buffer.from(text).toString('base64url')
/** A token with the payload written as given, so values no library would write can be tried. */
const rawToken = (payload: string) => {
  const head = `${b64('{"alg":"HS256","typ":"JWT"}')}.${b64(payload)}`
  return `${head}.${createHmac('sha256', SECRET).update(head).digest('base64url')}`
}

const library = () =>
  createApp({ logger: { level: 'silent' } })
    .use(jwt({ secret: SECRET }))
    .use(
      routes('/me')
        .get('/', ({ user }) => user)
        .post('/change', ({ user }) => {
          const mine = user as unknown as {
            roles: string[]
            club: { plan: string; tags: string[] }
          }
          mine.roles.push('admin')
          mine.club.plan = 'gold'
          mine.club.tags.push('x')
          return user
        }),
    )

const call = (app: ReturnType<typeof library>, token: string, method = 'GET') =>
  app.handle(
    new Request(`http://localhost/me/${method === 'POST' ? 'change' : ''}`, {
      method,
      headers: { authorization: `Bearer ${token}` },
    }),
  )

describe('a token must expire', () => {
  it('refuses an exp that is not a finite number of seconds', async () => {
    const app = library()
    const later = Math.floor(Date.now() / 1000) + 60
    expect((await call(app, rawToken(`{"sub":"member-1","exp":${later}}`))).status).toBe(200)
    for (const exp of ['1e400', '-1e400', '"tomorrow"', 'null', '[1]', 'true'])
      for (let i = 0; i < 2; i++)
        expect([
          exp,
          (await call(app, rawToken(`{"sub":"member-1","exp":${exp}}`))).status,
        ]).toEqual([exp, 401])
  })
})

describe('the claims a request gets are its own, all the way down', () => {
  it('a handler that changes a list or an object in its claims changes no later request', async () => {
    const app = library()
    const token = await sign(
      { sub: 'member-1', roles: ['reader'], club: { plan: 'free', tags: ['a'] } },
      { secret: SECRET },
    )
    const before = (await (await call(app, token)).json()) as Record<string, unknown>
    expect(before).toMatchObject({ roles: ['reader'], club: { plan: 'free', tags: ['a'] } })
    const changed = (await (await call(app, token, 'POST')).json()) as Record<string, unknown>
    expect(changed).toMatchObject({ roles: ['reader', 'admin'], club: { plan: 'gold' } })
    for (let i = 0; i < 2; i++) {
      const after = (await (await call(app, token)).json()) as Record<string, unknown>
      expect(after).toEqual(before)
    }
  })

  it('the first request of a token cannot change what is remembered either', async () => {
    const app = library()
    const token = await sign(
      { sub: 'member-2', roles: ['reader'], club: { plan: 'free', tags: [] } },
      { secret: SECRET },
    )
    await call(app, token, 'POST')
    const after = (await (await call(app, token)).json()) as Record<string, unknown>
    expect(after).toMatchObject({ roles: ['reader'], club: { plan: 'free', tags: [] } })
  })
})

describe('jwt({ jwks }) without an audience', () => {
  const started = async (options: Parameters<typeof jwt>[0]) => {
    const lines: LogRecord[] = []
    const capture = definePlugin({
      name: 'capture',
      setup: ({ onLog }) => onLog((line) => lines.push(line)),
    })
    const app = createApp({ logger: { level: 'silent' } })
      .use(capture())
      .use(jwt(options))
    setLogLevel(app, 'warn')
    // the first request waits for the plugins to start
    await app.handle(new Request('http://localhost/'))
    return lines.filter((line) => String(line.msg).includes('audience'))
  }
  const jwks = 'https://issuer.example.com/.well-known/jwks.json'

  it('says so once at start, and still starts', async () => {
    const lines = await started({ jwks, issuer: 'https://issuer.example.com/' })
    expect(lines.length).toBe(1)
    expect(lines[0]?.level).toBe('warn')
  })

  it('is silent with an audience, and for a shared secret', async () => {
    expect(await started({ jwks, audience: 'library-api' })).toEqual([])
    expect(await started({ secret: SECRET })).toEqual([])
  })
})
