import type { OpenAPIAdditions } from 'temenos'

type Json = Record<string, unknown>

interface Source {
  readonly prefix: string
  readonly service: string
  readonly send: (request: Request, path: string) => Promise<Response>
}

/** First path segments left out of the merged reference. */
const CLOSED = new Set(['health', 'ready', 'metrics', 'heap', 'docs', 'internal'])

/** Every `$ref` to `#/components/<section>/<name>` renamed to `<service>.<name>`. */
function renameRefs(value: unknown, service: string): unknown {
  if (Array.isArray(value)) return value.map((v) => renameRefs(v, service))
  if (value === null || typeof value !== 'object') return value
  const out: Json = {}
  for (const [key, inner] of Object.entries(value as Json)) {
    if (key === '$ref' && typeof inner === 'string') {
      out[key] = inner.replace(/^#\/components\/([^/]+)\/(.+)$/, `#/components/$1/${service}.$2`)
    } else {
      out[key] = renameRefs(inner, service)
    }
  }
  return out
}

/** One service's reference, under the gateway's prefix, with its names made unique. */
export function underPrefix(doc: Json, prefix: string, service: string): OpenAPIAdditions {
  const paths: Record<string, Record<string, unknown>> = {}
  const tagNames = new Set<string>()
  for (const [path, item] of Object.entries((doc.paths ?? {}) as Record<string, Json>)) {
    const first = path.split('/')[1] ?? ''
    if (CLOSED.has(first)) continue
    const methods: Record<string, unknown> = {}
    for (const [method, operation] of Object.entries(item)) {
      const op = operation as Json
      if (op && typeof op === 'object' && (op['x-internal'] === true || op.hide === true)) continue
      const renamed = renameRefs(op, service) as Json
      const tags = Array.isArray(renamed.tags)
        ? (renamed.tags as string[]).map((tag) => `${service} · ${tag}`)
        : [service]
      for (const tag of tags) tagNames.add(tag)
      if (typeof renamed.operationId === 'string') {
        renamed.operationId = `${service}.${renamed.operationId}`
      }
      methods[method] = { ...renamed, tags }
    }
    if (Object.keys(methods).length > 0) paths[`${prefix}${path === '/' ? '' : path}`] = methods
  }
  const components: Record<string, Record<string, unknown>> = {}
  for (const [section, entries] of Object.entries((doc.components ?? {}) as Record<string, Json>)) {
    // one way to log in for the whole system: the gateway's own
    if (section === 'securitySchemes') continue
    components[section] = Object.fromEntries(
      Object.entries(entries).map(([name, value]) => [
        `${service}.${name}`,
        renameRefs(value, service),
      ]),
    )
  }
  return {
    paths,
    components,
    tags: [...tagNames].map((name) => ({ name })),
  }
}

/** Fetches each service's reference through the gateway's own calls and merges them. */
export async function mergedReference(sources: readonly Source[]): Promise<OpenAPIAdditions> {
  const merged: Required<OpenAPIAdditions> = { paths: {}, components: {}, tags: [] }
  const parts = await Promise.all(
    sources.map(async (source) => {
      try {
        const answer = await source.send(
          new Request('http://gateway.local/docs/json'),
          '/docs/json',
        )
        if (!answer.ok) return undefined
        return underPrefix((await answer.json()) as Json, source.prefix, source.service)
      } catch {
        return undefined
      }
    }),
  )
  const missing = sources.filter((_, i) => parts[i] === undefined).map((s) => s.service)
  for (const part of parts) {
    if (!part) continue
    Object.assign(merged.paths, part.paths)
    for (const [section, entries] of Object.entries(part.components ?? {})) {
      merged.components[section] = { ...merged.components[section], ...entries }
    }
    merged.tags = [...merged.tags, ...(part.tags ?? [])]
  }
  if (missing.length > 0) {
    // the rest of the reference still loads; the gap is said where a reader sees it
    merged.tags = [
      ...merged.tags,
      {
        name: 'Not shown',
        description: `The API reference of ${missing.join(', ')} could not be read when this page was made (is it running, with its docs on?). Restart the gateway to read it again.`,
      },
    ]
  }
  return merged
}
