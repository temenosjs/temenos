import { describe, expect, it } from 'bun:test'
import { createApp, routes, t } from '../src'
import { TemenosConfigError } from '../src/errors/config-error'
import { toBytes } from '../src/size'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON bodies
type Json = any
const quiet = { logger: { level: 'silent' } } as const

const module = routes('/covers', { public: true })
  .post('/', ({ body }) => ({ size: body.text.length }), { body: t.Object({ text: t.String() }) })
  .post('/big', ({ body }) => ({ size: body.text.length }), {
    body: t.Object({ text: t.String() }),
    bodyLimit: '2mb',
  })
  .post('/tiny', ({ body }) => ({ size: body.text.length }), {
    body: t.Object({ text: t.String() }),
    bodyLimit: 100,
  })

const post = (
  app: { handle: (r: Request) => Response | Promise<Response> },
  path: string,
  size: number,
  extra: Record<string, string> = {},
) => {
  const body = JSON.stringify({ text: 'x'.repeat(Math.max(0, size - 11)) })
  return Promise.resolve(
    app.handle(
      new Request(`http://localhost${path}`, {
        method: 'POST',
        // a real server always sends Content-Length; a synthetic Request does not
        headers: {
          'content-type': 'application/json',
          'content-length': String(Buffer.byteLength(body)),
          ...extra,
        },
        body,
      }),
    ),
  )
}

const KB = 1024
const MB = 1024 * KB

describe('the default limit is 1 MB', () => {
  const app = createApp(quiet).use(module)

  it('lets a body under the limit through', async () => {
    expect((await post(app, '/covers/', 900 * KB)).status).toBe(201)
  })

  it('answers 413 in the standard shape, naming the limit', async () => {
    const res = await post(app, '/covers/', 1 * MB + 10)
    expect(res.status).toBe(413)
    const body = (await res.json()) as Json
    expect(body.code).toBe('PAYLOAD_TOO_LARGE')
    expect(body.message).toContain('1 MB')
    expect(body.requestId).toBeTruthy()
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
  })

  it('refuses before reading the body, so the handler never runs', async () => {
    let ran = false
    const spy = createApp(quiet).use(
      routes('/s', { public: true }).post('/', () => {
        ran = true
        return 'x'
      }),
    )
    const res = await post(spy, '/s/', 2 * MB)
    expect(res.status).toBe(413)
    expect(ran).toBe(false)
  })
})

describe('the app option', () => {
  it('sets the limit for every route', async () => {
    const app = createApp({ ...quiet, bodyLimit: '10kb' }).use(module)
    expect((await post(app, '/covers/', 5 * KB)).status).toBe(201)
    expect((await post(app, '/covers/', 20 * KB)).status).toBe(413)
  })

  it('takes a number of bytes', async () => {
    const app = createApp({ ...quiet, bodyLimit: 2048 }).use(module)
    expect((await post(app, '/covers/', 1500)).status).toBe(201)
    expect((await post(app, '/covers/', 3000)).status).toBe(413)
  })
})

describe('the route option', () => {
  const app = createApp(quiet).use(module)

  it('raises the limit for one route, and only that route', async () => {
    expect((await post(app, '/covers/big', 1500 * KB)).status).toBe(201)
    expect((await post(app, '/covers/big', 3 * MB)).status).toBe(413)
    expect((await post(app, '/covers/', 1500 * KB)).status).toBe(413)
  })

  it('lowers the limit for one route', async () => {
    expect((await post(app, '/covers/tiny', 90)).status).toBe(201)
    expect((await post(app, '/covers/tiny', 500)).status).toBe(413)
  })

  it('is written into the OpenAPI operation', async () => {
    const spec = (await (
      await app.handle(new Request('http://localhost/docs/json'))
    ).json()) as Json
    expect(spec.paths['/covers/big'].post['x-body-limit']).toBe(2 * MB)
  })
})

describe('requests without a declared length', () => {
  it('a GET is never limited', async () => {
    const app = createApp({ ...quiet, bodyLimit: 10 }).use(
      routes('/g', { public: true }).get('/', () => 'ok'),
    )
    expect((await app.handle(new Request('http://localhost/g/'))).status).toBe(200)
  })

  it('an invalid Content-Length is left to the server', async () => {
    const app = createApp(quiet).use(module)
    const res = await post(app, '/covers/', 100, { 'content-length': 'nonsense' })
    expect(res.status).toBe(201)
  })
})

describe('size units', () => {
  it('reads bytes, kb, mb and gb', () => {
    expect(toBytes(512)).toBe(512)
    expect(toBytes('512b')).toBe(512)
    expect(toBytes('2kb')).toBe(2048)
    expect(toBytes('1.5mb')).toBe(1.5 * MB)
    expect(toBytes('1gb')).toBe(1024 * MB)
  })

  it('refuses nonsense when the app or route is declared', () => {
    for (const bad of ['big', '10', '-1kb', 0, -5, 1.5, Number.NaN] as never[]) {
      expect(() => toBytes(bad)).toThrow(TemenosConfigError)
    }
    expect(() => createApp({ bodyLimit: 'huge' as never })).toThrow(/bodyLimit/)
    expect(() => routes('/x').post('/', () => 1, { bodyLimit: 'huge' as never })).toThrow(
      TemenosConfigError,
    )
  })
})

describe('with the request timeout', () => {
  it('both limits apply: a slow handler still answers 408', async () => {
    const app = createApp(quiet).use(
      routes('/slow', { public: true }).post(
        '/',
        async () => {
          await Bun.sleep(100)
          return 'late'
        },
        { timeout: '20ms' },
      ),
    )
    expect((await post(app, '/slow/', 100)).status).toBe(408)
    expect((await post(app, '/slow/', 2 * MB)).status).toBe(413)
  })
})

describe('over a real connection', () => {
  it('the server sends Content-Length, so a real client is limited too', async () => {
    const app = createApp(quiet).use(module).listen(0)
    try {
      const url = `http://localhost:${app.server?.port}/covers/`
      const send = (size: number) =>
        fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text: 'x'.repeat(size) }),
        })
      expect((await send(1000)).status).toBe(201)
      const big = await send(2 * MB)
      expect(big.status).toBe(413)
      expect(((await big.json()) as Json).code).toBe('PAYLOAD_TOO_LARGE')
    } finally {
      await app.stop(true)
    }
  })
})

describe('a body sent in chunks (no Content-Length)', () => {
  const send = async (port: number, size: number) => {
    const chunk = new Uint8Array(1024 * 1024).fill(120)
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"data":"'))
        for (let sent = 0; sent < size; sent += chunk.length)
          controller.enqueue(chunk.subarray(0, Math.min(chunk.length, size - sent)))
        controller.enqueue(new TextEncoder().encode('"}'))
        controller.close()
      },
    })
    return fetch(`http://localhost:${port}/up`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: stream,
      duplex: 'half',
    } as RequestInit)
      .then((r) => r.status)
      .catch(() => 'refused')
  }

  it('is refused past the largest limit of the app, and a small one still works', async () => {
    const app = createApp({ ...quiet, bodyLimit: '1mb' }).use(
      routes('/up').post('/', ({ body }) => ({ size: body.data.length }), {
        body: t.Object({ data: t.String() }),
        public: true,
      }),
    )
    app.listen(0)
    try {
      const port = app.server?.port as number
      expect([413, 'refused']).toContain(await send(port, 6 * 1024 * 1024))
      expect(await send(port, 100)).toBe(201)
    } finally {
      await app.stop()
    }
  })

  it('a route with a bigger limit raises the cap of the whole server', async () => {
    const app = createApp({ ...quiet, bodyLimit: '1mb' }).use(
      routes('/up').post('/', ({ body }) => ({ size: body.data.length }), {
        body: t.Object({ data: t.String() }),
        public: true,
        bodyLimit: '8mb',
      }),
    )
    app.listen(0)
    try {
      const port = app.server?.port as number
      expect(await send(port, 3 * 1024 * 1024)).toBe(201)
      expect([413, 'refused']).toContain(await send(port, 40 * 1024 * 1024))
    } finally {
      await app.stop()
    }
  })
})
