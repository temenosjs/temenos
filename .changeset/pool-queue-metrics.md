---
"temenos": minor
"@temenosjs/drizzle": minor
"@temenosjs/kysely": minor
"@temenosjs/prisma": minor
"@temenosjs/mongodb": minor
"@temenosjs/bullmq": minor
"@temenosjs/pg-boss": minor
"@temenosjs/sqs": minor
"@temenosjs/rabbitmq": minor
---

Database and queue figures, and database timeouts (ADR-132):

- `/metrics` shows how long transactions wait for a connection (`temenos_db_transaction_wait_seconds`, any driver), open transactions, database timeouts, and the pool's busy, idle and waiting connections where the driver counts them (node-postgres, Neon, mysql2; Kysely given `kysely(db, { pool })`).
- A statement past its statement timeout, or a wait for a connection that timed out, answers `503 DATABASE_TIMEOUT` with `Retry-After: 1` instead of a 500.
- New apps get `max: 10`, `statement_timeout: 30 s` and `idle_in_transaction_session_timeout: 60 s` in `src/database/db.ts`. In production the Drizzle plugin warns once when the connection has no statement timeout.
- `/metrics` shows each job queue: `temenos_jobs_waiting`, `_delayed`, `_active`, `_failed` per `queue` (BullMQ, pg-boss, SQS, RabbitMQ, and memory), plus job runs and run time.
- New alerts (pool exhausted, connection waits, timeouts, jobs piling up, late or failing) and dashboard rows; `temenos/ops/prometheus/temenos-rules.yaml` is the alert rules as a Kubernetes `PrometheusRule`.
