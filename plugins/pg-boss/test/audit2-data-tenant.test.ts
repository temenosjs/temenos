import { afterAll, afterEach, describe, expect, it } from 'bun:test'
import { SQL } from 'bun'
import { createApp, currentTenant, job, queue, tenantFromHeader } from 'temenos'
// the framework's own writer of job data, to make data only the system can make
import { withJobTenant } from '../../../packages/temenos/src/jobs/engine'
import { pgBoss } from '../src'

const URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'
const SCHEMA = 'pgboss_audit2_tenant'
const SECRET = 'a-system-secret-of-32-characters!!'
const client = new SQL(URL)
const reachable = await client`select 1`.then(
  () => true,
  () => false,
)
if (!reachable) console.warn('pg-boss tests skipped: run `docker compose up -d postgres`')

const quiet = { logger: { level: 'silent' as const } }
const running: { stop(force?: boolean): unknown }[] = []
type Seen = { payload: unknown; tenant: string | null }

function start(seen: Seen[]) {
  const record = job(
    'record-loan',
    async (payload: unknown) => {
      seen.push({ payload, tenant: currentTenant() })
    },
    { retry: { attempts: 1 } },
  )
  const app = createApp({ ...quiet, tenant: tenantFromHeader('x-tenant') })
    .use(pgBoss({ url: URL, schema: SCHEMA, pollSeconds: 0.5 }))
    .use(record)
    .post('/add', async ({ body }) => {
      await queue.add(record, body as never)
      return 'queued'
    })
    .listen(0)
  running.push(app)
  const add = (body: unknown, tenant?: string) =>
    fetch(`http://localhost:${app.server?.port}/add`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(tenant ? { 'x-tenant': tenant } : {}) },
      body: JSON.stringify(body),
    }).then((r) => r.text())
  return { add }
}

/** Writes a job straight into the queue's table, as another writer of the database could. */
const insert = (data: unknown) =>
  client.unsafe(
    `insert into "${SCHEMA}".job (id, name, data, state, retry_limit) values (gen_random_uuid(), 'record-loan', ($1::text)::jsonb, 'created', 0)`,
    [JSON.stringify({ payload: data })],
  )
const states = async (): Promise<Record<string, number>> => {
  const rows = (await client.unsafe(
    `select state, count(*)::int as n from "${SCHEMA}".job where name = 'record-loan' group by state`,
  )) as { state: string; n: number }[]
  return Object.fromEntries(rows.map((row) => [row.state, row.n]))
}

const until = async (check: () => boolean | Promise<boolean>, ms = 12_000) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await check()) return true
    await Bun.sleep(100)
  }
  return false
}

afterEach(async () => {
  delete process.env.SERVICE_SECRET
  for (const app of running.splice(0)) await app.stop(true)
  if (reachable) await client.unsafe(`drop schema if exists ${SCHEMA} cascade`)
})
afterAll(async () => {
  await client.close()
})

describe.skipIf(!reachable)('@temenosjs/pg-boss: the tenant of a job', () => {
  it('a payload cannot name the tenant, and a stored tenant must be a valid id', async () => {
    const seen: Seen[] = []
    const { add } = start(seen)
    await add({ memberId: 'm1', $temenosTenant: 'zed' })
    await add({ memberId: 'm2', $temenosTenant: 'zed' }, 'acme')
    expect(await until(() => seen.length === 2)).toBe(true)
    expect(seen).toContainEqual({ payload: { memberId: 'm1' }, tenant: null })
    expect(seen).toContainEqual({ payload: { memberId: 'm2' }, tenant: 'acme' })

    await insert({ memberId: 'm3', $temenosTenant: "z'ed" })
    expect(await until(async () => (await states()).failed === 1)).toBe(true)
    expect(seen).toHaveLength(2)
  }, 40_000)

  it('with SERVICE_SECRET: signed jobs run in their tenant, and a job written without the signature fails', async () => {
    process.env.SERVICE_SECRET = SECRET
    const seen: Seen[] = []
    const { add } = start(seen)
    await add({ memberId: 'm1', copies: [1, 2] }, 'acme')
    await add({ memberId: 'm2' })
    expect(await until(() => seen.length === 2)).toBe(true)
    expect(seen).toContainEqual({ payload: { memberId: 'm1', copies: [1, 2] }, tenant: 'acme' })
    expect(seen).toContainEqual({ payload: { memberId: 'm2' }, tenant: null })

    // written into the table without the secret: a tenant with no signature, and one with a made-up signature
    await insert({ memberId: 'planted', $temenosTenant: 'acme' })
    await insert({ memberId: 'planted', $temenosTenant: 'acme', $temenosSig: 'v1.AAAA' })
    // a job with no tenant still runs, with none
    await insert({ memberId: 'm3' })
    expect(await until(async () => (await states()).failed === 2)).toBe(true)
    expect(await until(() => seen.length === 3)).toBe(true)
    expect(seen.filter((s) => (s.payload as { memberId: string }).memberId === 'planted')).toEqual(
      [],
    )
    expect(seen).toContainEqual({ payload: { memberId: 'm3' }, tenant: null })
  }, 40_000)

  it('with SERVICE_SECRET: a stored job moved to another tenant fails', async () => {
    process.env.SERVICE_SECRET = SECRET
    const seen: Seen[] = []
    const { add } = start(seen)
    await add({ memberId: 'later' }, 'acme') // creates the queue
    expect(await until(() => seen.length === 1)).toBe(true)
    // take a signature the system made and put it on a job for another tenant
    const signed = withJobTenant({ memberId: 'later' }, 'acme', 'record-loan') as Record<
      string,
      unknown
    >
    await insert({ ...signed, $temenosTenant: 'zed' })
    await insert(signed) // the same data unchanged is a job the system could have added
    expect(await until(async () => (await states()).failed === 1)).toBe(true)
    expect(await until(() => seen.length === 2)).toBe(true)
    expect(seen.map((s) => s.tenant)).toEqual(['acme', 'acme'])
  }, 40_000)
})
