---
'temenos': minor
---

New `event(name, schema)`, `emit(event, data)` and `on(event, handler)`. Inside `transaction()` an
event is stored with your data and delivered after the commit; a rollback drops it. Delivery is at
least once, with retries and backoff for failing listeners, isolated from the caller. `testApp`
gets `t.events.flush()`. `DatabaseProvider` gets an optional `outbox` store.
