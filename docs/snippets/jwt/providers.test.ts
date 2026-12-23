import { afterAll, beforeAll, expect, it } from 'bun:test'
import { generateKeyPairSync } from 'node:crypto'
import { jwt, sign } from '@temenosjs/jwt'
import { createApp } from 'temenos'

// a stand-in for the identity providers: one key pair, its public half served as each one's JWKS
const { privateKey: key } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const privateKey = key.export({ type: 'pkcs8', format: 'pem' }) as string
let server: ReturnType<typeof Bun.serve>
let apps: typeof import('./providers')
let base = ''

beforeAll(async () => {
  const keys = createApp().use(jwt({ privateKey }))
  const jwks = await (
    await keys.handle(new Request('http://localhost/.well-known/jwks.json'))
  ).text()
  server = Bun.serve({ port: 0, fetch: () => new Response(jwks) })
  base = `http://localhost:${server.port}`
  process.env.AUTH0_ISSUER = `${base}/`
  process.env.CLERK_ISSUER = base
  process.env.SUPABASE_URL = base
  apps = await import('./providers')
})
afterAll(() => server.stop(true))

const call = async (
  app: { handle(request: Request): Promise<Response> },
  token: string,
  path = '/me',
  method = 'GET',
) =>
  app.handle(
    new Request(`http://localhost${path}`, {
      method,
      headers: { authorization: `Bearer ${token}` },
    }),
  )

it('auth0: permissions become a guard', async () => {
  const make = (permissions: string[], audience = 'https://api.library.example') =>
    sign({ sub: 'auth0|1', permissions }, { privateKey, issuer: `${base}/`, audience })
  const token = await make(['waive:fines'])
  expect(await (await call(apps.auth0App, token)).json()).toEqual({
    id: 'auth0|1',
    role: 'member',
    permissions: ['waive:fines'],
  })
  expect((await call(apps.auth0App, token, '/fines/7/waive', 'POST')).status).toBe(201)
  expect((await call(apps.auth0App, await make([]), '/fines/7/waive', 'POST')).status).toBe(403)
  expect((await call(apps.auth0App, await make([], 'https://other'))).status).toBe(401)
})

it('clerk: azp is checked and the organization role is used', async () => {
  const make = (azp: string) =>
    sign({ sub: 'user_1', azp, o: { rol: 'admin' } }, { privateKey, issuer: base })
  expect(await (await call(apps.clerkApp, await make('https://library.example'))).json()).toEqual({
    id: 'user_1',
    role: 'admin',
  })
  expect((await call(apps.clerkApp, await make('https://evil.example'))).status).toBe(401)
})

it('supabase: the role comes from app_metadata', async () => {
  const token = await sign(
    { sub: 'u1', role: 'authenticated', email: 'a@example.com', app_metadata: { role: 'admin' } },
    { privateKey, issuer: `${base}/auth/v1`, audience: 'authenticated' },
  )
  expect(await (await call(apps.supabaseApp, token)).json()).toEqual({
    id: 'u1',
    email: 'a@example.com',
    role: 'admin',
  })
})
