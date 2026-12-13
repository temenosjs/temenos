---
'temenos': minor
---

New `Realtime` contract with Server-Sent Events: `defineChannel`, `realtime.publish` (to everyone, a user or a tenant) and `realtime.stream` (return it from a route; the browser listens with `EventSource`). Delivered in-process by default; streams close on shutdown.
