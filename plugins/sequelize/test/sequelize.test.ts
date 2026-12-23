import { beforeEach, describe, expect, it } from 'bun:test'
import { Sequelize } from 'sequelize'
import { createApp, runWithContext, transaction } from 'temenos'
import { ormSuite, URL } from '../../../packages/temenos/test/helpers/orm-suite'
import { sequelize } from '../src'
import { sequelizeClassifier, sequelizeTimeout } from '../src/classify'
import { db, Loan, Member, pool, reachable } from './fixtures/library'

ormSuite({
  name: '@temenosjs/sequelize',
  prefix: 'sq',
  pool,
  reachable,
  plugin: (options) => sequelize(db, options),
  addMember: async (member) =>
    (await Member.create(member as { email: string; name: string })).get(),
  addLoan: async (loan) => (await Loan.create(loan)).get(),
  renameMember: (id, name) => Member.update({ name }, { where: { id } }),
  removeMembers: () => Member.destroy({ where: {} }),
  countMembers: () => Member.count(),
  async slow() {
    const slow = new Sequelize(URL, {
      logging: false,
      pool: { max: 2 },
      dialectOptions: { statement_timeout: 100 },
    })
    return {
      plugin: sequelize(slow),
      sleep: () => slow.query('select pg_sleep(1)'),
      close: () => slow.close(),
    }
  },
  close: () => db.close(),
})

describe.skipIf(!reachable)('@temenosjs/sequelize: every way in joins transaction()', () => {
  const app = () => createApp({ logger: { level: 'silent' } }).use(sequelize(db))
  const inApp = <T>(work: () => Promise<T>) => runWithContext(app(), work)
  const names = async () =>
    (await pool.query('select name from sq_members order by id')).rows.map((r) => r.name)
  beforeEach(async () => {
    await pool.query('truncate sq_loans, sq_members restart identity cascade')
  })
  const ann = { email: 'ann@example.com', name: 'Ann' }

  it('create, save, bulkCreate, upsert, findOrCreate, raw SQL and db.transaction', async () => {
    const ways: Record<string, () => Promise<unknown>> = {
      create: () => Member.create(ann),
      save: () => Member.build(ann).save(),
      bulkCreate: () => Member.bulkCreate([ann]),
      upsert: () => Member.upsert(ann),
      findOrCreate: () => Member.findOrCreate({ where: { email: ann.email }, defaults: ann }),
      findCreateFind: () => Member.findCreateFind({ where: { email: ann.email }, defaults: ann }),
      'db.query': () =>
        db.query('insert into sq_members (email, name) values ($1, $2)', { bind: ['x', 'y'] }),
      'queryInterface.bulkInsert': () => db.getQueryInterface().bulkInsert('sq_members', [ann]),
      'db.transaction': () => db.transaction((tx) => Member.create(ann, { transaction: tx })),
      'db.transaction, not passed on': () => db.transaction(() => Member.create(ann)),
      'an association': async () => {
        const member = await Member.create(ann)
        const loan = (member as unknown as { createLoan(l: object): Promise<Loan> }).createLoan
        await loan.call(member, { bookId: 1 })
        expect(await Loan.count()).toBe(1)
        expect(await Member.findAll({ include: 'loans' })).toHaveLength(1)
      },
    }
    for (const [name, work] of Object.entries(ways)) {
      let inside = -1
      const run = inApp(() =>
        transaction(async () => {
          await work()
          inside = await Member.count()
          throw new Error('undo')
        }),
      )
      await expect(run).rejects.toThrow('undo')
      expect([name, inside, await names()]).toEqual([name, 1, []])
    }
  })

  it('a db.transaction that fails inside undoes only itself; transaction: null stays outside', async () => {
    await inApp(() =>
      transaction(async () => {
        await Member.create(ann)
        await db
          .transaction(async () => {
            await Member.create({ email: 'b@example.com', name: 'B' })
            throw new Error('only this')
          })
          .catch(() => {})
        expect(await Member.count({ transaction: null as never })).toBe(0)
      }),
    )
    expect(await names()).toEqual(['Ann'])
  })

  it('two apps on one instance change it once', async () => {
    const { query } = db
    sequelize(db)
    expect(db.query).toBe(query)
  })

  it('tells the checks of a model apart, by field and never by value', async () => {
    const kind = async (work: () => Promise<unknown>) =>
      work().then(
        () => 'ok',
        (e: unknown) => sequelizeClassifier(e),
      )
    expect(await kind(() => Member.create({ ...ann, name: '' }))).toEqual({
      kind: 'check',
      fields: ['name'],
    })
    expect(
      await kind(() => Member.bulkCreate([{ email: 'x' } as never, ann], { validate: true })),
    ).toEqual({ kind: 'not-null', fields: ['name'] })
  })

  it('no free connection in time is a timeout', async () => {
    const small = new Sequelize(URL, { logging: false, pool: { max: 1, acquire: 50 } })
    const busy = small.query('select pg_sleep(0.3)')
    const error = await small.query('select 1').catch((e: unknown) => e)
    expect(sequelizeTimeout(error)).toBe('connection')
    await busy
    await small.close()
  })

  it('refuses another dialect', () => {
    expect(() => sequelize({ getDialect: () => 'mysql' } as never)).toThrow('works with Postgres')
  })
})
