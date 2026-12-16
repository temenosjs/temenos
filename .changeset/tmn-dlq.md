---
"temenos": minor
---

`tmn dlq list|show|retry|discard` works with the dead-letter queue of the app's broker plugin (ADR-111): see why a service gave up on a message, deliver it again once fixed, or discard it (`--yes`). `/metrics` adds `temenos_messages_published_total`, `temenos_messages_handled_total` (by outcome) and `temenos_dead_letters`. The CLI no longer lets an app it loads (`tmn doctor`, `tmn dlq`, plugin commands) subscribe to the broker.
