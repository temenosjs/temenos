import type {
  FilterValue,
  IndexDefinition,
  SearchDocument,
  SearchProvider,
  SearchRequest,
  SearchResponse,
} from '../plugins/contracts'

const same = (a: unknown, b: string | number | boolean) => a === b || String(a) === String(b)

function matches(value: unknown, wanted: FilterValue): boolean {
  if (Array.isArray(wanted)) return wanted.some((w) => same(value, w))
  if (wanted !== null && typeof wanted === 'object') {
    const range = wanted as { gt?: number; gte?: number; lt?: number; lte?: number }
    if (typeof value !== 'number') return false
    return (
      (range.gt === undefined || value > range.gt) &&
      (range.gte === undefined || value >= range.gte) &&
      (range.lt === undefined || value < range.lt) &&
      (range.lte === undefined || value <= range.lte)
    )
  }
  return same(value, wanted as string | number | boolean)
}

/**
 * A search provider that keeps documents in this process's memory: every word of the query must
 * appear (as a part of a word) in a `text` field, case ignored. No typo tolerance, no ranking. For
 * development and tests; use a search plugin in production.
 */
export function memorySearch(): SearchProvider {
  const indexes = new Map<string, Map<string, SearchDocument>>()
  const docs = (index: IndexDefinition) => {
    let found = indexes.get(index.name)
    if (!found) {
      found = new Map()
      indexes.set(index.name, found)
    }
    return found
  }
  return {
    async ensureIndex(index) {
      docs(index)
    },
    async upsert(index, documents) {
      const store = docs(index)
      for (const doc of documents) store.set(doc.id, structuredClone(doc))
    },
    async remove(index, ids) {
      const store = docs(index)
      for (const id of ids) store.delete(id)
    },
    async query(index, request: SearchRequest): Promise<SearchResponse> {
      const words = request.q.toLowerCase().split(/\s+/).filter(Boolean)
      const textFields = Object.entries(index.fields)
        .filter(([, type]) => type === 'text')
        .map(([name]) => name)
      let found = [...docs(index).values()].filter((doc) => {
        for (const [field, wanted] of Object.entries(request.filter)) {
          if (!matches(doc[field], wanted)) return false
        }
        if (words.length === 0) return true
        const haystack = textFields.map((f) => String(doc[f] ?? '').toLowerCase()).join(' ')
        return words.every((w) => haystack.includes(w))
      })
      const facets: Record<string, Record<string, number>> = {}
      for (const field of request.facets) {
        const counts: Record<string, number> = {}
        for (const doc of found) {
          const value = doc[field]
          if (value === undefined || value === null) continue
          for (const v of Array.isArray(value) ? value : [value]) {
            counts[String(v)] = (counts[String(v)] ?? 0) + 1
          }
        }
        facets[field] = counts
      }
      if (request.sort) {
        const { field, desc } = request.sort
        found = found.sort((a, b) => {
          const x = a[field] as number | string
          const y = b[field] as number | string
          const order = x === y ? 0 : x === undefined ? 1 : y === undefined ? -1 : x < y ? -1 : 1
          return desc ? -order : order
        })
      }
      const start = (request.page - 1) * request.limit
      return {
        hits: found.slice(start, start + request.limit).map((d) => structuredClone(d)),
        total: found.length,
        facets,
      }
    },
  }
}
