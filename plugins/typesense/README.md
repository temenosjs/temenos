# @temenosjs/typesense

Full-text search for Temenos in [Typesense](https://typesense.org), through its REST API (no SDK).

```bash
tmn add typesense     # or: bun add @temenosjs/typesense
```

```ts
import { typesense } from '@temenosjs/typesense'

export const app = createApp().use(typesense({ prefix: 'library-' })).use(bookModule)
```

- `TYPESENSE_URL` and `TYPESENSE_API_KEY` (or the `url` option). Options: `prefix`, `timeout`.
- Provides the `Search` contract: `search.query/upsert/remove`, `indexOn`, `removeOn`.
- Creates each collection from `defineIndex` (every field optional); new fields are added on the next start.

See the [search guide](https://temenosjs.github.io/temenos/guides/search).
