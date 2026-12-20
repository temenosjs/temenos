---
"temenos": patch
"@temenosjs/drizzle": patch
---

Faster list routes (ADR-143). `paginate()` and `resource()` lists on Postgres build their query once per shape (filters, search, range, owner, sort) and reuse it with each request's values, and count the total only when the page is full. Responses with dates (`t.Date()`, every `fromTable()` timestamp) are encoded along the paths that hold one instead of TypeBox's full walk, with the same output. Over Postgres, `GET /books` went from about 4k to about 6k requests a second on one core.
