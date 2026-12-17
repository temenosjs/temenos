import { defineEnv, t } from 'temenos'

export const env = defineEnv({
  PORT: t.Numeric({ default: 3004 }),
  DATABASE_URL: t.String(),
  BROKER_DATABASE_URL: t.String(),
  SERVICE_SECRET: t.String({ minLength: 32, secret: true }),
})
