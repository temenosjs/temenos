import { Database } from 'bun:sqlite'
import { betterAuth } from 'better-auth'

export const auth = betterAuth({
  database: new Database(':memory:'),
  emailAndPassword: { enabled: true },
  user: { additionalFields: { role: { type: 'string', defaultValue: 'member', input: false } } },
  secret: 'only-for-this-example-0123456789-0123456789',
  baseURL: 'http://localhost:3000',
})
