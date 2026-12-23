import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test'
import { createApp, errors, routes, t } from '../src'
import { ApiError, apiClient, apiProxy, isApiError, unwrap } from '../src/frontend'

const LoanError = errors({ ALREADY_BORROWED: [409, 'This book is on loan'] })

/** What the routes below look like in the file `tmn client` writes. */
interface Api {
  '~Routes': {
    loans: {
      get: Route<{ 200: { headers: Record<string, string>; at: string } }>
      post: Route<
        { 200: { bookId: string }; 409: { code: 'ALREADY_BORROWED'; message: string } },
        { bookId: string }
      >
      ':id': { delete: Route<{ 204: null }> }
      ticks: { get: Route<{ 200: AsyncGenerator<{ tick: number }, void, unknown> }> }
    }
  }
}
type Route<Response, Body = unknown> = {
  body: Body
  params: { id: string }
  query: unknown
  headers: unknown
  response: Response
}

const app = createApp({ logger: { level: 'silent' }, security: { rateLimit: false } })
  .use(
    routes('/loans', { public: true, errors: LoanError })
      .get('/', ({ request }) => ({
        headers: Object.fromEntries(request.headers),
        at: new Date(0),
      }))
      .post(
        '/',
        ({ body }) => {
          if (body.bookId === 'taken') throw LoanError.ALREADY_BORROWED()
          return body
        },
        { body: t.Object({ bookId: t.String({ minLength: 1 }) }) },
      )
      .delete('/:id', () => {}, { params: t.Object({ id: t.String() }) })
      .post('/cover', ({ body }) => ({ size: body.file.size }), {
        body: t.Object({ file: t.File() }),
      })
      .get('/ticks', async function* () {
        yield { tick: 1 }
        await Bun.sleep(150)
        yield { tick: 2 }
      })
      .get('/login', () => {
        const headers = new Headers({ location: 'https://accounts.example/login' })
        headers.append('set-cookie', 'a=1; Path=/; HttpOnly')
        headers.append('set-cookie', 'b=2; Path=/')
        return new Response(null, { status: 302, headers })
      }),
  )
  .use(routes('/api/auth', { public: true }).get('/session', () => ({ kept: true })))

let url = ''
beforeAll(() => {
  app.listen(0)
  url = `http://localhost:${app.server?.port}`
})
afterAll(async () => {
  await app.stop(true)
})

const env = { API_URL: process.env.API_URL, NODE_ENV: process.env.NODE_ENV }
afterEach(() => {
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  delete (globalThis as { window?: unknown }).window
})

const site = (path: string, init?: RequestInit) =>
  new Request(`https://library.example${path}`, init)

describe('apiProxy()', () => {
  it('takes the base off, and leaves the paths in keep as they are', async () => {
    const proxy = apiProxy({ url, keep: ['/api/auth'] })
    const res = await proxy(site('/api/loans?page=2'))
    expect(res.status).toBe(200)
    expect(await (await proxy(site('/api/auth/session'))).json()).toEqual({ kept: true })
    expect((await proxy(site('/api/authors'))).status).toBe(404)
  })

  it('tells the API which site was asked, and passes on the visitor but not the connection', async () => {
    const res = await apiProxy({ url, trustProxy: 1 })(
      site('/api/loans', {
        headers: {
          cookie: 'session=1',
          'x-forwarded-for': '203.0.113.7',
          connection: 'keep-alive, x-internal',
          'x-internal': 'yes',
        },
      }),
    )
    const { headers } = (await res.json()) as { headers: Record<string, string> }
    expect(headers).toMatchObject({
      cookie: 'session=1',
      'x-forwarded-for': '203.0.113.7',
      'x-forwarded-host': 'library.example',
      'x-forwarded-proto': 'https',
    })
    expect(headers['x-internal']).toBeUndefined()
    expect(headers.host).toBe(new URL(url).host)
  })

  describe('the visitor address', () => {
    const seen = async (
      proxy: ReturnType<typeof apiProxy>,
      sent: Record<string, string>,
      from?: Parameters<ReturnType<typeof apiProxy>>[1],
    ) => {
      const res = await proxy(site('/api/loans', { headers: sent }), from)
      return ((await res.json()) as { headers: Record<string, string> }).headers
    }
    const written = {
      'x-forwarded-for': '198.51.100.9',
      'x-real-ip': '198.51.100.9',
      forwarded: 'for=198.51.100.9',
    }

    it('is not what the visitor wrote: with no trusted proxy the headers are dropped', async () => {
      const headers = await seen(apiProxy({ url }), written)
      expect(headers['x-forwarded-for']).toBeUndefined()
      expect(headers['x-real-ip']).toBeUndefined()
      expect(headers.forwarded).toBeUndefined()
    })

    it('is the entry the trusted proxies wrote, and only that one', async () => {
      const sent = { 'x-forwarded-for': '198.51.100.9, 203.0.113.7, 10.0.0.2' }
      expect((await seen(apiProxy({ url, trustProxy: true }), sent))['x-forwarded-for']).toBe(
        '10.0.0.2',
      )
      expect((await seen(apiProxy({ url, trustProxy: 2 }), sent))['x-forwarded-for']).toBe(
        '203.0.113.7',
      )
      // fewer entries than proxies: nothing can be believed
      expect(
        (await seen(apiProxy({ url, trustProxy: 5 }), sent))['x-forwarded-for'],
      ).toBeUndefined()
    })

    it('reads TRUST_PROXY of the site, and refuses a value that is not a count', async () => {
      process.env.TRUST_PROXY = '1'
      try {
        expect((await seen(apiProxy({ url }), written))['x-forwarded-for']).toBe('198.51.100.9')
        expect(
          (await seen(apiProxy({ url, trustProxy: false }), written))['x-forwarded-for'],
        ).toBeUndefined()
        process.env.TRUST_PROXY = 'yes'
        await expect(seen(apiProxy({ url }), written)).rejects.toThrow('TRUST_PROXY')
      } finally {
        delete process.env.TRUST_PROXY
      }
    })

    it('is the address the kit gives, when no proxy wrote one', async () => {
      const proxy = apiProxy({ url })
      expect((await seen(proxy, written, { address: '2001:db8::7' }))['x-forwarded-for']).toBe(
        '2001:db8::7',
      )
      expect((await seen(proxy, {}, { address: () => '203.0.113.9' }))['x-forwarded-for']).toBe(
        '203.0.113.9',
      )
      // not an address, or a kit that cannot tell: never put in a header
      expect(
        (await seen(proxy, written, { address: '1.2.3.4, 5.6.7.8' }))['x-forwarded-for'],
      ).toBeUndefined()
      const unknown = () => {
        throw new Error('not available while prerendering')
      }
      expect((await seen(proxy, written, { address: unknown }))['x-forwarded-for']).toBeUndefined()
    })

    it("is the trusted proxy's entry before the kit's: behind a proxy the connection is the proxy", async () => {
      const proxy = apiProxy({ url, trustProxy: 1 })
      const kit = { address: '10.0.0.2' }
      expect((await seen(proxy, written, kit))['x-forwarded-for']).toBe('198.51.100.9')
      // reached without the proxy: the connection is the visitor's own
      expect((await seen(proxy, {}, kit))['x-forwarded-for']).toBe('10.0.0.2')
    })
  })

  it('sends bodies, and brings back redirects, every cookie and an empty answer', async () => {
    const proxy = apiProxy({ url })
    const form = new FormData()
    form.append('file', new File([new Uint8Array(200_000)], 'cover.png', { type: 'image/png' }))
    const upload = await proxy(site('/api/loans/cover', { method: 'POST', body: form }))
    expect(await upload.json()).toEqual({ size: 200_000 })

    const login = await proxy(site('/api/loans/login'))
    expect(login.status).toBe(302)
    expect(login.headers.get('location')).toBe('https://accounts.example/login')
    expect(login.headers.getSetCookie()).toHaveLength(2)

    const gone = await proxy(site('/api/loans/7', { method: 'DELETE' }))
    expect([gone.status, await gone.text()]).toEqual([204, ''])
  })

  it('streams an answer as it arrives', async () => {
    const res = await apiProxy({ url })(site('/api/loans/ticks'))
    const reader = (res.body as ReadableStream<Uint8Array>).getReader()
    const started = performance.now()
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('1')
    expect(performance.now() - started).toBeLessThan(120)
    await reader.cancel()
  })

  it('keeps the operational routes inside, however they are written', async () => {
    const proxy = apiProxy({ url })
    for (const path of [
      '/health',
      '/ready',
      '/metrics',
      '/heap/snapshot',
      '/%6detrics',
      '//metrics',
      '/a/../metrics',
    ])
      expect([path, (await proxy(site(`/api${path}`))).status]).toEqual([path, 404])
  })

  it('cannot be sent to another host by the path', async () => {
    const res = await apiProxy({ url })(site('/api//evil.example/loans'))
    expect(res.status).toBe(404)
  })

  it('answers 502 in the standard body when the API is away', async () => {
    const error = console.error
    const lines: unknown[][] = []
    console.error = (...line) => void lines.push(line)
    try {
      const res = await apiProxy({ url: 'http://localhost:1' })(
        site('/api/loans', { headers: { 'x-request-id': 'r-1' } }),
      )
      expect(res.status).toBe(502)
      expect(await res.json()).toMatchObject({ code: 'API_UNREACHABLE', requestId: 'r-1' })
      expect(String(lines[0]?.[0])).toContain('http://localhost:1')
    } finally {
      console.error = error
    }
  })

  it('reads API_URL, and in production will not guess', async () => {
    process.env.API_URL = url
    expect((await apiProxy()(site('/api/loans'))).status).toBe(200)
    delete process.env.API_URL
    expect((await apiProxy({ devUrl: url })(site('/api/loans'))).status).toBe(200)
    process.env.NODE_ENV = 'production'
    await expect(apiProxy({ devUrl: url })(site('/api/loans'))).rejects.toThrow('Set API_URL')
    process.env.API_URL = 'api:3000'
    await expect(apiProxy()(site('/api/loans'))).rejects.toThrow('http://')
  })

  it('refuses a base that is not a path', () => {
    expect(() => apiProxy({ base: 'https://api.example' })).toThrow("such as '/api'")
  })
})

describe('apiClient() on the server', () => {
  it('calls the API as the visitor, and passes on nothing else of the request', async () => {
    const request = site('/loans', {
      headers: {
        cookie: 'session=1',
        'accept-language': 'de',
        'x-secret': 'no',
        origin: 'https://x',
      },
    })
    for (const given of [
      request,
      request.headers,
      () => request,
      async () => request.headers,
      { Cookie: 'session=1', 'accept-language': 'de', 'x-secret': 'no', dnt: undefined },
    ]) {
      const { headers } = await unwrap(apiClient<Api>({ url, request: given }).loans.get())
      expect(headers).toMatchObject({ cookie: 'session=1', 'accept-language': 'de' })
      expect(headers['x-secret']).toBeUndefined()
      expect(headers.origin).toBeUndefined()
    }
  })

  it("sends the visitor's address only as a trusted proxy wrote it", async () => {
    const request = { 'x-forwarded-for': '198.51.100.9, 203.0.113.7' }
    const plain = await unwrap(apiClient<Api>({ url, request }).loans.get())
    expect(plain.headers['x-forwarded-for']).toBeUndefined()
    const trusted = await unwrap(apiClient<Api>({ url, request, trustProxy: 1 }).loans.get())
    expect(trusted.headers['x-forwarded-for']).toBe('203.0.113.7')
  })

  it('sends its own headers over those of the page', async () => {
    const api = apiClient<Api>({
      url,
      request: { authorization: 'Bearer page' },
      headers: () => ({ authorization: 'Bearer own' }),
    })
    expect((await unwrap(api.loans.get())).headers.authorization).toBe('Bearer own')
  })

  it('leaves dates as the strings they were sent as', async () => {
    const loan = await unwrap(apiClient<Api>({ url }).loans.get())
    expect(loan.at).toBe('1970-01-01T00:00:00.000Z')
  })
})

describe('apiClient() in the browser', () => {
  const calls: { url: string; init: RequestInit }[] = []
  const answer = (async (input: string, init: RequestInit) => {
    calls.push({ url: input, init })
    return Response.json({ headers: {}, at: '' })
  }) as unknown as typeof fetch

  it("calls the site's own /api, or the API itself with the cookies", async () => {
    ;(globalThis as { window?: unknown }).window = {}
    calls.length = 0
    const request = () => {
      throw new Error('there is no request in a browser')
    }
    await apiClient<Api>({ fetch: answer, request }).loans.get()
    await apiClient<Api>({ fetch: answer, base: 'https://api.library.example/' }).loans.get()
    expect(calls[0]?.url).toBe('/api/loans')
    expect(calls[0]?.init.credentials).toBeUndefined()
    expect(calls[1]?.url).toBe('https://api.library.example/loans')
    expect(calls[1]?.init.credentials).toBe('include')
  })
})

describe('unwrap()', () => {
  const api = () => apiClient<Api>({ url })

  it('gives the data, and null for an answer without a body', async () => {
    expect(await unwrap(api().loans.post({ bookId: 'b1' }))).toEqual({ bookId: 'b1' })
    expect(await unwrap(api().loans({ id: '7' }).delete())).toBeNull()
  })

  it("throws the API's error with its code, message and request id", async () => {
    const error = await unwrap(api().loans.post({ bookId: 'taken' })).catch((e) => e)
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({
      status: 409,
      code: 'ALREADY_BORROWED',
      message: 'This book is on loan',
      fields: [],
    })
    expect(error.requestId).not.toBe('')
    expect(isApiError(error, 'ALREADY_BORROWED')).toBe(true)
    expect(isApiError(error, 'NOT_FOUND')).toBe(false)
    // as a kit hands it from its server to the browser
    expect(isApiError(JSON.parse(JSON.stringify(error)), 'ALREADY_BORROWED')).toBe(true)
  })

  it('lists the fields that did not pass', async () => {
    const error = await unwrap(api().loans.post({ bookId: '' })).catch((e) => e)
    expect(error).toMatchObject({ status: 400, code: 'VALIDATION_FAILED' })
    expect(error.fields[0].path).toBe('bookId')
  })

  it('says so when the API could not be reached', async () => {
    const error = await unwrap(apiClient<Api>({ url: 'http://localhost:1' }).loans.get()).catch(
      (e) => e,
    )
    expect(error).toMatchObject({ status: 502, code: 'API_UNREACHABLE' })
    expect(error.cause).toBeInstanceOf(Error)
  })
})

it('types calls, answers and codes', () => {
  const never = async () => {
    const api = apiClient<Api>()
    const loan = await unwrap(api.loans.get())
    loan.at.slice(0, 10)
    // @ts-expect-error there is no such field
    loan.due
    // @ts-expect-error bookId must be a string
    await api.loans.post({ bookId: 1 })
    // @ts-expect-error there is no such route
    await api.members.get()
    const { error } = await api.loans.post({ bookId: 'b1' })
    if (error?.status === 409) {
      const code: 'ALREADY_BORROWED' = error.value.code
      return code
    }
  }
  expect(typeof never).toBe('function')
})
