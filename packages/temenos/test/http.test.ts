import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import {
  CircuitOpenError,
  circuitBreaker,
  createApp,
  HttpError,
  type HttpOptions,
  http,
  routes,
} from '../src'
import { TemenosConfigError } from '../src/errors/config-error'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON bodies
type Json = any
type Seen = { method: string; path: string; query: string; headers: Headers; body: string }

let server: ReturnType<typeof Bun.serve>
let base = ''
let seen: Seen[] = []
/** What the test server answers next; a function is asked for every request. */
let respond: (n: number, request: Request) => Response | Promise<Response> = () =>
  new Response('ok')

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      seen.push({
        method: request.method,
        path: url.pathname,
        query: url.search,
        headers: request.headers,
        body: await request.text(),
      })
      return respond(seen.length, request)
    },
  })
  base = `http://localhost:${server.port}`
})
afterAll(() => server.stop(true))
beforeEach(() => {
  seen = []
  respond = () => new Response('ok')
})

const fast: HttpOptions = { retry: { delay: '1ms', maxDelay: '5ms' } }

describe('http', () => {
  it('returns status, headers and the body as json, text and bytes', async () => {
    respond = () => Response.json({ title: 'Dune' }, { headers: { 'x-edition': '2' } })
    const res = await http.get(`${base}/books/1`)
    expect(res.status).toBe(200)
    expect(res.ok).toBe(true)
    expect(res.headers.get('x-edition')).toBe('2')
    expect(res.json()).toEqual({ title: 'Dune' })
    expect(res.text()).toBe('{"title":"Dune"}')
    expect(res.bytes().length).toBe(16)
    expect(res.url).toBe(`${base}/books/1`)
  })

  it('adds the query, leaving out undefined values, and sends json with its content type', async () => {
    await http.post(`${base}/loans`, {
      query: { member: 'm1', page: 2, active: true, skip: undefined },
      json: { book: 'Dune' },
    })
    const [call] = seen
    expect(call?.query).toBe('?member=m1&page=2&active=true')
    expect(call?.headers.get('content-type')).toBe('application/json')
    expect(JSON.parse(call?.body ?? '')).toEqual({ book: 'Dune' })
  })

  it('refuses json together with body, and a relative address with no base', async () => {
    await expect(http.post(`${base}/x`, { json: {}, body: 'x' })).rejects.toThrow('not both')
    await expect(http.get('/books')).rejects.toBeInstanceOf(TemenosConfigError)
  })

  it('forwards the request id inside a request, and sends none outside one', async () => {
    const app = createApp({ logger: { level: 'silent' } }).use(
      routes('/relay', { public: true }).get('/', async () => {
        await http.get(`${base}/inside`)
        return 'ok'
      }),
    )
    await http.get(`${base}/outside`) // first: a request's context stays set in this test's own flow
    await app.handle(
      new Request('http://localhost/relay', { headers: { 'x-request-id': 'req-77' } }),
    )
    expect(seen.find((s) => s.path === '/inside')?.headers.get('x-request-id')).toBe('req-77')
    expect(seen.find((s) => s.path === '/outside')?.headers.get('x-request-id')).toBeNull()
  })

  it('does not overwrite an x-request-id the caller set', async () => {
    await http.get(`${base}/x`, { headers: { 'x-request-id': 'mine' } })
    expect(seen[0]?.headers.get('x-request-id')).toBe('mine')
  })
})

describe('errors', () => {
  it('throws HttpError for a 4xx answer without retrying, with status, headers and body', async () => {
    respond = () =>
      new Response('{"error":"no such book"}', { status: 404, headers: { 'x-a': '1' } })
    const error = await http.get(`${base}/books/9`, fast).catch((e) => e)
    expect(error).toBeInstanceOf(HttpError)
    expect(error).toMatchObject({
      reason: 'status',
      status: 404,
      method: 'GET',
      body: '{"error":"no such book"}',
    })
    expect(error.headers.get('x-a')).toBe('1')
    expect(error.url).toBe(`${base}/books/9`)
    expect(seen.length).toBe(1)
  })

  it('returns the answer instead when throwOnError is false', async () => {
    respond = () => new Response('gone', { status: 410 })
    const res = await http.get(`${base}/x`, { throwOnError: false })
    expect(res.status).toBe(410)
    expect(res.ok).toBe(false)
    expect(res.text()).toBe('gone')
  })

  it('never puts the query string in an error or a log (it can hold tokens)', async () => {
    respond = () => new Response('', { status: 400 })
    const error = await http.get(`${base}/x`, { query: { token: 'secret-t' } }).catch((e) => e)
    expect(error.message).not.toContain('secret-t')
    expect(error.url).not.toContain('secret-t')
  })

  it('reports a failure to connect as reason network', async () => {
    const error = await http.get('http://localhost:1/x', { retry: false }).catch((e) => e)
    expect(error).toMatchObject({ reason: 'network', status: undefined })
  })

  it('reports a slow answer as reason timeout', async () => {
    respond = async () => {
      await Bun.sleep(200)
      return new Response('late')
    }
    const error = await http.get(`${base}/slow`, { timeout: '50ms', retry: false }).catch((e) => e)
    expect(error).toMatchObject({ reason: 'timeout' })
  })
})

describe('retries', () => {
  it('retries a GET on 503 until it works', async () => {
    respond = (n) => (n < 3 ? new Response('busy', { status: 503 }) : new Response('fine'))
    const res = await http.get(`${base}/x`, fast)
    expect(res.text()).toBe('fine')
    expect(seen.length).toBe(3)
  })

  it('gives up after the attempts and throws the last status', async () => {
    respond = () => new Response('busy', { status: 502 })
    const error = await http.get(`${base}/x`, fast).catch((e) => e)
    expect(error).toMatchObject({ status: 502 })
    expect(seen.length).toBe(3)
    seen = []
    await http
      .get(`${base}/x`, { retry: { attempts: 5, delay: '1ms', maxDelay: '2ms' } })
      .catch(() => {})
    expect(seen.length).toBe(5)
  })

  it('retries 429 and 408, not 500 or 400', async () => {
    for (const [status, calls] of [
      [429, 3],
      [408, 3],
      [500, 1],
      [400, 1],
    ] as const) {
      seen = []
      respond = () => new Response('', { status })
      await http.get(`${base}/x`, fast).catch(() => {})
      expect(seen.length).toBe(calls)
    }
  })

  it('retries a timeout and a refused connection', async () => {
    respond = async (n) => {
      if (n === 1) await Bun.sleep(200)
      return new Response('second try')
    }
    const res = await http.get(`${base}/x`, { timeout: '50ms', ...fast })
    expect(res.text()).toBe('second try')
    const error = await http.get('http://localhost:1/x', fast).catch((e) => e)
    expect(error.reason).toBe('network')
  })

  it('does not retry a POST or PATCH by default', async () => {
    respond = () => new Response('busy', { status: 503 })
    await http.post(`${base}/x`, { json: {} }).catch(() => {})
    await http.patch(`${base}/x`, { json: {} }).catch(() => {})
    expect(seen.length).toBe(2)
  })

  it('retries a POST that has an idempotencyKey, sending it as Idempotency-Key every time', async () => {
    respond = (n) => (n < 2 ? new Response('busy', { status: 503 }) : new Response('done'))
    const res = await http.post(`${base}/charges`, {
      ...fast,
      json: {},
      idempotencyKey: 'charge-1',
    })
    expect(res.text()).toBe('done')
    expect(seen.map((s) => s.headers.get('idempotency-key'))).toEqual(['charge-1', 'charge-1'])
  })

  it('retries a POST when retry is set explicitly, and never with retry false', async () => {
    respond = () => new Response('busy', { status: 503 })
    await http
      .post(`${base}/x`, { json: {}, retry: { attempts: 2, delay: '1ms', maxDelay: '2ms' } })
      .catch(() => {})
    expect(seen.length).toBe(2)
    seen = []
    await http.get(`${base}/x`, { retry: false }).catch(() => {})
    expect(seen.length).toBe(1)
  })

  it('waits for Retry-After, but never longer than maxDelay', async () => {
    respond = (n) =>
      n === 1
        ? new Response('', { status: 429, headers: { 'retry-after': '100' } })
        : new Response('ok')
    const started = Date.now()
    await http.get(`${base}/x`, { retry: { delay: '1ms', maxDelay: '80ms' } })
    const took = Date.now() - started
    expect(took).toBeGreaterThanOrEqual(70)
    expect(took).toBeLessThan(1000)
  })
})

describe('http.create', () => {
  it('joins the base address, merges headers and query, and lets a call override', async () => {
    const api = http.create({
      baseUrl: `${base}/v2/`,
      headers: { authorization: 'Bearer k', 'x-app': 'library' },
      query: { lang: 'en' },
    })
    await api.get('/books', { headers: { 'x-app': 'override' }, query: { page: 1 } })
    const [call] = seen
    expect(call?.path).toBe('/v2/books')
    expect(call?.query).toBe('?lang=en&page=1')
    expect(call?.headers.get('authorization')).toBe('Bearer k')
    expect(call?.headers.get('x-app')).toBe('override')
  })

  it('can be built on another client, and an absolute address ignores the base', async () => {
    const api = http.create({ baseUrl: `${base}/v2`, headers: { 'x-a': '1' } })
    const sub = api.create({ headers: { 'x-b': '2' } })
    await sub.get('books')
    await sub.get(`${base}/elsewhere`)
    expect(seen[0]?.path).toBe('/v2/books')
    expect(seen[0]?.headers.get('x-a')).toBe('1')
    expect(seen[0]?.headers.get('x-b')).toBe('2')
    expect(seen[1]?.path).toBe('/elsewhere')
  })

  it('has every method', async () => {
    const api = http.create({ baseUrl: base })
    await api.put('/a')
    await api.patch('/a')
    await api.delete('/a')
    await api.head('/a')
    expect(seen.map((s) => s.method)).toEqual(['PUT', 'PATCH', 'DELETE', 'HEAD'])
  })
})

describe('circuitBreaker', () => {
  const failing = () => {
    throw new Error('down')
  }

  it('opens after the failures and refuses calls at once, without calling the function', async () => {
    let calls = 0
    const guarded = circuitBreaker(
      () => {
        calls++
        return failing()
      },
      { name: 'gateway', failures: 3, resetAfter: '200ms' },
    )
    for (let i = 0; i < 3; i++) await expect(guarded()).rejects.toThrow('down')
    expect(guarded.state).toBe('open')
    const refused = await guarded().catch((e) => e)
    expect(refused).toBeInstanceOf(CircuitOpenError)
    expect(refused).toMatchObject({ status: 503, code: 'CIRCUIT_OPEN' })
    expect(refused.message).toContain("'gateway'")
    expect(refused.retryAfter).toBeGreaterThanOrEqual(1)
    expect(calls).toBe(3)
  })

  it('lets one trial call through after resetAfter: success closes, failure reopens', async () => {
    let ok = false
    const guarded = circuitBreaker(async () => (ok ? 'fine' : failing()), {
      failures: 1,
      resetAfter: '50ms',
    })
    await guarded().catch(() => {})
    expect(guarded.state).toBe('open')
    await Bun.sleep(70)
    await guarded().catch(() => {}) // the trial fails
    expect(guarded.state).toBe('open')
    await Bun.sleep(70)
    ok = true
    expect(await guarded()).toBe('fine')
    expect(guarded.state).toBe('closed')
    expect(await guarded()).toBe('fine')
  })

  it('refuses a second call while the trial call is running', async () => {
    let release: () => void = () => {}
    const slow = new Promise<void>((resolve) => {
      release = resolve
    })
    let first = true
    const guarded = circuitBreaker(
      async () => {
        if (first) {
          first = false
          throw new Error('down')
        }
        await slow
        return 'fine'
      },
      { failures: 1, resetAfter: '30ms' },
    )
    await guarded().catch(() => {})
    await Bun.sleep(50)
    const trial = guarded()
    await expect(guarded()).rejects.toBeInstanceOf(CircuitOpenError)
    release()
    expect(await trial).toBe('fine')
    expect(guarded.state).toBe('closed')
  })

  it('counts only failures inside the window', async () => {
    const guarded = circuitBreaker(failing, { failures: 2, within: '60ms', resetAfter: '1s' })
    await guarded().catch(() => {})
    await Bun.sleep(90)
    await guarded().catch(() => {})
    expect(guarded.state).toBe('closed') // the first failure aged out
    await guarded().catch(() => {})
    expect(guarded.state).toBe('open')
  })

  it('does not count a 4xx HttpError, but counts 5xx, 429 and timeouts; isFailure overrides', async () => {
    const make = (status?: number, reason: 'status' | 'timeout' = 'status') =>
      new HttpError({ reason, method: 'GET', url: 'http://x', ...(status && { status }) })
    const guarded = circuitBreaker(async (e: Error) => Promise.reject(e), { failures: 2 })
    await guarded(make(404)).catch(() => {})
    await guarded(make(400)).catch(() => {})
    expect(guarded.state).toBe('closed')
    await guarded(make(429)).catch(() => {})
    await guarded(make(undefined, 'timeout')).catch(() => {})
    expect(guarded.state).toBe('open')

    const custom = circuitBreaker(async (e: Error) => Promise.reject(e), {
      failures: 1,
      isFailure: (e) => (e as Error).message === 'count me',
    })
    await custom(new Error('ignore me')).catch(() => {})
    expect(custom.state).toBe('closed')
    await custom(new Error('count me')).catch(() => {})
    expect(custom.state).toBe('open')
  })

  it('reset() closes it, and passes arguments and results through', async () => {
    const guarded = circuitBreaker(async (a: number, b: number) => (a < 0 ? failing() : a + b), {
      failures: 1,
    })
    expect(await guarded(1, 2)).toBe(3)
    await guarded(-1, 0).catch(() => {})
    expect(guarded.state).toBe('open')
    guarded.reset()
    expect(guarded.state).toBe('closed')
    expect(await guarded(2, 2)).toBe(4)
  })

  it('rejects options that make no sense', () => {
    expect(() => circuitBreaker(failing, { failures: 0 })).toThrow(TemenosConfigError)
    expect(() => circuitBreaker(failing, { resetAfter: 0 })).toThrow('longer than zero')
  })

  it('guards http calls through the breaker option, shared by several calls', async () => {
    respond = () => new Response('busy', { status: 500 })
    const guard = circuitBreaker(async () => {}, {
      name: 'library-api',
      failures: 2,
      resetAfter: '1s',
    })
    const api = http.create({ baseUrl: base, breaker: guard as never, retry: false })
    await api.get('/a').catch(() => {})
    await api.post('/b', { json: {} }).catch(() => {})
    expect(guard.state).toBe('open')
    const refused = await api.get('/c').catch((e) => e)
    expect(refused).toBeInstanceOf(CircuitOpenError)
    expect(seen.length).toBe(2) // the third never left the process
  })

  it('an open circuit that reaches a client is a 503', async () => {
    const guarded = circuitBreaker(failing, { failures: 1, resetAfter: '5s' })
    await guarded().catch(() => {})
    const app = createApp({ logger: { level: 'silent' } }).use(
      routes('/pay', { public: true }).get('/', () => guarded()),
    )
    const res = await app.handle(new Request('http://localhost/pay'))
    expect(res.status).toBe(503)
    expect(((await res.json()) as Json).code).toBe('CIRCUIT_OPEN')
  })
})
