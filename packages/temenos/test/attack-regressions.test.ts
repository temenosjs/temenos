// Attacks that worked in the attack test of 2026-12-23 (ADR-197), each kept as a test.
import { describe, expect, it } from 'bun:test'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp, NotFoundException, routes, t } from '../src'
import { readLock } from '../src/cli/codemods'
import { plain } from '../src/cli/ui'
import { apiProxy } from '../src/frontend'
import { sanitizeError, scrubSecrets } from '../src/logger/redact'
import { service } from '../src/services'
import { defineWorkspace } from '../src/workspace'

const quiet = { logger: { level: 'silent' }, security: { rateLimit: false } } as const
type Json = Record<string, unknown>

/** One request written by hand, so the `Host` header is whatever the test says. */
function raw(port: number, path: string, host: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1', () => {
      socket.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`)
    })
    let answer = ''
    socket.on('data', (chunk) => {
      answer += chunk.toString()
    })
    socket.on('end', () => resolve(answer))
    socket.on('error', reject)
  })
}

describe('a short Host header', () => {
  it('does not move the path the router reads: /public/admin/secret is not /admin/secret', async () => {
    const app = createApp(quiet)
      .use(routes('/admin', { public: true }).get('/secret', () => 'SECRET'))
      .use(routes('/items', { public: true }).get('/:id', ({ params }) => `item ${params.id}`))
      .listen(0)
    try {
      const port = app.server?.port as number
      for (const host of ['x', 'ab', 'a.b', `localhost:${port}`]) {
        expect(await raw(port, '/public/admin/secret', host)).toStartWith('HTTP/1.1 404')
        expect(await raw(port, '/zz/items/7', host)).toStartWith('HTTP/1.1 404')
        expect(await raw(port, '/admin/secret', host)).toEndWith('SECRET')
        expect(await raw(port, '/items/7?x=1', host)).toEndWith('item 7')
      }
    } finally {
      await app.stop(true)
    }
  })

  it('and a made-up address with a short host routes the same', async () => {
    const app = createApp(quiet).use(routes('/admin', { public: true }).get('/secret', () => 'S'))
    expect((await app.handle(new Request('http://x/admin/secret'))).status).toBe(200)
    expect((await app.handle(new Request('http://x/public/admin/secret'))).status).toBe(404)
  })
})

describe('a handler that returns a promise without being async', () => {
  const find = (_id?: unknown): Promise<Json> =>
    Promise.resolve().then(() => {
      throw new NotFoundException('Book not found')
    })
  const stored = () => {
    const pending = find()
    pending.catch(() => {})
    return pending
  }
  const handlers: Record<string, (context: { query: Record<string, string> }) => unknown> = {
    ternary: ({ query }) => (query.all ? find(1) : find(2)),
    or: ({ query }) => query.none || find(1),
    bound: find.bind(null),
    stored,
  }

  for (const [name, handler] of Object.entries(handlers)) {
    it(`${name}: a rejection reaches the error handler, over a real connection`, async () => {
      const app = createApp(quiet)
        .use(routes('/books', { public: true }).get('/x', handler as never))
        .listen(0)
      try {
        const res = await fetch(`http://127.0.0.1:${app.server?.port}/books/x`)
        expect(res.status).toBe(404)
        expect(await res.json()).toMatchObject({ code: 'NOT_FOUND', message: 'Book not found' })
        expect(res.headers.get('x-frame-options')).toBe('DENY')
        expect(res.headers.get('x-request-id')).toBeTruthy()
      } finally {
        await app.stop(true)
      }
    })
  }

  it('an unexpected rejection is the generic 500, never the server’s own page', async () => {
    const app = createApp(quiet)
      .use(
        routes('/books', { public: true }).get('/x', ({ query }) =>
          query.ok ? Promise.resolve({ ok: true }) : Promise.reject(new Error('password=hunter2')),
        ),
      )
      .listen(0)
    try {
      const res = await fetch(`http://127.0.0.1:${app.server?.port}/books/x`)
      expect(res.status).toBe(500)
      const text = await res.text()
      expect(text).not.toContain('hunter2')
      expect(JSON.parse(text)).toMatchObject({ code: 'INTERNAL_SERVER_ERROR' })
      const fine = await fetch(`http://127.0.0.1:${app.server?.port}/books/x?ok=1`)
      expect(await fine.json()).toEqual({ ok: true })
    } finally {
      await app.stop(true)
    }
  })

  it('a handler that only returns a value still reads its query and body', async () => {
    const app = createApp(quiet).use(
      routes('/books', { public: true })
        .get('/q', ({ query }) => ({ page: query.page }), { query: t.Object({ page: t.String() }) })
        .post('/b', ({ body }) => (body.title ? { title: body.title.toUpperCase() } : null), {
          body: t.Object({ title: t.String() }),
        }),
    )
    const q = await app.handle(new Request('http://localhost/books/q?page=3'))
    expect(await q.json()).toEqual({ page: '3' })
    const b = await app.handle(
      new Request('http://localhost/books/b', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'dune' }),
      }),
    )
    expect(await b.json()).toEqual({ title: 'DUNE' })
  })
})

describe('query values in errors', () => {
  it('the values a failed query ran with are cut from messages and stacks', () => {
    const message =
      'Failed query: insert into "members" ("email") values ($1)\nparams: ann@example.com,hunter2'
    expect(scrubSecrets(message)).toBe(
      'Failed query: insert into "members" ("email") values ($1)\nparams: [REDACTED]',
    )
    const stack = `Error: ${message}\n    at run (/app/src/db.ts:1:1)`
    const cleaned = scrubSecrets(stack)
    expect(cleaned).not.toContain('hunter2')
    expect(cleaned).toContain('\n    at run (/app/src/db.ts:1:1)')
    expect(scrubSecrets('invalid input syntax for type integer: "4111111111111111"')).toBe(
      'invalid input syntax for type integer: [REDACTED]',
    )
  })

  it('the copy for an error tracker has no query values, also in a driver’s own error', () => {
    const driver = Object.assign(new Error('duplicate key'), {
      detail: 'Key (email)=(ann@example.com) already exists.',
    })
    const error = Object.assign(new Error('Failed query: select 1\nparams: hunter2'), {
      query: 'select 1',
      params: ['hunter2'],
      parameters: ['hunter2'],
      driverError: driver,
    })
    const text = JSON.stringify(
      (function flat(e: unknown): unknown {
        if (!(e instanceof Error)) return e
        return {
          message: e.message,
          stack: e.stack,
          ...Object.fromEntries(Object.entries(e).map(([k, v]) => [k, flat(v)])),
        }
      })(sanitizeError(error)),
    )
    expect(text).not.toContain('hunter2')
    expect(text).not.toContain('ann@example.com')
    expect(text).toContain('select 1')
  })
})

describe('Idempotency-Key', () => {
  it('is one key per path asked: the same key on another id runs again', async () => {
    let runs = 0
    const app = createApp(quiet).use(
      routes('/books', { public: true }).post('/:id/loans', ({ params }) => {
        runs++
        return { book: params.id }
      }),
    )
    const post = (id: string) =>
      app.handle(
        new Request(`http://localhost/books/${id}/loans`, {
          method: 'POST',
          headers: { 'idempotency-key': 'k-1' },
        }),
      )
    expect(await (await post('1')).json()).toEqual({ book: '1' })
    expect(await (await post('2')).json()).toEqual({ book: '2' })
    await Bun.sleep(20) // the answer is stored once it has been sent
    const again = await post('1')
    expect(again.headers.get('idempotent-replayed')).toBe('true')
    expect(runs).toBe(2)
  })
})

describe('apiProxy()', () => {
  const api = createApp(quiet)
    .use(
      routes('/loans', { public: true }).get('/', ({ request }) => ({
        headers: Object.fromEntries(request.headers),
      })),
    )
    .listen(0)
  const url = `http://localhost:${api.server?.port}`
  const seen = async (proxy: ReturnType<typeof apiProxy>, headers: Record<string, string>) => {
    const res = await proxy(new Request('https://library.example/api/loans', { headers }))
    return ((await res.json()) as { headers: Record<string, string> }).headers
  }
  const forged = {
    'x-forwarded-host': 'evil.example',
    'x-forwarded-proto': 'gopher',
    'x-service-token': 'a.b.c',
  }

  it('says which site was asked itself: a visitor’s X-Forwarded-Host is not passed on', async () => {
    const headers = await seen(apiProxy({ url }), forged)
    expect(headers['x-forwarded-host']).toBe('library.example')
    expect(headers['x-forwarded-proto']).toBe('https')
    expect(headers['x-service-token']).toBeUndefined()
  })

  it('takes the host a trusted proxy wrote', async () => {
    const headers = await seen(apiProxy({ url, trustProxy: 1 }), {
      'x-forwarded-host': 'evil.example, shop.example',
      'x-forwarded-proto': 'http',
    })
    expect(headers['x-forwarded-host']).toBe('shop.example')
    expect(headers['x-forwarded-proto']).toBe('http')
    await api.stop(true)
  })
})

describe('a call to another service', () => {
  it('does not follow a redirect: the answer is handed back', async () => {
    let reached = false
    const elsewhere = Bun.serve({
      port: 0,
      fetch: () => {
        reached = true
        return new Response('internal')
      },
    })
    const catalog = Bun.serve({
      port: 0,
      fetch: () => Response.redirect(`http://127.0.0.1:${elsewhere.port}/secret`, 302),
    })
    try {
      const client = service<never>('catalog', { url: `http://127.0.0.1:${catalog.port}` }) as {
        books: { get(): Promise<{ status: number }> }
      }
      const app = createApp({ ...quiet, service: { name: 'loans' } }).use(
        routes('/x', { public: true }).get('/', async () => ({
          status: (await client.books.get()).status,
        })),
      )
      const res = await app.handle(new Request('http://localhost/x'))
      expect(await res.json()).toEqual({ status: 302 })
      expect(reached).toBe(false)
    } finally {
      elsewhere.stop(true)
      catalog.stop(true)
    }
  })
})

describe('tmn', () => {
  it('refuses a lock file whose skill names are paths', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tmn-lock-'))
    const write = (skills: Json) =>
      writeFile(join(dir, 'temenos.lock.json'), JSON.stringify({ codemods: [], skills }))
    await write({ '../../../victim': '@temenosjs/jwt' })
    expect(readLock(dir)).rejects.toMatchObject({ code: 'LOCK_INVALID' })
    await write({ 'a/b': '@temenosjs/jwt' })
    expect(readLock(dir)).rejects.toMatchObject({ code: 'LOCK_INVALID' })
    await write({ '..': '@temenosjs/jwt' })
    expect(readLock(dir)).rejects.toMatchObject({ code: 'LOCK_INVALID' })
    await write({ 'jwt-login': '@temenosjs/jwt' })
    expect((await readLock(dir)).skills).toEqual({ 'jwt-login': '@temenosjs/jwt' })
  })

  it('prints stored failure text without terminal control characters', () => {
    expect(plain('no book \u001b]0;OWNED\u0007\u001b[2K\u001b[1Aok\tfine\nnext')).toBe(
      'no book \ufffd]0;OWNED\ufffd\ufffd[2K\ufffd[1Aok\tfine\nnext',
    )
  })

  it('refuses a service path a shell or YAML would read', () => {
    const at = (path: string) => () =>
      defineWorkspace({ name: 'library', services: { catalog: { path, port: 3001 } } } as never)
    expect(at('services/catalog; touch PWNED')).toThrow()
    expect(at('services/catalog\n    privileged: true')).toThrow()
    expect(at('services/$(id)')).toThrow()
    expect(at('services/@scope/catalog-1.2_x')).not.toThrow()
  })
})
