import { betterAuth as createAuth } from 'better-auth'
import { mongodbAdapter } from 'better-auth/adapters/mongodb'
import { openAPI } from 'better-auth/plugins'
import { env } from '../config/env'
import { db } from '../database/db'

export const auth = createAuth({
  // `db` only, without the adapter's `client` option: see below
  database: mongodbAdapter(db),
  emailAndPassword: { enabled: true },
  // a client can never choose its own role (input: false)
  user: {
    additionalFields: {
      role: { type: 'string', defaultValue: 'member', input: false },
    },
  },
  secret: env.BETTER_AUTH_SECRET,
  baseURL: env.BETTER_AUTH_URL,
  plugins: [openAPI({ disableDefaultReference: true })],
})
