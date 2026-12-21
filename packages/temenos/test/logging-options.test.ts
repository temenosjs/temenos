import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import { createApp, definePlugin, type LogRecord, logger, routes, setLogLevel } from '../src'
import { createLogger } from '../src/logger/logger'
import { formatPretty } from '../src/logger/pretty'

// biome-ignore lint/suspicious/noExplicitAny: test helper reads arbitrary JSON
type Line = Record<string, any>

let spy: ReturnType<typeof spyOn>
beforeAll(() => {
  spy = spyOn(process.stdout, 'write').mockImplementation(() => true)
})
beforeEach(() => spy.mockClear())
afterAll(() => spy.mockRestore())

const raw = (): string[] => spy.mock.calls.map((c: unknown[]) => String(c[0]))
const lines = (): Line[] => raw().map((text) => JSON.parse(text))
const hit = (app: { handle: (r: Request) => Response | Promise<Response> }, path: string) =>
  Promise.resolve(app.handle(new Request(`http://localhost${path}`))).then(async (r) => {
    await Bun.sleep(5) // the request line is written after the response
    return r
  })

describe('levels for parts of the app', () => {
  const sink: string[] = []
  const make = (level: 'info' | 'warn', levels: Record<string, 'debug' | 'error'>) =>
    createLogger({
      level,
      levels,
      redact: [],
      flaggedKeys: () => new Set(),
      write: (l) => sink.push(l),
    })
  beforeEach(() => {
    sink.length = 0
  })

  it('a module, plugin or job with an entry follows it; the rest follow level', () => {
    const l = make('warn', { loans: 'debug', redis: 'error' })
    l.child({ module: 'loans' }).debug('loans debug')
    l.child({ plugin: 'redis' }).warn('redis warn')
    l.child({ module: 'members' }).info('members info')
    l.info('root info')
    l.warn('root warn')
    expect(sink.map((s) => JSON.parse(s).msg)).toEqual(['loans debug', 'root warn'])
  })

  it('the narrowest part wins: a job inside a module', () => {
    const l = make('info', { loans: 'error', 'send-reminders': 'debug' })
    l.child({ module: 'loans' }).child({ job: 'send-reminders' }).debug('job debug')
    l.child({ module: 'loans' }).info('module info')
    expect(sink.map((s) => JSON.parse(s).msg)).toEqual(['job debug'])
  })

  it('a part named like an Object property is not a level', () => {
    make('info', {}).child({ module: 'constructor' }).info('still written')
    expect(sink).toHaveLength(1)
  })

  it('createApp checks the levels', () => {
    expect(() => createApp({ logger: { levels: { loans: 'loud' as never } } })).toThrow(
      "levels: { 'loans': 'loud' }",
    )
  })
})

describe('setLogLevel', () => {
  it('changes the level of a running app, for all of it or one part, and returns the old one', async () => {
    const app = createApp({ logger: { level: 'warn', requests: false } }).use(
      routes('/x', { public: true }).get('/', () => {
        logger.info('app info')
        logger.child({ module: 'loans' }).debug('loans debug')
        return 'x'
      }),
    )
    await hit(app, '/x')
    expect(lines()).toEqual([])

    expect(setLogLevel(app, 'debug', 'loans')).toBe('warn')
    await hit(app, '/x')
    expect(lines().map((l) => l.msg)).toEqual(['loans debug'])

    spy.mockClear()
    expect(setLogLevel(app, 'info')).toBe('warn')
    await hit(app, '/x')
    expect(lines().map((l) => l.msg)).toEqual(['app info', 'loans debug'])
  })

  it('refuses something that is not an app or a level', () => {
    expect(() => setLogLevel({}, 'debug')).toThrow('pass the app made by createApp()')
    expect(() => setLogLevel(createApp(), 'loud' as never)).toThrow("'loud' is not a log level")
  })
})

describe('LOG_LEVEL and LOG_FORMAT', () => {
  const saved = { level: process.env.LOG_LEVEL, format: process.env.LOG_FORMAT }
  afterEach(() => {
    for (const [key, value] of [
      ['LOG_LEVEL', saved.level],
      ['LOG_FORMAT', saved.format],
    ] as const) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })

  it('LOG_LEVEL sets the level when createApp does not', async () => {
    process.env.LOG_LEVEL = 'info'
    const app = createApp({ logger: { requests: false } }).use(
      routes('/x', { public: true }).get('/', () => {
        logger.info('from env')
        return 'x'
      }),
    )
    await hit(app, '/x')
    expect(lines().map((l) => l.msg)).toEqual(['from env'])
  })

  it('a wrong LOG_LEVEL or LOG_FORMAT names the variable', () => {
    process.env.LOG_LEVEL = 'loud'
    expect(() => createApp()).toThrow("LOG_LEVEL: 'loud' is not a log level")
    delete process.env.LOG_LEVEL
    process.env.LOG_FORMAT = 'xml'
    expect(() => createApp()).toThrow("LOG_FORMAT: 'xml' is not a log format")
  })

  it("LOG_FORMAT=pretty writes readable lines; JSON otherwise (stdout here isn't a terminal)", async () => {
    process.env.LOG_FORMAT = 'pretty'
    const app = createApp({ logger: { level: 'info' } }).use(
      routes('/books', { public: true }).get('/:id', () => 'x'),
    )
    await hit(app, '/books/12')
    const [line] = raw()
    expect(line).toMatch(
      /^\d\d:\d\d:\d\d\.\d{3} INFO {2}GET \/books\/12 200 [\d.]+ms {2}requestId=/,
    )
    expect(line).toContain('route=/books/:id')
  })
})

describe('the pretty format', () => {
  const at = '2026-12-21T09:41:02.123Z'
  const record = (fields: Partial<LogRecord> & Record<string, unknown>): LogRecord => ({
    level: 'info',
    time: at,
    msg: 'loan created',
    ...fields,
  })

  it('time, level, message, then the fields as key=value', () => {
    expect(formatPretty(record({ loanId: 12, title: 'Dune Messiah', member: { id: 'm1' } }))).toBe(
      '09:41:02.123 INFO  loan created  loanId=12  title="Dune Messiah"  member={"id":"m1"}',
    )
  })

  it('a request line reads method, path, status, duration; the route only when it differs', () => {
    const line = formatPretty(
      record({
        msg: 'request',
        level: 'warn',
        method: 'GET',
        path: '/books',
        route: '/books',
        status: 200,
        durationMs: 812.5,
        slow: true,
      }),
    )
    expect(line).toBe('09:41:02.123 WARN  GET /books 200 812.5ms  slow=true')
  })

  it("an error's stack and cause follow under the line", () => {
    const err = { name: 'Error', message: 'boom', stack: 'Error: boom\n    at fine (a.ts:1:1)' }
    const line = formatPretty(
      record({
        level: 'error',
        msg: 'fine failed',
        err: { ...err, cause: { name: 'Error', message: 'root', stack: 'Error: root' } },
      }),
    )
    expect(line.split('\n')).toEqual([
      '09:41:02.123 ERROR fine failed  err=boom',
      '    Error: boom',
      '      at fine (a.ts:1:1)',
      '    caused by:',
      '    Error: root',
    ])
  })
})

describe('request lines', () => {
  const app = (requests: Parameters<typeof createApp>[0] extends infer O ? O : never) =>
    createApp(requests).use(
      routes('/r', { public: true })
        .get('/fast', () => 'x')
        .get('/slow', async () => {
          await Bun.sleep(30)
          return 'x'
        })
        .get('/bad', ({ set }) => {
          set.status = 404
          return 'no'
        }),
    )

  it('requests: false writes none, but the app still logs', async () => {
    const quiet = createApp({ logger: { level: 'info', requests: false } }).use(
      routes('/x', { public: true }).get('/', () => {
        logger.info('inside')
        return 'x'
      }),
    )
    await hit(quiet, '/x')
    expect(lines().map((l) => l.msg)).toEqual(['inside'])
  })

  it('sampleRate 0 drops successful requests and keeps failures', async () => {
    const sampled = app({ logger: { level: 'info', requests: { sampleRate: 0 } } })
    await hit(sampled, '/r/fast')
    await hit(sampled, '/r/bad')
    expect(lines().map((l) => [l.path, l.status])).toEqual([['/r/bad', 404]])
  })

  it('slowMs writes slower requests at warn with slow: true, even when sampled out', async () => {
    const watched = app({ logger: { level: 'info', requests: { sampleRate: 0, slowMs: 20 } } })
    await hit(watched, '/r/fast')
    await hit(watched, '/r/slow')
    expect(lines()).toEqual([
      expect.objectContaining({ level: 'warn', path: '/r/slow', status: 200, slow: true }),
    ])
  })

  it('checks the options', () => {
    expect(() => createApp({ logger: { requests: { sampleRate: 2 } } })).toThrow(
      'a number from 0 to 1',
    )
    expect(() => createApp({ logger: { requests: { slowMs: -1 } } })).toThrow('milliseconds')
  })
})

describe('plugin onLog', () => {
  it('gets every line written, after levels and redaction; a throwing sink is ignored', async () => {
    const seen: LogRecord[] = []
    const shipper = definePlugin({
      name: 'shipper',
      setup: ({ onLog }) => onLog((record) => void seen.push(record)),
    })
    const broken = definePlugin({
      name: 'broken',
      setup: ({ onLog }) =>
        onLog(() => {
          throw new Error('collector down')
        }),
    })
    const app = createApp({ logger: { level: 'info' } })
      .use(shipper())
      .use(broken())
      .use(
        routes('/x', { public: true }).get('/', () => {
          logger.debug('too low')
          logger.info('shipped', { password: 'hunter22' })
          return 'x'
        }),
      )
    await hit(app, '/x')
    expect(seen.map((r) => r.msg)).toEqual(['shipped', 'request'])
    expect(seen[0]).toMatchObject({ level: 'info', password: '[REDACTED]' })
    expect(typeof seen[0]?.requestId).toBe('string')
    // the line itself is still written
    expect(lines().map((l) => l.msg)).toEqual(['shipped', 'request'])
  })
})
