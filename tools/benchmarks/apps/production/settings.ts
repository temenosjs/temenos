// What the three production variants share: secrets, addresses, schemas and tables.
import { integer, pgTable, serial, text } from 'drizzle-orm/pg-core'

export const REDIS_URL = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379/9'
export const JWT_SECRET = 'benchmark-secret-benchmark-secret-benchmark-01'
export const RATE_LIMIT = { max: 1e9, windowSeconds: 3600 }

export const loans = pgTable('benchmark_loans', {
  id: serial('id').primaryKey(),
  memberId: text('member_id').notNull(),
  title: text('title').notNull(),
  days: integer('days').notNull(),
})
