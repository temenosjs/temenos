import { Sequelize } from 'sequelize'
import { env } from '../config/env'

// sequelize(db) in app.ts makes models and `db.query()` join `transaction()` automatically.
export const db = new Sequelize(env.DATABASE_URL, {
  logging: false,
  define: { underscored: true, timestamps: false },
  // Production limits: at most 10 connections per instance (instances × max must stay below the
  // database's max_connections), no statement runs past 30 s, a transaction left idle is ended after
  // 60 s, and a request waits at most 5 s for a free connection. Either timeout answers
  // 503 DATABASE_TIMEOUT.
  pool: { max: 10, acquire: 5_000 },
  dialectOptions: { statement_timeout: 30_000, idle_in_transaction_session_timeout: 60_000 },
})

// Make your models on it, for example in src/modules/books/books.model.ts:
// export const Book = db.define('book', { title: { type: DataTypes.TEXT, allowNull: false } })
