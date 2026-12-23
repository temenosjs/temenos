# @temenosjs/meilisearch

Full-text search in [Meilisearch](https://www.meilisearch.com): fast, forgiving of typing mistakes, and small enough to run next to your app. Your code calls [`search.query`, `indexOn` and `removeOn`](https://temenosjs.github.io/temenos/guides/search); this plugin keeps the index there, through its REST API. There is no SDK to install.

## Install

```bash
bunx temenos add meilisearch
```

This adds the package, writes `.use(meilisearch())` in `src/app.ts` and lists the variables in `.env.example`.

## Set it up

1. Run a server. On your machine:

   ```bash
   docker run --rm -p 7700:7700 -e MEILI_MASTER_KEY=a-local-master-key getmeili/meilisearch:latest
   ```

   For production, use Meilisearch Cloud or run the same image with a volume for `/meili_data`.

2. Make a key for the app. The master key can do everything, so keep it out of the app in production:

   ```bash
   curl -X POST http://localhost:7700/keys \
     -H "authorization: Bearer a-local-master-key" -H "content-type: application/json" \
     -d '{ "description": "library app", "indexes": ["library-*"], "expiresAt": null,
           "actions": ["search", "documents.add", "documents.delete", "indexes.create",
                       "indexes.get", "settings.update", "tasks.get"] }'
   ```

3. Put the `key` from the answer in `.env`, and in your host's settings for production:

   ```bash
   MEILISEARCH_URL=http://localhost:7700
   MEILISEARCH_API_KEY=...
   ```

## Usage

Say what can be searched. A `text` field is searched by its words. A `keyword` or `number` field is for filters, facets and sorting:

```ts
// src/modules/books/books.search.ts
import { defineIndex, event, indexOn, removeOn, routes, search, t } from 'temenos'

export const bookIndex = defineIndex(
  'books',
  { title: 'text', author: 'text', genre: 'keyword', year: 'number' },
  { sortable: ['title'] },
)

export interface BookDocument {
  id: string
  title: string
  author: string
  genre: string
  year: number
}
```

Keep the index in step with your data: emit an event where a book is saved or removed, and the index follows.

```ts
// emit these where a book is saved or removed; the index follows
const Book = t.Object({
  id: t.String(),
  title: t.String(),
  author: t.String(),
  genre: t.String(),
  year: t.Number(),
})
export const BookSaved = event('book.saved', Book)
export const BookRemoved = event('book.removed', t.Object({ id: t.String() }))

export const bookIndexing = indexOn(bookIndex, BookSaved, (book) => book)
export const bookRemoval = removeOn(bookIndex, BookRemoved, ({ id }) => id)
```

Then search:

```ts
export const searchRoutes = routes('/search', { public: true }).get(
  '/',
  ({ query }) =>
    search.query<BookDocument>(bookIndex, {
      q: query.q,
      ...(query.genre && { filter: { genre: query.genre } }),
      facets: ['genre'],
    }),
  { query: t.Object({ q: t.String({ default: '' }), genre: t.Optional(t.String()) }) },
)
```

Add the plugin before the modules, in `src/app.ts`:

```ts
// src/app.ts
import { meilisearch } from '@temenosjs/meilisearch'
import { createApp } from 'temenos'
import { bookIndexing, bookRemoval, searchRoutes } from './modules/books/books.search'

export const app = createApp()
  .use(meilisearch({ prefix: 'library-' })) // MEILISEARCH_URL, MEILISEARCH_API_KEY
  .use(bookIndexing)
  .use(bookRemoval)
  .use(searchRoutes)
```

```bash
curl "http://localhost:3000/search?q=dune&genre=scifi"
```

The plugin creates each index and its settings from `defineIndex`. When you add a field, the settings follow on the next start; index the old books again to fill it.

## Options

| Option | Default | What it does |
|---|---|---|
| `url` | `MEILISEARCH_URL` | The server's address |
| `prefix` | `''` | Put before every index name, so several apps can share a server |
| `wait` | `true` | A write returns when Meilisearch has finished it, so the next search finds the book. `false` is faster and searches may lag a moment |
| `timeout` | `30000` | How long a call may take, in ms |

## Environment variables

| Variable | What it is |
|---|---|
| `MEILISEARCH_URL` | The server's address |
| `MEILISEARCH_API_KEY` | The key made above. Leave it out only for a server with no master key |

## When it fails

A refused or failed call throws `MeilisearchError`. A search then answers `500`, and the error is in the log. An index update runs in an event listener, so it never fails the request that saved the book. `/ready` answers `503` while the server is down.

| What you see | Why | Fix |
|---|---|---|
| `invalid_api_key` | The key is wrong, or may not use this index or action | Compare the key's `indexes` and `actions` with the list above |
| A new book is not found at once | `wait: false` | Leave `wait` on, or accept the delay |
| `cannot filter by 'title'` | A `text` field cannot be a filter | Make it a `keyword`, or search it with `q` |

## Testing

Without a search plugin the index is kept in memory, with the same functions. Test the modules without the plugin and you need no server:

```ts
// without the plugin the index is kept in memory, so the test needs no search server
const books = createApp().use(bookIndexing).use(searchRoutes)

it('finds a book that was saved', async () => {
  const t = testApp(books)
  const dune = { id: 'b1', title: 'Dune', author: 'Frank Herbert', genre: 'scifi', year: 1965 }
  await runWithContext(books, () => emit(BookSaved, dune))
  await t.events.flush() // the listener has updated the index

  const found = await t.client.search.get({ query: { q: 'dune' } })
  expect(found.data?.hits[0]?.id).toBe('b1')
  await t.stop()
})
```

A test of the whole app, with the plugin, talks to a real server. Give it its own `prefix`, such as `test-`, so it never touches your data.

See the [search guide](https://temenosjs.github.io/temenos/guides/search) for pages of results, ranking, and filling the index with the books you already have.
