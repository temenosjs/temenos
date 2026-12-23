import { beforeEach, describe, expect, it } from 'bun:test'
import { createApp, runWithContext, transaction } from 'temenos'
import { DataSource } from 'typeorm'
import { ormSuite, URL } from '../../../packages/temenos/test/helpers/orm-suite'
import { typeorm } from '../src'
import { db, Loan, type Member, MemberEntity, members, pool, reachable } from './fixtures/library'

const later = db.getRepository(Loan)

ormSuite({
  name: '@temenosjs/typeorm',
  prefix: 'to',
  pool,
  reachable,
  plugin: (options) => typeorm(db, options),
  addMember: (member) => members.save(member as Omit<Member, 'id'>),
  addLoan: (loan) => later.save(loan),
  renameMember: (id, name) => members.update({ id }, { name }),
  removeMembers: () => db.createQueryBuilder().delete().from(MemberEntity).execute(),
  countMembers: () => members.count(),
  async slow() {
    const slow = new DataSource({
      type: 'postgres',
      url: URL,
      poolSize: 2,
      extra: { statement_timeout: 100 },
    })
    return {
      plugin: typeorm(slow),
      sleep: () => slow.query('select pg_sleep(1)'),
      close: () => slow.destroy(),
    }
  },
  close: async () => {
    if (db.isInitialized) await db.destroy()
  },
})

describe.skipIf(!reachable)('@temenosjs/typeorm: every way in joins transaction()', () => {
  const app = () => createApp({ logger: { level: 'silent' } }).use(typeorm(db))
  /** Runs `work` in a transaction that is undone, and tells how many members it saw. */
  const undone = async (work: () => Promise<unknown>) => {
    let inside = -1
    const run = runWithContext(app(), () =>
      transaction(async () => {
        await work()
        inside = await members.count()
        throw new Error('undo')
      }),
    )
    await expect(run).rejects.toThrow('undo')
    const { rows } = await pool.query('select 1 from to_members')
    expect(rows).toHaveLength(0)
    return inside
  }
  beforeEach(async () => {
    await pool.query('truncate to_loans, to_members restart identity cascade')
  })
  const ann = { email: 'ann@example.com', name: 'Ann' }

  it('save, insert, upsert, the manager, query builders and raw SQL', async () => {
    const ways: Record<string, () => Promise<unknown>> = {
      save: () => members.save(ann),
      insert: () => members.insert(ann),
      upsert: () => members.upsert(ann, ['email']),
      manager: () => db.manager.save(MemberEntity, ann),
      'manager.insert': () => db.manager.insert(MemberEntity, ann),
      'repository builder': () => members.createQueryBuilder().insert().values(ann).execute(),
      'data source builder': () =>
        db.createQueryBuilder().insert().into(MemberEntity).values(ann).execute(),
      'db.query': () =>
        db.query('insert into to_members (email, name) values ($1, $2)', [ann.email, ann.name]),
      'db.sql': () => db.sql`insert into to_members (email, name) values (${ann.email}, 'Ann')`,
      'a repository made inside': () => db.getRepository(MemberEntity).save(ann),
      'a custom repository': () =>
        db.manager.withRepository(members.extend({ join: () => 1 })).save(ann),
      'db.transaction': () => db.transaction((tx) => tx.save(MemberEntity, ann)),
    }
    for (const [name, work] of Object.entries(ways))
      expect([name, await undone(work)]).toEqual([name, 1])
  })

  it('selects through every builder see the open transaction', async () => {
    await undone(async () => {
      await members.save(ann)
      expect(await members.createQueryBuilder('m').getCount()).toBe(1)
      expect(await db.createQueryBuilder(MemberEntity, 'm').getCount()).toBe(1)
      expect(await db.createQueryBuilder().select('m').from(MemberEntity, 'm').getCount()).toBe(1)
      expect(await db.manager.findOneBy(MemberEntity, { email: ann.email })).toMatchObject(ann)
    })
  })

  it('an entity that extends BaseEntity joins too', async () => {
    await undone(async () => {
      const { id } = await members.save(ann)
      await Loan.create({ memberId: id, bookId: 1 }).save()
      expect(await Loan.count()).toBe(1)
    })
    expect(await Loan.count()).toBe(0)
  })

  it("a transaction() inside another's db.transaction, and one after it, use the right connection", async () => {
    await runWithContext(app(), async () => {
      const fresh = await transaction(async () => {
        const made = db.getRepository(Loan)
        await members.save(ann)
        await db
          .transaction(async (tx) => {
            await tx.save(MemberEntity, { email: 'b@example.com', name: 'B' })
            throw new Error('only this')
          })
          .catch(() => {})
        return made
      })
      // the repository outlives the transaction it was asked for in
      expect(await fresh.count()).toBe(0)
      expect((await members.find()).map((m) => m.email)).toEqual([ann.email])
    })
  })

  it('connects by itself, once for several apps, and says when it cannot', async () => {
    const own = new DataSource({ type: 'postgres', url: URL })
    const apps = [1, 2].map(() => createApp({ logger: { level: 'silent' } }).use(typeorm(own)))
    await Promise.all(
      apps.map((a) => runWithContext(a, () => transaction(() => own.query('select 1')))),
    )
    expect(own.isInitialized).toBe(true)
    await own.destroy()
    const down = new DataSource({ type: 'postgres', url: 'postgres://nobody@127.0.0.1:1/none' })
    const app = createApp({ logger: { level: 'silent' } }).use(typeorm(down))
    await expect(runWithContext(app, async () => {})).rejects.toThrow()
  })

  it('refuses a data source of another database', () => {
    expect(() => typeorm(new DataSource({ type: 'mongodb' }))).toThrow('works with Postgres')
  })
})
