// Schema per tenant on real Postgres, as a role that owns nothing: a tenant's transaction resolves
// table names in the tenant's own schema only, unless the app names shared schemas.
import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test'
import { SQL } from 'bun'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sql'
import { pgTable, serial, text } from 'drizzle-orm/pg-core'
import { createApp, currentTenant, database, routes, tenantFromHeader, transaction } from 'temenos'
import { drizzle, type TenantOptions } from '../src'

type Handler = { handle: (request: Request) => Response | Promise<Response> }
async function send(app: Handler, method: string, path: string, tenant?: string) {
  const res = await app.handle(
    new Request(`http://localhost${path}`, {
      method,
      headers: tenant ? { 'x-tenant': tenant } : {},
    }),
  )
  const body = await res.text()
  let labels: string[] = []
  try {
    labels = (JSON.parse(body) as { label: string }[]).map((row) => row.label)
  } catch {}
  return { status: res.status, labels, body }
}

const ADMIN_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'
const ROLE = 'temenos_audit2_schema_app'
const APP_URL = ADMIN_URL.replace(/\/\/[^@]+@/, `//${ROLE}:apppass@`)
// names of this file's own, so other suites on the same database are left alone
const P = 'a2s'
const TABLE = 'a2s_shelves'

const admin = new SQL(ADMIN_URL)
const reachable = await admin`select 1`.then(
  () => true,
  () => false,
)
if (!reachable) console.warn('tenant schema tests skipped: run `docker compose up -d postgres`')

const appSql = new SQL(APP_URL)
const db = database(drizzleClient({ client: appSql }))
const shelves = pgTable(TABLE, { id: serial('id').primaryKey(), label: text('label').notNull() })

const tenantSchema = async (name: string, withTable = true) => {
  await admin.unsafe(`drop schema if exists ${P}_${name} cascade`)
  await admin.unsafe(`create schema ${P}_${name}`)
  await admin.unsafe(`grant usage on schema ${P}_${name} to ${ROLE}`)
  if (!withTable) return
  await admin.unsafe(
    `create table ${P}_${name}.${TABLE} (id serial primary key, label text not null)`,
  )
  await admin.unsafe(`insert into ${P}_${name}.${TABLE} (label) values ('${name}-shelf')`)
  await admin.unsafe(`grant select, insert on ${P}_${name}.${TABLE} to ${ROLE}`)
  await admin.unsafe(`grant usage on all sequences in schema ${P}_${name} to ${ROLE}`)
}
const publicLabels = async () =>
  (
    (await admin.unsafe(`select label from public.${TABLE} order by id`)) as { label: string }[]
  ).map((row) => row.label)

beforeAll(async () => {
  if (!reachable) return
  await admin.unsafe(`drop owned by ${ROLE}`).catch(() => {})
  await admin.unsafe(`drop role if exists ${ROLE}`)
  await admin.unsafe(`create role ${ROLE} login password 'apppass'`)
  // the same table name in `public`, where migrations land by default
  await admin.unsafe(`drop table if exists public.${TABLE}`)
  await admin.unsafe(`create table public.${TABLE} (id serial primary key, label text not null)`)
  await admin.unsafe(`insert into public.${TABLE} (label) values ('public-row')`)
  await admin.unsafe(`grant select, insert on public.${TABLE} to ${ROLE}`)
  await admin.unsafe(`grant usage on sequence public.${TABLE}_id_seq to ${ROLE}`)
  await admin.unsafe(`drop schema if exists ${P}_common cascade`)
  await admin.unsafe(`create schema ${P}_common`)
  await admin.unsafe(
    `create table ${P}_common.a2s_genres (id serial primary key, label text not null)`,
  )
  await admin.unsafe(`insert into ${P}_common.a2s_genres (label) values ('fiction')`)
  await admin.unsafe(`grant usage on schema ${P}_common to ${ROLE}`)
  await admin.unsafe(`grant select on ${P}_common.a2s_genres to ${ROLE}`)
  await tenantSchema('acme')
  await tenantSchema('zed')
  await tenantSchema('half', false) // onboarding began: the schema is there, its tables are not
  await tenantSchema('gone')
})
afterAll(async () => {
  if (reachable) {
    for (const name of ['acme', 'zed', 'half', 'gone', 'common'])
      await admin.unsafe(`drop schema if exists ${P}_${name} cascade`)
    await admin.unsafe(`drop table if exists public.${TABLE}`)
    await appSql.close()
    await admin.unsafe(`drop owned by ${ROLE}`).catch(() => {})
    await admin.unsafe(`drop role if exists ${ROLE}`)
  }
  await admin.close()
  stdout.mockRestore()
})

const genres = pgTable('a2s_genres', {
  id: serial('id').primaryKey(),
  label: text('label').notNull(),
})
const shelfRoutes = routes('/shelves', { public: true })
  .get('/', () => transaction(() => db.select().from(shelves).orderBy(shelves.id)))
  .post('/', () =>
    transaction(() =>
      db
        .insert(shelves)
        .values({ label: `by ${currentTenant() ?? 'nobody'}` })
        .returning(),
    ),
  )
  .get('/genres', () => transaction(() => db.select().from(genres)))
  .get('/nested', () =>
    transaction(async () => {
      const outer = await db.select().from(shelves)
      const inner = await transaction(() => db.select().from(shelves))
      return [...outer, ...inner]
    }),
  )

const logs: string[] = []
const stdout = spyOn(process.stdout, 'write').mockImplementation((line) => {
  logs.push(String(line))
  return true
})
const app = (tenant: Partial<TenantOptions> = {}) =>
  createApp({ tenant: tenantFromHeader('x-tenant'), logger: { level: 'error' } })
    .use(drizzle(db, { tenant: { schema: (id) => `${P}_${id}`, ...tenant } }))
    .use(shelfRoutes)

describe.skipIf(!reachable)(
  'schema per tenant: only the tenant schema is on the search path',
  () => {
    it('each tenant reads and writes its own schema', async () => {
      const a = app()
      expect((await send(a, 'GET', '/shelves', 'acme')).labels).toEqual(['acme-shelf'])
      expect((await send(a, 'GET', '/shelves', 'zed')).labels).toEqual(['zed-shelf'])
      expect((await send(a, 'POST', '/shelves', 'zed')).labels).toEqual(['by zed'])
      expect((await send(a, 'GET', '/shelves', 'zed')).labels).toEqual(['zed-shelf', 'by zed'])
      expect((await send(a, 'GET', '/shelves/nested', 'acme')).labels).toEqual([
        'acme-shelf',
        'acme-shelf',
      ])
    })

    it('a tenant whose schema has no such table gets an error, and nothing is written to public', async () => {
      const a = app()
      const read = await send(a, 'GET', '/shelves', 'half')
      expect(read.status).toBe(500)
      expect(read.body).not.toContain('public-row')
      expect((await send(a, 'POST', '/shelves', 'half')).status).toBe(500)
      expect(await publicLabels()).toEqual(['public-row'])
    })

    it('a schema dropped after its first use is an error from then on', async () => {
      const a = app()
      expect((await send(a, 'GET', '/shelves', 'gone')).labels).toEqual(['gone-shelf'])
      await admin.unsafe(`drop schema ${P}_gone cascade`)
      const read = await send(a, 'GET', '/shelves', 'gone')
      expect(read.status).toBe(500)
      expect(read.body).not.toContain('public-row')
      expect((await send(a, 'POST', '/shelves', 'gone')).status).toBe(500)
      expect(await publicLabels()).toEqual(['public-row'])
    })

    it('a transaction of a request with no tenant does not reach public either', async () => {
      const a = app()
      const read = await send(a, 'GET', '/shelves')
      expect(read.status).toBe(500)
      expect(read.body).not.toContain('public-row')
      expect((await send(a, 'POST', '/shelves')).status).toBe(500)
      expect(await publicLabels()).toEqual(['public-row'])
      // the connection goes back to the pool as it was: the next tenant is not affected
      expect((await send(a, 'GET', '/shelves', 'acme')).labels).toEqual(['acme-shelf'])
    })

    it('shared tables are reached through sharedSchemas, after the tenant schema', async () => {
      expect((await send(app(), 'GET', '/shelves/genres', 'acme')).status).toBe(500)
      const a = app({ sharedSchemas: [`${P}_common`] })
      expect((await send(a, 'GET', '/shelves/genres', 'acme')).labels).toEqual(['fiction'])
      expect((await send(a, 'GET', '/shelves/genres')).labels).toEqual(['fiction'])
      expect((await send(a, 'GET', '/shelves', 'acme')).labels).toEqual(['acme-shelf'])
      // the tenant's own tables still come first, and a tenant without the table gets an error
      expect((await send(a, 'GET', '/shelves', 'half')).status).toBe(500)
    })

    it('with public named as shared, the app is told about table names that exist in both', async () => {
      logs.length = 0
      const a = app({ sharedSchemas: ['public'] })
      expect((await send(a, 'GET', '/shelves', 'acme')).labels).toEqual(['acme-shelf'])
      expect(logs.join('\n')).toContain(TABLE)
      expect(logs.join('\n')).toContain('public')
    })

    it('a missing table in a tenant transaction is explained once in the log', async () => {
      logs.length = 0
      const a = app()
      await send(a, 'GET', '/shelves', 'half')
      await send(a, 'GET', '/shelves', 'half')
      const hints = logs.filter((line) => line.includes('sharedSchemas'))
      expect(hints).toHaveLength(1)
    })

    it('refuses a shared schema name that is not a plain name', () => {
      expect(() => app({ sharedSchemas: ['x"; drop schema public; --'] })).toThrow('sharedSchemas')
    })
  },
)
