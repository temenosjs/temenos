import { Migrator } from '@mikro-orm/migrations'
import { defineConfig, MikroORM } from '@mikro-orm/postgresql'
import { env } from '../config/env'
import { entities } from './entities'

export const config = defineConfig({
  clientUrl: env.DATABASE_URL,
  entities,
  extensions: [Migrator],
  migrations: { path: 'src/database/migrations' },
  // Production limits: at most 10 connections per instance (instances × max must stay below the
  // database's max_connections), no statement runs past 30 s, a transaction left idle is ended after
  // 60 s, and a request waits at most 5 s for a free connection. Either timeout answers
  // 503 DATABASE_TIMEOUT.
  pool: { max: 10 },
  driverOptions: {
    statement_timeout: 30_000,
    idle_in_transaction_session_timeout: 60_000,
    connectionTimeoutMillis: 5_000,
  },
})

// mikroOrm(orm) in app.ts makes `orm.em` the entity manager of the current request, and of the open
// `transaction()` inside one.
export const orm = new MikroORM(config)
