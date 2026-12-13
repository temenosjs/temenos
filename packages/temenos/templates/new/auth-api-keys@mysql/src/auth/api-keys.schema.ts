import { datetime, mysqlTable, text, varchar } from 'drizzle-orm/mysql-core'

const now = () => new Date()

// Only the hash of a key is stored: the key itself is shown once, when it is made.
export const apiKeys = mysqlTable('api_keys', {
  id: varchar('id', { length: 36 }).primaryKey(),
  name: text('name').notNull(),
  keyHash: varchar('key_hash', { length: 64 }).notNull().unique(),
  userId: varchar('user_id', { length: 255 }).notNull(),
  role: varchar('role', { length: 64 }),
  createdAt: datetime('created_at', { fsp: 3 }).notNull().$defaultFn(now),
  lastUsedAt: datetime('last_used_at', { fsp: 3 }),
  expiresAt: datetime('expires_at', { fsp: 3 }),
  revokedAt: datetime('revoked_at', { fsp: 3 }),
})
