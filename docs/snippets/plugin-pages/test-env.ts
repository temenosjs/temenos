import { withEnv } from 'temenos/testing'

// A plugin checks its variables when the app is made, in tests too, so the tests make each app with
// these set: `const { app } = await load(() => import('./s3'))`. In your app the same lines go in
// `.env.test`, which `bun test` reads.
const postgres = new URL(
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test',
)
postgres.pathname = '/plugin_pages' // made by drizzle.test.ts, the only one that connects to it

const placeholders: Record<string, string> = {
  ANTHROPIC_API_KEY: 'test',
  AWS_REGION: 'ap-south-1',
  AZURE_STORAGE_ACCOUNT: 'libraryfiles',
  AZURE_STORAGE_KEY: 'dGVzdC1rZXktZm9yLXRlc3Rz',
  CASHFREE_CLIENT_ID: 'test',
  CASHFREE_CLIENT_SECRET: 'test',
  CASHFREE_ENVIRONMENT: 'sandbox',
  CLOUDFLARE_API_TOKEN: 'test',
  DATABASE_URL: postgres.toString(),
  MEILISEARCH_URL: 'http://localhost:7700',
  MEMCACHED_SERVERS: 'localhost:11211',
  MOLLIE_API_KEY: 'test_key',
  MOLLIE_WEBHOOK_SECRET: 'test-secret-of-16-or-more',
  MSG91_AUTH_KEY: 'test',
  OPENAI_API_KEY: 'test',
  PADDLE_API_KEY: 'pdl_sdbx_apikey_test',
  PADDLE_CLIENT_TOKEN: 'test_token',
  PADDLE_WEBHOOK_SECRET: 'pdl_ntfset_test',
  PAYPAL_CLIENT_ID: 'test',
  PAYPAL_CLIENT_SECRET: 'test',
  PAYPAL_ENVIRONMENT: 'sandbox',
  PAYPAL_WEBHOOK_ID: 'test',
  PAYSTACK_SECRET_KEY: 'sk_test_key',
  PAYSTACK_WEBHOOK_SECRET: 'whsec_dGVzdA==',
  RABBITMQ_URL: 'amqp://localhost:5672',
  RAZORPAY_KEY_ID: 'test',
  RAZORPAY_KEY_SECRET: 'test',
  RAZORPAY_WEBHOOK_SECRET: 'test',
  REDIS_URL: 'redis://localhost:6379',
  SENDGRID_API_KEY: 'test',
  POSTMARK_SERVER_TOKEN: 'test',
  MAILGUN_API_KEY: 'test',
  MAILGUN_DOMAIN: 'test',
  BREVO_API_KEY: 'test',
  RESEND_API_KEY: 'test',
  S3_ACCESS_KEY_ID: 'test',
  S3_SECRET_ACCESS_KEY: 'test',
  SMTP_URL: 'smtp://localhost:1025',
  STRIPE_SECRET_KEY: 'test',
  STRIPE_WEBHOOK_SECRET: 'test',
  TWILIO_ACCOUNT_SID: 'test',
  TWILIO_AUTH_TOKEN: 'test',
  TYPESENSE_API_KEY: 'test',
  TYPESENSE_URL: 'http://localhost:8108',
}

export const load = <T>(app: () => Promise<T>): Promise<T> => withEnv(placeholders, app)
