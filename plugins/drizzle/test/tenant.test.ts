// Row-level security and schema-per-tenant on real Postgres. The app connects as a role that owns nothing:
// an owner or a superuser skips row-level security, which is the one thing a user must get right.
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { SQL } from 'bun'
import { eq } from 'drizzle-orm'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sql'
import { integer, pgTable, serial, text } from 'drizzle-orm/pg-core'
import { createApp, database, routes, t, tenantFromHeader, transaction, withTenant } from 'temenos'
import { runWithContext } from '../../../packages/temenos/src/context'
import { testApp } from '../../../packages/temenos/src/testing'
import { drizzle } from '../src'
import { tenantId, tenantPolicy } from '../src/columns'
import { resource } from '../src/resource'

type Handler = { handle: (request: Request) => Response | Promise<Response> }
/** One request to an app, as a client would send it. */
async function send(app: Handler, method: string, path: string, tenant?: string, body?: unknown) {
  const res = await app.handle(
    new Request(`http://localhost${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(tenant ? { 'x-tenant': tenant } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  )
  const text = await res.text()
  let data: any
  try {
    data = JSON.parse(text)
  } catch {
    data = text
  }
  return { status: res.status, data }
}

const ADMIN_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'
const APP_URL = ADMIN_URL.replace(/\/\/[^@]+@/, '//temenos_tenant_app:apppass@')

const admin = new SQL(ADMIN_URL)
const reachable = await admin`select 1`.then(
  () => true,
  () => false,
)
if (!reachable) console.warn('tenant tests skipped: run `docker compose up -d postgres`')

const loans = pgTable(
  'tn_loans',
  {
    id: serial('id').primaryKey(),
    tenantId: tenantId(),
    bookId: integer('book_id').notNull(),
    note: text('note'),
  },
  () => [tenantPolicy()],
).enableRLS()

const appSql = new SQL(APP_URL)
const db = database(drizzleClient({ client: appSql }))

const loanRoutes = routes('/loans')
  .post(
    '/',
    ({ body }) =>
      transaction(async () => {
        const [row] = await db.insert(loans).values({ bookId: body.bookId }).returning()
        return row
      }),
    { body: t.Object({ bookId: t.Number() }), public: true },
  )
  .get('/', () => transaction(() => db.select().from(loans).orderBy(loans.id)), { public: true })
  // forgot transaction(): fails closed
  .get('/no-tx', () => db.select().from(loans), { public: true })
  .post(
    '/nested',
    () =>
      transaction(async () => {
        await transaction(async () => {
          await db.insert(loans).values({ bookId: 7 })
        })
        return db.select().from(loans)
      }),
    { public: true },
  )

beforeAll(async () => {
  if (!reachable) return
  await admin.unsafe('drop owned by temenos_tenant_app').catch(() => {})
  await admin.unsafe('drop role if exists temenos_tenant_app')
  await admin.unsafe("create role temenos_tenant_app login password 'apppass'")
  await admin`drop table if exists tn_loans`
  await admin.unsafe(`create table tn_loans (
    id serial primary key,
    tenant_id text not null default nullif(current_setting('app.tenant_id', true), ''),
    book_id int not null, note text)`)
  await admin.unsafe('alter table tn_loans enable row level security')
  await admin.unsafe(`create policy tenant_isolation on tn_loans for all
    using (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
    with check (tenant_id = nullif(current_setting('app.tenant_id', true), ''))`)
  await admin.unsafe('grant select, insert, update, delete on tn_loans to temenos_tenant_app')
  await admin.unsafe('grant usage, select on all sequences in schema public to temenos_tenant_app')
  // schema per tenant
  for (const name of ['acme', 'zed']) {
    await admin.unsafe(`drop schema if exists t_${name} cascade`)
    await admin.unsafe(`create schema t_${name}`)
    await admin.unsafe(
      `create table t_${name}.shelves (id serial primary key, label text not null)`,
    )
    await admin.unsafe(`insert into t_${name}.shelves (label) values ('${name}-shelf')`)
    await admin.unsafe(`grant usage on schema t_${name} to temenos_tenant_app`)
    await admin.unsafe(`grant select, insert on t_${name}.shelves to temenos_tenant_app`)
  }
})
afterAll(async () => {
  if (reachable) {
    await admin`drop table if exists tn_loans`
    await admin.unsafe('drop schema if exists t_acme cascade')
    await admin.unsafe('drop schema if exists t_zed cascade')
    await appSql.close()
    await admin.unsafe('drop owned by temenos_tenant_app').catch(() => {})
    await admin.unsafe('drop role if exists temenos_tenant_app')
  }
  await admin.close()
})

describe.skipIf(!reachable)('row-level security per tenant', () => {
  const app = () =>
    createApp({ tenant: tenantFromHeader('x-tenant') })
      .use(drizzle(db, { tenant: { rls: true } }))
      .use(loanRoutes)
  const bookIds = (rows: { bookId: number }[]) => rows.map((l) => l.bookId)

  it('each tenant inserts and sees only its own rows, and never writes tenant_id itself', async () => {
    const a = app()
    const created = await send(a, 'POST', '/loans', 'acme', { bookId: 1 })
    expect(created.status).toBe(201)
    expect(created.data).toMatchObject({ tenantId: 'acme', bookId: 1 })
    await send(a, 'POST', '/loans', 'zed', { bookId: 2 })
    await send(a, 'POST', '/loans', 'acme', { bookId: 3 })
    expect(bookIds((await send(a, 'GET', '/loans', 'acme')).data)).toEqual([1, 3])
    expect(bookIds((await send(a, 'GET', '/loans', 'zed')).data)).toEqual([2])
    expect((await send(a, 'GET', '/loans', 'nobody')).data).toEqual([])
  })

  it('a request without a tenant sees nothing and cannot insert (fails closed)', async () => {
    const a = app()
    expect((await send(a, 'GET', '/loans')).data).toEqual([])
    expect((await send(a, 'POST', '/loans', undefined, { bookId: 9 })).status).toBe(500)
    expect(await admin`select count(*)::int as n from tn_loans where book_id = 9`).toEqual([
      { n: 0 },
    ])
  })

  it('a query outside transaction() shows nothing, even for a tenant', async () => {
    expect((await send(app(), 'GET', '/loans/no-tx', 'acme')).data).toEqual([])
  })

  it('a nested transaction keeps the tenant (a savepoint is the same transaction)', async () => {
    const res = await send(app(), 'POST', '/loans/nested', 'zed')
    expect(bookIds(res.data)).toContain(7)
    expect(res.data.every((l: { tenantId: string }) => l.tenantId === 'zed')).toBe(true)
  })

  it('the setting ends with the transaction: the next user of the connection has no tenant', async () => {
    const a = app()
    for (let i = 0; i < 6; i++) await send(a, 'GET', '/loans', 'acme')
    expect(await db.select().from(loans)).toEqual([])
  })

  it('overlapping requests of different tenants do not mix', async () => {
    const a = app()
    const ids = ['acme', 'zed', 'acme', 'zed', 'acme', 'zed']
    const answers = await Promise.all(ids.map((id) => send(a, 'GET', '/loans', id)))
    for (const [i, id] of ids.entries())
      expect(answers[i]?.data.every((l: { tenantId: string }) => l.tenantId === id)).toBe(true)
  })

  it('a nested transaction for another tenant sees that tenant, and the outer one gets its own back', async () => {
    await send(app(), 'POST', '/loans', 'zed', { bookId: 61 })
    const mixed = app().get(
      '/mixed2',
      () =>
        transaction(async () => {
          const inner = await withTenant('zed', () =>
            transaction(async () => bookIdsOf(await db.select().from(loans))),
          )
          const outer = bookIdsOf(await db.select().from(loans))
          return { inner, outer }
        }),
      { public: true },
    )
    const res = await send(mixed, 'GET', '/mixed2', 'acme')
    expect(res.data.inner).toContain(61)
    expect(res.data.outer).not.toContain(61)
    expect(res.data.outer.length).toBeGreaterThan(0)
  })

  it('rollback test mode keeps tenants apart (each request is a savepoint)', async () => {
    const t = testApp(app(), { database: 'rollback' })
    try {
      const created = await t.request('/loans', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-tenant': 'acme' },
        body: JSON.stringify({ bookId: 41, tenantId: 'zed' }),
      })
      expect(created.status).toBe(201)
      expect(((await created.json()) as { tenantId: string }).tenantId).toBe('acme')
      const read = async (tenant?: string) =>
        bookIdsOf(
          (await (
            await t.request('/loans', { headers: tenant ? { 'x-tenant': tenant } : {} })
          ).json()) as { bookId: number }[],
        )
      expect(await read('acme')).toContain(41)
      expect(await read('zed')).not.toContain(41)
      expect(await read()).toEqual([])
    } finally {
      await t.stop()
    }
    expect(await admin`select count(*)::int as n from tn_loans where book_id = 41`).toEqual([
      { n: 0 },
    ])
  })

  it('rollback test mode over a real port: requests from another client are rolled back too', async () => {
    const t = testApp(app(), { database: 'rollback' })
    try {
      const { url } = await t.serve()
      const created = await fetch(`${url}/loans`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-tenant': 'zed' },
        body: JSON.stringify({ bookId: 51 }),
      })
      expect(created.status).toBe(201)
      const rows = (await (
        await fetch(`${url}/loans`, { headers: { 'x-tenant': 'zed' } })
      ).json()) as { bookId: number }[]
      expect(bookIdsOf(rows)).toContain(51)
    } finally {
      await t.stop()
    }
    expect(await admin`select count(*)::int as n from tn_loans where book_id = 51`).toEqual([
      { n: 0 },
    ])
  })

  it('a job takes its tenant with withTenant()', async () => {
    await send(app(), 'POST', '/loans', 'acme', { bookId: 11 })
    const job = app().get('/job', () =>
      // a job has no request to take a tenant from: it names one
      withTenant('acme', () => transaction(async () => bookIdsOf(await db.select().from(loans)))),
    )
    expect((await send(job, 'GET', '/job')).data).toContain(11)
    expect((await send(job, 'GET', '/job')).data).not.toContain(2)
  })
})

const bookIdsOf = (rows: { bookId: number }[]) => rows.map((l) => l.bookId)

// A savepoint of another tenant (withTenant() inside a request, or every request of a test that
// runs in one rollback transaction) gets that tenant for its own length, then the outer one again.
describe.skipIf(!reachable)('row-level security in savepoints', () => {
  const app = () =>
    createApp({ tenant: tenantFromHeader('x-tenant') })
      .use(drizzle(db, { tenant: { rls: true } }))
      .use(loanRoutes)

  it('a savepoint of another tenant sees only that tenant, then the outer tenant again', async () => {
    await send(app(), 'POST', '/loans', 'acme', { bookId: 31 })
    await send(app(), 'POST', '/loans', 'zed', { bookId: 32 })
    const mixed = app().get('/mixed', () =>
      transaction(async () => {
        const inner = await withTenant('zed', () =>
          transaction(async () => bookIdsOf(await db.select().from(loans))),
        )
        const after = bookIdsOf(await db.select().from(loans))
        return { inner, after }
      }),
    )
    const { data } = await send(mixed, 'GET', '/mixed', 'acme')
    expect(data.inner).toContain(32)
    expect(data.inner).not.toContain(31)
    expect(data.after).toContain(31)
    expect(data.after).not.toContain(32)
  })

  it('a savepoint of another tenant that rolls back leaves the outer tenant in place', async () => {
    const failing = app().get('/failing', () =>
      transaction(async () => {
        await withTenant('zed', () =>
          transaction(async () => {
            throw new Error('undo')
          }),
        ).catch(() => {})
        return bookIdsOf(await db.select().from(loans))
      }),
    )
    const { data } = await send(failing, 'GET', '/failing', 'acme')
    expect(data).toContain(31)
    expect(data).not.toContain(32)
  })

  it('applies to each request of a rollback test, and leaves nothing behind', async () => {
    const t = testApp(app(), { database: 'rollback' })
    await t.ready()
    const created = await t.request('/loans', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-tenant': 'acme' },
      body: JSON.stringify({ bookId: 41, tenantId: 'zed' }),
    })
    expect(created.status).toBe(201)
    expect(await created.json()).toMatchObject({ tenantId: 'acme', bookId: 41 })
    await t.request('/loans', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-tenant': 'zed' },
      body: JSON.stringify({ bookId: 42 }),
    })
    const list = async (tenant: string) =>
      bookIdsOf(
        (await (await t.request('/loans', { headers: { 'x-tenant': tenant } })).json()) as {
          bookId: number
        }[],
      )
    const acme = await list('acme')
    expect(acme).toContain(41)
    expect(acme).not.toContain(42)
    const zed = await list('zed')
    expect(zed).toContain(42)
    expect(zed).not.toContain(41)
    // a request with no tenant after them still sees nothing
    expect(await (await t.request('/loans')).json()).toEqual([])
    await t.stop()
    expect(await admin`select count(*)::int as n from tn_loans where book_id in (41, 42)`).toEqual([
      { n: 0 },
    ])
  })
})

// After a transaction that set the tenant, Postgres keeps the setting on that connection as '' (not
// unset). With one connection every request reuses it, so "no tenant" must still fail closed there.
describe.skipIf(!reachable)('row-level security on a reused connection', () => {
  const oneSql = new SQL({ url: APP_URL, max: 1 })
  const oneDb = database(drizzleClient({ client: oneSql }))
  const oneRoutes = routes('/loans')
    .post(
      '/',
      ({ body }) =>
        transaction(async () => {
          const [row] = await oneDb.insert(loans).values({ bookId: body.bookId }).returning()
          return row
        }),
      { body: t.Object({ bookId: t.Number() }), public: true },
    )
    .get('/', () => transaction(() => oneDb.select().from(loans)), { public: true })
  const app = () =>
    createApp({ tenant: tenantFromHeader('x-tenant') })
      .use(drizzle(oneDb, { tenant: { rls: true } }))
      .use(oneRoutes)
  afterAll(() => oneSql.close())

  it('a request without a tenant cannot insert after a tenant used the connection', async () => {
    const a = app()
    expect((await send(a, 'GET', '/loans', 'acme')).status).toBe(200)
    expect((await send(a, 'POST', '/loans', undefined, { bookId: 21 })).status).toBe(500)
    expect(await admin`select count(*)::int as n from tn_loans where book_id = 21`).toEqual([
      { n: 0 },
    ])
  })

  it('a request without a tenant sees no rows after a tenant used the connection', async () => {
    const a = app()
    await send(a, 'POST', '/loans', 'acme', { bookId: 22 })
    // a row with an empty tenant, as an older default could have written it
    await admin`insert into tn_loans (tenant_id, book_id) values ('', 23)`
    expect((await send(a, 'GET', '/loans')).data).toEqual([])
    expect(await oneDb.select().from(loans)).toEqual([])
  })
})

describe.skipIf(!reachable)('resource() on a table with tenantId() (ADR-197)', () => {
  const loanResource = resource(loans, {
    access: { list: 'public', view: 'public', create: 'public', update: 'public' },
  })
  const app = () =>
    createApp({ tenant: tenantFromHeader('x-tenant') })
      .use(drizzle(db, { tenant: { rls: true } }))
      .use(loanResource)

  it('a client cannot name the tenant of the row it creates or edits', async () => {
    const a = app()
    const made = await send(a, 'POST', '/tn_loans', 'acme', { bookId: 41, tenantId: 'zed' })
    if (made.status === 201) {
      expect(made.data.tenantId).toBe('acme')
      const moved = await send(a, 'PATCH', `/tn_loans/${made.data.id}`, 'acme', {
        tenantId: 'zed',
        note: 'renewed',
      })
      expect(moved.status === 422 || moved.data.tenantId === 'acme').toBe(true)
    } else expect(made.status).toBe(422)
    // each tenant lists its own rows only
    await send(a, 'POST', '/tn_loans', 'zed', { bookId: 42 })
    const listed = (await send(a, 'GET', '/tn_loans', 'acme')).data.data as { bookId: number }[]
    expect(listed.map((row) => row.bookId)).not.toContain(42)
    await admin`delete from tn_loans where book_id = 42`
    const rows = await admin`select tenant_id from tn_loans where book_id = 41`
    expect(rows.every((row: { tenant_id: string }) => row.tenant_id === 'acme')).toBe(true)
    await admin`delete from tn_loans where book_id = 41`
  })
})

describe.skipIf(!reachable)('schema per tenant', () => {
  const shelves = pgTable('shelves', {
    id: serial('id').primaryKey(),
    label: text('label').notNull(),
  })
  const shelfRoutes = routes('/shelves').get(
    '/',
    () => transaction(() => db.select().from(shelves)),
    {
      public: true,
    },
  )
  const app = (schema: (id: string) => string = (id) => `t_${id}`) =>
    createApp({ tenant: tenantFromHeader('x-tenant') })
      .use(drizzle(db, { tenant: { schema } }))
      .use(shelfRoutes)

  it('each tenant reads its own schema', async () => {
    const a = app()
    expect(
      (await send(a, 'GET', '/shelves', 'acme')).data.map((s: { label: string }) => s.label),
    ).toEqual(['acme-shelf'])
    expect(
      (await send(a, 'GET', '/shelves', 'zed')).data.map((s: { label: string }) => s.label),
    ).toEqual(['zed-shelf'])
  })

  it('a tenant without a schema is an error, and a bad schema name is refused', async () => {
    expect((await send(app(), 'GET', '/shelves', 'ghost')).status).toBe(500)
    expect(
      (
        await send(
          app(() => 'x"; drop schema public; --'),
          'GET',
          '/shelves',
          'acme',
        )
      ).status,
    ).toBe(500)
    expect(
      await admin`select 1 from information_schema.schemata where schema_name = 'public'`,
    ).toHaveLength(1)
  })

  it('a tenant without a schema never falls through to a table in public (ADR-197)', async () => {
    await admin.unsafe('create table public.shelves (id serial primary key, label text not null)')
    await admin.unsafe("insert into public.shelves (label) values ('shared-shelf')")
    await admin.unsafe('grant select on public.shelves to temenos_tenant_app')
    try {
      const answer = await send(app(), 'GET', '/shelves', 'ghost')
      expect(answer.status).toBe(500)
      expect(JSON.stringify(answer.data)).not.toContain('shared-shelf')
    } finally {
      await admin.unsafe('drop table public.shelves')
    }
  })

  it('refuses a schema name Postgres would cut short (ADR-197)', async () => {
    const long = `t_${'a'.repeat(70)}`
    expect(
      (
        await send(
          app(() => long),
          'GET',
          '/shelves',
          'acme',
        )
      ).status,
    ).toBe(500)
  })

  it('without a tenant the search path stays as it is', async () => {
    expect((await send(app(), 'GET', '/shelves')).status).toBe(500) // no "shelves" table in public
  })
})
