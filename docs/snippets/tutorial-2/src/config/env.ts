// #region env
// src/config/env.ts: `tmn add drizzle` added DATABASE_URL
import { defineEnv, t } from 'temenos'

export const env = defineEnv({
  PORT: t.Numeric({ default: 3000 }),
  JWT_SECRET: t.String({ minLength: 32, secret: true }),
  DATABASE_URL: t.String(),
})
// #endregion env
