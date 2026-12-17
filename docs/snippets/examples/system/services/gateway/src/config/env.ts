import { defineEnv, t } from 'temenos'

export const env = defineEnv({
  PORT: t.Numeric({ default: 3000 }),
  SERVICE_SECRET: t.String({ minLength: 32, secret: true }),
  // where members publishes its public key; tmn dev --all and tmn gen infra set it
  MEMBERS_URL: t.String(),
})
