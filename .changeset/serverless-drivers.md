---
'@temenosjs/drizzle': patch
---

The Drizzle plugin is tested over `node-postgres` (Supabase and most hosts), `postgres.js` and Neon's serverless driver as well as Bun's `SQL`, and the database guide says how to connect each. `drizzle-orm/neon-http` cannot hold a transaction open, so `transaction()` now fails with a message that names the driver to use instead.
