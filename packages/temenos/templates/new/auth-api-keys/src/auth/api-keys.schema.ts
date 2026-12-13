import { pgTable, text, timestamp } from 'drizzle-orm/pg-core'

// Only the hash of a key is stored: the key itself is shown once, when it is made.
export const apiKeys = pgTable('api_keys', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  keyHash: text('key_hash').notNull().unique(),
  userId: text('user_id').notNull(),
  role: text('role'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  lastUsedAt: timestamp('last_used_at'),
  expiresAt: timestamp('expires_at'),
  revokedAt: timestamp('revoked_at'),
})
