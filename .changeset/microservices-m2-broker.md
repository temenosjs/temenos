---
"temenos": minor
---

Events between services (ADR-108). `event(name, schema, { version: 1 })` declares an event other services subscribe to: in an app with a broker plugin, `emit` publishes it through the outbox (after commit, retried until the broker has it) and `on` subscribes the service to it, with retries (5 deliveries, exponential backoff), a dead-letter queue and de-duplication through an inbox table. Without a broker it stays in-process as before. New `Broker` contract (experimental until the first microservices release), optional `inbox` store on the `Database` contract, and in `temenos/testing` a `memoryBroker()` and a `brokerContract` suite for broker plugins.
