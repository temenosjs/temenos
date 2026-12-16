---
"@temenosjs/nats": minor
"temenos": patch
---

New plugin `@temenosjs/nats` (ADR-110): the `Broker` contract on NATS JetStream (server 2.12+), the default for production. One stream for events with the message id as `Nats-Msg-Id`, one durable pull consumer per service and event, redeliveries through `nak(delay)`, dead letters in their own stream and retried for one service only. `tmn add nats` adds it.
