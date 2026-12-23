import type { Static, TSchema } from '@sinclair/typebox'
import { TemenosConfigError } from '../errors/config-error'
import { type EventDefinition, type ListenerOptions, on } from '../events'
import {
  type FilterValue,
  type IndexDefinition,
  type IndexFieldType,
  Search,
  type SearchDocument,
  type SearchProvider,
  type SearchRequest,
  type SearchResponse,
} from '../plugins/contracts'
import { currentRegistry, getProvider, type Registry, warnPerInstance } from '../plugins/registry'
import { memorySearch } from './memory'

export { memorySearch } from './memory'

const NAME = /^[a-z][a-z0-9]*([_-][a-z0-9]+)*$/
const ID = /^[A-Za-z0-9_-]{1,200}$/
const FIELD = /^[A-Za-z][A-Za-z0-9_]*$/
const TYPES = new Set<IndexFieldType>(['text', 'keyword', 'number', 'boolean'])

export interface IndexOptions {
  /** `text` and `keyword` fields a query can also sort by (every `number` field can already). */
  sortable?: string[]
}

/**
 * Declares a search index and what each field is for. Put it in the module's `*.schema.ts`. A
 * document's `id` is a string and is not declared.
 *
 * @example
 * import { defineIndex } from 'temenos'
 *
 * export const books = defineIndex('books', {
 *   title: 'text',
 *   author: 'text',
 *   genre: 'keyword',
 *   year: 'number',
 *   available: 'boolean',
 * })
 */
export function defineIndex<const Fields extends Record<string, IndexFieldType>>(
  name: string,
  fields: Fields,
  options: IndexOptions = {},
): IndexDefinition {
  if (!NAME.test(name)) {
    throw new TemenosConfigError(
      `defineIndex('${name}'): the name must be lower-case words joined by dashes or underscores, such as 'books'.`,
    )
  }
  const names = Object.keys(fields)
  if (names.length === 0 || !names.some((f) => fields[f] === 'text' || fields[f] === 'keyword')) {
    throw new TemenosConfigError(
      `defineIndex('${name}'): declare at least one 'text' or 'keyword' field.`,
    )
  }
  for (const field of names) {
    if (!FIELD.test(field) || field === 'id') {
      throw new TemenosConfigError(
        `defineIndex('${name}'): '${field}' is not a usable field name (letters, digits and underscores, starting with a letter; 'id' is the document id and is not declared).`,
      )
    }
    if (!TYPES.has(fields[field] as IndexFieldType)) {
      throw new TemenosConfigError(
        `defineIndex('${name}'): field '${field}' has type '${String(fields[field])}'; use 'text', 'keyword', 'number' or 'boolean'.`,
      )
    }
  }
  for (const field of options.sortable ?? []) {
    if (!(field in fields)) {
      throw new TemenosConfigError(
        `defineIndex('${name}'): sortable field '${field}' is not declared.`,
      )
    }
  }
  const sortable = [
    ...new Set([...names.filter((f) => fields[f] === 'number'), ...(options.sortable ?? [])]),
  ]
  return Object.freeze({
    name,
    fields: Object.freeze({ ...fields }),
    sortable: Object.freeze(sortable),
  })
}

/** A search, as an app writes it. */
export interface SearchQuery {
  /** The words to look for. Empty or missing: every document (so filters alone work). */
  q?: string
  /** `{ genre: 'fiction', year: { gte: 2000 }, status: ['open', 'late'] }`: all of them must hold. Not for `text` fields. */
  filter?: Record<string, FilterValue>
  /** A field to sort by, `-` first for descending: `'year'`, `'-year'`. Default: best match first. */
  sort?: string
  /** 1-based. Default 1. */
  page?: number
  /** Default 20, at most 100. */
  limit?: number
  /** `keyword` fields to count the matches by. */
  facets?: string[]
}

export interface SearchResult<T = SearchDocument> extends SearchResponse<T> {
  page: number
  limit: number
}

const MAX_LIMIT = 100
const memoryByRegistry = new WeakMap<Registry, SearchProvider>()
const ensured = new WeakMap<SearchProvider, Map<string, Promise<void>>>()

function providerOf(method: string): { registry: Registry; provider: SearchProvider } {
  const registry = currentRegistry()
  if (!registry) {
    throw new TemenosConfigError(
      `search.${method}() was called outside a request or job, so there is no app to find the Search provider in. Call it from a route handler, a service called by one, or a job.`,
    )
  }
  const installed = getProvider(registry, Search)
  if (installed) return { registry, provider: installed }
  let local = memoryByRegistry.get(registry)
  if (!local) {
    warnPerInstance(registry, 'The search index')
    local = memorySearch()
    memoryByRegistry.set(registry, local)
  }
  return { registry, provider: local }
}

/** Makes the provider create the index once per process, however many calls arrive together. */
function ready(provider: SearchProvider, index: IndexDefinition): Promise<void> {
  let byName = ensured.get(provider)
  if (!byName) {
    byName = new Map()
    ensured.set(provider, byName)
  }
  let pending = byName.get(index.name)
  if (!pending) {
    pending = provider.ensureIndex(index)
    byName.set(index.name, pending)
    // a failure is not remembered: the next call tries again
    pending.catch(() => byName?.delete(index.name))
  }
  return pending
}

const RANGE = new Set(['gt', 'gte', 'lt', 'lte'])
const plain = (value: unknown): boolean =>
  typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))

/** Checked when a search runs: a value of another shape would be written into the engine's filter as it is. */
function isFilterValue(value: unknown): value is FilterValue {
  if (plain(value) || typeof value === 'boolean') return true
  if (Array.isArray(value)) return value.every(plain)
  if (value === null || typeof value !== 'object') return false
  return Object.entries(value).every(
    ([name, bound]) =>
      RANGE.has(name) &&
      (bound === undefined || (typeof bound === 'number' && Number.isFinite(bound))),
  )
}

function normalize(index: IndexDefinition, query: SearchQuery): SearchRequest {
  const where = `search.query(${index.name})`
  const filter: Record<string, FilterValue> = {}
  for (const [field, value] of Object.entries(query.filter ?? {})) {
    const type = index.fields[field]
    if (!type || type === 'text') {
      throw new TemenosConfigError(
        `${where}: cannot filter by '${field}'; filter by a 'keyword', 'number' or 'boolean' field of the index (${Object.keys(
          index.fields,
        )
          .filter((f) => index.fields[f] !== 'text')
          .join(', ')}).`,
      )
    }
    if (value !== null && typeof value === 'object' && !Array.isArray(value) && type !== 'number') {
      throw new TemenosConfigError(
        `${where}: a range filter works on 'number' fields; '${field}' is '${type}'.`,
      )
    }
    if (!isFilterValue(value)) {
      throw new TemenosConfigError(
        `${where}: the filter on '${field}' must be a string, a number, a boolean, a list of strings and numbers, or a range of numbers ({ gte: 1960 }); got ${JSON.stringify(value)}. Validate what a client sends before filtering by it.`,
      )
    }
    filter[field] = value
  }
  let sort: SearchRequest['sort']
  if (query.sort) {
    const desc = query.sort.startsWith('-')
    const field = desc ? query.sort.slice(1) : query.sort
    if (!index.sortable.includes(field)) {
      throw new TemenosConfigError(
        `${where}: cannot sort by '${field}'. Sortable fields: ${index.sortable.join(', ') || 'none (add sortable to defineIndex)'}.`,
      )
    }
    sort = { field, desc }
  }
  for (const facet of query.facets ?? []) {
    if (index.fields[facet] !== 'keyword') {
      throw new TemenosConfigError(
        `${where}: facets count 'keyword' fields; '${facet}' is not one.`,
      )
    }
  }
  const page = query.page ?? 1
  const limit = query.limit ?? 20
  if (
    !Number.isInteger(page) ||
    page < 1 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > MAX_LIMIT
  ) {
    throw new TemenosConfigError(`${where}: page is 1 or more and limit is 1 to ${MAX_LIMIT}.`)
  }
  return {
    q: (query.q ?? '').trim(),
    filter,
    ...(sort && { sort }),
    page,
    limit,
    facets: query.facets ?? [],
  }
}

function checkDocuments(index: IndexDefinition, documents: SearchDocument[]): void {
  for (const doc of documents) {
    // the intersection of what the search engines accept as an id
    if (typeof doc?.id !== 'string' || !ID.test(doc.id)) {
      throw new TemenosConfigError(
        `search.upsert(${index.name}): every document needs a string 'id' of letters, digits, '-' and '_' (up to 200 characters); got ${JSON.stringify(doc?.id)}.`,
      )
    }
  }
}

/**
 * Full-text search through the installed `Search` provider (Meilisearch, Typesense), or in this
 * process's memory when there is none. Documents live in the search engine, not your database:
 * keep them in step with `indexOn` and `removeOn`, which follow your events.
 *
 * @example
 * const { hits, total } = await search.query(books, {
 *   q: 'dune',
 *   filter: { genre: 'fiction', year: { gte: 1960 } },
 *   sort: '-year',
 *   facets: ['genre'],
 * })
 */
export const search = {
  /** Adds or replaces documents by `id`. Resolves when they can be searched. */
  async upsert(
    index: IndexDefinition,
    documents: SearchDocument | SearchDocument[],
  ): Promise<void> {
    const { provider } = providerOf('upsert')
    const list = Array.isArray(documents) ? documents : [documents]
    if (list.length === 0) return
    checkDocuments(index, list)
    await ready(provider, index)
    await provider.upsert(index, list)
  },
  /** Removes documents by id. An id that is not in the index is fine. */
  async remove(index: IndexDefinition, ids: string | string[]): Promise<void> {
    const { provider } = providerOf('remove')
    // an id of another shape cannot be in the index (`upsert` refuses it), and must not reach the
    // search engine, where it would be read as part of a filter
    const list = (Array.isArray(ids) ? ids : [ids]).filter(
      (id) => typeof id === 'string' && ID.test(id),
    )
    if (list.length === 0) return
    await ready(provider, index)
    await provider.remove(index, list)
  },
  /** Searches. Throws when the search engine fails (unlike `cache`, there is no sensible empty answer). */
  async query<T = SearchDocument>(
    index: IndexDefinition,
    query: SearchQuery = {},
  ): Promise<SearchResult<T>> {
    const request = normalize(index, query)
    const { provider } = providerOf('query')
    await ready(provider, index)
    const response = await provider.query(index, request)
    return {
      hits: response.hits as T[],
      total: response.total,
      facets: response.facets,
      page: request.page,
      limit: request.limit,
    }
  },
}

/**
 * Keeps an index in step with an event: when `event` is emitted (after the emitting transaction
 * commits, from the outbox when there is a database), `toDocument` turns the event data into the
 * document to store. Return `null` to skip. Returns an Elysia plugin: `.use()` it like `on()`.
 * Delivery is at least once and an index write is an upsert, so repeating is safe.
 *
 * @example
 * export const bookIndexing = indexOn(books, BookSaved, async ({ bookId }) => {
 *   const book = await bookService.get(bookId)
 *   return { id: book.id, title: book.title, author: book.author, genre: book.genre, year: book.year }
 * })
 */
export function indexOn<const Schema extends TSchema>(
  index: IndexDefinition,
  definition: EventDefinition<Schema>,
  toDocument: (
    payload: Static<Schema>,
  ) =>
    | SearchDocument
    | SearchDocument[]
    | null
    | undefined
    | Promise<SearchDocument | SearchDocument[] | null | undefined>,
  options: ListenerOptions = {},
) {
  return on(
    definition,
    async (payload) => {
      const documents = await toDocument(payload)
      if (documents) await search.upsert(index, documents)
    },
    { name: `search-index:${index.name}:${definition.name}`, ...options },
  )
}

/**
 * Removes documents from an index when `event` is emitted. `toIds` gives the ids to remove (a list,
 * one id, or `null` to skip). Returns an Elysia plugin, like `on()`.
 *
 * @example
 * export const bookRemoval = removeOn(books, BookRemoved, ({ bookId }) => bookId)
 */
export function removeOn<const Schema extends TSchema>(
  index: IndexDefinition,
  definition: EventDefinition<Schema>,
  toIds: (
    payload: Static<Schema>,
  ) => string | string[] | null | undefined | Promise<string | string[] | null | undefined>,
  options: ListenerOptions = {},
) {
  return on(
    definition,
    async (payload) => {
      const ids = await toIds(payload)
      if (ids) await search.remove(index, ids)
    },
    { name: `search-remove:${index.name}:${definition.name}`, ...options },
  )
}
