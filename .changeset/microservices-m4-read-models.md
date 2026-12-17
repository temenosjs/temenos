---
"temenos": minor
"@temenosjs/broker-postgres": minor
"@temenosjs/nats": minor
---

Read models and replay (ADR-115). `readModel(name, { reset }).from(Event, handler)` keeps a local copy of another service's data from its events. `tmn replay <name> --yes` rebuilds it from the messages the broker keeps (reset, then every message in the order it happened); `--since 2d --keep` applies recent ones over it. Brokers gain an optional `replay`: the memory broker, `@temenosjs/broker-postgres` and `@temenosjs/nats` implement it.
