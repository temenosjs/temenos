// A small library on MikroORM, written the way a user would: entities, then db.ts.
import { defineEntity, type InferEntity, MikroORM, p } from '@mikro-orm/postgresql'
import { Pool } from 'pg'
import { URL } from '../../../../packages/temenos/test/helpers/orm-suite'

export const Member = defineEntity({
  name: 'Member',
  tableName: 'mk_members',
  properties: {
    id: p.integer().primary(),
    email: p.string().unique(),
    name: p.string(),
  },
})
export type IMember = InferEntity<typeof Member>

export const Loan = defineEntity({
  name: 'Loan',
  tableName: 'mk_loans',
  properties: {
    id: p.integer().primary(),
    memberId: p.integer(),
    bookId: p.integer(),
  },
})

export const orm = new MikroORM({ clientUrl: URL, entities: [Member, Loan] })

export const pool = new Pool({ connectionString: URL })
export const reachable = await pool.query('select 1').then(
  () => true,
  () => false,
)
