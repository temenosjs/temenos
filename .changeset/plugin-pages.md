---
'@temenosjs/anthropic': patch
'@temenosjs/azure-blob': patch
'@temenosjs/better-auth': patch
'@temenosjs/broker-postgres': patch
'@temenosjs/bullmq': patch
'@temenosjs/cloudflare-kv': patch
'@temenosjs/devtools': patch
'@temenosjs/drizzle': patch
'@temenosjs/fcm': patch
'@temenosjs/gateway': patch
'@temenosjs/gcs': patch
'@temenosjs/jobs-dashboard': patch
'@temenosjs/kysely': patch
'@temenosjs/launchdarkly': patch
'@temenosjs/meilisearch': patch
'@temenosjs/memcached': patch
'@temenosjs/mongodb': patch
'@temenosjs/msg91': patch
'@temenosjs/nats': patch
'@temenosjs/openai': patch
'@temenosjs/opentelemetry': patch
'@temenosjs/pg-boss': patch
'@temenosjs/posthog': patch
'@temenosjs/prisma': patch
'@temenosjs/rabbitmq': patch
'@temenosjs/razorpay': patch
'@temenosjs/react-email': patch
'@temenosjs/redis': patch
'@temenosjs/resend': patch
'@temenosjs/s3': patch
'@temenosjs/sentry': patch
'@temenosjs/server-timing': patch
'@temenosjs/smtp': patch
'@temenosjs/sqs': patch
'@temenosjs/stripe': patch
'@temenosjs/twilio': patch
'@temenosjs/typesense': patch
'@temenosjs/web-push': patch
'@temenosjs/webhooks': patch
'temenos': patch
---

A `transaction()` three levels deep no longer waits forever on Prisma, Kysely and MongoDB, and neither does a `transaction()` in a test with `database: 'rollback'` there. Those databases have no nested transactions of their own, so the plugins give the inner one the outer one's handle, and Temenos took the two for the same and let it wait for itself.

Every plugin's README now says how to use the plugin: what `tmn add` writes, how to get the credentials, a whole example, every option and environment variable, what happens when the service is down, and how to test. The code in them is tested.
