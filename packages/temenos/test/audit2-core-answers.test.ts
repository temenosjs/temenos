// The answers the framework gives outside a request's own chain, the 408 of the timeout and the
// last resort, carry the security headers, the CORS headers and the request id like every other.
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { createApp, NotFoundException, routes } from '../src'

const ORIGIN = 'https://app.library.example'
const SECURITY = ['x-content-type-options', 'x-frame-options', 'referrer-policy']

function library() {
  // handlers whose source shows no call, so nothing awaits what they return: the last resort answers
  const rejected = (error: Error) => {
    const pending = Promise.reject(error)
    pending.catch(() => {})
    return pending
  }
  const shelf = {
    get missing() {
      return rejected(new NotFoundException('Book not found'))
    },
    get fallen() {
      return rejected(new Error('the shelf fell over'))
    },
  }
  const stored = () => shelf.missing
  const broken = () => shelf.fallen
  return createApp({
    logger: { level: 'silent' },
    security: { rateLimit: false, cors: { origins: [ORIGIN], credentials: true } },
  }).use(
    routes('/books', { public: true })
      .get(
        '/slow',
        async ({ set }) => {
          set.headers['set-cookie'] = 'shelf=1'
          set.headers['cache-control'] = 'public, max-age=60'
          await Bun.sleep(200)
          return 'BOOKS'
        },
        { timeout: '30ms' },
      )
      .get('/stored', stored as never)
      .get('/broken', broken as never)
      .get('/fine', () => 'BOOKS'),
  )
}

describe('answers made outside the handler', () => {
  let app: ReturnType<typeof library>
  let base: string
  beforeAll(() => {
    app = library()
    app.listen({ port: 0, hostname: '127.0.0.1' })
    base = `http://127.0.0.1:${app.server?.port}`
  })
  afterAll(async () => {
    await app.stop(true)
  })
  const get = (path: string) =>
    fetch(`${base}${path}`, { headers: { origin: ORIGIN, 'x-request-id': 'loan-desk-7' } })

  function expectShared(answer: Response, reference: Response): void {
    for (const name of SECURITY) {
      expect(reference.headers.get(name)).not.toBeNull()
      expect(answer.headers.get(name)).toBe(reference.headers.get(name))
    }
    expect(answer.headers.get('access-control-allow-origin')).toBe(ORIGIN)
    expect(answer.headers.get('access-control-allow-credentials')).toBe('true')
    expect(answer.headers.get('vary')).toContain('Origin')
    expect(answer.headers.get('x-request-id')).toBe('loan-desk-7')
  }

  it('the 408 of the timeout', async () => {
    const reference = await get('/books/fine')
    const answer = await get('/books/slow')
    expect(answer.status).toBe(408)
    expectShared(answer, reference)
    expect(answer.headers.get('content-type')).toContain('application/json')
    // what the handler set for its own answer does not go out with the 408
    expect(answer.headers.get('set-cookie')).toBeNull()
    expect(answer.headers.get('cache-control')).toBeNull()
    expect(await answer.json()).toMatchObject({
      statusCode: 408,
      code: 'REQUEST_TIMEOUT',
      requestId: 'loan-desk-7',
    })
  })

  it('the last resort, for a known error and for an unexpected one', async () => {
    const reference = await get('/books/fine')
    const known = await get('/books/stored')
    expect(known.status).toBe(404)
    expectShared(known, reference)
    expect(await known.json()).toMatchObject({ code: 'NOT_FOUND', requestId: 'loan-desk-7' })
    const unexpected = await get('/books/broken')
    expect(unexpected.status).toBe(500)
    expectShared(unexpected, reference)
    const body = (await unexpected.json()) as Record<string, unknown>
    expect(body).toMatchObject({ code: 'INTERNAL_SERVER_ERROR', requestId: 'loan-desk-7' })
    expect(JSON.stringify(body)).not.toContain('shelf')
  })
})
