import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { SQL } from 'bun'
import { Auth, createApp, Database, database, definePlugin, routes, t, transaction } from '../src'
import { testApp } from '../src/testing'
import { databaseReachable, TEST_DATABASE_URL } from './db-support'

const reachable = await databaseReachable()
if (!reachable) console.warn('rollback tests skipped: run `docker compose up -d postgres`')

// a small pool: the whole suite shares one Postgres, and a rollback test holds a connection
const client = new SQL(TEST_DATABASE_URL, { max: 2 })

/** A tiny client object, the way an ORM exposes one: `database()` can follow it into a transaction. */
type Api = {
  insert: (name: string) => Promise<unknown>
  count: () => Promise<number>
  /** A login: a session row, as an auth library writes one. */
  login: (name: string, token: string) => Promise<unknown>
  session: (token: string) => Promise<string | undefined>
}
const api = (sql: SQL): Api => ({
  insert: (name) => sql`insert into rb_members (name) values (${name})`,
  count: async () => (await sql`select count(*)::int as n from rb_members`)[0].n as number,
  login: (name, token) => sql`insert into rb_sessions (token, name) values (${token}, ${name})`,
  session: async (token) =>
    (await sql`select name from rb_sessions where token = ${token}`)[0]?.name as string | undefined,
})

const raw = api(client)
const db = database(raw)

/** A Database provider over Bun's SQL: rollback mode only ever uses this contract. */
const bunSql = definePlugin({
  name: 'bun-sql',
  provides: Database,
  setup: ({ provide }) =>
    provide(Database, {
      client: raw,
      transaction: async <T>(fn: (tx: unknown) => Promise<T>, outer?: unknown): Promise<T> => {
        const run = (tx: unknown) => fn({ ...api(tx as SQL), sql: tx })
        type Savepointer = { sql: { savepoint: (f: (tx: unknown) => Promise<T>) => Promise<T> } }
        if (outer) return (outer as Savepointer).sql.savepoint(run)
        return (await client.begin((tx) => run(tx))) as T
      },
      ping: async () => void (await client`select 1`),
    }),
})()

const app = createApp({ logger: { level: 'silent' } })
  .use(bunSql)
  .use(
    routes('/members', { public: true })
      .post(
        '/',
        async ({ body }) => {
          // a normal service write, through the wrapped db and inside a transaction
          await transaction(async () => {
            await db.insert(body.name)
          })
          return { ok: true }
        },
        { body: t.Object({ name: t.String() }) },
      )
      // a write outside transaction(): it joins the test transaction directly
      .post(
        '/plain',
        async ({ body }) => {
          await db.insert(body.name)
          return { ok: true }
        },
        { body: t.Object({ name: t.String() }) },
      )
      .get('/count', async () => ({ count: await db.count() })),
  )

/** An auth provider that keeps its sessions in the app's database, as Better Auth does. */
const sessionAuth = definePlugin({
  name: 'db-sessions',
  provides: Auth,
  setup: ({ provide }) =>
    provide(Auth, {
      getSession: async (request) => {
        const token = request.headers.get('x-session')
        const name = token ? await db.session(token) : undefined
        return name ? { user: { id: name } as never } : null
      },
    }),
})()

const withLogin = createApp({ logger: { level: 'silent' } })
  .use(bunSql)
  .use(sessionAuth)
  .use(
    routes('/auth', { public: true }).post(
      '/login',
      async ({ body }) => {
        const token = crypto.randomUUID()
        await db.login(body.name, token)
        return { token }
      },
      { body: t.Object({ name: t.String() }) },
    ),
  )
  .use(routes('/me').get('/', ({ user }) => ({ id: user.id })))

describe.skipIf(!reachable)('testApp({ database: "rollback" })', () => {
  beforeAll(async () => {
    await client`drop table if exists rb_members`
    await client`create table rb_members (id serial primary key, name text not null unique)`
    await client`drop table if exists rb_sessions`
    await client`create table rb_sessions (token text primary key, name text not null)`
    // name is unique: a second insert of the same name fails in the database, as a real conflict does
  })
  afterAll(async () => {
    if (reachable) await client`drop table if exists rb_members, rb_sessions`
    await client.close()
  })

  it('undoes everything a test wrote', async () => {
    const before = await raw.count()
    const t1 = testApp(app, { database: 'rollback' })
    expect((await t1.client.members.post({ name: 'Ann' })).status).toBe(201)
    await t1.stop()
    expect(await raw.count()).toBe(before)
  })

  it('isolates one test from the next', async () => {
    for (const name of ['first', 'second']) {
      const t1 = testApp(app, { database: 'rollback' })
      await t1.client.members.post({ name })
      await t1.stop()
    }
    expect(await raw.count()).toBe(0)
  })

  it('a failed statement fails only its own request', async () => {
    const t1 = testApp(app, { database: 'rollback' })
    expect((await t1.client.members.plain.post({ name: 'Cy' })).status).toBe(201)
    // a unique violation outside transaction(): Postgres aborts the transaction it ran in
    expect((await t1.client.members.plain.post({ name: 'Cy' })).status).toBe(500)
    // the requests after it still work, and see what the earlier ones wrote
    expect((await t1.client.members.plain.post({ name: 'Dee' })).status).toBe(201)
    expect((await t1.client.members.post({ name: 'Eve' })).status).toBe(201)
    expect((await t1.client.members.count.get()).data).toEqual({ count: 3 })
    // so does the test body, which joins the same transaction
    expect(await db.count()).toBe(3)
    await t1.stop()
    expect(await raw.count()).toBe(0)
  })

  it('a failed statement inside transaction() fails only its own request', async () => {
    const t1 = testApp(app, { database: 'rollback' })
    expect((await t1.client.members.post({ name: 'Flo' })).status).toBe(201)
    expect((await t1.client.members.post({ name: 'Flo' })).status).toBe(500)
    expect((await t1.client.members.post({ name: 'Gus' })).status).toBe(201)
    expect((await t1.client.members.count.get()).data).toEqual({ count: 2 })
    await t1.stop()
    expect(await raw.count()).toBe(0)
  })

  it('requests sent at the same time each get their own savepoint', async () => {
    const t1 = testApp(app, { database: 'rollback' })
    const statuses = await Promise.all(
      ['Hal', 'Hal', 'Ida', 'Hal', 'Jo'].map(
        async (name) => (await t1.client.members.plain.post({ name })).status,
      ),
    )
    expect(statuses.filter((s) => s === 201)).toHaveLength(3)
    expect(statuses.filter((s) => s === 500)).toHaveLength(2)
    expect((await t1.client.members.count.get()).data).toEqual({ count: 3 })
    await t1.stop()
    expect(await raw.count()).toBe(0)
  })

  it('without rollback the row stays', async () => {
    const t2 = testApp(app)
    expect((await t2.client.members.post({ name: 'Raj' })).status).toBe(201)
    await t2.stop()
    expect(await raw.count()).toBe(1)
    await client`delete from rb_members`
  })

  it('a login made in the test is seen by the session lookup of the next request', async () => {
    const t1 = testApp(withLogin, { database: 'rollback', auth: 'real' })
    const login = await t1.client.auth.login.post({ name: 'Kim' })
    expect(login.status).toBe(201)
    const token = (login.data as { token: string }).token
    // the session row exists only inside the test transaction: the user lookup must run in it
    const me = await t1.request('/me/', { headers: { 'x-session': token } })
    expect(me.status).toBe(200)
    expect(await me.json()).toEqual({ id: 'Kim' })
    expect((await t1.request('/me/')).status).toBe(401)
    await t1.stop()
    expect((await client`select count(*)::int as n from rb_sessions`)[0].n).toBe(0)
  })

  it('says so when the app has no Database provider', async () => {
    const bare = createApp({ logger: { level: 'silent' } }).use(
      routes('/x', { public: true }).get('/', () => 'x'),
    )
    const t3 = testApp(bare, { database: 'rollback' })
    // the transaction opens on the first request, by when the database plugin would have started
    const res = await t3.request('/x/')
    expect(res.status).toBe(500)
  })
})
