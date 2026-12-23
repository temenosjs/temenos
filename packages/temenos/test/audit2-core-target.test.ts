// The route that runs is always the one for the path that `new URL(request.url).pathname`, guards
// and hooks see, over plain HTTP and over TLS, whatever the Host header says (ADR-197).
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { connect as plainConnect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect as tlsConnect } from 'node:tls'
import { createApp, routes } from '../src'
import { pathStart } from '../src/elysia/request-target'

// many requests over real sockets: slow on a busy machine
setDefaultTimeout(60_000)

const quiet = { logger: { level: 'silent' }, security: { rateLimit: false } } as const

/** One request written by hand: the request line and headers are exactly what the test says. */
function raw(port: number, secure: boolean, head: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = secure
      ? tlsConnect({ port, host: '127.0.0.1', rejectUnauthorized: false })
      : plainConnect(port, '127.0.0.1')
    socket.on(secure ? 'secureConnect' : 'connect', () => socket.write(`${head}\r\n\r\n`))
    let answer = ''
    socket.on('data', (chunk) => {
      answer += chunk.toString()
      // an upgraded connection stays open: its answer is complete with the headers
      if (answer.startsWith('HTTP/1.1 101') && answer.includes('\r\n\r\n')) {
        socket.destroy()
        resolve(answer)
      }
    })
    socket.on('end', () => resolve(answer))
    socket.on('close', () => resolve(answer))
    socket.on('error', reject)
    setTimeout(() => {
      socket.destroy()
      resolve(answer)
    }, 20_000)
  })
}

const statusOf = (answer: string) => Number(answer.slice(9, 12))
const bodyOf = (answer: string) => answer.slice(answer.indexOf('\r\n\r\n') + 4)

/** What the handler reports: the route that ran, and the path the request address holds. */
const seen: string[] = []
function library() {
  const report =
    (name: string) =>
    ({ request, route }: { request: Request; route: string }) =>
      `${name} route=${route} pathname=${new URL(request.url).pathname}`
  return createApp(quiet)
    .use(
      routes('/admin', {
        public: true,
        guard: ({ request }: { request: Request }) => {
          seen.push(request.url)
        },
      })
        .get('/secret', report('ADMIN') as never)
        .get('/members/:id', report('MEMBER') as never),
    )
    .use(
      routes('/books', { public: true })
        .get('/', report('BOOKS') as never)
        .get('/hello', report('HELLO') as never)
        .all('/any/*', report('ANY') as never)
        .ws('/live', {
          message(ws, message) {
            ws.send(message)
          },
        }),
    )
}

/**
 * Every answer a handler gave must come from the route of the path in the request address. The
 * handler writes both, so one line checks it.
 */
function expectConsistent(answer: string): void {
  const status = statusOf(answer)
  if (status !== 200) return
  const body = bodyOf(answer)
  const match = /route=(\S+) pathname=(\S+)/.exec(body)
  if (!match) return
  const [, route, pathname] = match as unknown as [string, string, string]
  const pattern = new RegExp(
    `^${route.replace(/:[^/]+/g, '[^/]+').replace(/\*/g, '.*')}/?$`.replace(/\/\/\?\$$/, '/?$'),
  )
  expect(pathname).toMatch(pattern)
}

const HOSTS = [
  'a',
  'ab',
  'abc',
  'abcd',
  'admin',
  'books',
  'localhost',
  'library.example',
  'a:1',
  '[::1]',
  '[::1]:8443',
  '127.0.0.1',
]
const BAD_HOSTS = ['', 'a b', 'x?', 'x#', 'x@y', 'x/y', '/', 'admin/', '\\', 'x\\y']
const TARGETS = [
  '/secret',
  '/admin/secret',
  '/members/7',
  '/admin/members/7',
  '/public/admin/secret',
  '/zzzzzz/admin/secret',
  '/zzzzzzzzzz/admin/secret',
  '/zz/admin/members/7',
  '/a/admin/secret',
  '//admin/secret',
  '/\\admin/secret',
  '/hello',
  '/books/hello',
  '/books/hello/',
  '/books/any/x/y',
  '/any/x/y',
  '/x/books/any/x',
  '/admin/secret?x=/admin/secret',
  '/?/admin/secret',
]

let dir: string
let key: string
let cert: string

beforeAll(async () => {
  // a key pair made for this test run only: never used outside it
  dir = await mkdtemp(join(tmpdir(), 'temenos-audit2-tls-'))
  key = join(dir, 'key.pem')
  cert = join(dir, 'cert.pem')
  const made = Bun.spawn(
    [
      'openssl',
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      key,
      '-out',
      cert,
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
    ],
    { stdout: 'ignore', stderr: 'ignore' },
  )
  expect(await made.exited).toBe(0)
})

afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

for (const secure of [false, true]) {
  const name = secure ? 'a listener with TLS' : 'a plain HTTP listener'
  describe(name, () => {
    let app: ReturnType<typeof library>
    let port: number
    beforeAll(async () => {
      app = library()
      // used without a listener first, with the other scheme: the listener still decides
      const before = await app.handle(
        new Request(`${secure ? 'http' : 'https'}://localhost/books/hello`),
      )
      expect(await before.text()).toStartWith('HELLO ')
      app.listen(
        secure
          ? { port: 0, hostname: '127.0.0.1', tls: { key: Bun.file(key), cert: Bun.file(cert) } }
          : { port: 0, hostname: '127.0.0.1' },
      )
      port = app.server?.port as number
    })
    afterAll(async () => {
      await app.stop(true)
    })
    const get = (target: string, host: string | null, version = '1.1') =>
      raw(
        port,
        secure,
        `GET ${target} HTTP/${version}${host === null ? '' : `\r\nHost: ${host}`}\r\nConnection: close`,
      )

    it('runs the route of the path in the request address, for every host', async () => {
      for (const host of HOSTS) {
        for (const target of TARGETS) {
          const answer = await get(target, host)
          expectConsistent(answer)
          // a path under another first segment is never the admin route
          if (!target.startsWith('/admin/') && !target.startsWith('//admin'))
            expect(bodyOf(answer)).not.toContain('ADMIN route')
        }
      }
    })

    it('answers the routes of the app for a usual host', async () => {
      for (const host of ['abc', 'abcd', 'admin', 'localhost', `127.0.0.1:${port}`]) {
        expect(bodyOf(await get('/admin/secret', host))).toStartWith('ADMIN route=/admin/secret')
        expect(bodyOf(await get('/admin/members/7?x=1', host))).toStartWith('MEMBER ')
        expect(bodyOf(await get('/books/hello', host))).toStartWith('HELLO ')
        expect(bodyOf(await get('/books/hello/', host))).toStartWith('HELLO ')
        expect(bodyOf(await get('/books/any/x/y', host))).toStartWith('ANY ')
        expect(statusOf(await get('/secret', host))).toBe(404)
        expect(statusOf(await get('/members/7', host))).toBe(404)
      }
    })

    it('a host of one or two characters is served over plain HTTP and refused over TLS', async () => {
      for (const host of ['a', 'ab']) {
        const answer = await get('/admin/secret', host)
        if (secure) {
          expect(statusOf(answer)).toBe(400)
          expect(bodyOf(answer)).toContain('INVALID_HOST')
        } else expect(bodyOf(answer)).toStartWith('ADMIN route=/admin/secret')
      }
    })

    it('refuses a request without a usable Host header before any route or guard runs', async () => {
      seen.length = 0
      const answers = [
        await get('/admin/secret', null, '1.0'),
        await get('/public/admin/secret', null, '1.0'),
        await get('/zzzzzzzzzz/admin/secret', null, '1.0'),
      ]
      for (const host of BAD_HOSTS) {
        for (const target of ['/admin/secret', '/public/admin/secret', '/zzzzzz/admin/secret'])
          answers.push(await get(target, host))
      }
      for (const answer of answers) {
        expect(statusOf(answer)).toBe(400)
        expect(answer).not.toContain('ADMIN')
      }
      expect(seen).toEqual([])
    })

    it('the refusal is the standard error body with the security headers and a request id', async () => {
      const answer = await get('/public/admin/secret', '')
      expect(statusOf(answer)).toBe(400)
      const body = JSON.parse(bodyOf(answer)) as Record<string, unknown>
      expect(body).toMatchObject({ statusCode: 400, code: 'INVALID_HOST' })
      expect(typeof body.requestId).toBe('string')
      expect(answer.toLowerCase()).toContain('x-content-type-options: nosniff')
      expect(answer.toLowerCase()).toContain('x-request-id: ')
    })

    it('an absolute request target is read with the Host header, consistently', async () => {
      for (const target of [
        'http://other.example/admin/secret',
        'https://other.example/admin/secret',
        'http://other.example/secret',
        'http://admin/secret',
        'https://a/public/admin/secret',
      ]) {
        const answer = await get(target, 'library.example')
        expectConsistent(answer)
        if (!target.endsWith('.example/admin/secret')) expect(answer).not.toContain('ADMIN route')
      }
    })

    it('serves the API reference', async () => {
      const answer = await get('/docs', 'localhost')
      expect(statusOf(answer)).toBe(200)
    })

    it('opens a WebSocket route', async () => {
      const answer = await raw(
        port,
        secure,
        [
          'GET /books/live HTTP/1.1',
          'Host: localhost',
          'Upgrade: websocket',
          'Connection: Upgrade',
          'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
          'Sec-WebSocket-Version: 13',
        ].join('\r\n'),
      )
      expect(statusOf(answer)).toBe(101)
    })
  })
}

describe('the start of the path', () => {
  it('is found only when the router and the address agree', () => {
    expect(pathStart('http://a/x', 7)).toBe(8)
    expect(pathStart('http://a/x', 11)).toBe(-1)
    expect(pathStart('http://library.example/x', 11)).toBe(22)
    expect(pathStart('https://library.example/x', 11)).toBe(23)
    expect(pathStart('https://library.example/x', 7)).toBe(-1)
    expect(pathStart('https://ab/x/y', 11)).toBe(-1)
    expect(pathStart('https://abc/x/y', 11)).toBe(11)
    expect(pathStart('/public/admin/secret', 7)).toBe(-1)
    expect(pathStart('/zzzzzzzzzz/admin/secret', 11)).toBe(-1)
    expect(pathStart('http:///x', 7)).toBe(-1)
    expect(pathStart('http://a?b/x', 7)).toBe(-1)
    expect(pathStart('http://a\\b/x', 7)).toBe(-1)
    expect(pathStart('ftp://library.example/x', 7)).toBe(-1)
    expect(pathStart('http://library.example', 7)).toBe(-1)
  })

  it('handle() reads an https address and an http one, in any order', async () => {
    const app = createApp(quiet).use(
      routes('/admin', { public: true })
        .get('/secret', ({ request }) => new URL(request.url).pathname)
        .all('/any/*', ({ request }) => new URL(request.url).pathname),
    )
    const ask = async (url: string) => {
      const answer = await app.handle(new Request(url))
      return `${answer.status} ${answer.status === 200 ? await answer.text() : ''}`.trim()
    }
    for (let round = 0; round < 2; round++) {
      expect(await ask('https://library.example/admin/secret')).toBe('200 /admin/secret')
      expect(await ask('https://library.example/admin/any/x')).toBe('200 /admin/any/x')
      expect(await ask('https://library.example/secret')).toBe('404')
      expect(await ask('http://x/admin/secret')).toBe('200 /admin/secret')
      expect(await ask('http://admin/secret')).toBe('404')
      expect(await ask('http://x/admin/any/x')).toBe('200 /admin/any/x')
      expect(await ask('https://ab/admin/secret')).toStartWith('400')
      expect(await ask('https://admin/secret')).toBe('404')
    }
  })

  it('a made-up address without a host is refused by handle() too', async () => {
    const app = createApp(quiet).use(routes('/admin', { public: true }).get('/secret', () => 'S'))
    expect((await app.handle(new Request('http://x/admin/secret'))).status).toBe(200)
    expect((await app.handle(new Request('http://x/public/admin/secret'))).status).toBe(404)
    const odd = new Request('http://x/admin/secret')
    Object.defineProperty(odd, 'url', { value: '/public/admin/secret' })
    expect((await app.handle(odd)).status).toBe(400)
  })
})
