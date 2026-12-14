---
'@temenosjs/redis': minor
---

New plugin: a Redis cache for `cache`, shared by every instance, which also makes rate limits and
webhook replay protection hold across instances. Uses Bun's built-in Redis client.
