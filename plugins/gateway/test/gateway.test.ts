// MICROSERVICES §8 / M6: the gateway in front of a fixture system, run in one process with
// testSystem: routing with the prefix taken off, the user checked once and passed on, internal and
// operational routes closed, rate limits, a merged API reference, and failures of a service.
import { afterEach, describe, expect, it } from 'bun:test'
import {
  Auth,
  createApp,
  currentUser,
  defineChannel,
  definePlugin,
  errors,
  realtime,
  routes,
  t,
} from 'temenos'
import { callerService, forwarder, service } from 'temenos/services'
import { testSystem } from 'temenos/testing'
import { gateway } from '../src'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON bodies
type Json = any

const BookError = errors({ NOT_FOUND: [404, 'No such book'] })
const Book = t.Object({ id: t.String(), title: t.String() })

function catalogApp() {
  return createApp({ service: { name: 'catalog' }, logger: { level: 'silent' } })
    .use(
      routes('/books', { errors: BookError, public: true })
        .get(
          '/:id',
          ({ params }) => {
            if (params.id !== 'b1') throw BookError.NOT_FOUND()
            return { id: 'b1', title: 'The Left Hand of Darkness' }
          },
          { response: Book },
        )
        .get('/whoami/me', ({ request }) => ({
          user: currentUser()?.id ?? null,
          caller: callerService(),
          authorization: request.headers.get('authorization'),
          query: new URL(request.url).search,
        })),
    )
    .use(
      routes('/internal/books', { internal: true }).post('/:id/reserve', ({ params, user }) => ({
        bookId: params.id,
        reservedFor: user?.id ?? null,
      })),
    )
}
type CatalogApp = ReturnType<typeof catalogApp>
const catalog = service<CatalogApp>('catalog', { timeout: '200ms', retry: false, breaker: false })

function loansApp() {
  return createApp({ service: { name: 'loans' }, logger: { level: 'silent' } }).use(
    routes('/loans').post(
      '/',
      async ({ body, user }) => {
        const { data, error } = await catalog.internal.books({ id: body.bookId }).reserve.post()
        if (error) throw error
        return { memberId: user.id, reservedFor: data.reservedFor }
      },
      { body: t.Object({ bookId: t.String() }) },
    ),
  )
}

function gatewayApp(options: Partial<Parameters<typeof gateway>[0]> = {}) {
  return createApp({ service: { name: 'gateway' }, logger: { level: 'silent' } }).use(
    gateway({
      routes: {
        '/catalog': { service: 'catalog', timeout: '200ms', retry: false },
        '/loans/*': 'loans',
      },
      ...options,
    }),
  )
}

const stops: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop()
})

async function system(options: Partial<Parameters<typeof gateway>[0]> = {}) {
  const s = testSystem({
    gateway: gatewayApp(options),
    catalog: catalogApp(),
    loans: loansApp(),
  })
  stops.push(() => s.stop())
  await s.ready()
  return s
}

const json = async (response: Response) => ({
  status: response.status,
  body: (await response.json()) as Json,
})

describe('routing', () => {
  it('sends each prefix to its service, without the prefix, with the query', async () => {
    const s = await system()
    expect(await json(await s.gateway.request('/catalog/books/b1'))).toEqual({
      status: 200,
      body: { id: 'b1', title: 'The Left Hand of Darkness' },
    })
    const missing = await json(await s.gateway.request('/catalog/books/nope'))
    expect(missing.status).toBe(404)
    expect(missing.body.code).toBe('NOT_FOUND')
    const who = await json(await s.gateway.request('/catalog/books/whoami/me?page=2'))
    expect(who.body.query).toBe('?page=2')
    expect((await s.gateway.request('/nowhere')).status).toBe(404)
  })

  it('passes a body on, and the user on to the next service', async () => {
    const s = await system()
    const res = await s.gateway.request('/loans/loans', {
      method: 'POST',
      user: 'm1',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ bookId: 'b1' }),
    })
    expect(await json(res)).toEqual({ status: 201, body: { memberId: 'm1', reservedFor: 'm1' } })
  })
})

describe('auth at the edge', () => {
  it('checks the user once and passes it on; the credentials themselves stay at the edge', async () => {
    const s = await system()
    const who = await json(
      await s.gateway.request('/catalog/books/whoami/me', {
        user: 'm3',
        headers: { authorization: 'Bearer secret-token' },
      }),
    )
    // the user came in the service token; the call counts as an outside one (no calling service)
    expect(who.body).toMatchObject({ user: 'm3', caller: null, authorization: null })
  })

  it("'pass' sends the credentials on unchanged", async () => {
    const s = await system({ auth: 'pass' })
    const who = await json(
      await s.gateway.request('/catalog/books/whoami/me', {
        headers: { authorization: 'Bearer secret-token' },
      }),
    )
    expect(who.body.authorization).toBe('Bearer secret-token')
  })

  it('closes them also behind doubled slashes or an encoded name (ADR-197)', async () => {
    const s = await system()
    for (const path of [
      '/catalog//metrics',
      '/catalog///internal/books/b1/reserve',
      '/catalog//health',
      '/catalog/%6detrics',
      '/catalog//%69nternal/books/b1/reserve',
    ]) {
      const res = await s.gateway.request(path, {
        method: path.includes('reserve') ? 'POST' : 'GET',
      })
      // answered by the gateway itself: the service was never asked
      expect([path, res.status, ((await res.json()) as { message: string }).message]).toEqual([
        path,
        404,
        `No route ${path}`,
      ])
    }
  })

  it('never reaches internal or operational routes', async () => {
    const s = await system()
    for (const path of [
      '/catalog/internal/books/b1/reserve',
      '/catalog/health',
      '/catalog/ready',
      '/catalog/metrics',
      '/catalog/heap/snapshot',
      '/catalog/docs/json',
    ]) {
      const res = await s.gateway.request(path, {
        method: path.includes('reserve') ? 'POST' : 'GET',
      })
      expect([path, res.status]).toEqual([path, 404])
    }
    // and a forwarded call refused by the service itself, whatever the path
    const forward = forwarder('catalog')
    const refused = await forward(
      new Request('http://x/internal/books/b1/reserve', { method: 'POST' }),
      '/internal/books/b1/reserve',
    )
    expect(refused.status).toBe(401)
    expect(((await refused.json()) as Json).code).toBe('SERVICE_TOKEN_REQUIRED')
  })
})

describe('limits and failures', () => {
  it('limits calls through the gateway', async () => {
    const s = await system({ rateLimit: { max: 2, per: '1m' } })
    const statuses = []
    for (let i = 0; i < 3; i++) statuses.push((await s.gateway.request('/catalog/books/b1')).status)
    expect(statuses).toEqual([200, 200, 429])
  })

  it('answers 503 when a service is down and 503 when it is too slow', async () => {
    const s = await system()
    s.faults.down('catalog')
    const down = await json(await s.gateway.request('/catalog/books/b1'))
    expect(down.status).toBe(503)
    expect(down.body.code).toBe('SERVICE_UNAVAILABLE')
    s.faults.slow('catalog', '1s')
    const slow = await json(await s.gateway.request('/catalog/books/b1'))
    expect(slow.status).toBe(504)
    expect(slow.body.code).toBe('SERVICE_TIMEOUT')
  })
})

describe('the API reference', () => {
  it("shows every service's routes under its prefix, without internal routes", async () => {
    const s = await system()
    const doc = (await (await s.gateway.request('/docs/json')).json()) as Json
    const paths = Object.keys(doc.paths)
    expect(paths).toContain('/catalog/books/{id}')
    expect(paths).toContain('/loans/loans')
    expect(paths.some((p) => p.includes('internal'))).toBe(false)
    expect(paths.some((p) => p.includes('*'))).toBe(false)
    const op = doc.paths['/catalog/books/{id}'].get
    expect(op.tags[0]).toStartWith('catalog')
  })

  it('still loads when a service cannot be read, and says which', async () => {
    const s = await system()
    s.faults.down('loans')
    const doc = (await (await s.gateway.request('/docs/json')).json()) as Json
    expect(Object.keys(doc.paths)).toContain('/catalog/books/{id}')
    expect(JSON.stringify(doc.tags)).toContain('loans')
  })
})

describe('options', () => {
  it('refuses routes that are not paths, and a missing service', () => {
    expect(() => gateway({ routes: {} })).toThrow(/at least one route/)
    expect(() => gateway({ routes: { catalog: 'catalog' } })).toThrow(/must be a path/)
    expect(() => gateway({ routes: { '/a': 'x', '/a/*': 'y' } })).toThrow(/given twice/)
    expect(() => gateway({ routes: { '/a': 'catalog' }, auth: 'trust' as never })).toThrow(
      /'verify' or 'pass'/,
    )
  })
})

describe('event streams through the gateway', () => {
  const bookUpdates = defineChannel('book-updates', t.Object({ bookId: t.String() }))
  const opened: string[] = []
  const closed: string[] = []

  function streamingCatalog() {
    return createApp({ service: { name: 'catalog' }, logger: { level: 'silent' } }).use(
      routes('/books', { public: true })
        .get('/updates', ({ request }) => {
          const who = currentUser()?.id ?? 'nobody'
          opened.push(who)
          request.signal.addEventListener('abort', () => closed.push(who))
          return realtime.stream(bookUpdates, request)
        })
        .post('/:id/returned', async ({ params }) => {
          await realtime.publish(bookUpdates, { bookId: params.id })
          return { ok: true }
        }),
    )
  }

  async function read(response: Response, part: string, ms = 2000) {
    const reader = (response.body as ReadableStream<Uint8Array>).getReader()
    const decoder = new TextDecoder()
    let text = ''
    const started = Date.now()
    while (!text.includes(part) && Date.now() - started < ms) {
      const chunk = await Promise.race([
        reader.read(),
        Bun.sleep(ms).then(() => ({ done: true, value: undefined })),
      ])
      if (chunk.done) break
      text += decoder.decode(chunk.value)
    }
    return { text, reader }
  }

  it('passes an SSE stream on as it arrives, with the user checked at the edge', async () => {
    const s = testSystem({ gateway: gatewayApp(), catalog: streamingCatalog() })
    stops.push(() => s.stop())
    await s.ready()
    const res = await s.gateway.request('/catalog/books/updates', {
      user: 'm7',
      headers: { accept: 'text/event-stream' },
    })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/event-stream')
    const first = await read(res, 'retry: 3000')
    expect(first.text).toContain('retry: 3000')
    // longer than the route's 200 ms call timeout: a stream is not cut off by it
    await Bun.sleep(300)
    await s.catalog.request('/books/b1/returned', { method: 'POST', user: 'm7' })
    const decoder = new TextDecoder()
    let text = ''
    while (!text.includes('"bookId":"b1"')) {
      const chunk = await first.reader.read()
      if (chunk.done) break
      text += decoder.decode(chunk.value)
    }
    expect(text).toContain('event: book-updates')
    expect(opened.at(-1)).toBe('m7')
    await first.reader.cancel()
  })

  it('over real ports: the stream to the service closes when the browser leaves', async () => {
    const catalogServer = streamingCatalog().listen(0)
    const edge = createApp({ logger: { level: 'silent' } })
      .use(
        gateway({
          routes: {
            '/catalog': {
              service: 'catalog',
              url: `http://localhost:${catalogServer.server?.port}`,
              timeout: '200ms',
            },
          },
          auth: 'pass',
        }),
      )
      .listen(0)
    stops.push(async () => {
      await edge.stop(true)
      await catalogServer.stop(true)
    })
    const before = closed.length
    const browser = new AbortController()
    const res = await fetch(`http://localhost:${edge.server?.port}/catalog/books/updates`, {
      headers: { accept: 'text/event-stream' },
      signal: browser.signal,
    })
    expect(res.status).toBe(200)
    const { text, reader } = await read(res, 'retry: 3000')
    expect(text).toContain('retry: 3000')
    await fetch(`http://localhost:${catalogServer.server?.port}/books/b2/returned`, {
      method: 'POST',
    })
    let rest = ''
    const decoder = new TextDecoder()
    while (!rest.includes('"bookId":"b2"')) {
      const chunk = await reader.read()
      if (chunk.done) break
      rest += decoder.decode(chunk.value)
    }
    expect(rest).toContain('"bookId":"b2"')
    browser.abort()
    for (let i = 0; i < 100 && closed.length === before; i++) await Bun.sleep(10)
    expect(closed.length).toBe(before + 1)
  })

  it('a service that is down answers 503 at once', async () => {
    const edge = createApp({ logger: { level: 'silent' } }).use(
      gateway({
        routes: { '/catalog': { service: 'catalog', url: 'http://localhost:1', timeout: '200ms' } },
        auth: 'pass',
      }),
    )
    const res = await edge.handle(
      new Request('http://localhost/catalog/books/updates', {
        headers: { accept: 'text/event-stream' },
      }),
    )
    expect(res.status).toBe(503)
    expect(((await res.json()) as Json).code).toBe('SERVICE_UNAVAILABLE')
  })
})

describe('WebSockets through the gateway', () => {
  const memberAuth = definePlugin({
    name: 'member-auth',
    temenos: '^1',
    provides: Auth,
    setup: ({ provide }) =>
      provide(Auth, {
        async getSession(request: Request) {
          const id = request.headers.get('x-member')
          return id ? { user: { id } } : null
        },
      } as never),
  })()
  const saved = process.env.SERVICE_SECRET

  async function edgeAndCatalog(auth: 'verify' | 'pass' = 'verify') {
    process.env.SERVICE_SECRET = 'a-test-secret-that-is-long-enough-1234'
    const catalogServer = createApp({ service: { name: 'catalog' }, logger: { level: 'silent' } })
      .use(
        routes('/books').ws('/live', {
          open: (ws) => void ws.send(`hello ${currentUser()?.id}`),
          message: (ws, message) => {
            ws.send(
              typeof message === 'string' ? `text:${message}` : `json:${JSON.stringify(message)}`,
            )
            if (message === 'bye') ws.close(4001, 'asked to')
          },
        }),
      )
      .listen(0)
    const edge = createApp({ service: { name: 'gateway' }, logger: { level: 'silent' } })
      .use(memberAuth)
      .use(
        gateway({
          routes: {
            '/catalog': {
              service: 'catalog',
              url: `http://localhost:${catalogServer.server?.port}`,
            },
          },
          auth,
        }),
      )
      .listen(0)
    stops.push(async () => {
      await edge.stop(true)
      await catalogServer.stop(true)
      if (saved === undefined) delete process.env.SERVICE_SECRET
      else process.env.SERVICE_SECRET = saved
    })
    return { edge: edge.server?.port as number, catalog: catalogServer.server?.port as number }
  }

  function client(url: string, headers: Record<string, string> = {}) {
    const frames: string[] = []
    let closed: { code: number; reason: string } | undefined
    const ws = new WebSocket(url, { headers } as never)
    const opened = new Promise<boolean>((resolve) => {
      ws.onopen = () => resolve(true)
      ws.onerror = () => resolve(false)
    })
    ws.onmessage = (e) => frames.push(String(e.data))
    ws.onclose = (e) => {
      closed = { code: e.code, reason: e.reason }
    }
    return {
      ws,
      opened,
      frames,
      get closed() {
        return closed
      },
      async until(n: number, ms = 2000) {
        for (let w = 0; frames.length < n && w < ms; w += 10) await Bun.sleep(10)
        return frames.length >= n
      },
      async untilClosed(ms = 2000) {
        for (let w = 0; !closed && w < ms; w += 10) await Bun.sleep(10)
        return closed
      },
    }
  }

  it('joins the socket to the service: the user passed on, messages untouched both ways', async () => {
    const { edge } = await edgeAndCatalog()
    const ada = client(`ws://localhost:${edge}/catalog/books/live`, { 'x-member': 'ada' })
    expect(await ada.opened).toBe(true)
    ada.ws.send('hi there')
    ada.ws.send('{"a":1}')
    expect(await ada.until(3)).toBe(true)
    expect(ada.frames).toEqual(['hello ada', 'text:hi there', 'json:{"a":1}'])
    // the service closes with its own code; the browser hears it
    ada.ws.send('bye')
    expect((await ada.untilClosed())?.code).toBe(4001)
  })

  it('the service still decides who may connect: no user, no socket', async () => {
    const { edge } = await edgeAndCatalog()
    const anon = client(`ws://localhost:${edge}/catalog/books/live`)
    expect(await anon.opened).toBe(true) // the gateway accepts...
    // ...but the service refuses the socket to it, so the browser's socket is closed
    const closed = await anon.untilClosed()
    expect(closed?.code).toBe(1011)
    expect(anon.frames).toEqual([])
  })

  it("a service's closed paths are not reachable as sockets either", async () => {
    const { edge } = await edgeAndCatalog()
    const res = await fetch(`http://localhost:${edge}/catalog/internal/x`, {
      headers: {
        upgrade: 'websocket',
        connection: 'Upgrade',
        'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
        'sec-websocket-version': '13',
      },
    })
    expect(res.status).toBe(404)
  })

  it('plain HTTP under the same prefix still works', async () => {
    const { edge } = await edgeAndCatalog()
    const res = await fetch(`http://localhost:${edge}/catalog/books/live`, {
      headers: { 'x-member': 'ada' },
    })
    expect(res.status).toBe(404) // the service has only a socket there
  })
})
