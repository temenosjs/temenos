---
'temenos': minor
---

`createApp()` now sends security headers on every response (`nosniff`, frame deny, no referrer, a
strict CSP that skips the API reference, HSTS in production). `security: { cors }` allows browser
origins, answers preflights and refuses `'*'` with credentials in production. With a cookie-session
auth provider, cross-origin state-changing requests are refused `403 CSRF_REJECTED`; a route opts out
with `csrf: false`, the app with `security: { csrf: false }`.
