import { definePlugin, type FilterValue, type IndexDefinition, Search, t } from 'temenos'

/** Thrown when Typesense refuses a request. */
export class TypesenseError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'TypesenseError'
  }
}

interface Field {
  name: string
  type: string
  facet?: boolean
  sort?: boolean
  optional: boolean
}

/** A string in Typesense's filter language: backticks keep commas, spaces and operators literal. */
const literal = (value: string | number | boolean) =>
  typeof value === 'string' ? `\`${value.replaceAll('`', '')}\`` : String(value)

/** `genre:=`scifi` && year:>=1900 && status:=[`a`,`b`]` */
function filterOf(filter: Record<string, FilterValue>): string | undefined {
  const parts: string[] = []
  for (const [field, value] of Object.entries(filter)) {
    if (Array.isArray(value)) {
      parts.push(`${field}:=[${value.map(literal).join(',')}]`)
    } else if (value !== null && typeof value === 'object') {
      const range = value as { gt?: number; gte?: number; lt?: number; lte?: number }
      if (range.gt !== undefined) parts.push(`${field}:>${range.gt}`)
      if (range.gte !== undefined) parts.push(`${field}:>=${range.gte}`)
      if (range.lt !== undefined) parts.push(`${field}:<${range.lt}`)
      if (range.lte !== undefined) parts.push(`${field}:<=${range.lte}`)
    } else {
      parts.push(`${field}:=${literal(value as string | number | boolean)}`)
    }
  }
  return parts.length ? parts.join(' && ') : undefined
}

function fieldsOf(index: IndexDefinition): Field[] {
  return Object.entries(index.fields).map(([name, kind]) => ({
    name,
    // every field may be left out of a document
    optional: true,
    ...(kind === 'number'
      ? { type: 'float' }
      : kind === 'boolean'
        ? { type: 'bool' }
        : { type: 'string' }),
    ...(kind === 'keyword' && { facet: true }),
    ...(index.sortable.includes(name) && { sort: true }),
  }))
}

/**
 * Keeps the app's search indexes in [Typesense](https://typesense.org), through its REST API (no
 * SDK): `search.query/upsert/remove` and `indexOn`/`removeOn`. The server comes from `TYPESENSE_URL`
 * (or the `url` option) and the API key from `TYPESENSE_API_KEY`.
 *
 * An index is a Typesense collection, created the first time it is used with a schema made from
 * the index definition (`text` and `keyword` as `string`, `number` as `float`, `boolean` as `bool`;
 * every field optional). Typesense applies writes at once, so a document can be found as soon as
 * `upsert` resolves. If you add a field to a definition, it is added to the collection on the next
 * start; changing or removing a field needs a new collection (a Typesense limit).
 *
 * @example
 * // src/app.ts
 * import { typesense } from '@temenosjs/typesense'
 *
 * export const app = createApp().use(typesense({ prefix: 'library-' })).use(bookModule)
 */
export const typesense = definePlugin({
  name: 'typesense',
  temenos: '^1',
  provides: Search,
  options: t.Object({
    url: t.Optional(t.String({ minLength: 1 })),
    /** Put before every collection name, to share one server between apps. */
    prefix: t.String({ default: '' }),
    /** How long a request may take, in milliseconds. */
    timeout: t.Number({ default: 10_000, minimum: 100 }),
  }),
  env: {
    TYPESENSE_URL: t.Optional(t.String({ minLength: 1 })),
    TYPESENSE_API_KEY: t.String({ minLength: 1, secret: true }),
  },
  setup: ({ provide, options, env }) => {
    const base = (options.url ?? env.TYPESENSE_URL)?.replace(/\/$/, '')
    if (!base) {
      throw new Error(
        'typesense(): no server address. Pass typesense({ url }) or set the TYPESENSE_URL variable.',
      )
    }
    const collection = (index: IndexDefinition) =>
      encodeURIComponent(`${options.prefix}${index.name}`)

    const call = (method: string, path: string, body?: string, type = 'application/json') =>
      fetch(`${base}${path}`, {
        method,
        headers: {
          'x-typesense-api-key': env.TYPESENSE_API_KEY,
          ...(body !== undefined && { 'content-type': type }),
        },
        ...(body !== undefined && { body }),
        signal: AbortSignal.timeout(options.timeout),
      })
    const fail = async (response: Response, what: string): Promise<never> => {
      const body = (await response.json().catch(() => ({}))) as { message?: string }
      throw new TypesenseError(
        `typesense: ${what} failed with ${response.status}${body.message ? `: ${body.message}` : ''}`,
        response.status,
      )
    }

    provide(Search, {
      async ensureIndex(index) {
        const name = collection(index)
        const wanted = fieldsOf(index)
        const found = await call('GET', `/collections/${name}`)
        if (found.status === 404) {
          const created = await call(
            'POST',
            '/collections',
            JSON.stringify({ name: `${options.prefix}${index.name}`, fields: wanted }),
          )
          // two instances starting together: the other one created it first
          if (!created.ok && created.status !== 409) await fail(created, 'creating the collection')
          return
        }
        if (!found.ok) await fail(found, 'reading the collection')
        const have = new Set(
          ((await found.json()) as { fields: { name: string }[] }).fields.map((f) => f.name),
        )
        const missing = wanted.filter((f) => !have.has(f.name))
        if (missing.length > 0) {
          const updated = await call(
            'PATCH',
            `/collections/${name}`,
            JSON.stringify({ fields: missing }),
          )
          if (!updated.ok) await fail(updated, 'adding fields to the collection')
        }
      },
      async upsert(index, documents) {
        const response = await call(
          'POST',
          `/collections/${collection(index)}/documents/import?action=upsert`,
          documents.map((d) => JSON.stringify(d)).join('\n'),
          'text/plain',
        )
        if (!response.ok) await fail(response, 'adding documents')
        // one answer line per document; a bad document does not stop the others
        const lines = (await response.text()).split('\n').filter(Boolean)
        for (const line of lines) {
          const result = JSON.parse(line) as { success: boolean; error?: string }
          if (!result.success) {
            throw new TypesenseError(
              `typesense: adding documents failed: ${result.error ?? line}`,
              422,
            )
          }
        }
      },
      async remove(index, ids) {
        const response = await call(
          'DELETE',
          `/collections/${collection(index)}/documents?filter_by=${encodeURIComponent(`id:=[${ids.map(literal).join(',')}]`)}`,
        )
        if (!response.ok) await fail(response, 'removing documents')
      },
      async query(index, request) {
        const entries = Object.entries(index.fields)
        const text = entries.filter(([, kind]) => kind === 'text').map(([name]) => name)
        const queryBy = text.length
          ? text
          : entries.filter(([, kind]) => kind === 'keyword').map(([name]) => name)
        const filter = filterOf(request.filter)
        const params = new URLSearchParams({
          q: request.q === '' ? '*' : request.q,
          query_by: queryBy.join(','),
          page: String(request.page),
          per_page: String(request.limit),
          ...(filter && { filter_by: filter }),
          ...(request.sort && {
            sort_by: `${request.sort.field}:${request.sort.desc ? 'desc' : 'asc'}`,
          }),
          ...(request.facets.length > 0 && {
            facet_by: request.facets.join(','),
            max_facet_values: '250',
          }),
        })
        const response = await call(
          'GET',
          `/collections/${collection(index)}/documents/search?${params}`,
        )
        if (!response.ok) await fail(response, 'searching')
        const answer = (await response.json()) as {
          found: number
          hits: { document: Record<string, unknown> }[]
          facet_counts?: { field_name: string; counts: { value: string; count: number }[] }[]
        }
        const facets: Record<string, Record<string, number>> = {}
        for (const facet of request.facets) facets[facet] = {}
        for (const counted of answer.facet_counts ?? []) {
          const counts: Record<string, number> = {}
          for (const { value, count } of counted.counts) counts[String(value)] = count
          facets[counted.field_name] = counts
        }
        return { hits: answer.hits.map((h) => h.document) as never, total: answer.found, facets }
      },
    })
  },
  health: async ({ options, env }) => {
    const base = (options.url ?? env.TYPESENSE_URL)?.replace(/\/$/, '')
    const response = await fetch(`${base}/health`, { signal: AbortSignal.timeout(2000) })
    return response.ok
  },
})
