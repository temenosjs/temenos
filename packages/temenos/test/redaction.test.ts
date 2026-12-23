import { afterAll, beforeAll, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import { createApp, defineEnv, definePlugin, ErrorTracker, routes, t } from '../src'
import { isHiddenKey, redact, sanitizeError } from '../src/logger/redact'

// biome-ignore lint/suspicious/noExplicitAny: test helper reads arbitrary JSON
type Line = Record<string, any>

let spy: ReturnType<typeof spyOn>
beforeAll(() => {
  spy = spyOn(process.stdout, 'write').mockImplementation(() => true)
})
beforeEach(() => spy.mockClear())
afterAll(() => spy.mockRestore())
const lines = (): Line[] => spy.mock.calls.map((c: unknown[]) => JSON.parse(String(c[0])))
const hit = async (
  app: { handle: (r: Request) => Response | Promise<Response> },
  path: string,
  init?: RequestInit,
) => {
  const r = await app.handle(new Request(`http://localhost${path}`, init))
  await Bun.sleep(10)
  return r
}
const rules = { keys: new Set<string>(), paths: [] as string[] }

describe('names flagged later', () => {
  it('are hidden from then on, though the name was logged before', () => {
    const later = { keys: new Set<string>(), paths: [] as string[] }
    expect(redact({ shelf: 'A1' }, later)).toEqual({ shelf: 'A1' })
    later.keys.add('shelf')
    expect(redact({ shelf: 'A1' }, later)).toEqual({ shelf: '[REDACTED]' })
    expect(redact({ shelf: 'A1' }, { ...later, keys: new Set<string>() })).toEqual({ shelf: 'A1' })
  })
})

describe('built-in names', () => {
  it('hides credentials however the name is written: case, dashes and underscores do not matter', () => {
    const input = {
      'Set-Cookie': 'sid=1',
      'Proxy-Authorization': 'Basic x',
      'X-API-Key': 'k',
      access_token: 'a',
      refresh_token: 'r',
      id_token: 'i',
      'x-csrf-token': 'c',
      client_secret: 's',
      PRIVATE_KEY: 'p',
      Cookie: 'sid=1',
      title: 'Dune',
    }
    const out = redact(input, rules) as Record<string, unknown>
    for (const key of Object.keys(input)) {
      expect(out[key]).toBe(key === 'title' ? 'Dune' : '[REDACTED]')
    }
  })

  it('does not hide names that only contain one of them', () => {
    const out = redact({ tokens: 3, cookies: 'oat', secretary: 'Ann' }, rules)
    expect(out).toEqual({ tokens: 3, cookies: 'oat', secretary: 'Ann' })
  })

  it('shows a value the way it writes itself as JSON, and still hides credentials in it', () => {
    const self = {
      toJSON() {
        return self
      },
    }
    const input = {
      site: new URL('https://library.example.com/books'),
      member: { toJSON: () => ({ id: 7, password: 'p' }) },
      broken: {
        name: 'Emma',
        toJSON: () => {
          throw new Error('no')
        },
      },
      self,
    }
    expect(redact(input, rules)).toMatchObject({
      site: 'https://library.example.com/books',
      member: { id: 7, password: '[REDACTED]' },
      broken: { name: 'Emma' },
      self: '[Circular]',
    })
  })

  it('answers isHiddenKey for built-in, flagged and configured names', () => {
    const r = { keys: new Set(['pin']), paths: ['internalNote'] }
    expect(isHiddenKey('X-Api-Key', r)).toBe(true)
    expect(isHiddenKey('PIN', r)).toBe(true)
    expect(isHiddenKey('internalnote', r)).toBe(true)
    expect(isHiddenKey('title', r)).toBe(false)
  })
})

describe('sanitizeError', () => {
  it('removes secret values from the message, stack and cause, and keeps the class', () => {
    defineEnv(
      { LEDGER_KEY: t.String({ secret: true }) },
      { source: { LEDGER_KEY: 'ledger-secret-9' } },
    )
    class LedgerError extends Error {
      status = 502
      constructor(message: string, options?: ErrorOptions) {
        super(message, options)
        this.name = 'LedgerError'
      }
    }
    const original = new LedgerError('call with ledger-secret-9 failed', {
      cause: new Error('upstream said ledger-secret-9'),
    })
    const clean = sanitizeError(original)
    expect(clean).toBeInstanceOf(LedgerError)
    expect(clean.name).toBe('LedgerError')
    expect(clean.message).toBe('call with [REDACTED] failed')
    expect(clean.stack).not.toContain('ledger-secret-9')
    expect((clean.cause as Error).message).toBe('upstream said [REDACTED]')
    expect((clean as LedgerError).status).toBe(502)
    expect(original.message).toContain('ledger-secret-9') // the original is untouched
  })

  it('removes the row values Postgres puts in its messages', () => {
    const unique = sanitizeError(
      new Error(
        'duplicate key value violates unique constraint "members_email_key": Key (email)=(ann@example.com) already exists.',
      ),
    )
    expect(unique.message).toContain('Key (email)=([REDACTED]) already exists')
    expect(unique.message).not.toContain('ann@example.com')
    const notNull = sanitizeError(
      new Error(
        'null value in column "phone" violates not-null constraint. Failing row contains (7, Ann Reader, null).',
      ),
    )
    expect(notNull.message).toContain('Failing row contains ([REDACTED])')
    expect(notNull.message).not.toContain('Ann Reader')
  })

  it('also cleans these from log lines', () => {
    const out = redact(
      { err: new Error('Key (email)=(ann@example.com) already exists.') },
      rules,
    ) as {
      err: { message: string }
    }
    expect(out.err.message).not.toContain('ann@example.com')
  })
})

describe('what an error tracker receives', () => {
  it('is a cleaned copy: no secret values, and the context has only ids', async () => {
    defineEnv(
      { MAILER_KEY: t.String({ secret: true }) },
      { source: { MAILER_KEY: 'mailer-secret-7' } },
    )
    const captured: { error: Error; context: Record<string, unknown> | undefined }[] = []
    const tracker = definePlugin({
      name: 'test-tracker',
      provides: ErrorTracker,
      setup: ({ provide }) =>
        provide(ErrorTracker, {
          capture: (error, context) => void captured.push({ error: error as Error, context }),
        }),
    })
    const app = createApp({ logger: { level: 'silent' } })
      .use(tracker())
      .use(
        routes('/loans', { public: true }).get('/', () => {
          throw new Error(
            'mail failed using mailer-secret-7; Key (email)=(ann@example.com) already exists',
          )
        }),
      )
    expect((await hit(app, '/loans')).status).toBe(500)
    const [only] = captured
    expect(only?.error.message).toBe(
      'mail failed using [REDACTED]; Key (email)=([REDACTED]) already exists',
    )
    expect(Object.keys(only?.context ?? {}).sort()).toEqual(['requestId', 'status', 'userId'])
  })
})

describe('the request line', () => {
  const app = createApp({ logger: { level: 'info', redact: ['reference'] } }).use(
    routes('/members', { public: true })
      .get('/reset/:token', () => 'ok')
      .get('/loans/:reference/items/:id', () => 'ok', {
        params: t.Object({ reference: t.String(), id: t.String() }),
      })
      .get('/:id', () => 'ok'),
  )

  it('hides the value of a route parameter named like a credential', async () => {
    await hit(app, '/members/reset/abc123secret')
    const line = lines().find((l) => l.msg === 'request') as Line
    expect(line.path).toBe('/members/reset/[REDACTED]')
    expect(line.route).toBe('/members/reset/:token')
    expect(JSON.stringify(line)).not.toContain('abc123secret')
  })

  it('hides a parameter the app configured to redact, and leaves the others', async () => {
    await hit(app, '/members/loans/REF-9/items/4')
    const line = lines().find((l) => l.msg === 'request') as Line
    expect(line.path).toBe('/members/loans/[REDACTED]/items/4')
  })

  it('leaves ordinary parameters alone, and never logs the query string or headers', async () => {
    await hit(app, '/members/7?token=qs-secret', {
      headers: { authorization: 'Bearer header-secret', cookie: 'sid=cookie-secret' },
    })
    const text = JSON.stringify(lines())
    expect(text).toContain('"path":"/members/7"')
    for (const secret of ['qs-secret', 'header-secret', 'cookie-secret']) {
      expect(text).not.toContain(secret)
    }
  })
})

describe('headers that reach a log line', () => {
  it('are hidden when a handler logs them', async () => {
    const { logger } = await import('../src')
    const app = createApp({ logger: { level: 'info' } }).use(
      routes('/x', { public: true }).get('/', ({ request }) => {
        logger.info('incoming', { headers: Object.fromEntries(request.headers) })
        return 'ok'
      }),
    )
    await hit(app, '/x', {
      headers: {
        authorization: 'Bearer abc',
        cookie: 'sid=1',
        'x-api-key': 'k',
        accept: 'text/plain',
      },
    })
    const line = lines().find((l) => l.msg === 'incoming') as Line
    expect(line.headers.authorization).toBe('[REDACTED]')
    expect(line.headers.cookie).toBe('[REDACTED]')
    expect(line.headers['x-api-key']).toBe('[REDACTED]')
    expect(line.headers.accept).toBe('text/plain')
  })
})
