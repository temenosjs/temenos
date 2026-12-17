// src/modules/members/members.schema.ts
import { pgTable, serial, text } from 'drizzle-orm/pg-core'
import { errors, t } from 'temenos'
import { Email } from 'temenos/schemas'

// #region table
export const members = pgTable('members', {
  id: serial('id').primaryKey(),
  email: text('email').notNull().unique(),
  // a slow, salted hash from temenos/crypto: never the password itself
  passwordHash: text('password_hash').notNull(),
  role: text('role', { enum: ['admin', 'member'] })
    .notNull()
    .default('member'),
})
// #endregion table

// #region api
export const Credentials = t.Object({
  email: Email(),
  password: t.String({ minLength: 12, maxLength: 200 }),
})

export const Member = t.Object({ id: t.Number(), email: t.String() })
export const Token = t.Object({ token: t.String() })

export const MemberError = errors({
  // one answer for a wrong email and a wrong password: no hint which one exists
  INVALID_LOGIN: [401, 'The email or the password is wrong'],
})
// #endregion api
