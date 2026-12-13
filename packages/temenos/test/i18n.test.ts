import { describe, expect, it } from 'bun:test'
import {
  ConflictException,
  createApp,
  NotFoundException,
  routes,
  t,
  UnauthorizedException,
} from '../src'
import { TemenosConfigError } from '../src/errors/config-error'
import { parseAcceptLanguage } from '../src/i18n'

const catalogs = {
  hi: {
    NOT_FOUND: 'नहीं मिला',
    VALIDATION_FAILED: 'जाँच विफल',
    BOOK_UNAVAILABLE: '{title} अभी उपलब्ध नहीं है ({copies} प्रतियाँ)',
  },
  fr: { NOT_FOUND: 'Introuvable' },
  en: { UNAUTHORIZED: 'Please sign in' },
}

const build = (extra: Record<string, unknown> = {}) =>
  createApp({
    logger: { level: 'silent' },
    i18n: { default: 'en', locales: catalogs, ...extra },
  }).use(
    routes('/books', { public: true })
      .get('/missing', () => {
        throw new NotFoundException('Book not found')
      })
      .get('/taken', () => {
        throw new ConflictException('The book is out', {
          code: 'BOOK_UNAVAILABLE',
          details: { title: 'Dune', copies: 0, nested: { x: 1 } },
        })
      })
      .get('/custom', () => {
        throw new ConflictException('Overdue', { code: 'LOAN_OVERDUE' })
      })
      .get('/private', () => {
        throw new UnauthorizedException()
      })
      .post('/', () => ({ ok: true }), { body: t.Object({ title: t.String({ minLength: 1 }) }) }),
  )

const call = async (
  app: ReturnType<typeof build>,
  path: string,
  language?: string,
  init: RequestInit = {},
) => {
  const res = await app.handle(
    new Request(`http://localhost${path}`, {
      ...init,
      headers: { ...(language && { 'accept-language': language }), ...init.headers },
    }),
  )
  return { res, body: (await res.json()) as Record<string, unknown> }
}

describe('parseAcceptLanguage', () => {
  it('orders by q, keeps order on ties, ignores * and junk', () => {
    expect(parseAcceptLanguage('fr;q=0.5, hi-IN, en;q=0.8, *;q=0.1, x$y')).toEqual([
      'hi-in',
      'en',
      'fr',
    ])
    expect(parseAcceptLanguage('hi;q=0')).toEqual([])
    expect(parseAcceptLanguage(null)).toEqual([])
  })
})

describe('createApp({ i18n })', () => {
  it('translates the message by error code and marks the language', async () => {
    const { res, body } = await call(build(), '/books/missing', 'hi')
    expect(res.status).toBe(404)
    expect(body.message).toBe('नहीं मिला')
    expect(body.code).toBe('NOT_FOUND')
    expect(body.error).toBe('Not Found')
    expect(res.headers.get('content-language')).toBe('hi')
    expect(res.headers.get('vary')).toContain('Accept-Language')
  })

  it('fills {placeholders} from details that are plain values', async () => {
    const { body } = await call(build(), '/books/taken', 'hi')
    expect(body.message).toBe('Dune अभी उपलब्ध नहीं है (0 प्रतियाँ)')
    expect(body.details).toEqual({ title: 'Dune', copies: 0, nested: { x: 1 } })
  })

  it('a region falls back to its language; the best supported tag wins', async () => {
    const app = build()
    expect((await call(app, '/books/missing', 'fr-CA')).body.message).toBe('Introuvable')
    expect((await call(app, '/books/missing', 'de, fr;q=0.4, hi;q=0.9')).body.message).toBe(
      'नहीं मिला',
    )
  })

  it('an unsupported or missing language gets the default; the default catalog may rewrite messages', async () => {
    const app = build()
    const none = await call(app, '/books/missing')
    expect(none.body.message).toBe('Book not found')
    expect(none.res.headers.get('content-language')).toBe('en')
    expect((await call(app, '/books/missing', 'de')).body.message).toBe('Book not found')
    expect((await call(app, '/books/private', 'de')).body.message).toBe('Please sign in')
  })

  it('a code missing from the language falls back to the default catalog, then to the original', async () => {
    const app = build()
    expect((await call(app, '/books/private', 'hi')).body.message).toBe('Please sign in')
    expect((await call(app, '/books/custom', 'hi')).body.message).toBe('Overdue')
  })

  it('translates validation and not-found-route responses; field messages stay as they are', async () => {
    const app = build()
    const invalid = await call(app, '/books', 'hi', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '' }),
    })
    expect(invalid.res.status).toBe(400)
    expect(invalid.body.message).toBe('जाँच विफल')
    expect(invalid.body.code).toBe('VALIDATION_FAILED')
    expect(Array.isArray(invalid.body.fields)).toBe(true)
    expect((await call(app, '/nope', 'hi')).body.message).toBe('नहीं मिला')
  })

  it('resolve() can choose the language (a saved setting) and falls back to the header', async () => {
    const app = build({
      resolve: (request: Request) => request.headers.get('x-lang') ?? undefined,
    })
    expect(
      (await call(app, '/books/missing', 'fr', { headers: { 'x-lang': 'hi' } })).body.message,
    ).toBe('नहीं मिला')
    expect((await call(app, '/books/missing', 'fr')).body.message).toBe('Introuvable')
    const broken = build({
      resolve: () => {
        throw new Error('boom')
      },
    })
    expect((await call(broken, '/books/missing', 'hi')).body.message).toBe('नहीं मिला')
  })

  it('an app without i18n is unchanged, and sends no Content-Language', async () => {
    const plain = createApp({ logger: { level: 'silent' } }).use(
      routes('/b', { public: true }).get('/', () => {
        throw new NotFoundException('Book not found')
      }),
    )
    const { res, body } = await call(plain as never, '/b', 'hi')
    expect(body.message).toBe('Book not found')
    expect(res.headers.get('content-language')).toBeNull()
  })

  it('refuses bad options at startup', () => {
    const bad = (i18n: unknown) => () => createApp({ i18n: i18n as never })
    expect(bad({ default: 'english', locales: {} })).toThrow(TemenosConfigError)
    expect(bad({ default: 'en', locales: { 'h!': {} } })).toThrow(TemenosConfigError)
    expect(bad({ default: 'en', locales: { hi: { NOT_FOUND: '' } } })).toThrow(TemenosConfigError)
    expect(bad({ default: 'en', locales: { hi: { NOT_FOUND: 3 } } })).toThrow(TemenosConfigError)
  })
})

describe('the 408 timeout answer', () => {
  it('is translated too', async () => {
    const app = createApp({
      logger: { level: 'silent' },
      i18n: { default: 'en', locales: { hi: { REQUEST_TIMEOUT: 'समय समाप्त' } } },
    }).use(
      routes('/slow', { public: true }).get(
        '/',
        async () => {
          await Bun.sleep(300)
          return 'late'
        },
        { timeout: '50ms' },
      ),
    )
    const res = await app.handle(
      new Request('http://localhost/slow', { headers: { 'accept-language': 'hi' } }),
    )
    expect(res.status).toBe(408)
    expect(((await res.json()) as { message: string }).message).toBe('समय समाप्त')
    expect(res.headers.get('content-language')).toBe('hi')
  })
})
