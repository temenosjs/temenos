import { describe, expect, it } from 'bun:test'
import { http } from '../src/http'
import { scrubSecrets } from '../src/logger/redact'

describe('a client made with http.create({ baseUrl })', () => {
  const seen: string[] = []
  const server = Bun.serve({
    port: 0,
    fetch(request) {
      seen.push(new URL(request.url).pathname)
      return Response.json({ ok: true })
    },
  })
  const api = http.create({
    baseUrl: `http://127.0.0.1:${server.port}/v1`,
    headers: { 'x-api-key': 'library-key' },
  })

  it('calls below its base address', async () => {
    await api.get('/books/1')
    await api.get('books/2')
    await api.get(`http://127.0.0.1:${server.port}/v1/books/3`)
    expect(seen).toEqual(['/v1/books/1', '/v1/books/2', '/v1/books/3'])
  })

  it('refuses a path that names another host or climbs out of the base path', async () => {
    for (const path of [
      '//other.example/books',
      '///other.example/books',
      '/\\/other.example/books',
      '\\\\other.example/books',
      'http:\\\\other.example/books',
      ' http://other.example/books',
      '\thttp://other.example/books',
      '/../admin',
      '../../admin',
      '/books/%2e%2e/%2e%2e/admin',
    ]) {
      await expect(api.get(path)).rejects.toThrow(/leaves the client's baseUrl/)
    }
    expect(seen.some((path) => path.includes('admin'))).toBe(false)
  })

  it('keeps its own headers home when a full address names another origin', async () => {
    const got: Record<string, string | null> = {}
    const other = Bun.serve({
      port: 0,
      fetch(request) {
        got.key = request.headers.get('x-api-key')
        got.own = request.headers.get('x-call')
        return Response.json({ ok: true })
      },
    })
    await api.get(`http://localhost:${other.port}/books`, { headers: { 'x-call': '1' } })
    expect(got).toEqual({ key: null, own: '1' })
    other.stop(true)
    server.stop(true)
  })
})

describe('text cleaned for the log', () => {
  it('is cut at a fixed length, so a very long text costs no more than a short one', () => {
    const long = 'Key (a Key ('.repeat(50_000)
    const started = performance.now()
    const cleaned = scrubSecrets(long)
    expect(performance.now() - started).toBeLessThan(2_000)
    expect(cleaned.length).toBeLessThan(17_000)
    expect(cleaned).toContain('more characters not shown')
    expect(scrubSecrets('Key (email)=(ann@example.com) already exists')).not.toContain('ann@')
  })
})

describe('the service secret of a system in production', () => {
  it('is refused when it is an example value or an unfilled placeholder', async () => {
    const { checkServiceSecret } = await import('../src/services/registry')
    const before = { env: process.env.NODE_ENV, secret: process.env.SERVICE_SECRET }
    process.env.NODE_ENV = 'production'
    try {
      for (const value of [
        'one-long-random-secret-shared-by-the-system',
        'change-me-in-production-please!!',
        // biome-ignore lint/suspicious/noTemplateCurlyInString: the unfilled placeholder itself
        '${SERVICE_SECRET}-and-some-more-characters',
      ]) {
        process.env.SERVICE_SECRET = value
        expect(() => checkServiceSecret('loans')).toThrow(/example or an unfilled placeholder/)
      }
      process.env.SERVICE_SECRET = 'q8Zr1vT4mXw9LkP2sN6bYc3HdJ7fGa5U0eRtIoWxMnB='
      expect(() => checkServiceSecret('loans')).not.toThrow()
    } finally {
      if (before.env === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = before.env
      if (before.secret === undefined) delete process.env.SERVICE_SECRET
      else process.env.SERVICE_SECRET = before.secret
    }
  })
})

describe('database messages that quote a value', () => {
  it('lose the value in two more shapes', () => {
    expect(scrubSecrets('no operand in tsquery: "ann@example.com &"')).not.toContain('ann@')
    expect(scrubSecrets('JSON object does not contain key "card-4111"')).not.toContain('4111')
  })
})
