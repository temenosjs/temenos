// resource() in an app with tenants, where no row-level security stands behind it: SQLite, MySQL and
// Postgres without policies. The routes themselves keep each tenant to its own rows.
import { Database as BunDatabase } from 'bun:sqlite'
import { afterAll, describe, expect, it } from 'bun:test'
import { SQL } from 'bun'
import { sql } from 'drizzle-orm'
import { drizzle as pgClient } from 'drizzle-orm/bun-sql'
import { drizzle as sqliteClient } from 'drizzle-orm/bun-sqlite'
import { int, mysqlTable, varchar } from 'drizzle-orm/mysql-core'
import { drizzle as mysqlClient } from 'drizzle-orm/mysql2'
import { pgTable, text as pgText, serial } from 'drizzle-orm/pg-core'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { createPool } from 'mysql2/promise'
import { createApp, database, t, tenantFromHeader } from 'temenos'
import { drizzle as pgPlugin, resource as pgResource } from '../src'
import { softDelete as pgSoftDelete, version as pgVersion } from '../src/columns'
import { drizzle as mysqlPlugin, resource as mysqlResource } from '../src/mysql'
import { drizzle as sqlitePlugin, resource as sqliteResource } from '../src/sqlite'

type Handler = { handle: (request: Request) => Response | Promise<Response> }
async function send(app: Handler, method: string, path: string, tenant?: string, body?: unknown) {
  const res = await app.handle(
    new Request(`http://localhost${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(tenant ? { 'x-tenant': tenant } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  )
  const raw = await res.text()
  // biome-ignore lint/suspicious/noExplicitAny: the body of any route of the test
  let data: any
  try {
    data = JSON.parse(raw)
  } catch {
    data = raw
  }
  return { status: res.status, data }
}

const open = {
  list: 'public',
  view: 'public',
  create: 'public',
  update: 'public',
  delete: 'public',
} as const
const quiet = {
  logger: { level: (process.env.A2R_LOG ?? 'silent') as 'silent' },
  tenant: tenantFromHeader('x-tenant'),
}

interface Fixture {
  /** The app: `/members` over a table with a tenant column, `/genres` and `/shelves` over tables without one. */
  app: Handler
  /** Every stored member as `tenant:name`, read past the app. */
  stored(): Promise<string[]>
  close(): Promise<void>
}

async function sqliteFixture(): Promise<Fixture> {
  const members = sqliteTable('a2r_members', {
    id: integer('id').primaryKey({ autoIncrement: true }),
    tenantId: text('tenant_id'),
    name: text('name').notNull(),
    role: text('role').notNull().default('member'),
  })
  const genres = sqliteTable('a2r_genres', {
    id: integer('id').primaryKey({ autoIncrement: true }),
    label: text('label').notNull(),
  })
  const raw = sqliteClient(new BunDatabase(':memory:'))
  await raw.run(
    sql.raw(
      "create table a2r_members (id integer primary key autoincrement, tenant_id text, name text not null, role text not null default 'member')",
    ),
  )
  await raw.run(
    sql.raw('create table a2r_genres (id integer primary key autoincrement, label text not null)'),
  )
  await raw.run(
    sql.raw("insert into a2r_members (tenant_id, name) values ('acme', 'ann'), ('zed', 'zoe')"),
  )
  await raw.run(sql.raw("insert into a2r_genres (label) values ('fiction')"))
  const db = database(raw)
  const app = createApp(quiet)
    .use(sqlitePlugin(db))
    .use(
      sqliteResource(members, {
        prefix: '/members',
        access: open,
        search: ['name'],
        sort: ['name'],
      }),
    )
    .use(sqliteResource(genres, { prefix: '/genres', access: open, shared: true }))
    .use(sqliteResource(genres, { prefix: '/shelves', access: open }))
    .use(
      sqliteResource(members, {
        prefix: '/loose',
        access: open,
        input: { create: t.Object({ name: t.String(), tenantId: t.Optional(t.String()) }) },
      }),
    )
  return {
    app,
    stored: async () =>
      (
        (await raw.all(sql.raw('select tenant_id, name from a2r_members order by id'))) as {
          tenant_id: string | null
          name: string
        }[]
      ).map((row) => `${row.tenant_id}:${row.name}`),
    close: async () => {},
  }
}

const MYSQL_URL =
  process.env.TEST_MYSQL_URL ?? 'mysql://temenos:temenos@127.0.0.1:13069/temenos_test'
const pool = createPool({ uri: MYSQL_URL, allowPublicKeyRetrieval: true, connectionLimit: 5 })
const mysqlReachable = await pool.query('select 1').then(
  () => true,
  () => false,
)
if (!mysqlReachable) console.warn('MySQL tests skipped: run `docker compose up -d mysql`')

async function mysqlFixture(): Promise<Fixture> {
  const members = mysqlTable('a2r_members', {
    id: int('id').autoincrement().primaryKey(),
    tenantId: varchar('tenant_id', { length: 64 }),
    name: varchar('name', { length: 100 }).notNull(),
    role: varchar('role', { length: 20 }).notNull().default('member'),
  })
  const genres = mysqlTable('a2r_genres', {
    id: int('id').autoincrement().primaryKey(),
    label: varchar('label', { length: 100 }).notNull(),
  })
  await pool.query('drop table if exists a2r_members, a2r_genres')
  await pool.query(
    "create table a2r_members (id int auto_increment primary key, tenant_id varchar(64), name varchar(100) not null, role varchar(20) not null default 'member')",
  )
  await pool.query(
    'create table a2r_genres (id int auto_increment primary key, label varchar(100) not null)',
  )
  await pool.query(
    "insert into a2r_members (tenant_id, name) values ('acme', 'ann'), ('zed', 'zoe')",
  )
  await pool.query("insert into a2r_genres (label) values ('fiction')")
  // with a schema, as an app has: without one Drizzle reads the object as connection settings
  const db = database(mysqlClient({ client: pool, schema: { members, genres }, mode: 'default' }))
  const app = createApp(quiet)
    .use(mysqlPlugin(db))
    .use(
      mysqlResource(members, {
        prefix: '/members',
        access: open,
        search: ['name'],
        sort: ['name'],
      }),
    )
    .use(mysqlResource(genres, { prefix: '/genres', access: open, shared: true }))
    .use(mysqlResource(genres, { prefix: '/shelves', access: open }))
    .use(
      mysqlResource(members, {
        prefix: '/loose',
        access: open,
        input: { create: t.Object({ name: t.String(), tenantId: t.Optional(t.String()) }) },
      }),
    )
  return {
    app,
    stored: async () =>
      (
        (await pool.query('select tenant_id, name from a2r_members order by id'))[0] as {
          tenant_id: string | null
          name: string
        }[]
      ).map((row) => `${row.tenant_id}:${row.name}`),
    close: async () => {
      await pool.query('drop table if exists a2r_members, a2r_genres')
    },
  }
}

const PG_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'
const pg = new SQL(PG_URL)
const pgReachable = await pg`select 1`.then(
  () => true,
  () => false,
)
if (!pgReachable) console.warn('Postgres tests skipped: run `docker compose up -d postgres`')

/** Postgres with a tenant column and no policy: nothing in the database keeps tenants apart. */
async function postgresFixture(): Promise<Fixture> {
  const members = pgTable('a2r_members', {
    id: serial('id').primaryKey(),
    tenantId: pgText('tenant_id'),
    name: pgText('name').notNull(),
    role: pgText('role').notNull().default('member'),
    ...pgSoftDelete(),
    ...pgVersion(),
  })
  const genres = pgTable('a2r_genres', {
    id: serial('id').primaryKey(),
    label: pgText('label').notNull(),
  })
  await pg.unsafe('drop table if exists a2r_members, a2r_genres')
  await pg.unsafe(
    "create table a2r_members (id serial primary key, tenant_id text, name text not null, role text not null default 'member', deleted_at timestamptz, version integer not null default 1)",
  )
  await pg.unsafe('create table a2r_genres (id serial primary key, label text not null)')
  await pg.unsafe(
    "insert into a2r_members (tenant_id, name) values ('acme', 'ann'), ('zed', 'zoe')",
  )
  await pg.unsafe("insert into a2r_genres (label) values ('fiction')")
  const db = database(pgClient({ client: pg }))
  const app = createApp(quiet)
    .use(pgPlugin(db))
    .use(
      pgResource(members, { prefix: '/members', access: open, search: ['name'], sort: ['name'] }),
    )
    .use(pgResource(genres, { prefix: '/genres', access: open, shared: true }))
    .use(pgResource(genres, { prefix: '/shelves', access: open }))
    .use(
      pgResource(members, {
        prefix: '/loose',
        access: open,
        input: { create: t.Object({ name: t.String(), tenantId: t.Optional(t.String()) }) },
      }),
    )
  return {
    app,
    stored: async () =>
      (
        (await pg.unsafe('select tenant_id, name from a2r_members order by id')) as {
          tenant_id: string | null
          name: string
        }[]
      ).map((row) => `${row.tenant_id}:${row.name}`),
    close: async () => {
      await pg.unsafe('drop table if exists a2r_members, a2r_genres')
    },
  }
}

afterAll(async () => {
  await pool.end()
  await pg.close()
})

describe.each([
  ['SQLite', true, sqliteFixture, false],
  ['MySQL', mysqlReachable, mysqlFixture, false],
  ['Postgres without row-level security', pgReachable, postgresFixture, true],
] as const)('resource() keeps tenants apart on %s', (_name, reachable, make, versioned) => {
  const names = (rows: { name: string }[]) => rows.map((row) => row.name)

  it.skipIf(!reachable)(
    'a tenant lists, reads, changes and deletes only its own rows',
    async () => {
      const { app, stored, close } = await make()
      try {
        const list = await send(app, 'GET', '/members', 'acme')
        expect(names(list.data.data)).toEqual(['ann'])
        expect(list.data.meta.total).toBe(1)
        expect(names((await send(app, 'GET', '/members?search=o', 'acme')).data.data)).toEqual([])
        expect(names((await send(app, 'GET', '/members?sort=-name', 'zed')).data.data)).toEqual([
          'zoe',
        ])

        expect((await send(app, 'GET', '/members/1', 'acme')).data.name).toBe('ann')
        expect((await send(app, 'GET', '/members/2', 'acme')).status).toBe(404)
        const change = { name: 'renamed', ...(versioned ? { version: 1 } : {}) }
        expect((await send(app, 'PATCH', '/members/2', 'acme', change)).status).toBe(404)
        expect((await send(app, 'DELETE', '/members/2', 'acme')).status).toBe(404)
        expect(await stored()).toEqual(['acme:ann', 'zed:zoe'])

        // its own rows work as before
        expect((await send(app, 'PATCH', '/members/2', 'zed', change)).data.name).toBe('renamed')
        expect((await send(app, 'DELETE', '/members/1', 'acme')).status).toBe(204)
        expect(names((await send(app, 'GET', '/members', 'acme')).data.data)).toEqual([])
      } finally {
        await close()
      }
    },
  )

  it.skipIf(!reachable)(
    'a created row gets the tenant of the request, never one from the body',
    async () => {
      const { app, stored, close } = await make()
      try {
        const made = await send(app, 'POST', '/members', 'acme', { name: 'new', tenantId: 'zed' })
        expect(made.status).toBe(201)
        expect(made.data.tenantId).toBe('acme')
        // also when the app's own body schema lets the column through
        const loose = await send(app, 'POST', '/loose', 'acme', { name: 'loose', tenantId: 'zed' })
        expect(loose.data.tenantId).toBe('acme')
        expect(await stored()).toEqual(['acme:ann', 'zed:zoe', 'acme:new', 'acme:loose'])
        expect(names((await send(app, 'GET', '/members', 'zed')).data.data)).toEqual(['zoe'])
      } finally {
        await close()
      }
    },
  )

  it.skipIf(!reachable)('a request with no tenant finds nothing and creates nothing', async () => {
    const { app, stored, close } = await make()
    try {
      const list = await send(app, 'GET', '/members')
      expect(list.status).toBe(200)
      expect(list.data).toEqual({ data: [], meta: { page: 1, limit: 20, total: 0, totalPages: 1 } })
      expect((await send(app, 'GET', '/members/1')).status).toBe(404)
      expect(
        (await send(app, 'PATCH', '/members/1', undefined, { name: 'x', version: 1 })).status,
      ).toBe(404)
      expect((await send(app, 'DELETE', '/members/1')).status).toBe(404)
      const made = await send(app, 'POST', '/members', undefined, { name: 'nobody' })
      expect(made.status).toBe(400)
      expect(made.data.code).toBe('TENANT_REQUIRED')
      expect(await stored()).toEqual(['acme:ann', 'zed:zoe'])
    } finally {
      await close()
    }
  })

  it.skipIf(!reachable)(
    'a table without a tenant column is served only when it says shared: true',
    async () => {
      const { app, close } = await make()
      try {
        const shared = await send(app, 'GET', '/genres', 'acme')
        expect(shared.data.data.map((g: { label: string }) => g.label)).toEqual(['fiction'])
        expect((await send(app, 'POST', '/genres', 'zed', { label: 'poetry' })).status).toBe(201)
        // not marked: refused for a request that has a tenant, on every operation
        expect((await send(app, 'GET', '/shelves', 'acme')).status).toBe(500)
        expect((await send(app, 'GET', '/shelves/1', 'acme')).status).toBe(500)
        expect((await send(app, 'POST', '/shelves', 'acme', { label: 'x' })).status).toBe(500)
        expect((await send(app, 'DELETE', '/shelves/1', 'acme')).status).toBe(500)
        expect((await send(app, 'GET', '/genres', 'acme')).data.meta.total).toBe(2)
      } finally {
        await close()
      }
    },
  )
})

describe('resource() in an app without tenants', () => {
  it('a table without a tenant column works as before', async () => {
    const genres = sqliteTable('a2r_plain', {
      id: integer('id').primaryKey({ autoIncrement: true }),
      label: text('label').notNull(),
    })
    const raw = sqliteClient(new BunDatabase(':memory:'))
    await raw.run(
      sql.raw('create table a2r_plain (id integer primary key autoincrement, label text not null)'),
    )
    const app = createApp({ logger: { level: 'silent' } })
      .use(sqlitePlugin(database(raw)))
      .use(sqliteResource(genres, { prefix: '/genres', access: open }))
    expect((await send(app, 'POST', '/genres', undefined, { label: 'fiction' })).status).toBe(201)
    expect((await send(app, 'GET', '/genres')).data.meta.total).toBe(1)
    expect((await send(app, 'DELETE', '/genres/1')).status).toBe(204)
  })
})
