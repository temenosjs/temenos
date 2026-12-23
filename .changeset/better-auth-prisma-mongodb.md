---
"@temenosjs/mongodb": patch
"@temenosjs/better-auth": patch
"@temenosjs/prisma": patch
"temenos": patch
---

Better Auth with Prisma and MongoDB has a guide. Two fixes for MongoDB: a collection call that passes `session: undefined`, as Better Auth's adapter does, now joins the open `transaction()`; and the user dashboard finds a user by a MongoDB id.
