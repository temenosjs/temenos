import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

// The tables Better Auth keeps its users and sessions in. Times are milliseconds since the epoch.
const now = () => new Date()
const time = (name: string) => integer(name, { mode: 'timestamp_ms' })

export const user = sqliteTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: integer('email_verified', { mode: 'boolean' }).notNull().default(false),
  image: text('image'),
  // 'member' for everyone who signs up; make an admin with: tmn better-auth admin <email>
  role: text('role').notNull().default('member'),
  createdAt: time('created_at').notNull().$defaultFn(now),
  updatedAt: time('updated_at').notNull().$defaultFn(now).$onUpdate(now),
})

export const session = sqliteTable('session', {
  id: text('id').primaryKey(),
  expiresAt: time('expires_at').notNull(),
  token: text('token').notNull().unique(),
  createdAt: time('created_at').notNull().$defaultFn(now),
  updatedAt: time('updated_at').notNull().$defaultFn(now).$onUpdate(now),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
})

export const account = sqliteTable('account', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull(),
  providerId: text('provider_id').notNull(),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  accessToken: text('access_token'),
  refreshToken: text('refresh_token'),
  idToken: text('id_token'),
  accessTokenExpiresAt: time('access_token_expires_at'),
  refreshTokenExpiresAt: time('refresh_token_expires_at'),
  scope: text('scope'),
  password: text('password'),
  createdAt: time('created_at').notNull().$defaultFn(now),
  updatedAt: time('updated_at').notNull().$defaultFn(now).$onUpdate(now),
})

export const verification = sqliteTable('verification', {
  id: text('id').primaryKey(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: time('expires_at').notNull(),
  createdAt: time('created_at').notNull().$defaultFn(now),
  updatedAt: time('updated_at').notNull().$defaultFn(now).$onUpdate(now),
})
