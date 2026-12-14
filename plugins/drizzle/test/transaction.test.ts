import { afterAll, beforeEach, describe, expect, it } from 'bun:test'
import { SQL } from 'bun'
import { eq } from 'drizzle-orm'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sql'
import { createApp, Database, database, transaction } from 'temenos'
import { testApp } from 'temenos/testing'
import { drizzle } from '../src'
import {
  app,
  books,
  client,
  db,
  fines,
  loans,
  resetTables,
  TEST_DATABASE_URL,
} from './fixtures/library'

const reachable = await new SQL(TEST_DATABASE_URL)`select 1`.then(
  () => true,
  () => false,
)
if (!reachable)
  console.warn('drizzle transaction tests skipped: run `docker compose up -d postgres`')

afterAll(async () => {
  if (reachable) await client`drop table if exists tx_books, tx_loans, tx_fines`
  await client.close()
})

const available = async () =>
  (await client`select id from tx_books where available order by id`).map(
    (r: { id: number }) => r.id,
  )
const loanCount = async () => Number((await client`select count(*) as n from tx_loans`)[0].n)

describe.skipIf(!reachable)(
  'transaction() with @temenosjs/drizzle on Postgres (library fixture)',
  () => {
    beforeEach(resetTables)

    it('commits: the loan is stored and the book is no longer available', async () => {
      const t = testApp(app)
      const res = await t.as('member-1').loans.post({ bookId: 1 })
      expect(res.status).toBe(201)
      expect(res.data).toMatchObject({ memberId: 'member-1', bookId: 1 })
      expect(await available()).toEqual([2, 3, 4, 5])
      expect(await loanCount()).toBe(1)
    })

    it('rolls back every write when the service throws (409 LIMIT_REACHED)', async () => {
      const member = testApp(app).as('member-1')
      for (const bookId of [1, 2, 3]) expect((await member.loans.post({ bookId })).status).toBe(201)

      const res = await member.loans.post({ bookId: 4 })
      expect(res.status).toBe(409)
      expect(res.error?.value).toMatchObject({ code: 'LIMIT_REACHED' })
      // the book update and the loan insert made before the check were undone
      expect(await available()).toEqual([4, 5])
      expect(await loanCount()).toBe(3)
    })

    it('a failing nested transaction rolls back to its savepoint; the outer one commits', async () => {
      const member = testApp(app).as('member-1')
      const loan = (await member.loans.post({ bookId: 1 })).data as { id: number }

      // 20 days late = fine of 1000: the fine service throws inside its own (nested) transaction
      const res = await member.loans({ id: loan.id }).return.post({ lateDays: 20 })
      expect(res.data).toEqual({ returned: true, fined: false })
      expect(await available()).toEqual([1, 2, 3, 4, 5]) // the return committed
      expect(await db.select().from(fines)).toEqual([]) // the fine insert was undone
    })

    it('a successful nested transaction commits with the outer one', async () => {
      const member = testApp(app).as('member-1')
      const loan = (await member.loans.post({ bookId: 2 })).data as { id: number }
      const res = await member.loans({ id: loan.id }).return.post({ lateDays: 2 })
      expect(res.data).toEqual({ returned: true, fined: true })
      expect(await db.select({ amount: fines.amount }).from(fines)).toEqual([{ amount: 100 }])
    })

    it('a nested transaction is undone when the outer one fails afterwards', async () => {
      const run = createApp()
        .use(drizzle(db))
        .get('/', async () => {
          await transaction(async () => {
            await transaction(() => db.insert(fines).values({ memberId: 'm', amount: 10 }))
            throw new Error('outer fails after the savepoint was released')
          }).catch(() => undefined)
          return 'ok'
        })
      await run.handle(new Request('http://localhost/'))
      expect(await db.select().from(fines)).toEqual([])
    })

    it('nested transactions started at the same time take turns, so one failing undoes only itself', async () => {
      const run = createApp()
        .use(drizzle(db))
        .get('/', async () => {
          await transaction(() =>
            Promise.allSettled([
              transaction(async () => {
                await db.insert(fines).values({ memberId: 'first', amount: 1 })
                await Bun.sleep(20)
                await db.insert(fines).values({ memberId: 'first-again', amount: 1 })
              }),
              transaction(async () => {
                await db.insert(fines).values({ memberId: 'failing', amount: 1 })
                throw new Error('undo only me')
              }),
              transaction(() => db.insert(fines).values({ memberId: 'third', amount: 1 })),
            ]),
          )
          return 'ok'
        })
      await run.handle(new Request('http://localhost/'))
      // without turns, the failing savepoint's rollback silently dropped 'first' and 'third'
      expect(
        (await db.select({ m: fines.memberId }).from(fines).orderBy(fines.id)).map((r) => r.m),
      ).toEqual(['first', 'first-again', 'third'])
    })

    it("concurrent requests use their own transactions: one fails, the other's writes stay", async () => {
      const t = testApp(app)
      const [first, second] = await Promise.all([
        t.as('member-1').loans.post({ bookId: 5 }),
        t.as('member-2').loans.post({ bookId: 5 }),
      ])
      expect([first.status, second.status].sort()).toEqual([201, 409])
      expect(await loanCount()).toBe(1)
      expect(await available()).toEqual([1, 2, 3, 4])
    })

    it('db outside a transaction is the plain client (autocommit)', async () => {
      await db.update(books).set({ available: false }).where(eq(books.id, 3))
      expect(await available()).toEqual([1, 2, 4, 5])
    })

    it('works with the raw Drizzle client given to the plugin, as long as queries use db', async () => {
      const raw = drizzleClient({ client })
      const wrapped = database(raw)
      const run = createApp()
        .use(drizzle(raw))
        .get('/', async () => {
          await transaction(async () => {
            await wrapped.insert(loans).values({ memberId: 'm', bookId: 1 })
            throw new Error('undo')
          }).catch(() => undefined)
          return 'ok'
        })
      await run.handle(new Request('http://localhost/'))
      expect(await loanCount()).toBe(0)
    })

    it('two apps in one process each use the database they were given', async () => {
      const otherClient = new SQL(TEST_DATABASE_URL)
      const other = database(drizzleClient({ client: otherClient }))
      const appB = createApp()
        .use(drizzle(other))
        .get('/', async () => {
          await transaction(async () => {
            await other.insert(fines).values({ memberId: 'b', amount: 1 }) // in B's transaction
            await db.insert(fines).values({ memberId: 'a', amount: 2 }) // A's database: not in it
            throw new Error('undo B')
          }).catch(() => undefined)
          return 'ok'
        })
      await appB.handle(new Request('http://localhost/'))
      expect(await db.select({ memberId: fines.memberId }).from(fines)).toEqual([{ memberId: 'a' }])
      await otherClient.close()
    })

    it('ping() answers when the database is up', async () => {
      let ping: (() => Promise<void>) | undefined
      const run = createApp()
        .use(drizzle(db))
        .get('/', async () => {
          const { getProvider, currentRegistry } = await import(
            '../../../packages/temenos/src/plugins/registry'
          )
          ping = getProvider(currentRegistry(), Database)?.ping
          return 'ok'
        })
      await run.handle(new Request('http://localhost/'))
      expect(ping).toBeFunction()
      await expect(ping?.()).resolves.toBeUndefined()
    })
  },
)
