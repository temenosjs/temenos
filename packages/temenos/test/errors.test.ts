import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import { status as elysiaStatus } from 'elysia'
import * as api from '../src'
import {
  ConflictException,
  createApp,
  errors,
  HttpException,
  HttpStatus,
  ImATeapotException,
  NotFoundException,
  t,
} from '../src'

// biome-ignore lint/suspicious/noExplicitAny: test helper reads arbitrary JSON
type Json = any
const call = async (
  app: { handle: (r: Request) => Response | Promise<Response> },
  path: string,
  init?: RequestInit,
) => {
  const r = await app.handle(new Request(`http://localhost${path}`, init))
  const text = await r.text()
  let body: Json = text
  try {
    body = JSON.parse(text)
  } catch {}
  return { status: r.status, body, headers: r.headers }
}

describe('exceptions', () => {
  it('default message is the reason phrase and code comes from the class', () => {
    const e = new NotFoundException()
    expect(e).toBeInstanceOf(HttpException)
    expect(e).toBeInstanceOf(Error)
    expect([e.status, e.message, e.code]).toEqual([404, 'Not Found', 'NOT_FOUND'])
    expect(new ImATeapotException().code).toBe('IM_A_TEAPOT')
    expect(new api.HttpVersionNotSupportedException().code).toBe('HTTP_VERSION_NOT_SUPPORTED')
    expect(new api.PayloadTooLargeException().status).toBe(413)
  })

  it('takes a message and options', () => {
    const cause = new Error('db')
    const e = new ConflictException('Duplicate', {
      cause,
      description: 'Phone exists',
      details: { field: 'phone' },
    })
    expect(e.message).toBe('Duplicate')
    expect(e.cause).toBe(cause)
    expect(e.description).toBe('Phone exists')
    expect(e.details).toEqual({ field: 'phone' })
  })

  it('HttpException(message, status, options) with a custom code', () => {
    const e = new HttpException('Library is closed', 503, { code: 'LIBRARY_CLOSED' })
    expect([e.status, e.code]).toEqual([503, 'LIBRARY_CLOSED'])
    expect(new HttpException(undefined, HttpStatus.GONE).message).toBe('Gone')
    expect(new HttpException('x', 499).code).toBe('HTTP_ERROR')
  })

  it('rejects a status that is not an error status', () => {
    expect(() => new HttpException('x', 200)).toThrow('400 to 599')
    expect(() => new HttpException('x', 12.5)).toThrow('400 to 599')
  })

  it('exports all 21 built-in exceptions and HttpStatus', () => {
    const names = Object.keys(api).filter((k) => k.endsWith('Exception'))
    expect(names).toHaveLength(22) // 21 + HttpException
    expect(HttpStatus.NOT_FOUND).toBe(404)
  })
})

describe('errors()', () => {
  const LoanError = errors({
    ALREADY_BORROWED: [
      409,
      'This book is already on loan',
      { constraint: 'one_active_loan_per_book' },
    ],
    LIMIT_REACHED: [409, 'You can borrow at most 3 books'],
    TOO_YOUNG: [451, 'Not available'],
    NOT_YOURS: [403, 'Not your loan'],
  })

  it('builds the matching built-in exception with the code', () => {
    const e = LoanError.LIMIT_REACHED()
    expect(e).toBeInstanceOf(ConflictException)
    expect([e.status, e.code, e.message]).toEqual([
      409,
      'LIMIT_REACHED',
      'You can borrow at most 3 books',
    ])
    expect(LoanError.NOT_YOURS()).toBeInstanceOf(api.ForbiddenException)
    expect(LoanError.TOO_YOUNG()).toBeInstanceOf(HttpException)
  })

  it('accepts a custom message and details', () => {
    const e = LoanError.LIMIT_REACHED('Custom', { details: { max: 3 } })
    expect(e.message).toBe('Custom')
    expect(e.details).toEqual({ max: 3 })
    expect(e.code).toBe('LIMIT_REACHED')
  })

  it('exposes code, status and constraint for the database mapping', () => {
    expect(LoanError.ALREADY_BORROWED.constraint).toBe('one_active_loan_per_book')
    expect(LoanError.LIMIT_REACHED.constraint).toBeUndefined()
    expect([LoanError.LIMIT_REACHED.code, LoanError.LIMIT_REACHED.status]).toEqual([
      'LIMIT_REACHED',
      409,
    ])
  })

  it('rejects bad names and statuses with a message that says what to do', () => {
    expect(() => errors({ limitReached: [409, 'x'] })).toThrow('UPPER_SNAKE_CASE')
    expect(() => errors({ OK: [200, 'x'] })).toThrow('400 to 599')
  })
})

describe('global error handler', () => {
  const LoanError = errors({ LIMIT_REACHED: [409, 'You can borrow at most 3 books'] })
  const app = createApp({ logger: { level: 'info' } })
    .get('/nf', () => {
      throw new NotFoundException('Member not found')
    })
    .get('/limit', () => {
      throw LoanError.LIMIT_REACHED(undefined, { details: { max: 3 } })
    })
    .get('/desc', () => {
      throw new ConflictException('Duplicate', {
        description: 'Phone exists',
        cause: new Error('secret db text'),
      })
    })
    .get('/teapot', () => {
      throw elysiaStatus(418, 'short and stout')
    })
    .get('/teapot-object', () => {
      throw elysiaStatus(409, { why: 'x' })
    })
    .get('/boom', () => {
      throw new Error('connection string postgres://user:pw@host')
    })
    .get('/503', () => {
      throw new HttpException('Library is closed', 503, { code: 'LIBRARY_CLOSED' })
    })
    .get('/returned', () => elysiaStatus(404, 'plain'))
    .post('/json', ({ body }) => body, { body: t.Object({ a: t.String() }) })
    .get('/bad-response', () => ({ nope: true }) as never, {
      response: t.Object({ id: t.Number() }),
    })

  let spy: ReturnType<typeof spyOn>
  beforeAll(() => {
    spy = spyOn(process.stdout, 'write').mockImplementation(() => true)
  })
  beforeEach(() => spy.mockClear())
  afterAll(async () => {
    await Bun.sleep(50) // the request lines are written just after each response
    spy.mockRestore()
  })
  /** The 'request failed' lines the logger wrote so far. */
  const failedLines = () =>
    spy.mock.calls
      .map((c: unknown[]) => JSON.parse(String(c[0])))
      .filter((line: { msg: string }) => line.msg === 'request failed')

  it('renders HttpException in the standard shape with the request id', async () => {
    const r = await call(app, '/nf', { headers: { 'x-request-id': 'req-1' } })
    expect(r.status).toBe(404)
    expect(r.body).toEqual({
      statusCode: 404,
      error: 'Not Found',
      message: 'Member not found',
      code: 'NOT_FOUND',
      requestId: 'req-1',
    })
    expect(r.headers.get('content-type')).toContain('application/json')
    expect(r.headers.get('x-request-id')).toBe('req-1')
  })

  it('renders module errors with code and details', async () => {
    const r = await call(app, '/limit')
    expect(r.status).toBe(409)
    expect(r.body).toMatchObject({
      statusCode: 409,
      error: 'Conflict',
      message: 'You can borrow at most 3 books',
      code: 'LIMIT_REACHED',
      details: { max: 3 },
    })
  })

  it('sends description but never the cause', async () => {
    const r = await call(app, '/desc')
    expect(r.body.description).toBe('Phone exists')
    expect(JSON.stringify(r.body)).not.toContain('secret db text')
  })

  it('renders an exception with a custom status and code', async () => {
    const r = await call(app, '/503')
    expect([r.status, r.body.code, r.body.error]).toEqual([
      503,
      'LIBRARY_CLOSED',
      'Service Unavailable',
    ])
  })

  it('maps a thrown status() from Elysia', async () => {
    const a = await call(app, '/teapot')
    expect(a.status).toBe(418)
    expect(a.body).toMatchObject({ message: 'short and stout', code: 'IM_A_TEAPOT' })
    const b = await call(app, '/teapot-object')
    expect(b.status).toBe(409)
    expect(b.body.details).toEqual({ why: 'x' })
  })

  it('leaves a returned status() alone', async () => {
    const r = await call(app, '/returned')
    expect(r.status).toBe(404)
    expect(r.body).toBe('plain')
  })

  it('maps unknown routes to 404 NOT_FOUND', async () => {
    const r = await call(app, '/nowhere')
    expect(r.status).toBe(404)
    expect(r.body).toMatchObject({ statusCode: 404, code: 'NOT_FOUND', message: 'Not Found' })
    expect(typeof r.body.requestId).toBe('string')
  })

  it('maps invalid JSON to 400 BAD_REQUEST', async () => {
    const r = await call(app, '/json', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{bad',
    })
    expect(r.status).toBe(400)
    expect(r.body).toMatchObject({
      code: 'BAD_REQUEST',
      message: 'The request body could not be read',
    })
  })

  it('still maps validation errors (handled first)', async () => {
    const r = await call(app, '/json', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    expect(r.body.code).toBe('VALIDATION_FAILED')
  })

  describe('unexpected errors', () => {
    const original = process.env.NODE_ENV
    afterEach(() => {
      if (original === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = original
    })

    it('answers a generic 500, hides the message and logs it with the request id', async () => {
      process.env.NODE_ENV = 'production'
      const r = await call(app, '/boom', { headers: { 'x-request-id': 'req-9' } })
      expect(r.status).toBe(500)
      expect(r.body).toEqual({
        statusCode: 500,
        error: 'Internal Server Error',
        message: 'Internal server error',
        code: 'INTERNAL_SERVER_ERROR',
        requestId: 'req-9',
      })
      expect(JSON.stringify(r.body)).not.toContain('postgres')
      const logged = failedLines()[0]
      expect(logged).toMatchObject({
        level: 'error',
        requestId: 'req-9',
        err: { message: expect.stringContaining('postgres') },
      })
    })

    it('adds the stack only in development', async () => {
      process.env.NODE_ENV = 'development'
      const dev = await call(app, '/boom')
      expect(dev.body.stack).toContain('connection string')
      process.env.NODE_ENV = 'production'
      expect((await call(app, '/boom')).body).not.toHaveProperty('stack')
      delete process.env.NODE_ENV
      expect((await call(app, '/boom')).body).not.toHaveProperty('stack')
    })

    it('treats a handler that breaks its own response schema as a server error', async () => {
      const r = await call(app, '/bad-response')
      expect(r.status).toBe(500)
      expect(r.body.code).toBe('INTERNAL_SERVER_ERROR')
    })

    it('logs a thrown 5xx HttpException but not a 4xx', async () => {
      await call(app, '/503')
      expect(failedLines()).toHaveLength(1)
      await call(app, '/nf')
      expect(failedLines()).toHaveLength(1)
    })
  })
})
