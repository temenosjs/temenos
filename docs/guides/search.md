# Search

`search` finds documents by words, filters, sort and facet counts through whichever search plugin
the app has (Meilisearch or Typesense). With no plugin it searches in this process's memory, which
is enough to build and test against.

```bash
tmn add meilisearch     # or: tmn add typesense
```

## Declare an index

```ts
// src/modules/books/book.schema.ts
import { defineIndex } from 'temenos'

export const books = defineIndex(
  'books',
  { title: 'text', author: 'text', genre: 'keyword', year: 'number', available: 'boolean' },
  { sortable: ['title'] },
)
```

| Field type | Used for |
|---|---|
| `text` | Searched by words, tolerant of typos in the engines. Not filterable. |
| `keyword` | An exact value (a genre, a status): filter by it, count by it (`facets`). |
| `number` | Filter by range, sort. |
| `boolean` | Filter. |

A document is `{ id, ...fields }`: `id` is a string of letters, digits, `-` and `_`. Fields the index
does not declare are stored and returned, just not searched. `sortable` adds `text` or `keyword`
fields to the sortable ones (every `number` field already is).

## Search

```ts
const { hits, total, facets } = await search.query<Book>(books, {
  q: 'dune',
  filter: { genre: 'scifi', year: { gte: 1960 }, available: true },
  sort: '-year',
  page: 1,
  limit: 20,
  facets: ['genre'],
})
```

- `q` empty (or missing) means every document, so filters alone work.
- `filter`: every entry must hold. A value matches equal; a list matches any of it; `{ gt, gte, lt, lte }`
  is a range on a `number` field. The same filter works on every provider.
- `sort`: a field, `-` first for descending. Without it, best match first.
- `limit` is 1 to 100 (default 20); `page` starts at 1. `total` counts every match.
- `facets` counts the matches by each `keyword` field: `{ genre: { scifi: 12, classic: 4 } }`, over
  the filtered results.
- It throws when the search engine fails (there is no sensible empty answer), and a query that does
  not fit the index (filtering a `text` field, sorting an unsorted one) is a configuration error.

## Keep it in step with your data

The index is a copy. Feed it from events, so it follows what was committed (events are stored with the
data in the outbox, delivered after commit, and dropped if the transaction rolls back):

```ts
import { indexOn, removeOn } from 'temenos'

export const bookIndexing = indexOn(books, BookSaved, async ({ bookId }) => {
  const book = await bookService.get(bookId)
  return { id: book.id, title: book.title, author: book.author, genre: book.genre, year: book.year, available: book.available }
})

export const bookRemoval = removeOn(books, BookRemoved, ({ bookId }) => bookId)
```

Return `null` from the mapper to skip an event. Both are `on()` listeners: `.use()` them, and delivery
is at least once, which is fine because writing a document is an upsert. For anything else call
`search.upsert(books, docs)` and `search.remove(books, ids)` yourself. The first use of an index in a
process creates it in the engine with the right settings.

## Providers

```ts
import { meilisearch } from '@temenosjs/meilisearch'
app.use(meilisearch({ prefix: 'library-' })) // MEILISEARCH_URL, MEILISEARCH_API_KEY

import { typesense } from '@temenosjs/typesense'
app.use(typesense({ prefix: 'library-' })) // TYPESENSE_URL, TYPESENSE_API_KEY
```

| | Meilisearch | Typesense |
|---|---|---|
| Options | `url`, `prefix`, `wait`, `timeout` | `url`, `prefix`, `timeout` |
| Writes | Background tasks; by default each write waits for its task, so the document can be found when `upsert` resolves (`wait: false` to return at once, for bulk loads) | Applied at once |
| Changing a definition | Settings are updated on the next start | New fields are added; changing or removing one needs a new collection |
| Errors | `MeilisearchError` (`status`, `code`) | `TypesenseError` (`status`) |

Both use `prefix` to share one server between apps.

## In tests

With no plugin, `search` uses the in-memory provider: every word must appear in a `text` field (no typo
tolerance, no ranking), filters, sort, pages and facets behave as above. Replace the provider with
`testApp({ overrides: [[Search, fake]] })`.

## Writing a search plugin

Provide the `Search` contract (`ensureIndex`, `upsert`, `remove`, `query`) and run the shared suite:
`searchContract('name', () => startProvider(plugin, Search))` from `temenos/testing/contracts`.

## Common errors

| Symptom | Cause | Fix |
|---|---|---|
| `cannot filter by 'title'` | `text` fields are searched, not filtered | Make it a `keyword` field, or search it with `q` |
| `cannot sort by 'author'` | Not sortable | Add it to `sortable` in `defineIndex` |
| A new document is not found at once (Meilisearch) | `wait: false` | Leave `wait` on, or accept a short delay |
| `every document needs a string 'id'` | Numeric or odd ids | Use `String(id)` (letters, digits, `-`, `_`) |
| Warning: the search index is per instance | No search plugin installed | Add `tmn add meilisearch` or `typesense` before running more than one instance |
