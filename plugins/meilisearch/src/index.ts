import { definePlugin, type FilterValue, type IndexDefinition, Search, t } from 'temenos'

/** Thrown when Meilisearch refuses a request or a task it ran fails. */
export class MeilisearchError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Meilisearch's error code (`index_not_found`, `invalid_search_filter`, ...), when it gave one. */
    readonly code?: string,
  ) {
    super(message)
    this.name = 'MeilisearchError'
  }
}

interface ErrorBody {
  message?: string
  code?: string
}

interface Task {
  uid?: number
  status: 'enqueued' | 'processing' | 'succeeded' | 'failed' | 'canceled'
  error?: ErrorBody | null
}

/** A value in Meilisearch's filter language. */
const literal = (value: string | number | boolean) =>
  typeof value === 'string' ? JSON.stringify(value) : String(value)

/** `genre = "scifi" AND year >= 1900 AND status IN ["a", "b"]` */
function filterOf(filter: Record<string, FilterValue>): string | undefined {
  const parts: string[] = []
  for (const [field, value] of Object.entries(filter)) {
    if (Array.isArray(value)) {
      parts.push(`${field} IN [${value.map(literal).join(', ')}]`)
    } else if (value !== null && typeof value === 'object') {
      const range = value as { gt?: number; gte?: number; lt?: number; lte?: number }
      if (range.gt !== undefined) parts.push(`${field} > ${range.gt}`)
      if (range.gte !== undefined) parts.push(`${field} >= ${range.gte}`)
      if (range.lt !== undefined) parts.push(`${field} < ${range.lt}`)
      if (range.lte !== undefined) parts.push(`${field} <= ${range.lte}`)
    } else {
      parts.push(`${field} = ${literal(value as string | number | boolean)}`)
    }
  }
  return parts.length ? parts.join(' AND ') : undefined
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Keeps the app's search indexes in [Meilisearch](https://www.meilisearch.com), through its REST
 * API (no SDK): `search.query/upsert/remove` and `indexOn`/`removeOn`. The server address comes from
 * `MEILISEARCH_URL` (or the `url` option) and the key from `MEILISEARCH_API_KEY`.
 *
 * Meilisearch applies writes as background tasks. By default every write waits for its task, so a
 * document can be found as soon as `upsert` resolves (set `wait: false` to return at once, for bulk
 * loads). An index is created, with the searchable, filterable and sortable fields of the index
 * definition, the first time it is used; changing a definition updates the settings on the next start.
 *
 * @example
 * // src/app.ts
 * import { meilisearch } from '@temenosjs/meilisearch'
 *
 * export const app = createApp().use(meilisearch({ prefix: 'library-' })).use(bookModule)
 */
export const meilisearch = definePlugin({
  name: 'meilisearch',
  temenos: '^0',
  provides: Search,
  options: t.Object({
    url: t.Optional(t.String({ minLength: 1 })),
    /** Put before every index name, to share one server between apps. */
    prefix: t.String({ default: '' }),
    /** Wait for each write's task to finish. Default `true`. */
    wait: t.Boolean({ default: true }),
    /** How long a request, or a task being waited for, may take, in milliseconds. */
    timeout: t.Number({ default: 30_000, minimum: 100 }),
  }),
  env: {
    MEILISEARCH_URL: t.Optional(t.String({ minLength: 1 })),
    MEILISEARCH_API_KEY: t.Optional(t.String({ minLength: 1, secret: true })),
  },
  setup: ({ provide, options, env }) => {
    const base = (options.url ?? env.MEILISEARCH_URL)?.replace(/\/$/, '')
    if (!base) {
      throw new Error(
        'meilisearch(): no server address. Pass meilisearch({ url }) or set the MEILISEARCH_URL variable.',
      )
    }
    const uid = (index: IndexDefinition) => encodeURIComponent(`${options.prefix}${index.name}`)

    async function call(method: string, path: string, body?: unknown): Promise<Response> {
      return fetch(`${base}${path}`, {
        method,
        headers: {
          ...(env.MEILISEARCH_API_KEY && { authorization: `Bearer ${env.MEILISEARCH_API_KEY}` }),
          ...(body !== undefined && { 'content-type': 'application/json' }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(options.timeout),
      })
    }
    async function fail(response: Response, what: string): Promise<never> {
      const body = (await response.json().catch(() => ({}))) as ErrorBody
      throw new MeilisearchError(
        `meilisearch: ${what} failed with ${response.status}${body.message ? `: ${body.message}` : ''}`,
        response.status,
        body.code,
      )
    }
    async function json<T>(method: string, path: string, body: unknown, what: string): Promise<T> {
      const response = await call(method, path, body)
      if (!response.ok) await fail(response, what)
      return (await response.json()) as T
    }
    /** Starts a task and, unless `wait` is off, waits for it. `tolerate` codes are not failures. */
    async function task(
      method: string,
      path: string,
      body: unknown,
      what: string,
      tolerate: string[] = [],
      alwaysWait = false,
    ): Promise<void> {
      const { taskUid } = await json<{ taskUid: number }>(method, path, body, what)
      if (!options.wait && !alwaysWait) return
      const end = Date.now() + options.timeout
      for (let pause = 5; ; pause = Math.min(pause * 2, 100)) {
        const found = await json<Task>(
          'GET',
          `/tasks/${taskUid}`,
          undefined,
          `reading the task of ${what}`,
        )
        if (found.status === 'succeeded') return
        if (found.status === 'failed' || found.status === 'canceled') {
          if (found.error?.code && tolerate.includes(found.error.code)) return
          throw new MeilisearchError(
            `meilisearch: ${what} ${found.status}${found.error?.message ? `: ${found.error.message}` : ''}`,
            422,
            found.error?.code,
          )
        }
        if (Date.now() > end) {
          throw new MeilisearchError(
            `meilisearch: ${what} did not finish within ${options.timeout} ms`,
            504,
          )
        }
        await sleep(pause)
      }
    }

    provide(Search, {
      async ensureIndex(index) {
        const name = uid(index)
        const found = await call('GET', `/indexes/${name}`)
        if (found.status === 404) {
          await task(
            'POST',
            '/indexes',
            { uid: `${options.prefix}${index.name}`, primaryKey: 'id' },
            'creating the index',
            ['index_already_exists'],
            true,
          )
        } else if (!found.ok) {
          await fail(found, 'reading the index')
        }
        const entries = Object.entries(index.fields)
        const text = entries.filter(([, type]) => type === 'text').map(([field]) => field)
        await task(
          'PATCH',
          `/indexes/${name}/settings`,
          {
            searchableAttributes: text.length ? text : ['*'],
            filterableAttributes: entries
              .filter(([, type]) => type !== 'text')
              .map(([field]) => field),
            sortableAttributes: [...index.sortable],
          },
          'updating the index settings',
          [],
          true,
        )
      },
      async upsert(index, documents) {
        await task(
          'POST',
          `/indexes/${uid(index)}/documents?primaryKey=id`,
          documents,
          'adding documents',
        )
      },
      async remove(index, ids) {
        await task(
          'POST',
          `/indexes/${uid(index)}/documents/delete-batch`,
          ids,
          'removing documents',
        )
      },
      async query(index, request) {
        const filter = filterOf(request.filter)
        const answer = await json<{
          hits: Record<string, unknown>[]
          totalHits?: number
          estimatedTotalHits?: number
          facetDistribution?: Record<string, Record<string, number>>
        }>(
          'POST',
          `/indexes/${uid(index)}/search`,
          {
            q: request.q,
            page: request.page,
            hitsPerPage: request.limit,
            ...(filter && { filter }),
            ...(request.sort && {
              sort: [`${request.sort.field}:${request.sort.desc ? 'desc' : 'asc'}`],
            }),
            ...(request.facets.length > 0 && { facets: request.facets }),
          },
          'searching',
        )
        const facets: Record<string, Record<string, number>> = {}
        for (const facet of request.facets) facets[facet] = answer.facetDistribution?.[facet] ?? {}
        return {
          hits: answer.hits as never,
          total: answer.totalHits ?? answer.estimatedTotalHits ?? answer.hits.length,
          facets,
        }
      },
    })
  },
  health: async ({ options, env }) => {
    const base = (options.url ?? env.MEILISEARCH_URL)?.replace(/\/$/, '')
    const response = await fetch(`${base}/health`, { signal: AbortSignal.timeout(2000) })
    return response.ok
  },
})
