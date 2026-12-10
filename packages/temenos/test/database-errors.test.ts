import { describe, expect, it } from 'bun:test'
import {
  createApp,
  Database,
  type DatabaseViolation,
  definePlugin,
  ErrorTracker,
  errors,
  routes,
} from '../src'

/** What a driver throws; the fake provider below recognizes it. */
class FakeDbError extends Error {
  constructor(
    readonly violation: DatabaseViolation,
    readonly detail = 'Key (email)=(ann@example.com) already exists.',
  ) {
    super('violates constraint')
  }
}

const captured: unknown[] = []
const fakeDb = definePlugin({
  name: 'fake-db',
  provides: [Database, ErrorTracker],
  setup: ({ provide }) => {
    provide(Database, {
      client: {},
      transaction: (fn) => fn({}),
      ping: async () => {},
      classify: (error) => (error instanceof FakeDbError ? error.violation : undefined),
    })
    provide(ErrorTracker, { capture: (error) => void captured.push(error) })
  },
})

const LoanError = errors({
  ALREADY_BORROWED: [
    409,
    'This book is already on loan',
    { constraint: 'one_active_loan_per_book' },
  ],
  LIMIT_REACHED: [409, 'Members can borrow up to 3 books'],
})
const FineError = errors({
  NEGATIVE: [422, 'A fine cannot be negative', { constraint: 'fines_amount_positive' }],
})

const throwing = (toThrow: () => unknown) =>
  createApp()
    .use(fakeDb())
    .use(
      routes('/loans', { public: true, errors: LoanError }).post('/', () => {
        throw toThrow()
      }),
    )
    .use(
      routes('/fines', { public: true }).post(
        '/',
        () => {
          throw toThrow()
        },
        { errors: FineError },
      ),
    )

async function call(toThrow: () => unknown, path = '/loans') {
  const res = await throwing(toThrow).handle(
    new Request(`http://localhost${path}`, { method: 'POST' }),
  )
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

describe('database constraint violations', () => {
  it('unique on one field: 409 DUPLICATE with the field, never the value', async () => {
    const { status, body } = await call(
      () => new FakeDbError({ kind: 'unique', constraint: 'members_email_key', fields: ['email'] }),
    )
    expect(status).toBe(409)
    expect(body).toMatchObject({
      statusCode: 409,
      error: 'Conflict',
      code: 'DUPLICATE',
      message: 'A record with this email already exists',
      field: 'email',
    })
    expect(body.requestId).toBeString()
    expect(JSON.stringify(body)).not.toContain('ann@example.com')
    expect(JSON.stringify(body)).not.toContain('members_email_key')
  })

  it('unique on several fields lists them in details', async () => {
    const { body } = await call(
      () => new FakeDbError({ kind: 'unique', fields: ['memberId', 'bookId'] }),
    )
    expect(body).toMatchObject({
      code: 'DUPLICATE',
      message: 'A record with this memberId and bookId already exists',
      details: { fields: ['memberId', 'bookId'] },
    })
    expect(body.field).toBeUndefined()
  })

  it('unique without fields still answers DUPLICATE', async () => {
    const { body } = await call(() => new FakeDbError({ kind: 'unique' }))
    expect(body).toMatchObject({ code: 'DUPLICATE', message: 'This record already exists' })
  })

  it('foreign key to a missing row: 409 REFERENCE_ERROR with the field', async () => {
    const { status, body } = await call(
      () => new FakeDbError({ kind: 'foreign-key', fields: ['memberId'] }),
    )
    expect(status).toBe(409)
    expect(body).toMatchObject({
      code: 'REFERENCE_ERROR',
      message: 'memberId refers to a record that does not exist',
      field: 'memberId',
    })
  })

  it('deleting a row others still use: 409 REFERENCE_ERROR', async () => {
    const { status, body } = await call(
      () => new FakeDbError({ kind: 'foreign-key', fields: ['id'], referenced: true }),
    )
    expect(status).toBe(409)
    expect(body).toMatchObject({
      code: 'REFERENCE_ERROR',
      message: 'This record is still used by other records',
    })
    expect(body.field).toBeUndefined()
  })

  it('not-null: 400 BAD_REQUEST naming the field', async () => {
    const { status, body } = await call(
      () => new FakeDbError({ kind: 'not-null', fields: ['title'] }),
    )
    expect(status).toBe(400)
    expect(body).toMatchObject({
      code: 'BAD_REQUEST',
      message: 'title is required',
      field: 'title',
    })
  })

  it('check: 400 BAD_REQUEST without the constraint name', async () => {
    const { status, body } = await call(
      () => new FakeDbError({ kind: 'check', constraint: 'books_copies_positive' }),
    )
    expect(status).toBe(400)
    expect(body).toMatchObject({ code: 'BAD_REQUEST', message: 'A value is not allowed' })
    expect(JSON.stringify(body)).not.toContain('books_copies_positive')
  })

  it("a module's errors({ constraint }) wins over the generic mapping", async () => {
    const { status, body } = await call(
      () =>
        new FakeDbError({
          kind: 'unique',
          constraint: 'one_active_loan_per_book',
          fields: ['bookId'],
        }),
    )
    expect(status).toBe(409)
    expect(body).toMatchObject({
      code: 'ALREADY_BORROWED',
      message: 'This book is already on loan',
    })
  })

  it('a constraint declared in a route-level errors option is found from any route of the app', async () => {
    const { status, body } = await call(
      () => new FakeDbError({ kind: 'check', constraint: 'fines_amount_positive' }),
      '/loans',
    )
    expect(status).toBe(422)
    expect(body).toMatchObject({ code: 'NEGATIVE' })
  })

  it('a constraint no errors() entry claims falls back to the generic mapping', async () => {
    const { body } = await call(
      () => new FakeDbError({ kind: 'unique', constraint: 'something_else', fields: ['isbn'] }),
    )
    expect(body).toMatchObject({ code: 'DUPLICATE', field: 'isbn' })
  })

  it('violations are client errors: not sent to the error tracker', async () => {
    captured.length = 0
    await call(() => new FakeDbError({ kind: 'unique', fields: ['email'] }))
    await call(() => new FakeDbError({ kind: 'unique', constraint: 'one_active_loan_per_book' }))
    expect(captured).toEqual([])
  })

  it('other database errors stay a generic 500 and are reported', async () => {
    captured.length = 0
    const { status, body } = await call(() => new Error('connection reset'))
    expect(status).toBe(500)
    expect(body.code).toBe('INTERNAL_SERVER_ERROR')
    expect(captured).toHaveLength(1)
  })

  it('a classifier that throws does not hide the error: generic 500', async () => {
    const broken = definePlugin({
      name: 'broken-db',
      provides: Database,
      setup: ({ provide }) =>
        provide(Database, {
          client: {},
          transaction: (fn) => fn({}),
          ping: async () => {},
          classify: () => {
            throw new Error('classifier bug')
          },
        }),
    })
    const app = createApp()
      .use(broken())
      .post('/', () => {
        throw new FakeDbError({ kind: 'unique' })
      })
    const res = await app.handle(new Request('http://localhost/', { method: 'POST' }))
    expect(res.status).toBe(500)
  })

  it('without a database provider nothing is classified', async () => {
    const app = createApp().post('/', () => {
      throw new FakeDbError({ kind: 'unique', fields: ['email'] })
    })
    const res = await app.handle(new Request('http://localhost/', { method: 'POST' }))
    expect(res.status).toBe(500)
  })

  it("one app's constraint errors are not used by another app", async () => {
    const other = createApp()
      .use(fakeDb())
      .use(
        routes('/x', { public: true }).post('/', () => {
          throw new FakeDbError({ kind: 'unique', constraint: 'one_active_loan_per_book' })
        }),
      )
    await call(() => new FakeDbError({ kind: 'unique', constraint: 'one_active_loan_per_book' }))
    const res = await other.handle(new Request('http://localhost/x', { method: 'POST' }))
    expect(((await res.json()) as { code: string }).code).toBe('DUPLICATE')
  })
})
