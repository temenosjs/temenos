import { all } from '@prisma/orm-postgres/orm-client'
import { Pool } from 'pg'
import { ormSuite, URL } from '../../../packages/temenos/test/helpers/orm-suite'
import { prisma } from '../src'
import { client, connect, db, pool, reachable } from './fixtures/library8'

const { Member, Loan } = { Member: () => db.orm.public.Member, Loan: () => db.orm.public.Loan }

ormSuite({
  name: '@temenosjs/prisma on Prisma 8',
  prefix: 'p8',
  pool: new Pool({ connectionString: URL }),
  reachable,
  plugin: (options) => prisma(db, { ...options, pool }),
  addMember: (member) => Member().create(member as { email: string; name: string }),
  addLoan: (loan) => Loan().create(loan),
  renameMember: (id, name) => Member().where({ id }).updateFirst({ name }),
  removeMembers: () => Member().where(all()).deleteAndCount(),
  countMembers: async () => (await Member().aggregate((a) => ({ n: a.count() }))).n,
  async slow() {
    const slow = connect(URL, { max: 2, statement_timeout: 100 })
    return {
      plugin: prisma(slow.db, { pool: slow.pool }),
      sleep: async () =>
        await slow.db.query(
          slow.db.raw.sql`select pg_sleep(1)::text as slept`
            .returnsRow({ slept: 'pg/text@1' })
            .build(),
        ),
      close: async () => {
        await slow.client.close()
        await slow.pool.end()
      },
    }
  },
  close: async () => {
    await client.close()
    await pool.end()
  },
})
