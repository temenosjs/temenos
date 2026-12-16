---
"temenos": minor
"@temenosjs/better-auth": minor
---

Better Auth's routes in the API reference. A plugin can add to the app's OpenAPI document with the new `definePlugin({ openapi })` hook (ADR-105); what the app documents wins. `@temenosjs/better-auth` uses it: turn on Better Auth's `openAPI()` plugin and `/docs` lists its sign-up, sign-in, session and plugin routes under the `Auth` tag, with their request bodies and responses, instead of one `GET /api/auth/*`. `tmn new --auth better-auth` turns it on.
