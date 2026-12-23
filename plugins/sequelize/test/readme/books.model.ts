import {
  type CreationOptional,
  DataTypes,
  type InferAttributes,
  type InferCreationAttributes,
  Model,
} from 'sequelize'
import { db } from './db'

// #region model
// src/modules/books/books.model.ts
export class Book extends Model<InferAttributes<Book>, InferCreationAttributes<Book>> {
  declare id: CreationOptional<number>
  declare title: string
  declare isbn: string
  declare available: CreationOptional<boolean>
}
Book.init(
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    title: { type: DataTypes.TEXT, allowNull: false },
    isbn: { type: DataTypes.TEXT, allowNull: false, unique: true },
    available: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
  },
  { sequelize: db, tableName: 'books' },
)
// #endregion model

export class Loan extends Model<InferAttributes<Loan>, InferCreationAttributes<Loan>> {
  declare id: CreationOptional<number>
  declare memberId: string
  declare bookId: number
}
Loan.init(
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    memberId: { type: DataTypes.TEXT, allowNull: false },
    bookId: { type: DataTypes.INTEGER, allowNull: false },
  },
  { sequelize: db, tableName: 'loans' },
)
