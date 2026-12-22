import { afterEach, describe, expect, it } from 'bun:test'
import { join } from 'node:path'
import {
  Auth,
  background,
  createApp,
  cron,
  Database,
  definePlugin,
  job,
  type OutboxDeadLetter,
  type OutboxStore,
  queue,
  runWithContext,
  tenantFromHeader,
} from 'temenos'
import { type JobsDashboardOptions, type JobsDashboardRequest, jobsDashboard } from '../src'

declare module 'temenos' {
  interface AuthUser {
    role?: string | null
  }
}

const quiet = { logger: { level: 'silent' as const } }
const PASSWORD = 'a-long-enough-password'
const basic = (password: string, user = 'ops') => ({
  authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`,
})
const own = { 'x-jobs-dashboard': '1', 'sec-fetch-site': 'same-origin' }

type App = { handle: (request: Request) => Promise<Response> }
const json = async (res: Promise<Response>) =>
  (await (await res).json()) as { jobs: { id: string }[]; more: boolean }
const get = (app: App, path = '', headers: Record<string, string> = basic(PASSWORD)) =>
  app.handle(new Request(`http://localhost/admin/jobs${path}`, { headers }))
const post = (
  app: App,
  path: string,
  body: unknown,
  headers: Record<string, string> = { ...basic(PASSWORD), ...own },
) =>
  app.handle(
    new Request(`http://localhost/admin/jobs${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    }),
  )

/** An app with one job that always fails, one cron and two failed messages. */
function library(options: JobsDashboardOptions = { password: PASSWORD }) {
  const letters = new Map(
    ['a', 'b'].map((id, i) => [
      id,
      {
        id,
        name: 'loan.overdue',
        payload: { loanId: `l-${id}`, token: 'abc' },
        requestId: null,
        userId: null,
        attempts: 8,
        done: [],
        error: 'no address',
        // the page lists the latest first: 'a', then 'b'
        failedAt: new Date(Date.now() - i * 60_000),
      } satisfies OutboxDeadLetter,
    ]),
  )
  const outbox = {
    write: async () => {},
    claim: async () => [],
    complete: async () => {},
    retry: async () => {},
    fail: async () => {},
    deadLetters: {
      list: async ({ limit }) => [...letters.values()].slice(0, limit),
      count: async () => letters.size,
      retry: async (id) => letters.delete(id),
      discard: async (id) => letters.delete(id),
    },
  } satisfies OutboxStore
  const database = definePlugin({
    name: 'fake-db',
    provides: Database,
    setup: ({ provide }) =>
      provide(Database, {
        client: {},
        outbox,
        transaction: (fn) => fn({}),
        ping: async () => {},
      }),
  })
  // logs in whoever the headers name, as a cookie session would
  const auth = definePlugin({
    name: 'fake-auth',
    provides: Auth,
    setup: ({ provide }) =>
      provide(Auth, {
        cookieBased: true,
        getSession: ({ headers }) => {
          const id = headers.get('x-user')
          return id ? { user: { id, role: headers.get('x-role') } as never } : null
        },
      }),
  })
  const reminder = job(
    'send-reminder',
    async (_payload: { loanId: string; password: string }) => {
      throw new Error('mail server answered 451')
    },
    { retry: { attempts: 1 } },
  )
  let fined = 0
  const app = createApp(quiet)
    .use(database())
    .use(auth())
    .use(reminder)
    .use(cron('daily-fines', '0 6 * * *', async () => void fined++))
    .use(jobsDashboard(options))
  const fail = () =>
    runWithContext(app, async () => {
      await queue.add(reminder, { loanId: 'l-1', password: 'hunter2' })
      while ((await background.list({ state: 'failed' })).length === 0) await Bun.sleep(2)
      return (await background.list({ state: 'failed' }))[0]?.id as string
    })
  return { app, letters, fail, fined: () => fined }
}

const nodeEnv = process.env.NODE_ENV
afterEach(() => {
  if (nodeEnv === undefined) delete process.env.NODE_ENV
  else process.env.NODE_ENV = nodeEnv
})

describe('jobsDashboard() options', () => {
  it('does not start without exactly one way in', () => {
    const make = (options: unknown) => () => jobsDashboard(options as JobsDashboardOptions)
    expect(make(undefined)).toThrow('exactly one of allow or password')
    expect(make({})).toThrow('exactly one of allow or password')
    expect(make({ allow: () => true, password: PASSWORD })).toThrow('exactly one')
    expect(make({ allow: true })).toThrow('give a function')
    expect(make({ password: 'short' })).toThrow('at least 16 characters')
    expect(make({ password: '' })).toThrow('at least 16 characters')
    expect(make({ password: PASSWORD, prefix: 'jobs' })).toThrow("a path such as '/admin/jobs'")
  })

  it('refuses the example password in production only', () => {
    const example = () => jobsDashboard({ password: 'local-only-password' })
    expect(example).not.toThrow()
    process.env.NODE_ENV = 'production'
    expect(example).toThrow('example password')
    expect(() => jobsDashboard({ password: PASSWORD })).not.toThrow()
  })
})

describe('who gets in', () => {
  const READS = [
    '/assets/app.js',
    '/api/overview',
    '/api/history',
    '/api/jobs?state=failed',
    '/api/messages',
    '/api/job?job=a&id=1',
  ]
  const CHANGES: [string, unknown][] = [
    ['/api/jobs', { action: 'retry', items: [{ job: 'send-reminder', id: '1' }] }],
    ['/api/messages', { action: 'discard', items: [{ source: 'outbox', id: 'a' }] }],
    ['/api/cron', { name: 'daily-fines' }],
  ]

  it('asks for the password on every route', async () => {
    const { app, letters, fined } = library()
    const page = await get(app, '', {})
    expect(page.status).toBe(401)
    expect(page.headers.get('www-authenticate')).toStartWith('Basic ')
    for (const headers of [{}, basic('wrong-but-long-enough'), { authorization: 'Bearer x' }]) {
      expect((await get(app, '', headers)).status).toBe(401)
      for (const path of READS) expect((await get(app, path, headers)).status).toBe(401)
      for (const [path, body] of CHANGES)
        expect((await post(app, path, body, { ...own, ...headers })).status).toBe(401)
    }
    expect([letters.size, fined()]).toEqual([2, 0])
    expect((await get(app)).status).toBe(200)
    expect((await get(app, '', basic(PASSWORD, 'anyone'))).status).toBe(200)
  })

  it('asks allow() on every request, and only true lets it in', async () => {
    const asked: JobsDashboardRequest[] = []
    let answer: unknown = true
    const { app } = library({
      allow: (request) => {
        asked.push(request)
        return answer as boolean
      },
    })
    expect((await get(app, '', {})).status).toBe(200)
    expect(asked[0]).toMatchObject({ user: null, action: 'view' })
    for (const no of [false, undefined, 'yes', 1, Promise.resolve(false)]) {
      answer = no
      expect((await get(app, '', {})).status).toBe(401)
      for (const path of READS) expect((await get(app, path, {})).status).toBe(401)
      for (const [path, body] of CHANGES)
        expect((await post(app, path, body, own)).status).toBe(401)
    }
    answer = Promise.resolve(true)
    expect((await get(app, '/api/overview', {})).status).toBe(200)
  })

  it('knows who is logged in, and tells a member without the role apart from a stranger', async () => {
    const seen: unknown[] = []
    const { app } = library({
      allow: ({ user }) => {
        seen.push(user?.id)
        return user?.role === 'admin'
      },
    })
    expect((await get(app, '/api/overview', { 'x-user': 'ann', 'x-role': 'admin' })).status).toBe(
      200,
    )
    expect((await get(app, '/api/overview', { 'x-user': 'bob' })).status).toBe(403)
    expect((await get(app, '/api/overview', {})).status).toBe(401)
    expect(seen).toContain('ann')
    expect(seen).toContain('bob')
    const retry = { action: 'retry', items: [{ source: 'outbox', id: 'a' }] }
    const login = { 'x-user': 'ann', 'x-role': 'admin', cookie: 'session=1', ...own }
    const from = (origin: string) => post(app, '/api/messages', retry, { ...login, origin })
    expect((await from('https://elsewhere.example')).status).toBe(403)
    expect((await from('http://localhost')).status).toBe(201)
  })

  it('keeps everyone out when allow() throws', async () => {
    const { app } = library({
      allow: () => {
        throw new Error('role lookup failed')
      },
    })
    expect((await get(app, '/api/overview', {})).status).toBe(401)
  })

  it('can let someone look without changing anything', async () => {
    const { app, letters } = library({ allow: ({ action }) => action === 'view' })
    expect(await (await get(app, '/api/overview', {})).json()).toMatchObject({ canChange: false })
    for (const [path, body] of CHANGES) expect((await post(app, path, body, own)).status).toBe(401)
    expect(letters.size).toBe(2)
  })

  it('takes changes only from its own page', async () => {
    const { app, letters } = library()
    const body = { action: 'discard', items: [{ source: 'outbox', id: 'a' }] }
    for (const headers of [
      {},
      { 'sec-fetch-site': 'same-origin' },
      { ...own, 'sec-fetch-site': 'cross-site' },
      { ...own, 'sec-fetch-site': 'same-site' },
    ] as Record<string, string>[]) {
      const res = await post(app, '/api/messages', body, { ...basic(PASSWORD), ...headers })
      expect(res.status).toBe(403)
      expect(await res.text()).toContain('CSRF_REJECTED')
    }
    expect(letters.size).toBe(2)
    expect((await post(app, '/api/messages', body)).status).toBe(201)
    expect(letters.size).toBe(1)
  })
})

describe('the page', () => {
  it('is never cached or framed, and runs only its own scripts', async () => {
    const { app } = library()
    const res = await get(app)
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(res.headers.get('cache-control')).toBe('no-store')
    const policy = res.headers.get('content-security-policy') ?? ''
    expect(policy).toContain("default-src 'none'")
    expect(policy).toContain("frame-ancestors 'none'")
    expect(policy).not.toContain('unsafe')
    const nonce = /script-src 'self' 'nonce-([^']+)'/.exec(policy)?.[1] as string
    const html = await res.text()
    expect(html).toContain(`<script nonce="${nonce}">`)
    expect(html.match(/<script/g)).toHaveLength(2)
    expect(html.match(new RegExp(`nonce="${nonce}"`, 'g'))).toHaveLength(2)
    expect((await (await get(app)).text()).includes(nonce)).toBe(false)
    expect((await get(app, '/api/overview')).headers.get('cache-control')).toBe('no-store')
  })

  it('brings its script and styles from the app itself, compressed and under a new address per version', async () => {
    const { app } = library()
    const html = await (await get(app)).text()
    for (const [name, type] of [
      ['app.js', 'text/javascript'],
      ['style.css', 'text/css'],
    ]) {
      const url = new RegExp(`"/admin/jobs(/assets/${name}\\?v=\\w+)"`).exec(html)?.[1] as string
      const plain = await get(app, url)
      expect(plain.headers.get('content-type')).toBe(`${type}; charset=utf-8`)
      expect(plain.headers.get('cache-control')).toBe('private, max-age=31536000, immutable')
      const zipped = await get(app, url, { ...basic(PASSWORD), 'accept-encoding': 'gzip' })
      expect(zipped.headers.get('content-encoding')).toBe('gzip')
      const body = new TextDecoder().decode(Bun.gunzipSync(await zipped.arrayBuffer()))
      expect(body === (await plain.text())).toBe(true)
    }
    const css = await (await get(app, '/assets/style.css')).text()
    const fonts = [...css.matchAll(/url\("?([^")]+\.woff2[^")]*)/g)].map((m) => m[1] as string)
    expect(fonts).toHaveLength(2)
    expect(fonts.some((file) => html.includes(`"/admin/jobs/assets/${file}"`))).toBe(true)
    for (const file of fonts)
      expect((await (await get(app, `/assets/${file}`)).text()).slice(0, 4)).toBe('wOF2')
    for (const name of ['index.ts', 'constructor', '..%2Findex.ts'])
      expect((await get(app, `/assets/${name}`)).status).toBe(404)
  })

  it('is built from the source in tools/jobs-dashboard', () => {
    const build = join(import.meta.dir, '../../../tools/jobs-dashboard/build.ts')
    const { exitCode, stderr } = Bun.spawnSync(['bun', build, '--check'], { stderr: 'pipe' })
    expect(stderr.toString()).toBe('')
    expect(exitCode).toBe(0)
  })

  it('opens under another prefix', async () => {
    const { app } = library({ password: PASSWORD, prefix: '/ops/work' })
    const at = (path: string) =>
      app.handle(new Request(`http://localhost${path}`, { headers: basic(PASSWORD) }))
    const html = await (await at('/ops/work')).text()
    expect(html).toContain('data-prefix="/ops/work"')
    expect(html).toContain('src="/ops/work/assets/app.js?v=')
    expect((await at('/ops/work/api/overview')).status).toBe(200)
    expect((await at('/admin/jobs')).status).toBe(404)
  })
})

describe('what it does', () => {
  it('lists a failed job without its payload, opens it redacted, runs it again and deletes it', async () => {
    const { app, fail } = library()
    const id = await fail()
    expect(await (await get(app, '/api/overview')).json()).toMatchObject({
      canChange: true,
      failedMessages: 2,
      jobs: [
        { name: 'daily-fines', cron: { expression: '0 6 * * *', lastRun: null } },
        { name: 'send-reminder', depth: { failed: 1 }, inspectable: true },
      ],
    })
    const day = (await (await get(app, '/api/history')).json()) as {
      points: number
      jobs: Record<string, { done: number[]; failed: number[] }>
    }
    expect(day.points).toBe(48)
    expect(Object.keys(day.jobs)).toEqual(['daily-fines', 'send-reminder'])
    expect(day.jobs['send-reminder']?.failed.at(-1)).toBe(1)
    expect(day.jobs['send-reminder']?.done.at(-1)).toBe(0)
    const list = await json(get(app, '/api/jobs?state=failed&job=send-reminder'))
    expect(list).toMatchObject({ more: false, jobs: [{ id, error: 'mail server answered 451' }] })
    expect(list.jobs[0]).not.toHaveProperty('payload')
    const detail = `/api/job?job=send-reminder&id=${id}`
    expect(await (await get(app, detail)).json()).toMatchObject({
      payload: { loanId: 'l-1', password: '[REDACTED]' },
    })

    const items = [{ job: 'send-reminder', id }]
    const change = async (action: string) =>
      (await post(app, '/api/jobs', { action, items })).json()
    expect(await change('retry')).toEqual({ changed: 1, missed: 0 })
    while ((await json(get(app, '/api/jobs?state=failed'))).jobs.length === 0) await Bun.sleep(2)
    expect(await change('remove')).toEqual({ changed: 1, missed: 0 })
    expect(await change('remove')).toEqual({ changed: 0, missed: 1 })
    expect((await get(app, detail)).status).toBe(404)
  })

  it('lists in pages, and searches what the page would show', async () => {
    const { app, fail } = library()
    for (let n = 0; n < 3; n++) await fail()
    while ((await json(get(app, '/api/jobs?state=failed'))).jobs.length < 3) await Bun.sleep(2)
    const list = async (query: string) => {
      const found = await json(get(app, `/api/jobs?state=failed&${query}`))
      return { ...found, jobs: found.jobs.length }
    }
    expect(await list('limit=2')).toEqual({ jobs: 2, more: true })
    expect(await list('limit=2&offset=2')).toEqual({ jobs: 1, more: false })
    // the error, the name and the payload, in any case
    for (const text of ['ANSWERED 451', 'send-rem', '"l-1"'])
      expect(await list(`search=${encodeURIComponent(text)}`)).toEqual({ jobs: 3, more: false })
    expect(await list('search=451&limit=2')).toEqual({ jobs: 2, more: true })
    expect(await list('search=451&limit=2&offset=2')).toEqual({ jobs: 1, more: false })
    // a redacted value cannot be guessed at
    expect(await list('search=hunter2')).toEqual({ jobs: 0, more: false })
    expect((await get(app, '/api/jobs?state=failed&limit=101')).status).toBe(400)
  })

  it('runs a cron', async () => {
    const { app, fined } = library()
    expect((await post(app, '/api/cron', { name: 'daily-fines' })).status).toBe(201)
    await Bun.sleep(20)
    expect(fined()).toBe(1)
    expect((await post(app, '/api/cron', { name: 'weekly-fines' })).status).toBe(404)
  })

  it('shows failed messages and sends them again', async () => {
    const { app, letters } = library()
    const found = await (await get(app, '/api/messages')).json()
    expect(found).toMatchObject({
      total: 2,
      messages: [{ source: 'outbox', payload: { loanId: 'l-a', token: '[REDACTED]' } }, {}],
    })
    const items = [
      { source: 'outbox', id: 'a' },
      { source: 'outbox', id: 'gone' },
    ]
    const res = await post(app, '/api/messages', { action: 'retry', items })
    expect(await res.json()).toEqual({ changed: 1, missed: 1 })
    expect([...letters.keys()]).toEqual(['b'])
  })

  it('leaves payloads out when told to', async () => {
    const { app, fail } = library({ password: PASSWORD, payloads: false })
    const id = await fail()
    for (const path of [`/api/job?job=send-reminder&id=${id}`, '/api/messages']) {
      const text = await (await get(app, path)).text()
      expect(text).toContain('"hidden":true')
      expect(text).not.toContain('loanId')
    }
    expect((await json(get(app, '/api/jobs?state=failed&search=loanId'))).jobs).toEqual([])
  })

  it('refuses a state or action it does not know', async () => {
    const { app } = library()
    expect((await get(app, '/api/jobs?state=lost')).status).toBe(400)
    const items = [{ job: 'send-reminder', id: '1' }]
    expect((await post(app, '/api/jobs', { action: 'explode', items })).status).toBe(400)
    expect((await post(app, '/api/jobs', { action: 'retry', items: [] })).status).toBe(400)
  })

  it('works in an app with tenants, without naming one', async () => {
    const app = createApp({ ...quiet, tenant: tenantFromHeader('x-tenant') })
      .use(job('renew', async () => {}))
      .use(jobsDashboard({ password: PASSWORD }))
    expect((await get(app)).status).toBe(200)
    expect((await get(app, '/api/overview')).status).toBe(200)
  })
})
