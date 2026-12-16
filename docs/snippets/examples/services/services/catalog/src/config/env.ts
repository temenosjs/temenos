// #region env
// services/<name>/src/config/env.ts: each service has its own database
import { defineEnv, t } from 'temenos'

export const env = defineEnv({
  PORT: t.Numeric({ default: 3000 }),
  DATABASE_URL: t.String(),
  JWT_SECRET: t.String({ minLength: 32, secret: true }),
  // shared by every service of the system: it signs the calls between them
  SERVICE_SECRET: t.String({ minLength: 32, secret: true }),
})
// #endregion env
