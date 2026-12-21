// The checks every Drizzle Postgres client must pass, shared by the local driver tests and the hosted
// runs: transactions and savepoints, constraint classification naming schema properties, the cron lock
// and the outbox claim. Tables carry a prefix so runs against a shared hosted database do not collide.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { eq, sql } from 'drizzle-orm'
import type { drizzle as nodePg } from 'drizzle-orm/node-postgres'
import { integer, pgTable, serial, text } from 'drizzle-orm/pg-core'
import { createApp, Database, type database, transaction } from 'temenos'
import { getProvider, registryOf } from '../../../../packages/temenos/src/plugins/registry'
import { drizzle, outboxTable } from '../../src'
import { outboxStore } from '../../src/outbox'

export function pgSchema(prefix: string) {
  const members = pgTable(`${prefix}_members`, {
    id: serial('id').primaryKey(),
    email: text('email').notNull().unique(),
    displayName: text('display_name').notNull(),
  })
  const loans = pgTable(`${prefix}_loans`, {
    id: serial('id').primaryKey(),
    memberId: integer('member_id')
      .notNull()
      .references(() => members.id),
  })
  return { members, loans }
}
export type PgSchema = ReturnType<typeof pgSchema>
type Schema = PgSchema
// each driver's own client type is wrapped by database(); the plugin only needs transaction() and execute()
export type AnyPgDb = ReturnType<typeof database<ReturnType<typeof nodePg<Schema>>>>

export interface PgSuite {
  /** What the describe block is called. */
  label: string
  /** Table name prefix: letters, digits and `_` only. */
  prefix: string
  skip: boolean
  make(schema: Schema): { db: AnyPgDb; close(): Promise<void> }
  /** Runs one raw statement outside the app (DDL, truncate). */
  exec(statement: string): Promise<unknown>
}

const caught = (work: () => PromiseLike<unknown>) =>
  Promise.resolve(work()).then(
    () => undefined,
    (e: unknown) => e,
  )

export function describePgChecks({ label, prefix, skip, make, exec }: PgSuite) {
  const schema = pgSchema(prefix)
  const { members, loans } = schema
  const t = { members: `${prefix}_members`, loans: `${prefix}_loans`, outbox: `${prefix}_outbox` }

  // bun runs a skipped block's body too, so the client is only made when the block will run
  if (skip) {
    describe.skip(label, () => it('not run', () => {}))
    return
  }
  describe(label, () => {
    const { db, close } = make(schema)
    const outbox = outboxTable(t.outbox)
    const app = createApp().use(drizzle(db, { outbox }))
    const provider = async () => {
      await app.handle(new Request('http://localhost/none'))
      const found = getProvider(registryOf(app), Database)
      if (!found) throw new Error('no Database provider')
      return found
    }

    beforeAll(async () => {
      await exec(`drop table if exists ${t.loans}, ${t.members}, ${t.outbox}`)
      await exec(
        `create table ${t.members} (id serial primary key, email text not null unique, display_name text not null)`,
      )
      await exec(
        `create table ${t.loans} (id serial primary key, member_id int not null references ${t.members}(id))`,
      )
      await exec(`create table ${t.outbox} (
        id text primary key, name text not null, payload jsonb not null, request_id text, user_id text,
        created_at timestamptz not null default now(), attempts integer not null default 0,
        next_attempt_at timestamptz not null default now(), locked_until timestamptz,
        delivered_at timestamptz, failed_at timestamptz, last_error text, done jsonb not null default '[]')`)
    })
    afterAll(async () => {
      await exec(`drop table if exists ${t.loans}, ${t.members}, ${t.outbox}`)
      await close()
    })
    beforeEach(async () => {
      await exec(`truncate ${t.loans}, ${t.members}, ${t.outbox} restart identity cascade`)
    })

    it('ping and transaction work; a throw rolls back, and savepoints keep the outer work', async () => {
      const p = await provider()
      await expect(p.ping()).resolves.toBeUndefined()
      const failing = createApp()
        .use(drizzle(db))
        .get('/bad', () =>
          transaction(async () => {
            await db.insert(members).values({ email: 'gone@example.com', displayName: 'Gone' })
            throw new Error('rollback')
          }),
        )
      expect((await failing.handle(new Request('http://localhost/bad'))).status).toBe(500)
      expect(await db.select().from(members)).toHaveLength(0)

      const nested = createApp()
        .use(drizzle(db))
        .get('/nest', () =>
          transaction(async () => {
            await db.insert(members).values({ email: 'outer@example.com', displayName: 'Outer' })
            await transaction(async () => {
              await db.insert(members).values({ email: 'inner@example.com', displayName: 'Inner' })
              throw new Error('inner fails')
            }).catch(() => {})
            return 'ok'
          }),
        )
      expect((await nested.handle(new Request('http://localhost/nest'))).status).toBe(200)
      expect((await db.select().from(members)).map((m) => m.email)).toEqual(['outer@example.com'])
    })

    it('runs concurrent transactions, each on its own connection', async () => {
      const many = createApp()
        .use(drizzle(db))
        .get('/add/:n', ({ params }) =>
          transaction(async () => {
            await db
              .insert(members)
              .values({ email: `m${params.n}@example.com`, displayName: `M${params.n}` })
            await Bun.sleep(20)
            return 'ok'
          }),
        )
      const statuses = await Promise.all(
        Array.from({ length: 8 }, (_, n) =>
          many.handle(new Request(`http://localhost/add/${n}`)).then((r) => r.status),
        ),
      )
      expect(statuses).toEqual(Array(8).fill(200))
      expect(await db.select().from(members)).toHaveLength(8)
    })

    it('classifies unique, foreign key (both ways) and not-null, naming schema properties', async () => {
      const { classify } = await provider()
      await db.insert(members).values({ email: 'a@example.com', displayName: 'A' })
      await db.insert(loans).values({ memberId: 1 })
      expect(
        classify?.(
          await caught(() =>
            db.insert(members).values({ email: 'a@example.com', displayName: 'B' }),
          ),
        ),
      ).toEqual({ kind: 'unique', constraint: `${t.members}_email_key`, fields: ['email'] })
      expect(
        classify?.(await caught(() => db.insert(loans).values({ memberId: 9 }))),
      ).toMatchObject({ kind: 'foreign-key', fields: ['memberId'] })
      expect(
        classify?.(await caught(() => db.delete(members).where(eq(members.id, 1)))),
      ).toMatchObject({ kind: 'foreign-key', referenced: true })
      expect(
        classify?.(
          await caught(() =>
            db.execute(sql`insert into ${members} (email, display_name) values ('x', null)`),
          ),
        ),
      ).toMatchObject({ kind: 'not-null', fields: ['displayName'] })
      expect(classify?.(new Error('boom'))).toBeUndefined()
    })

    it('the cron lock lets one holder run and frees the lock afterwards', async () => {
      const { tryLock } = await provider()
      if (!tryLock) throw new Error('no tryLock')
      const key = `${prefix}-k`
      // the holder keeps the lock until the second try has answered: a fixed sleep raced the
      // round trips of a remote pooler (the second try got the lock before the first had it)
      let entered = () => {}
      const inside = new Promise<void>((resolve) => {
        entered = resolve
      })
      let release = () => {}
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      const first = tryLock(key, async () => {
        entered()
        await held
      })
      await inside
      expect(await tryLock(key, async () => {})).toBe(false)
      release()
      expect(await first).toBe(true)
      expect(await tryLock(key, async () => {})).toBe(true)
    })

    it('the outbox writes in a transaction and claims an event once', async () => {
      const store = outboxStore(db, outbox)
      const entry = {
        id: 'a',
        name: 'loan.created',
        payload: { loanId: 'a' },
        requestId: 'r',
        userId: 'u',
      }
      await db.transaction(async (tx) => {
        await store.write(tx, entry)
      })
      const claims = await Promise.all([
        store.claim({ names: ['loan.created'], limit: 5, leaseMs: 60_000 }),
        store.claim({ names: ['loan.created'], limit: 5, leaseMs: 60_000 }),
      ])
      expect(claims.flat()).toHaveLength(1)
      expect(claims.flat()[0]).toMatchObject({
        id: 'a',
        attempts: 1,
        payload: { loanId: 'a' },
        done: [],
      })
    })
  })
}
