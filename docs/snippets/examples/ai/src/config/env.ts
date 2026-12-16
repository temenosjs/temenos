// #region env
// src/config/env.ts: the key is checked when the app starts, and kept out of logs
import { defineEnv, t } from 'temenos'

export const env = defineEnv({
  DATABASE_URL: t.String(),
  JWT_SECRET: t.String({ minLength: 32, secret: true }),
  ANTHROPIC_API_KEY: t.String({ minLength: 1, secret: true }),
})
// #endregion env
