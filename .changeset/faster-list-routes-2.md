---
"temenos": patch
"@temenosjs/drizzle": patch
---

List routes are faster again (ADR-144). `listQuery()`'s `page` and `limit` defaults are applied by Temenos with one check each instead of Elysia's walk of the whole query (a list route in process: about 70 to 33 µs); the API reference still shows them. On Postgres, `paginate()` and `resource()` lists map the rows of a reused query without Drizzle's per-column lookups. The copy Elysia makes of a response after encoding no longer checks union members one by one where every member is copied as it is (dates, nullable columns). Same output; over Postgres a filtered list went from about 5k to 6.3k-7.3k requests a second on one core, and the app spends 15-25% less CPU per list request.
