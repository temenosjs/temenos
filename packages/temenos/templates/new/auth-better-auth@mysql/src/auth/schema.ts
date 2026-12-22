import { boolean, datetime, mysqlTable, text, varchar } from 'drizzle-orm/mysql-core'

// The tables Better Auth keeps its users and sessions in.
const now = () => new Date()

export const user = mysqlTable('user', {
  id: varchar('id', { length: 36 }).primaryKey(),
  name: text('name').notNull(),
  email: varchar('email', { length: 255 }).notNull().unique(),
  emailVerified: boolean('email_verified').notNull().default(false),
  image: text('image'),
  // 'member' for everyone who signs up; make an admin with: tmn better-auth admin <email>
  role: varchar('role', { length: 20 }).notNull().default('member'),
  createdAt: datetime('created_at', { fsp: 3 }).notNull().$defaultFn(now),
  updatedAt: datetime('updated_at', { fsp: 3 }).notNull().$defaultFn(now).$onUpdate(now),
})

export const session = mysqlTable('session', {
  id: varchar('id', { length: 36 }).primaryKey(),
  expiresAt: datetime('expires_at', { fsp: 3 }).notNull(),
  token: varchar('token', { length: 255 }).notNull().unique(),
  createdAt: datetime('created_at', { fsp: 3 }).notNull().$defaultFn(now),
  updatedAt: datetime('updated_at', { fsp: 3 }).notNull().$defaultFn(now).$onUpdate(now),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  userId: varchar('user_id', { length: 36 })
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
})

export const account = mysqlTable('account', {
  id: varchar('id', { length: 36 }).primaryKey(),
  accountId: text('account_id').notNull(),
  providerId: text('provider_id').notNull(),
  userId: varchar('user_id', { length: 36 })
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  accessToken: text('access_token'),
  refreshToken: text('refresh_token'),
  idToken: text('id_token'),
  accessTokenExpiresAt: datetime('access_token_expires_at', { fsp: 3 }),
  refreshTokenExpiresAt: datetime('refresh_token_expires_at', { fsp: 3 }),
  scope: text('scope'),
  password: text('password'),
  createdAt: datetime('created_at', { fsp: 3 }).notNull().$defaultFn(now),
  updatedAt: datetime('updated_at', { fsp: 3 }).notNull().$defaultFn(now).$onUpdate(now),
})

export const verification = mysqlTable('verification', {
  id: varchar('id', { length: 36 }).primaryKey(),
  identifier: varchar('identifier', { length: 255 }).notNull(),
  value: text('value').notNull(),
  expiresAt: datetime('expires_at', { fsp: 3 }).notNull(),
  createdAt: datetime('created_at', { fsp: 3 }).notNull().$defaultFn(now),
  updatedAt: datetime('updated_at', { fsp: 3 }).notNull().$defaultFn(now).$onUpdate(now),
})
