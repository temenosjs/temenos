---
'temenos': patch
'@temenosjs/oauth': minor
'@temenosjs/api-keys': minor
---

New auth providers: `@temenosjs/oauth` (sign in with Google or GitHub, signed-cookie session, your `onLogin` makes the user) and `@temenosjs/api-keys` (hashed API keys; `tmn add api-keys` writes the table and helpers for Postgres, MySQL and SQLite). `tmn add oauth|api-keys`.
