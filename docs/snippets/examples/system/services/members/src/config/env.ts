import { defineEnv, t } from 'temenos'

export const env = defineEnv({
  PORT: t.Numeric({ default: 3002 }),
  DATABASE_URL: t.String(),
  BROKER_DATABASE_URL: t.String(),
  SERVICE_SECRET: t.String({ minLength: 32, secret: true }),
  // #region key
  // members signs people in: the private half of a key pair (openssl genpkey -algorithm ed25519).
  // Only this service holds it; the gateway checks tokens with the public half.
  JWT_PRIVATE_KEY: t.String({ secret: true }),
  // #endregion key
})
