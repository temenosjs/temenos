import { PrismaPg } from '@prisma/adapter-pg'
import { database } from 'temenos'
import { env } from '../config/env'
import { PrismaClient } from './generated/client'

// Production limits: at most 10 connections per instance (instances × max must stay below the
// database's max_connections), no statement runs past 30 s, a transaction left idle is ended after
// 60 s, and a request waits at most 5 s for a free connection. Either timeout answers
// 503 DATABASE_TIMEOUT.
const adapter = new PrismaPg({
  connectionString: env.DATABASE_URL,
  max: 10,
  statement_timeout: 30_000,
  idle_in_transaction_session_timeout: 60_000,
  connectionTimeoutMillis: 5_000,
})

// `database()` makes every query join the open `transaction()` automatically.
export const db = database(new PrismaClient({ adapter }))
