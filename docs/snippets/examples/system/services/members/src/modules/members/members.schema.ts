// services/members/src/modules/members/members.schema.ts
import { pgTable, text, uuid } from 'drizzle-orm/pg-core'
import { errors, t } from 'temenos'

export const members = pgTable('members', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  role: text('role', { enum: ['member', 'admin'] })
    .notNull()
    .default('member'),
})

export const Join = t.Object({
  name: t.String({ minLength: 1 }),
  email: t.String({ format: 'email' }),
  password: t.String({ minLength: 10 }),
})
export const Login = t.Object({ email: t.String({ format: 'email' }), password: t.String() })
export const Member = t.Object({ id: t.String(), name: t.String(), email: t.String() })
export const Standing = t.Object({ canBorrow: t.Boolean(), unpaidFines: t.Integer() })

export const MemberError = errors({
  EMAIL_TAKEN: [409, 'That email address already has an account'],
  WRONG_LOGIN: [401, 'Wrong email address or password'],
  NOT_FOUND: [404, 'No such member'],
})
