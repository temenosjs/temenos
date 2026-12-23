// A small library on Sequelize, written the way a user would: db.ts, then models.
import { Pool } from 'pg'
import {
  type CreationOptional,
  DataTypes,
  type InferAttributes,
  type InferCreationAttributes,
  Model,
  Sequelize,
} from 'sequelize'
import { URL } from '../../../../packages/temenos/test/helpers/orm-suite'

export const db = new Sequelize(URL, {
  logging: false,
  define: { timestamps: false, underscored: true },
})

export class Member extends Model<InferAttributes<Member>, InferCreationAttributes<Member>> {
  declare id: CreationOptional<number>
  declare email: string
  declare name: string
}
Member.init(
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    email: { type: DataTypes.TEXT, allowNull: false, unique: true },
    name: { type: DataTypes.TEXT, allowNull: false, validate: { len: [1, 100] } },
  },
  { sequelize: db, tableName: 'sq_members' },
)

export class Loan extends Model<InferAttributes<Loan>, InferCreationAttributes<Loan>> {
  declare id: CreationOptional<number>
  declare memberId: number
  declare bookId: number
}
Loan.init(
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    memberId: { type: DataTypes.INTEGER, allowNull: false },
    bookId: { type: DataTypes.INTEGER, allowNull: false },
  },
  { sequelize: db, tableName: 'sq_loans' },
)
Member.hasMany(Loan, { foreignKey: 'memberId', as: 'loans' })

export const pool = new Pool({ connectionString: URL })
export const reachable = await pool.query('select 1').then(
  () => true,
  () => false,
)
