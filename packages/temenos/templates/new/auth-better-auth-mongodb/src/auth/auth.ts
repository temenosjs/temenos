import { betterAuth } from 'better-auth'
import { mongodbAdapter } from 'better-auth/adapters/mongodb'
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
  // `db` only: with the adapter's `client` option its writes would not join transaction()
  database: mongodbAdapter(db),
  emailAndPassword: { enabled: true },
  // the role every handler's `user` carries; a client can never set it (input: false)
  user: { additionalFields: { role: { type: 'string', defaultValue: 'member', input: false } } },
  secret: env.BETTER_AUTH_SECRET,
  baseURL: env.BETTER_AUTH_URL,
  // lists Better Auth's sign-in, sign-up and session routes in the app's /docs. Adding Better Auth's
  // admin plugin? Give it the same default role: admin({ defaultRole: 'member' }) (its own default is 'user')
  plugins: [openAPI({ disableDefaultReference: true })],
})
