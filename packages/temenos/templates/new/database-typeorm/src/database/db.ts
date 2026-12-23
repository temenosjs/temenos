import { DataSource } from 'typeorm'
import { env } from '../config/env'
import { entities } from './entities'

// typeorm(db) in app.ts connects it when the app starts, and makes repositories, `db.manager` and
// query builders join `transaction()` automatically.
export const db = new DataSource({
  type: 'postgres',
  url: env.DATABASE_URL,
  entities,
  migrations: ['src/database/migrations/*.ts'],
  // Production limits: at most 10 connections per instance (instances × poolSize must stay below the
  // database's max_connections), no statement runs past 30 s, a transaction left idle is ended after
  // 60 s, and a request waits at most 5 s for a free connection. Either timeout answers
  // 503 DATABASE_TIMEOUT.
  poolSize: 10,
  connectTimeoutMS: 5_000,
  extra: { statement_timeout: 30_000, idle_in_transaction_session_timeout: 60_000 },
})
