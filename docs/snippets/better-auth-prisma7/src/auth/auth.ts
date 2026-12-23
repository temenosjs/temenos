import { betterAuth as createAuth } from 'better-auth'
import { prismaAdapter } from 'better-auth/adapters/prisma'
import { openAPI } from 'better-auth/plugins'
import { env } from '../config/env'
import { db } from '../database/db'

export const auth = createAuth({
  // transaction: a sign-up saves the user and the password together, or neither
  database: prismaAdapter(db, { provider: 'postgresql', transaction: true }),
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
