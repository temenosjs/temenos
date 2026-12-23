import { beforeEach, describe, expect, it } from 'bun:test'
import { MikroORM, RequestContext } from '@mikro-orm/postgresql'
import { createApp, routes, runWithContext, transaction, t as type } from 'temenos'
import { testApp } from 'temenos/testing'
import { ormSuite, URL } from '../../../packages/temenos/test/helpers/orm-suite'
import { mikroOrm } from '../src'
import { type IMember, Loan, Member, orm, pool, reachable } from './fixtures/library'

ormSuite({
  name: '@temenosjs/mikro-orm',
  prefix: 'mk',
  pool,
  reachable,
  plugin: (options) => mikroOrm(orm, options),
  async addMember(member) {
    const made = orm.em.create(Member, member as IMember)
    await orm.em.flush()
    return { id: made.id }
  },
  async addLoan(loan) {
    const made = orm.em.create(Loan, loan)
    await orm.em.flush()
    return { id: made.id }
  },
  renameMember: (id, name) => orm.em.nativeUpdate(Member, { id }, { name }),
  removeMembers: () => orm.em.nativeDelete(Member, {}),
  countMembers: () => orm.em.count(Member),
  async slow() {
    const slow = new MikroORM({
      clientUrl: URL,
      entities: [Member],
      pool: { max: 2 },
      driverOptions: { statement_timeout: 100 },
    })
    return {
      plugin: mikroOrm(slow),
      sleep: () => slow.em.execute('select pg_sleep(1)'),
      close: () => slow.close(),
    }
  },
  close: () => orm.close(),
})

describe.skipIf(!reachable)('@temenosjs/mikro-orm: orm.em is the one of the request', () => {
  const app = () => createApp({ logger: { level: 'silent' } }).use(mikroOrm(orm))
  const inApp = <T>(work: () => Promise<T>) => runWithContext(app(), work)
  const ann = { email: 'ann@example.com', name: 'Ann' }
  const names = async () =>
    (await pool.query('select name from mk_members order by id')).rows.map((r) => r.name)
  beforeEach(async () => {
    await pool.query('truncate mk_loans, mk_members restart identity cascade')
  })
  const members = orm.em.getRepository(Member)

  it('remembers entities within a request, and not across two', async () => {
    const first = await inApp(async () => {
      const made = orm.em.create(Member, ann)
      await orm.em.flush()
      expect(await members.findOne({ email: ann.email })).toBe(made)
      const look = async () => members.findOneOrFail({ id: made.id })
      expect(await look()).toBe(made)
      made.name = 'Changed'
      await orm.em.flush()
      return made
    })
    expect(await names()).toEqual(['Changed'])
    await inApp(async () => {
      expect(await members.findOneOrFail({ id: first.id })).not.toBe(first)
    })
  })

  it('writes what changed in transaction() at its end, and nothing when it throws', async () => {
    await inApp(async () => {
      const made = orm.em.create(Member, ann)
      await orm.em.flush()
      await transaction(async () => {
        const same = await members.findOneOrFail({ id: made.id })
        same.name = 'Kept'
      })
      expect(await names()).toEqual(['Kept'])
      expect(made.name).toBe('Kept')
      const failing = transaction(async () => {
        orm.em.create(Member, { email: 'b@example.com', name: 'B' })
        throw new Error('undo')
      })
      await expect(failing).rejects.toThrow('undo')
      await orm.em.flush()
      expect(await names()).toEqual(['Kept'])
    })
  })

  it('every way in joins the transaction', async () => {
    const ways: Record<string, () => Promise<unknown>> = {
      persist: () => orm.em.persist(orm.em.create(Member, ann)).flush(),
      insert: () => orm.em.insert(Member, ann),
      'repository insert': () => members.insert(ann),
      upsert: () => orm.em.upsert(Member, ann),
      'query builder': () => orm.em.createQueryBuilder(Member).insert(ann).execute(),
      'em.execute': () =>
        orm.em.execute('insert into mk_members (email, name) values (?, ?)', ['x', 'y']),
      'em.transactional': () => orm.em.transactional(async (em) => em.insert(Member, ann)),
      'a manager passed on': () => orm.em.transactional(() => orm.em.insert(Member, ann)),
    }
    for (const [name, work] of Object.entries(ways)) {
      let inside = -1
      const run = inApp(() =>
        transaction(async () => {
          await work()
          inside = await orm.em.count(Member)
          throw new Error('undo')
        }),
      )
      await expect(run).rejects.toThrow('undo')
      expect([name, inside, await names()]).toEqual([name, 1, []])
    }
  })

  it('a rollback test keeps requests apart, and does not hide a forgotten flush', async () => {
    const server = createApp({ logger: { level: 'silent' }, security: { rateLimit: false } })
      .use(mikroOrm(orm))
      .use(
        routes('/members', { public: true })
          .post(
            '/',
            async ({ query }) => {
              const made = orm.em.create(Member, { email: query.name, name: query.name })
              if (query.flush) await orm.em.flush()
              return { id: made.id ?? null }
            },
            { query: type.Object({ name: type.String(), flush: type.Optional(type.String()) }) },
          )
          .patch('/:id', async ({ params }) => {
            await orm.em.nativeUpdate(Member, { id: Number(params.id) }, { name: 'New' })
            return { ok: true }
          })
          .get('/', async () => (await orm.em.find(Member, {})).map((m) => m.name)),
      )
    const t = testApp(server, { database: 'rollback' })
    await t.request('/members?name=lost', { method: 'POST' })
    const made = await t.request('/members?name=kept&flush=1', { method: 'POST' })
    const list = async () => (await t.request('/members')).json()
    expect(await list()).toEqual(['kept'])
    await t.request(`/members/${((await made.json()) as { id: number }).id}`, { method: 'PATCH' })
    expect(await list()).toEqual(['New'])
    await t.stop()
    expect(await names()).toEqual([])
  })

  it("keeps MikroORM's own request context where an app makes one", async () => {
    await RequestContext.create(orm.em, async () => {
      expect(orm.em.getContext()).toBe(RequestContext.getEntityManager() as never)
    })
    expect(() => orm.em.getContext()).toThrow('global EntityManager')
  })

  it("a value of the wrong type or none is the client's mistake", async () => {
    const server = createApp({ logger: { level: 'silent' }, security: { rateLimit: false } })
      .use(mikroOrm(orm))
      .use(
        routes('/members', { public: true }).post('/', async () => {
          orm.em.create(Member, { email: 'a@example.com' } as never)
          await orm.em.flush()
        }),
      )
    const res = await server.handle(new Request('http://localhost/members', { method: 'POST' }))
    expect(res.status).toBe(400)
    expect(await res.text()).toContain('name')
  })

  it('refuses another driver', () => {
    const other = { config: { getDriver: () => new (class MySqlDriver {})() } }
    expect(() => mikroOrm(other as never)).toThrow('works with Postgres')
  })
})
