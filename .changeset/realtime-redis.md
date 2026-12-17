---
"temenos": minor
"@temenosjs/redis": minor
---

Realtime across instances and replay: `redis()` from `@temenosjs/redis` now carries `realtime.publish` messages to the streams of every instance (Redis pub/sub, reconnected on its own). A browser that reconnects gets the messages it missed through `Last-Event-ID` (the last 100 per channel, kept 5 minutes), also on another instance. `RealtimeProvider` gains an optional `recent(channel)`.
