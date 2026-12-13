import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

// Times are milliseconds since the epoch. Only the hash of a key is stored: the key itself is shown once.
const now = () => new Date()
const time = (name: string) => integer(name, { mode: 'timestamp_ms' })

export const apiKeys = sqliteTable('api_keys', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  keyHash: text('key_hash').notNull().unique(),
  userId: text('user_id').notNull(),
  role: text('role'),
  createdAt: time('created_at').notNull().$defaultFn(now),
  lastUsedAt: time('last_used_at'),
  expiresAt: time('expires_at'),
  revokedAt: time('revoked_at'),
})
