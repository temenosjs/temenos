import { defineEnv, t } from 'temenos'

// Read and checked when the app starts: a missing or wrong value stops it with a message that names the variable.
export const env = defineEnv({
  PORT: t.Numeric({ default: 3000 }),
  // @if database=postgres
  DATABASE_URL: t.String(),
  // @end
  // @if auth=better-auth
  BETTER_AUTH_SECRET: t.String({ minLength: 32, secret: true }),
  BETTER_AUTH_URL: t.String({ default: 'http://localhost:3000' }),
  // @end
  // @if auth=jwt
  JWT_SECRET: t.String({ minLength: 32, secret: true }),
  // @end
  // @if mail=resend
  MAIL_FROM: t.String(),
  // @end
})
