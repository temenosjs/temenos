---
"temenos": minor
"@temenosjs/server-timing": minor
---

New plugin `@temenosjs/server-timing` (ADR-149): a `Server-Timing` header on every response with how long each phase of the request took and the total, shown in the browser's network panel. Off in production unless `enabled: true`; `allow: ({ request, path, user }) => boolean` limits it per request. `tmn add server-timing` adds it before the modules.
