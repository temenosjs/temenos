---
'temenos': patch
'@temenos/oauth': minor
'@temenos/api-keys': minor
---

New auth providers: `@temenos/oauth` (sign in with Google or GitHub, signed-cookie session, your `onLogin` makes the user) and `@temenos/api-keys` (hashed API keys; `tmn add api-keys` writes the table and helpers for Postgres, MySQL and SQLite). `tmn add oauth|api-keys`.
