---
"temenos": minor
"@temenosjs/drizzle": minor
"@temenosjs/broker-postgres": minor
"@temenosjs/nats": minor
---

Ordering keys and lag metrics for events between services (ADR-112). `event(name, schema, { version: 1, ordered: true })` keeps the messages of one key (the first `id`/`…Id` field, or `ordered: 'memberId'`) in order: each service handles them one at a time, a retry holds back only its key, and a message that could not be published holds back the later ones of its key. `/metrics` adds `temenos_outbox_pending` and `temenos_outbox_lag_seconds` (drizzle outbox tables), and `temenos_consumer_pending` and `temenos_consumer_lag_seconds` per topic. The Postgres broker adds a `key` column on start; NATS publishes keyed messages to `events.<topic>.k<nn>` and gains the `orderedPartitions` option (default 8).
