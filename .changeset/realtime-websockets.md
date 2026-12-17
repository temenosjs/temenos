---
"temenos": minor
"@temenosjs/gateway": minor
---

WebSockets with the route rules, and live connections through the gateway. A `.ws()` route on a `routes()` module now runs its handlers as the user and tenant who connected (so `currentUser()`, the database and `realtime.publish` work), checks each message against `body` and answers bad messages and thrown errors with an `{ error }` frame, limits messages per socket (`messageLimit`, default 100 per 10 s), forwards realtime `channels`, refuses cross-site upgrades that ride a login cookie, honours `public` and `rateLimit`, and is closed at shutdown. `@temenosjs/gateway` passes event streams on as they arrive and joins WebSockets to the service's own socket route; `socketForwarder()` in `temenos/services` does the same for any app.
