---
"@temenosjs/better-auth": minor
"temenos": patch
---

A user dashboard for apps with Better Auth, served by the app itself (ADR-162).

`betterAuth(auth, { dashboard: true })` serves a page at `/admin/users` to search, edit, ban, sign out and delete users, change roles, see sessions, sign-in methods and organizations, and show your own data about a user. It is built from your Better Auth config: your additional fields, sign-in methods and plugins appear on their own. `tmn better-auth admin <email> [--create]` makes the first administrator. See the [user dashboard guide](https://temenosjs.github.io/temenos/guides/user-dashboard).

Off unless you switch it on: an app that does not set `dashboard` behaves as before.
