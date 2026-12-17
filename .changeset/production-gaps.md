---
"temenos": minor
---

Production gaps in systems of services:

- The tenant travels with `service()` calls and with events and commands, signed, so the other service works for the same tenant.
- Overload protection: an instance handles at most `createApp({ service: { concurrency } })` messages at once (default 5); it stops taking messages while its database does not answer instead of dead-lettering them; a call to another service gets no more time than its request has left (`x-timeout-ms`), down the whole chain.
- Day-one setup: `tmn new system` writes a development `compose.yml` and a ready `.env` (`--broker nats`); `tmn gen service` adds the broker, the outbox/inbox/saga tables, the contracts package, `.env` and `.env.test`; `tmn dev --all` creates local databases and applies migrations first; `tmn` commands inside a service get the system's `.env`.
- A `message handled` log line per consumed message; `tmn db generate` fails when drizzle-kit could not load the schema; no `CONCURRENTLY` warning for indexes on new tables.
