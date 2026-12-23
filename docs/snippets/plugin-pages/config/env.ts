import { defineEnv, t } from 'temenos'

// what `tmn add` writes to src/config/env.ts, with defaults so the examples run without a .env file
export const env = defineEnv({
  S3_BUCKET: t.String({ default: 'library-files' }),
  GCS_BUCKET: t.String({ default: 'library-files' }),
  AZURE_CONTAINER: t.String({ default: 'library-files' }),
  MAIL_FROM: t.String({ default: 'Library <hello@library.example>' }),
  TWILIO_FROM: t.String({ default: '+15005550006' }),
  PUSH_SUBJECT: t.String({ default: 'mailto:help@library.example' }),
  DATABASE_URL: t.String({
    default: 'postgres://temenos:temenos@localhost:15429/temenos_test',
  }),
  BROKER_DATABASE_URL: t.String({
    default: 'postgres://temenos:temenos@localhost:15429/temenos_test',
  }),
  MEMBERS_URL: t.String({ default: 'http://localhost:3003' }),
  JOBS_DASHBOARD_PASSWORD: t.String({
    minLength: 16,
    secret: true,
    default: 'local-only-password',
  }),
  GIT_SHA: t.String({ default: 'dev' }),
})
