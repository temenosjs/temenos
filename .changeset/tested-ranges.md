---
'temenos': minor
'@temenosjs/drizzle': patch
'@temenosjs/kysely': patch
'@temenosjs/mongodb': patch
'@temenosjs/prisma': patch
'@temenosjs/posthog': patch
'@temenosjs/opentelemetry': patch
'@temenosjs/rabbitmq': patch
'@temenosjs/smtp': patch
---

Each plugin now names the major versions of its underlying package that it was tested with, and `tmn doctor` warns about one outside them (`plugin-packages`), because Bun installs it without a word (npm refuses): `mongodb` 6 to 8 (8 is new and passes), `@prisma/client` and `prisma` 7, `kysely` 0.28 and 0.29, `mysql2` 3, `@libsql/client` 0.10 to 0.18, `nodemailer` 7 to 11, `amqplib` 2.2 and later 2.x. `amqplib` before 2.2 was accepted but never worked properly: the plugin could not reconnect, or never connected. `tmn db` now says to install `prisma@7`, because the newest `prisma` has no generated client.

The docs of `@temenosjs/posthog` now say that `refreshSeconds` below 5 has no effect with `POSTHOG_SECRET_KEY` and `posthog-node` 6.12 or later.

`@temenosjs/opentelemetry` also accepts version 0.303 of the OpenTelemetry exporters.
