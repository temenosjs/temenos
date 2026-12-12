import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import { createHmac } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp, defineEnv, routes, storage, t, verifyWebhook } from '../src'
import { setAuthProvider } from '../src/auth/provider'
import { Email } from '../src/schemas'

// The Phase 5 exit: one fixture app, run the way it runs in production (NODE_ENV=production, logs on),
// proves each item of the production checklist that can be shown in one process. The items that need
// two instances, Postgres or a real process are proven where they live (see design/PROGRESS.md):
// shutdown-load.test.ts, cron.test.ts, plugins/redis, plugins/drizzle/test/ready.test.ts.

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON bodies
type Json = any
const ORIGIN = 'https://app.example.com'
const SECRET = 'whsec_checklist_secret'
const PASSWORD = 'correct-horse-battery-9'
const TOKEN = 'tok_live_5f7a9c1e'
const EXE = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0, 0, 0])

let dir: string
const env = process.env.NODE_ENV
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'temenos-checklist-'))
  process.env.STORAGE_DIR = dir
})
afterAll(async () => {
  delete process.env.STORAGE_DIR
  await rm(dir, { recursive: true, force: true })
})

let lines: string[] = []
let spy: ReturnType<typeof spyOn>
beforeEach(() => {
  process.env.NODE_ENV = 'production'
  lines = []
  spy = spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array) => {
    lines.push(String(chunk))
    return true
  }) as never)
})
afterEach(() => {
  spy.mockRestore()
  if (env === undefined) delete process.env.NODE_ENV
  else process.env.NODE_ENV = env
})

let orders = 0
const hmac = (data: string) => createHmac('sha256', SECRET).update(data).digest('hex')

function fixture() {
  const app = createApp({
    logger: { level: 'info' },
    security: { cors: { origins: [ORIGIN], credentials: true }, rateLimit: false },
  })
    .use(
      routes('/members', { public: true })
        .post('/', ({ body }) => ({ email: body.email }), {
          body: t.Object({ email: Email(), password: t.String() }),
        })
        .get('/boom', () => {
          throw new Error(`upstream refused ${TOKEN} at db.ts:1`)
        }),
    )
    .use(
      routes('/orders', { public: true }).post('/', () => ({ id: ++orders }), {
        body: t.Object({ book: t.String() }),
      }),
    )
    .use(
      routes('/payments', { public: true }).post('/hook', () => ({ ok: true }), {
        webhook: verifyWebhook('github', SECRET),
        body: t.Object({ type: t.String() }),
      }),
    )
    .use(
      routes('/covers', { public: true }).post('/', async ({ request }) => {
        const form = await request.formData()
        return storage.put(form.get('file') as File, { allow: ['image/*'] })
      }),
    )
  setAuthProvider(app, { cookieBased: true, getSession: () => null })
  return app
}

const call = async (app: ReturnType<typeof fixture>, path: string, init: RequestInit = {}) =>
  app.handle(new Request(`http://localhost${path}`, init))
const json = (body: unknown, headers: Record<string, string> = {}) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify(body),
})

describe('production checklist (fixture app)', () => {
  it('secrets and PII never appear in the logs', async () => {
    // a secret from the environment is known to the logger, wherever it ends up in a message
    defineEnv({ UPSTREAM_TOKEN: t.String({ secret: true }) }, { source: { UPSTREAM_TOKEN: TOKEN } })
    const app = fixture()
    await call(
      app,
      '/members?token=qs-secret',
      json(
        { email: 'reader@example.com', password: PASSWORD },
        { authorization: `Bearer ${TOKEN}`, cookie: 'session=cookie-secret-1' },
      ),
    )
    await call(app, '/members/boom', { headers: { authorization: `Bearer ${TOKEN}` } })
    await Bun.sleep(30) // the request line is written just after the answer
    const logs = lines.join('')
    expect(logs).toContain('/members') // something was logged
    for (const secret of [PASSWORD, TOKEN, 'cookie-secret-1', 'qs-secret', 'reader@example.com'])
      expect(logs).not.toContain(secret)
  })

  it('a 500 has no stack trace or message in production', async () => {
    const res = await call(fixture(), '/members/boom')
    expect(res.status).toBe(500)
    const text = await res.text()
    expect(JSON.parse(text).code).toBe('INTERNAL_SERVER_ERROR')
    for (const leak of [PASSWORD, TOKEN, 'db.ts', 'at ', 'stack']) expect(text).not.toContain(leak)
  })

  it('sends security headers, and CORS answers only the allowed origin', async () => {
    const app = fixture()
    const ok = await call(app, '/members/boom', { headers: { origin: ORIGIN } })
    expect(ok.headers.get('x-content-type-options')).toBe('nosniff')
    expect(ok.headers.get('content-security-policy')).toContain("default-src 'none'")
    expect(ok.headers.get('strict-transport-security')).toContain('max-age=')
    expect(ok.headers.get('access-control-allow-origin')).toBe(ORIGIN)
    const evil = await call(app, '/members/boom', { headers: { origin: 'https://evil.example' } })
    expect(evil.headers.get('access-control-allow-origin')).toBeNull()
  })

  it('CSRF blocks a cross-origin POST that carries a cookie', async () => {
    const res = await call(
      fixture(),
      '/orders',
      json({ book: 'Dune' }, { cookie: 'session=abc', origin: 'https://evil.example' }),
    )
    expect(res.status).toBe(403)
    expect(((await res.json()) as Json).code).toBe('CSRF_REJECTED')
  })

  it('an Idempotency-Key makes a retried order run once', async () => {
    const app = fixture()
    const before = orders
    const send = () =>
      call(app, '/orders', json({ book: 'Dune' }, { 'idempotency-key': 'order-1' }))
    const first = await send()
    await Bun.sleep(20)
    const retry = await send()
    expect(first.status).toBe(201)
    expect(retry.headers.get('idempotent-replayed')).toBe('true')
    expect(await retry.json()).toEqual(await first.json())
    expect(orders).toBe(before + 1)
  })

  describe('webhooks', () => {
    const body = '{"type":"loan.created"}'
    const hook = (
      app: ReturnType<typeof fixture>,
      secretBody = body,
      signature = hmac(body),
      id = 'd-1',
    ) =>
      call(app, '/payments/hook', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-hub-signature-256': `sha256=${signature}`,
          'x-github-delivery': id,
        },
        body: secretBody,
      })

    it('rejects a forged request', async () => {
      const forged = await hook(
        fixture(),
        body,
        createHmac('sha256', 'wrong').update(body).digest('hex'),
      )
      expect(forged.status).toBe(401)
      const tampered = await hook(fixture(), '{"type":"loan.deleted"}')
      expect(tampered.status).toBe(401)
    })

    it('rejects a replayed delivery', async () => {
      const app = fixture()
      expect((await hook(app, body, hmac(body), 'd-replay')).status).toBe(201)
      const again = await hook(app, body, hmac(body), 'd-replay')
      expect(again.status).toBe(401)
      expect(((await again.json()) as Json).code).toBe('WEBHOOK_REPLAYED')
    })
  })

  it('an upload that is really an executable is refused, and files are private by default', async () => {
    const app = fixture()
    const upload = (bytes: Uint8Array, name: string, type: string) => {
      const form = new FormData()
      form.set('file', new File([bytes as unknown as ArrayBuffer], name, { type }))
      return call(app, '/covers', { method: 'POST', body: form })
    }
    // an executable renamed to .png and declared as an image
    expect((await upload(EXE, 'cover.png', 'image/png')).status).toBe(415)
    const png = Uint8Array.from(
      atob(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      ),
      (c) => c.charCodeAt(0),
    )
    const stored = await upload(png, 'cover.png', 'image/png')
    expect(stored.status).toBe(201)
    const file = (await stored.json()) as Json
    // no public link: the file is only reachable through a signed one
    const direct = await call(app, `/_storage/${file.key}`)
    expect(direct.status).toBe(403)
  })
})
