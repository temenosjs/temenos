---
'temenos': minor
'@temenos/meilisearch': minor
'@temenos/typesense': minor
---

New `Search` contract and `search` service: `defineIndex`, `search.query/upsert/remove` (words, one portable filter language, sort, pages, facet counts) and `indexOn`/`removeOn` to keep an index in step with events. Works in memory with no plugin. `@temenos/meilisearch` and `@temenos/typesense` provide it. `tmn add meilisearch|typesense`.
