---
"temenos": minor
---

Fixes from the 1.4.0 retest of a three-service shop.

- Sagas: `.onDone((input, results) => …)` and `.onUndone((input, reason) => …)` run once when a saga finishes or has been undone, in a transaction with its final state, so an order can be marked confirmed or cancelled with its reason.
- Sagas: a `failOn` refusal keeps its reason. The saga's error is `<step>: <event>: <reason>`, from the event's `reason` or `message` field, its data, or `failOn: { event, reason: (data) => … }`.
- Sagas: steps run under the id of the request that started the saga, so `tmn dev --all --grep <request id>` follows one order through every service.
- `tmn new system` publishes Postgres on 5432 or, when that port is taken, the next free one (`--db-port` to choose); `tmn gen service` writes database addresses with the system's port.
- `tmn new system` lists `bun install` before the first `tmn` command.
- `tmn dev --all` writes and applies a new service's first migration.
- `tmn gen resource` in an app without auth writes public routes and a test that does not expect a 401.
- A message stuck on a database that does not answer logs a warning, and a line when it is back.
- `withEnv(vars, () => import(...))` in `temenos/testing` imports a service with its own settings, for `testSystem` with a database per service.
