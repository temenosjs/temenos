import { betterAuth } from 'better-auth'
import { prismaAdapter } from 'better-auth/adapters/prisma'
import { openAPI } from 'better-auth/plugins'
import { env } from '../config/env'
import { db } from '../database/db'

// Say once what a user is; `user` in every handler, `role` and `access` follow it.
declare module 'temenos' {
  interface AuthUser {
    email: string
    name: string
    role?: 'admin' | 'member'
  }
}

// Better Auth, configured the way its own documentation describes. app.ts hands it to Temenos JS.
export const auth = betterAuth({
  // transaction: a sign-up saves the user and the password together, or neither
  database: prismaAdapter(db, { provider: 'postgresql', transaction: true }),
  emailAndPassword: { enabled: true },
  // the role every handler's `user` carries; a client can never set it (input: false)
  user: { additionalFields: { role: { type: 'string', defaultValue: 'member', input: false } } },
  secret: env.BETTER_AUTH_SECRET,
  baseURL: env.BETTER_AUTH_URL,
  // lists Better Auth's sign-in, sign-up and session routes in the app's /docs. Adding Better Auth's
  // admin plugin? Give it the same default role: admin({ defaultRole: 'member' }) (its own default is 'user')
  plugins: [openAPI({ disableDefaultReference: true })],
})
