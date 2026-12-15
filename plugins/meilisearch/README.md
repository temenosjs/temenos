# @temenosjs/meilisearch

Full-text search for Temenos in [Meilisearch](https://www.meilisearch.com), through its REST API (no SDK).

```bash
tmn add meilisearch     # or: bun add @temenosjs/meilisearch
```

```ts
import { meilisearch } from '@temenosjs/meilisearch'

export const app = createApp().use(meilisearch({ prefix: 'library-' })).use(bookModule)
```

- `MEILISEARCH_URL` and `MEILISEARCH_API_KEY` (or the `url` option). Options: `prefix`, `wait` (default `true`: a write returns when its task finished), `timeout`.
- Provides the `Search` contract: `search.query/upsert/remove`, `indexOn`, `removeOn`.
- Creates each index with searchable, filterable and sortable fields from `defineIndex`.

See the [search guide](https://temenosjs.github.io/temenos/guides/search).
