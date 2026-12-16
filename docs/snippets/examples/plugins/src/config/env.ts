// src/config/env.ts: each plugin checks its own variables (RESEND_API_KEY, STRIPE_SECRET_KEY, ...)
import { defineEnv, t } from 'temenos'

export const env = defineEnv({
  DATABASE_URL: t.String(),
  JWT_SECRET: t.String({ minLength: 32, secret: true }),
  MAIL_FROM: t.String(),
  APP_URL: t.String({ format: 'uri' }),
})
