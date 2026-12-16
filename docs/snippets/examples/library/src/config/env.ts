// #region env
// src/config/env.ts: read and checked when the app starts
import { defineEnv, t } from 'temenos'

export const env = defineEnv({
  PORT: t.Numeric({ default: 3000 }),
  DATABASE_URL: t.String(),
  JWT_SECRET: t.String({ minLength: 32, secret: true }),
})
// #endregion env
