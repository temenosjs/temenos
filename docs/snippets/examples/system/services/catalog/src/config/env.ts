// #region env
// services/<name>/src/config/env.ts: what every service reads (the gateway has no DATABASE_URL)
import { defineEnv, t } from 'temenos'

export const env = defineEnv({
  PORT: t.Numeric({ default: 3001 }),
  // this service's own database: no other service reads it
  DATABASE_URL: t.String(),
  // the broker: one Postgres database every service reaches (or NATS_URL with @temenosjs/nats)
  BROKER_DATABASE_URL: t.String(),
  // the same long random value in every service: it signs the calls and messages between them
  SERVICE_SECRET: t.String({ minLength: 32, secret: true }),
})
// #endregion env
