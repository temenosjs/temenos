---
"temenos": patch
"@temenosjs/drizzle": patch
"@temenosjs/redis": patch
"@temenosjs/jwt": patch
---

Faster inserts, queries and cached reads. Drizzle's queries are written in one pass (a request with a query takes 14 to 23% less processor time), Redis commands of requests that arrive together are sent together (with many connections, a cached read answers up to 70% more requests per second), transactions and the request log line cost less, and `@temenosjs/jwt` no longer slows down once it remembers 10,000 tokens.
