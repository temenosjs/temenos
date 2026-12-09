import { defineEnv, t } from '../../../src/index'

// What an app's src/config/env.ts looks like (DESIGN §6).
export const env = defineEnv({
  DATABASE_URL: t.String(),
  PORT: t.Numeric({ default: 3000 }),
  CORS_ORIGINS: t.CommaList(t.String({ format: 'uri' })),
  BETTER_AUTH_SECRET: t.String({ minLength: 32, secret: true }),
})
