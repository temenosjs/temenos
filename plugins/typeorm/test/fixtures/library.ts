// A small library on TypeORM, written the way a user would: entities, db.ts, repositories.
import { Pool } from 'pg'
import { BaseEntity, DataSource, EntitySchema, type Repository } from 'typeorm'
import { URL } from '../../../../packages/temenos/test/helpers/orm-suite'

/** Without decorators, as the guide does it. */
export interface Member {
  id: number
  email: string
  name: string
}
export const MemberEntity = new EntitySchema<Member>({
  name: 'Member',
  tableName: 'to_members',
  columns: {
    id: { type: Number, primary: true, generated: true },
    email: { type: String, unique: true },
    name: { type: String },
  },
})

/** An active record (`Loan.find()`). Decorators do the same: they need a setting in `tsconfig.json`. */
export class Loan extends BaseEntity {
  id!: number
  memberId!: number
  bookId!: number
}
const LoanEntity = new EntitySchema<Loan>({
  name: 'Loan',
  target: Loan,
  tableName: 'to_loans',
  columns: {
    id: { type: Number, primary: true, generated: true },
    memberId: { type: Number, name: 'member_id' },
    bookId: { type: Number, name: 'book_id' },
  },
})

export const db = new DataSource({
  type: 'postgres',
  url: URL,
  entities: [MemberEntity, LoanEntity],
  poolSize: 10,
})
// made once at the top of a file, before the plugin and before the connection, as users do
export const members: Repository<Member> = db.getRepository(MemberEntity)

export const pool = new Pool({ connectionString: URL })
export const reachable = await pool.query('select 1').then(
  () => true,
  () => false,
)
