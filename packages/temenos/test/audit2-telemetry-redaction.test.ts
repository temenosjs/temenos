import { Database } from 'bun:sqlite'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { SQL } from 'bun'
import { drizzle } from 'drizzle-orm/bun-sql'
import { sql as q } from 'drizzle-orm/sql'
import { createLogger } from '../src/logger/logger'
import { isHiddenKey, redact, sanitizeError, scrubSecrets } from '../src/logger/redact'
import { databaseReachable, TEST_DATABASE_URL } from './db-support'

const rules = { keys: new Set<string>(), paths: [] as string[] }
const reachable = await databaseReachable()

/** Everything a log line and an error tracker would hold of this error, as one text. */
function everythingSent(error: unknown): string {
  const logged = JSON.stringify(redact({ err: error }, rules))
  const clean = sanitizeError(error as Error)
  const seen = new Set<unknown>()
  const tracked = JSON.stringify(clean, (_key, value) => {
    if (value instanceof Error) {
      if (seen.has(value)) return undefined
      seen.add(value)
      return {
        ...value,
        name: value.name,
        message: value.message,
        stack: value.stack,
        cause: value.cause,
      }
    }
    return value
  })
  return `${logged}\n${tracked}`
}

describe.skipIf(!reachable)('errors of a real Postgres server', () => {
  const sql = new SQL(TEST_DATABASE_URL)
  const db = drizzle({ client: sql })
  beforeAll(async () => {
    await sql.unsafe(`
      drop table if exists a2t_loans; drop table if exists a2t_members; drop type if exists a2t_plan;
      create type a2t_plan as enum ('free', 'gold');
      create table a2t_members (
        id int primary key, email text unique not null, plan a2t_plan, name varchar(5),
        age int constraint a2t_members_age_check check (age > 0), born date, notes jsonb);
      create table a2t_loans (id int primary key, member_id int references a2t_members(id));
      insert into a2t_members (id, email) values (1, 'first)tail-private@example.com');
      create or replace function a2t_fine(who text) returns void language plpgsql as $$
        begin raise exception 'fine % for %', 500, who using detail = 'owed by ' || who, hint = 'ask ' || who; end $$;
    `)
  })
  afterAll(async () => {
    await sql.unsafe(
      'drop function if exists a2t_fine(text); drop table if exists a2t_loans; drop table if exists a2t_members; drop type if exists a2t_plan',
    )
    await sql.close()
  })

  const PRIVATE = 'private-value-71'
  const cases: [name: string, run: () => Promise<unknown>, keeps: RegExp][] = [
    [
      'an enum value',
      () =>
        db.execute(
          q`insert into a2t_members (id, email, plan) values (2, 'b@example.com', ${PRIVATE})`,
        ),
      /22P02|enum/,
    ],
    [
      'a date out of range',
      () => db.execute(q`select ${'2026-13-45'}::date`),
      /22008|out of range/,
    ],
    [
      'an integer out of range',
      () => db.execute(q`select ${'99999999999999971'}::int`),
      /22003|out of range/,
    ],
    ['text that is not a number', () => db.execute(q`select ${PRIVATE}::int`), /22P02/],
    ['text that is not a uuid', () => db.execute(q`select ${PRIVATE}::uuid`), /22P02/],
    [
      'text that is not JSON',
      () => db.execute(q`select ${`{"a": ${PRIVATE}}`}::text::jsonb`),
      /22P02|json/,
    ],
    [
      'bytes that are not text',
      () => db.execute(q`select convert_from(${Buffer.from([0xe9, 0x61, 0x71])}::bytea, 'UTF8')`),
      /22021/,
    ],
    ['a time zone', () => db.execute(q`select now() at time zone ${PRIVATE}`), /22023/],
    [
      'a duplicate value',
      () =>
        db.execute(
          q`insert into a2t_members (id, email) values (3, ${'first)tail-private@example.com'})`,
        ),
      /a2t_members_email_key/,
    ],
    [
      'a missing reference',
      () => db.execute(q`insert into a2t_loans (id, member_id) values (1, ${71717171})`),
      /a2t_loans_member_id_fkey/,
    ],
    [
      'a failed check',
      () =>
        db.execute(
          q`insert into a2t_members (id, email, age) values (4, ${`${PRIVATE}@example.com`}, ${-71717171})`,
        ),
      /a2t_members_age_check/,
    ],
    [
      'a missing value',
      () => db.execute(q`insert into a2t_members (id, name) values (${71717171}, 'Ann')`),
      /email/,
    ],
    [
      'a string too long',
      () =>
        db.execute(
          q`insert into a2t_members (id, email, name) values (5, 'c@example.com', ${PRIVATE})`,
        ),
      /22001|too long/,
    ],
    [
      'text raised by a function',
      () => db.execute(q`select a2t_fine(${`${PRIVATE}@example.com`})`),
      /P0001/,
    ],
  ]
  const VALUES = [
    PRIVATE,
    '2026-13-45',
    'tail-private',
    '99999999999999971',
    '71717171',
    '0xe9',
    '0x61',
  ]

  for (const [name, run, keeps] of cases) {
    it(`${name}: the value is in no log line and reaches no tracker; the code or name stays`, async () => {
      let thrown: unknown
      try {
        await run()
      } catch (error) {
        thrown = error
      }
      expect(thrown).toBeInstanceOf(Error)
      const sent = everythingSent(thrown)
      for (const value of VALUES) expect(sent).not.toContain(value)
      expect(sent).toMatch(keeps)
    })
  }

  it('the same holds for the driver error on its own, without the wrapper of the data layer', async () => {
    for (const statement of [
      () => sql`insert into a2t_members (id, email, plan) values (2, 'b@example.com', ${PRIVATE})`,
      () =>
        sql`insert into a2t_members (id, email) values (3, ${'first)tail-private@example.com'})`,
      () => sql`select a2t_fine(${PRIVATE})`,
    ]) {
      const thrown = await statement().then(
        () => undefined,
        (error: unknown) => error,
      )
      expect(thrown).toBeInstanceOf(Error)
      const sent = everythingSent(thrown)
      expect(sent).not.toContain(PRIVATE)
      expect(sent).not.toContain('tail-private')
    }
  })

  it('text a function raises is left out whatever SQLSTATE the function gives it', async () => {
    await sql.unsafe(`create or replace function a2t_raise(who text, state text) returns void language plpgsql as $$
      begin raise exception 'member % owes a fine', who using errcode = state; end $$`)
    try {
      for (const state of ['22023', '23505', '42501', '40001', 'P0001']) {
        const thrown = await sql`select a2t_raise(${PRIVATE}, ${state})`.then(
          () => undefined,
          (error: unknown) => error,
        )
        expect(thrown).toBeInstanceOf(Error)
        const sent = everythingSent(thrown)
        expect(sent).not.toContain(PRIVATE)
        expect(sent).toContain(state)
      }
    } finally {
      await sql.unsafe('drop function if exists a2t_raise(text, text)')
    }
  })

  it('messages that only name things are kept as they are', async () => {
    const missing = await sql`select * from a2t_no_such_table`.then(
      () => undefined,
      (error: unknown) => error as Error,
    )
    expect(sanitizeError(missing as Error).message).toContain('a2t_no_such_table')
    const column = await sql`select no_such_column from a2t_members`.then(
      () => undefined,
      (error: unknown) => error as Error,
    )
    expect(sanitizeError(column as Error).message).toContain('no_such_column')
  })

  it('keeps the SQLSTATE and the constraint on the copy for the tracker, and drops the detail', async () => {
    const thrown =
      (await sql`insert into a2t_members (id, email) values (3, ${'first)tail-private@example.com'})`.then(
        () => undefined,
        (error: unknown) => error,
      )) as Error & Record<string, unknown>
    expect(thrown.detail).toContain('tail-private') // the driver does hold it
    const clean = sanitizeError(thrown) as Error & Record<string, unknown>
    expect(clean.errno ?? clean.code).toBe('23505')
    expect(clean.constraint).toBe('a2t_members_email_key')
    expect(clean.detail).toBeUndefined()
    expect(clean.where).toBeUndefined()
    expect(clean.message).toContain('a2t_members_email_key')
  })
})

describe('errors of SQLite', () => {
  const db = new Database(':memory:')
  db.run(`create table members (id integer primary key, email text unique not null, age int check (age > 0));
    create table loans (id integer primary key, member_id int references members(id));
    pragma foreign_keys = on;
    insert into members (id, email) values (1, 'private-value-71@example.com');
    create trigger no_delete before delete on members begin select raise(abort, 'member private-value-71 has loans'); end;`)
  const attempts: [string, () => unknown][] = [
    [
      'duplicate',
      () =>
        db.run('insert into members (id, email) values (2, ?)', ['private-value-71@example.com']),
    ],
    ['missing value', () => db.run('insert into members (id, age) values (?, 3)', [71717171])],
    [
      'failed check',
      () =>
        db.run('insert into members (id, email, age) values (3, ?, ?)', [
          'private-value-71',
          -71717171,
        ]),
    ],
    [
      'missing reference',
      () => db.run('insert into loans (id, member_id) values (1, ?)', [71717171]),
    ],
    ['text raised by a trigger', () => db.run('delete from members where id = ?', [1])],
  ]
  for (const [name, attempt] of attempts) {
    it(`${name}: no value is sent`, () => {
      let thrown: unknown
      try {
        attempt()
      } catch (error) {
        thrown = error
      }
      expect(thrown).toBeInstanceOf(Error)
      const sent = everythingSent(thrown)
      expect(sent).not.toContain('private-value-71')
      expect(sent).not.toContain('71717171')
      expect(sent).toContain('SQLITE_')
    })
  }
})

describe('errors in the shape other drivers and data libraries use (made by hand)', () => {
  const mysql = (fields: Record<string, unknown>) =>
    Object.assign(new Error(String(fields.sqlMessage)), fields)

  it('MySQL: the value goes, the column or key stays', () => {
    const duplicate = sanitizeError(
      mysql({
        code: 'ER_DUP_ENTRY',
        errno: 1062,
        sqlState: '23000',
        sqlMessage: "Duplicate entry 'ann@example.com' for key 'members.email'",
        sql: "insert into members (email) values ('ann@example.com')",
      }),
    ) as Error & Record<string, unknown>
    expect(duplicate.message).not.toContain('ann@example.com')
    expect(duplicate.message).toContain("for key 'members.email'")
    expect(duplicate.sql).toBeUndefined()
    expect(duplicate.sqlMessage).toBeUndefined()
    expect(duplicate.sqlState).toBe('23000')

    const wrong = sanitizeError(
      mysql({
        code: 'ER_TRUNCATED_WRONG_VALUE_FOR_FIELD',
        errno: 1366,
        sqlState: 'HY000',
        sqlMessage: "Incorrect integer value: 'private-value-71' for column 'age' at row 1",
      }),
    )
    expect(wrong.message).not.toContain('private-value-71')
    expect(wrong.message).toContain("column 'age'")

    const raised = sanitizeError(
      mysql({
        code: 'ER_SIGNAL_EXCEPTION',
        errno: 1644,
        sqlState: '45000',
        sqlMessage: 'fine for ann@example.com',
      }),
    )
    expect(raised.message).not.toContain('ann@example.com')
    expect(raised.message).toContain('45000')

    const missing = sanitizeError(
      mysql({
        code: 'ER_NO_SUCH_TABLE',
        errno: 1146,
        sqlState: '42S02',
        sqlMessage: "Table 'library.fines' doesn't exist",
      }),
    )
    expect(missing.message).toBe("Table 'library.fines' doesn't exist")
  })

  it('a document database: the duplicate value goes', () => {
    const error = Object.assign(
      new Error(
        'E11000 duplicate key error collection: library.members index: email_1 dup key: { email: "ann@example.com" }',
      ),
      { code: 11000, keyPattern: { email: 1 }, keyValue: { email: 'ann@example.com' } },
    )
    const sent = everythingSent(error)
    expect(sent).not.toContain('ann@example.com')
    expect(sent).toContain('E11000')
    expect((sanitizeError(error) as Error & { keyPattern?: unknown }).keyPattern).toEqual({
      email: 1,
    })
  })

  it('values kept in other fields of an error go too: what a query was run with, nested credentials', () => {
    const error = Object.assign(new Error('Validation error'), {
      args: ['ann@example.com'],
      bind: ['ann@example.com'],
      input: { email: 'ann@example.com' },
      fields: { email: 'ann@example.com' },
      errors: [{ path: 'email', value: 'ann@example.com', type: 'unique violation' }],
      config: { url: 'https://api.example.com/fines', headers: { Authorization: 'Bearer abc' } },
      parent: Object.assign(new Error('inner'), { parameters: ['ann@example.com'] }),
      status: 502,
    })
    const clean = sanitizeError(error) as Error & Record<string, unknown>
    const sent = everythingSent(error)
    expect(sent).not.toContain('ann@example.com')
    expect(sent).not.toContain('Bearer abc')
    expect(clean.status).toBe(502)
    expect(clean.errors).toEqual([{ path: 'email', value: '[REDACTED]', type: 'unique violation' }])
    expect((clean.config as { url: string }).url).toBe('https://api.example.com/fines')
  })

  it('a cause that is a plain object is logged without the values a query ran with', () => {
    const error = new Error('insert failed', { cause: { code: 'X1', params: ['ann@example.com'] } })
    const logged = JSON.stringify(redact({ err: error }, rules))
    expect(logged).not.toContain('ann@example.com')
    expect(logged).toContain('X1')
  })

  it('an ordinary error with a five-letter code of the runtime is left alone', () => {
    const error = Object.assign(new Error('write "EPIPE" to "the pipe"'), {
      code: 'EPIPE',
      syscall: 'write',
    })
    const clean = sanitizeError(error) as Error & Record<string, unknown>
    expect(clean.message).toBe('write "EPIPE" to "the pipe"')
    expect(clean.syscall).toBe('write')
  })
})

describe('database text copied into another message', () => {
  it('is cleaned by its wording', () => {
    const cleaned = (text: string) => scrubSecrets(text)
    expect(cleaned('save failed: Key (email)=(ann)tail@example.com) already exists.')).toBe(
      'save failed: Key (email)=([REDACTED]) already exists.',
    )
    expect(cleaned('save failed: invalid input value for enum plan: "hunter2"')).not.toContain(
      'hunter2',
    )
    expect(
      cleaned('save failed: value "99999999999" is out of range for type integer'),
    ).not.toContain('99999999999')
    expect(cleaned('date/time field value out of range: "2026-13-45"')).not.toContain('2026-13-45')
    expect(cleaned("Duplicate entry 'ann@example.com' for key 'email'")).toBe(
      "Duplicate entry '[REDACTED]' for key 'email'",
    )
  })
})

describe('field names', () => {
  const hidden = [
    'password',
    'Password',
    'PASSWORD',
    'passwd',
    'pwd',
    'newPassword',
    'new_password',
    'oldPassword',
    'currentPassword',
    'password_confirmation',
    'passwordConfirmation',
    'passwordConfirm',
    'confirmPassword',
    'userPassword',
    'userpassword',
    'password1',
    'passphrase',
    'pass_word',
    'secret',
    'secretKey',
    'secret_key',
    'apiSecret',
    'api_secret',
    'clientSecret',
    'client_secret',
    'webhookSecret',
    'signingSecret',
    'jwtSecret',
    'SERVICE_SECRET',
    'mfaSecret',
    'token',
    'accessToken',
    'access_token',
    'refreshToken',
    'id_token',
    'api_token',
    'apiToken',
    'resetToken',
    'reset_token',
    'bearerToken',
    'authToken',
    'x-service-token',
    'x-auth-token',
    'x-amz-security-token',
    'X-Service-Token',
    'x-csrf-token',
    'jwt',
    'bearer',
    'apiKey',
    'api_key',
    'API-KEY',
    'APIKey',
    'apikey',
    'x-api-key',
    'X-Api-Key',
    'x-goog-api-key',
    'Ocp-Apim-Subscription-Key',
    'privateKey',
    'private_key',
    'encryptionKey',
    'signingKey',
    'sessionId',
    'session_id',
    'sessionToken',
    'sid',
    'dsn',
    'SENTRY_DSN',
    'connectionString',
    'connection_string',
    'signature',
    'stripe-signature',
    'x-hub-signature-256',
    'x-razorpay-signature',
    'paddle-signature',
    'paystack-signature',
    'x-paystack-signature',
    'webhook-signature',
    'x-webhook-signature',
    'paypal-transmission-sig',
    'x-twilio-signature',
    'cookie',
    'Cookie',
    'set-cookie',
    'Set-Cookie',
    'authorization',
    'Authorization',
    'proxy-authorization',
    'otp',
    'totp',
    'otpCode',
    'cvv',
    'cvc',
    'cardNumber',
    'card_number',
    'credentials',
    'credential',
    'verificationCode',
    'recoveryCodes',
    'pin',
  ]
  const shown = [
    'tokenCount',
    'maxTokens',
    'max_tokens',
    'tokens',
    'inputTokens',
    'tokenType',
    'keyboard',
    'monkey',
    'key',
    'cacheKey',
    'idempotencyKey',
    'sortKey',
    'publicKey',
    'apiKeyId',
    'accessKeyId',
    'secretary',
    'author',
    'authorId',
    'author_id',
    'authors',
    'cookies',
    'cookieName',
    'session',
    'sessions',
    'sessionCount',
    'accountSid',
    'title',
    'email',
    'code',
    'status',
    'passed',
    'passenger',
    'compass',
    'signatureless',
    'design',
    'assigned',
    'pinned',
    'spinner',
    'cardCount',
    'number',
    'connection',
    'id',
    'memberId',
    'hotpot',
    'description',
    'path',
    'route',
    'method',
    'durationMs',
    'bookId',
    'jwtIssuer',
  ]

  it('credentials are hidden however the name is put together', () => {
    const wrong = hidden.filter((name) => !isHiddenKey(name, rules))
    expect(wrong).toEqual([])
    const out = redact(Object.fromEntries(hidden.map((name) => [name, 'v'])), rules) as Record<
      string,
      unknown
    >
    expect(Object.values(out).every((value) => value === '[REDACTED]')).toBe(true)
  })

  it('names that only look alike are logged', () => {
    const wrong = shown.filter((name) => isHiddenKey(name, rules))
    expect(wrong).toEqual([])
    const input = Object.fromEntries(shown.map((name) => [name, 'v']))
    expect(redact(input, rules)).toEqual(input)
  })

  it('a header list written as pairs is covered', () => {
    expect(
      redact(
        {
          headers: [
            ['authorization', 'Bearer abc'],
            ['accept', 'text/html'],
          ],
        },
        rules,
      ),
    ).toEqual({
      headers: [
        ['authorization', '[REDACTED]'],
        ['accept', 'text/html'],
      ],
    })
  })
})

describe('the password inside an address', () => {
  it('is removed wherever the address is written', () => {
    expect(scrubSecrets('connect postgres://app:hunter2@db.internal:5432/library failed')).toBe(
      'connect postgres://app:[REDACTED]@db.internal:5432/library failed',
    )
    const out = redact(
      {
        databaseUrl: 'postgres://app:hunter2@db/library',
        REDIS_URL: 'redis://:hunter2@cache:6379/0',
        site: new URL('https://ann:hunter2@library.example.com/books'),
        plain: 'https://library.example.com/books?page=2',
        err: new Error('upstream failed: mysql://root:hunter2@db/library'),
      },
      rules,
    )
    expect(JSON.stringify(out)).not.toContain('hunter2')
    expect(out).toMatchObject({
      databaseUrl: 'postgres://app:[REDACTED]@db/library',
      plain: 'https://library.example.com/books?page=2',
    })
    expect(sanitizeError(new Error('redis://:hunter2@cache:6379')).message).toBe(
      'redis://:[REDACTED]@cache:6379',
    )
  })

  it('a password that holds an @ is removed whole', () => {
    expect(scrubSecrets('postgres://app:hun@ter2@db.internal/library')).toBe(
      'postgres://app:[REDACTED]@db.internal/library',
    )
    expect(scrubSecrets('see http://localhost:3000/members and write to ann@example.com')).toBe(
      'see http://localhost:3000/members and write to ann@example.com',
    )
  })

  it('a very long field name that ends as a credential is still hidden', () => {
    const name = `${'x'.repeat(300)}_password`
    expect(redact({ [name]: 'hunter2' }, rules)).toEqual({ [name]: '[REDACTED]' })
    expect(redact({ ['x'.repeat(300)]: 'Dune' }, rules)).toEqual({ ['x'.repeat(300)]: 'Dune' })
  })

  it('a credential written as a header value is removed from text', () => {
    expect(scrubSecrets('sent Authorization: Bearer abcdefghijklmnopqrstuvwxyz.012345')).toBe(
      'sent Authorization: Bearer [REDACTED]',
    )
    expect(scrubSecrets('Bearer of good news')).toBe('Bearer of good news')
  })

  it('stays fast on a long text without an address', () => {
    const started = performance.now()
    scrubSecrets(`${'a://:'.repeat(200_000)}`)
    scrubSecrets(`@${'a://:x'.repeat(200_000)}`)
    scrubSecrets(`://${'a'.repeat(1_000_000)}`)
    scrubSecrets(`${'Bearer '.repeat(100_000)}`)
    expect(performance.now() - started).toBeLessThan(500)
  })
})

describe('the remembered field names', () => {
  it('follow a set of flagged names that is changed in place, also to as many other names', () => {
    const paths: string[] = []
    const keys = new Set(['title'])
    expect(redact({ title: 'T', note: 'N' }, { paths, keys })).toEqual({
      title: '[REDACTED]',
      note: 'N',
    })
    keys.delete('title')
    keys.add('note')
    expect(redact({ title: 'T', note: 'N' }, { paths, keys })).toEqual({
      title: 'T',
      note: '[REDACTED]',
    })
  })

  it('are not mixed up by a second copy with other names made while the first is running', () => {
    const paths: string[] = []
    const flagged = new Set(['dob'])
    const none = new Set<string>()
    const outer = {
      get lazy() {
        redact({ x: 1 }, { paths, keys: flagged })
        return 'x'
      },
      dob: '1990-01-01',
    }
    expect(redact(outer, { paths, keys: none })).toEqual({ lazy: 'x', dob: '1990-01-01' })
    expect(redact({ dob: '1990-01-01' }, { paths, keys: flagged })).toEqual({ dob: '[REDACTED]' })
    expect(redact({ dob: '1990-01-01' }, { paths, keys: none })).toEqual({ dob: '1990-01-01' })
  })

  it('follow a list of configured names that grows', () => {
    const paths: string[] = []
    const keys = new Set<string>()
    expect(redact({ shelf: 'A1' }, { paths, keys })).toEqual({ shelf: 'A1' })
    paths.push('shelf')
    expect(redact({ shelf: 'A1' }, { paths, keys })).toEqual({ shelf: '[REDACTED]' })
  })
})

describe('a log call never throws', () => {
  const written: string[] = []
  const logger = createLogger({
    level: 'debug',
    redact: [],
    flaggedKeys: () => new Set<string>(),
    write: (line) => void written.push(line),
  })
  const last = () => JSON.parse(written.at(-1) as string) as Record<string, unknown>

  it('a getter that throws is written as a placeholder, the other fields as usual', () => {
    logger.info('loan', {
      id: 7,
      get fine(): number {
        throw new Error('not loaded')
      },
    })
    expect(last()).toMatchObject({ msg: 'loan', id: 7, fine: '[Unreadable]' })
  })

  it('a proxy that refuses to be read is written as a placeholder', () => {
    const refusing = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error('no')
        },
        get() {
          throw new Error('no')
        },
        getPrototypeOf() {
          throw new Error('no')
        },
      },
    )
    const { proxy, revoke } = Proxy.revocable({}, {})
    revoke()
    logger.info('loan', { id: 7, refusing, proxy })
    expect(last()).toMatchObject({
      msg: 'loan',
      id: 7,
      refusing: '[Unreadable]',
      proxy: '[Unreadable]',
    })
  })

  it('a value that contains itself and a bigint are written', () => {
    const loan: Record<string, unknown> = { id: 7n, at: new Date(Number.NaN) }
    loan.self = loan
    logger.info('loan', { loan, count: 12345678901234567890n })
    expect(last()).toMatchObject({
      loan: { id: '7', at: null, self: '[Circular]' },
      count: '12345678901234567890',
    })
  })

  it('fields that cannot be read at all leave a line with the message', () => {
    const fields = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error('no')
        },
      },
    )
    expect(() => logger.warn('loan overdue', fields as Record<string, unknown>)).not.toThrow()
    expect(last()).toMatchObject({ level: 'warn', msg: 'loan overdue' })
    const error = new Error('x')
    Object.defineProperty(error, 'message', {
      get() {
        throw new Error('no')
      },
    })
    expect(() => logger.error('failed', { err: error })).not.toThrow()
    expect(last()).toMatchObject({ msg: 'failed' })
  })
})
