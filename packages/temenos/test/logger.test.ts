import { afterAll, beforeAll, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import { createApp, defineEnv, logger, routes, t } from '../src'
import { setAuthProvider } from '../src/auth/provider'
import { createLogger } from '../src/logger/logger'
import { redact } from '../src/logger/redact'
import { Email, Phone } from '../src/schemas'

// biome-ignore lint/suspicious/noExplicitAny: test helper reads arbitrary JSON
type Line = Record<string, any>

let spy: ReturnType<typeof spyOn>
beforeAll(() => {
  spy = spyOn(process.stdout, 'write').mockImplementation(() => true)
})
beforeEach(() => spy.mockClear())
afterAll(() => spy.mockRestore())

const lines = (): Line[] => spy.mock.calls.map((c: unknown[]) => JSON.parse(String(c[0])))
const hit = (
  app: { handle: (r: Request) => Response | Promise<Response> },
  path: string,
  init?: RequestInit,
) =>
  Promise.resolve(app.handle(new Request(`http://localhost${path}`, init))).then(async (r) => {
    await Bun.sleep(5) // the request line is written after the response
    return r
  })

describe('Logger', () => {
  const sink: string[] = []
  const make = (
    level: 'debug' | 'info' | 'warn' | 'error' | 'silent' = 'info',
    redactPaths: string[] = [],
    keys: string[] = [],
  ) =>
    createLogger({
      level,
      redact: redactPaths,
      flaggedKeys: () => new Set(keys),
      write: (l) => sink.push(l),
    })
  beforeEach(() => {
    sink.length = 0
  })

  it('writes one JSON line with level, time and msg', () => {
    make().info('loan created', { loanId: 12 })
    const line = JSON.parse(sink[0] as string)
    expect(line).toMatchObject({ level: 'info', msg: 'loan created', loanId: 12 })
    expect(new Date(line.time).toISOString()).toBe(line.time)
  })

  it('respects the level, and silent writes nothing', () => {
    const l = make('warn')
    l.debug('a')
    l.info('b')
    l.warn('c')
    l.error('d')
    expect(sink.map((s) => JSON.parse(s).msg)).toEqual(['c', 'd'])
    sink.length = 0
    make('silent').error('x')
    expect(sink).toEqual([])
  })

  it('child adds bindings to every line', () => {
    make().child({ module: 'loans' }).child({ job: 'remind' }).info('x', { a: 1 })
    expect(JSON.parse(sink[0] as string)).toMatchObject({ module: 'loans', job: 'remind', a: 1 })
  })

  it('logs errors with message, stack and cause', () => {
    make().error('failed', { err: new Error('boom', { cause: new Error('root') }) })
    const { err } = JSON.parse(sink[0] as string)
    expect(err.message).toBe('boom')
    expect(err.stack).toContain('boom')
    expect(err.cause.message).toBe('root')
  })

  it('does not choke on cycles, bigint, dates and deep objects', () => {
    const a: Record<string, unknown> = { n: 1n, at: new Date('2026-01-01T00:00:00Z') }
    a.self = a
    make().info('x', a)
    expect(JSON.parse(sink[0] as string)).toMatchObject({
      n: '1',
      at: '2026-01-01T00:00:00.000Z',
      self: '[Circular]',
    })
  })
})

describe('redaction', () => {
  const rules = (paths: string[] = [], keys: string[] = []) => ({ keys: new Set(keys), paths })

  it('always hides password, token, authorization and friends at any depth', () => {
    const out = redact(
      {
        a: { password: 'p', Authorization: 'Bearer x', list: [{ token: 't', ok: 1 }] },
        apiKey: 'k',
      },
      rules(),
    )
    expect(out).toEqual({
      a: {
        password: '[REDACTED]',
        Authorization: '[REDACTED]',
        list: [{ token: '[REDACTED]', ok: 1 }],
      },
      apiKey: '[REDACTED]',
    })
  })

  it('hides keys flagged in schemas, case-insensitively', () => {
    expect(redact({ Phone: '1', name: 'n' }, rules([], ['phone']))).toEqual({
      Phone: '[REDACTED]',
      name: 'n',
    })
  })

  it('a single configured name matches at any depth; a dotted path matches exactly; * is any key', () => {
    const value = {
      card: { number: '4111' },
      other: { number: '1' },
      deep: { x: { ssn: 's' } },
      pay: { a: { cvv: '1' }, b: { cvv: '2' } },
    }
    expect(redact(value, rules(['ssn', 'card.number', 'pay.*.cvv']))).toEqual({
      card: { number: '[REDACTED]' },
      other: { number: '1' },
      deep: { x: { ssn: '[REDACTED]' } },
      pay: { a: { cvv: '[REDACTED]' }, b: { cvv: '[REDACTED]' } },
    })
  })

  it('removes the value of a secret environment variable wherever it appears', () => {
    defineEnv(
      { TOKEN_SIGNING_KEY: t.String({ secret: true }) },
      { source: { TOKEN_SIGNING_KEY: 'super-secret-value' } },
    )
    expect(
      redact({ msg: 'failed with super-secret-value here', n: ['x super-secret-value'] }, rules()),
    ).toEqual({
      msg: 'failed with [REDACTED] here',
      n: ['x [REDACTED]'],
    })
  })

  it('does not mutate the input', () => {
    const input = { password: 'p', nested: { a: 1 } }
    redact(input, rules())
    expect(input.password).toBe('p')
  })
})

describe('in an app', () => {
  const Member = t.Object({
    name: t.String({ pii: true }),
    email: Email(),
    phone: Phone({ country: 'IN' }),
    nickname: t.String(),
    pin: t.String({ secret: true }),
  })
  const app = createApp({ logger: { level: 'info', redact: ['internalNote'] } }).use(
    routes('/members', { public: true })
      .post(
        '/',
        ({ body }) => {
          logger.info('member joined', { member: body, internalNote: 'x' })
          return { ok: true }
        },
        { body: Member },
      )
      .get('/:id', ({ params }) => {
        logger.child({ module: 'members' }).warn('looked up', { id: params.id })
        return 'x'
      }),
  )
  const body = {
    name: 'Ann Reader',
    email: 'ann@example.com',
    phone: '9876543210',
    nickname: 'annie',
    pin: '1234',
  }
  const post = () =>
    hit(app, '/members', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })

  it('hides fields flagged pii or secret in the route schemas (Email and Phone are pii by default)', async () => {
    await post()
    const line = lines().find((l) => l.msg === 'member joined') as Line
    expect(line.member).toEqual({
      name: '[REDACTED]',
      email: '[REDACTED]',
      phone: '[REDACTED]',
      nickname: 'annie',
      pin: '[REDACTED]',
    })
    expect(line.internalNote).toBe('[REDACTED]')
  })

  it('adds the request id to lines written inside the request', async () => {
    await hit(app, '/members/7', { headers: { 'x-request-id': 'req-5' } })
    const line = lines().find((l) => l.msg === 'looked up') as Line
    expect(line).toMatchObject({ level: 'warn', requestId: 'req-5', module: 'members', id: '7' })
  })

  it('writes one request line with method, path, route, status and duration', async () => {
    await hit(app, '/members/7?token=abc&x=1', { headers: { 'x-request-id': 'req-6' } })
    const line = lines().find((l) => l.msg === 'request') as Line
    expect(line).toMatchObject({
      level: 'info',
      requestId: 'req-6',
      method: 'GET',
      path: '/members/7',
      route: '/members/:id',
      status: 200,
    })
    expect(typeof line.durationMs).toBe('number')
    expect(JSON.stringify(line)).not.toContain('abc')
  })

  it('logs the status of error responses; 5xx at error level', async () => {
    const bad = createApp({ logger: { level: 'info' } }).use(
      routes('/x', { public: true }).get('/', () => {
        throw new Error('boom')
      }),
    )
    await hit(bad, '/x')
    await hit(bad, '/nowhere')
    const out = lines().filter((l) => l.msg === 'request')
    expect(out.map((l) => [l.status, l.level])).toEqual([
      [500, 'error'],
      [404, 'info'],
    ])
  })

  it('logs successful probes at debug, so a platform calling them every few seconds stays quiet', async () => {
    const probed = createApp({ logger: { level: 'info' } })
    await hit(probed, '/health')
    await hit(probed, '/ready')
    expect(lines().filter((l) => l.msg === 'request')).toEqual([])
    const verbose = createApp({ logger: { level: 'debug' } })
    await hit(verbose, '/health')
    expect(lines().find((l) => l.msg === 'request')).toMatchObject({
      level: 'debug',
      route: '/health',
      status: 200,
    })
  })

  it('adds the user id for a logged-in user', async () => {
    const authed = createApp({ logger: { level: 'info' } }).use(routes('/me').get('/', () => 'x'))
    setAuthProvider(authed, { getSession: () => ({ user: { id: 'u-42' } }) })
    await hit(authed, '/me')
    expect(lines().find((l) => l.msg === 'request')).toMatchObject({ userId: 'u-42', status: 200 })
  })

  it('each app logs with its own level and rules', async () => {
    const quiet = createApp({ logger: { level: 'error' } }).use(
      routes('/q', { public: true }).get('/', () => {
        logger.info('hidden')
        logger.error('shown')
        return 'x'
      }),
    )
    await hit(quiet, '/q')
    await hit(app, '/members/1')
    const msgs = lines().map((l) => l.msg)
    expect(msgs).toContain('shown')
    expect(msgs).not.toContain('hidden')
    expect(msgs).toContain('looked up') // the other app at 'info'
  })

  it('outside a request the logger still works at info, and a child follows the running app', async () => {
    const early = logger.child({ part: 'startup' })
    logger.info('boot')
    early.debug('not at info')
    expect(lines().map((l) => l.msg)).toEqual(['boot'])
    spy.mockClear()
    const quiet = createApp({ logger: { level: 'error' } }).use(
      routes('/q', { public: true }).get('/', () => {
        early.warn('skipped by the app level')
        return 'x'
      }),
    )
    await hit(quiet, '/q')
    expect(lines().map((l) => l.msg)).not.toContain('skipped by the app level')
  })
})

describe('timeouts', () => {
  it('logs a request cut short as 408 once, not as the late 200', async () => {
    const app = createApp({ logger: { level: 'info' } }).use(
      routes('/s', { public: true }).get(
        '/',
        async () => {
          await Bun.sleep(80)
          return 'late'
        },
        { timeout: '20ms' },
      ),
    )
    await hit(app, '/s', { headers: { 'x-request-id': 'req-t' } })
    await Bun.sleep(150)
    const out = lines().filter((l) => l.msg === 'request')
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ status: 408, level: 'warn', requestId: 'req-t', path: '/s' })
  })
})

describe('logger options', () => {
  it('is silent by default when NODE_ENV is test', async () => {
    const app = createApp().use(routes('/s', { public: true }).get('/', () => 'x'))
    await hit(app, '/s')
    expect(lines()).toEqual([])
  })

  it('rejects an unknown level or an empty redact entry with the fix', () => {
    expect(() => createApp({ logger: { level: 'verbose' as never } })).toThrow(
      "Use 'debug', 'info', 'warn', 'error' or 'silent'",
    )
    expect(() => createApp({ logger: { redact: [''] } })).toThrow('non-empty string')
  })
})
