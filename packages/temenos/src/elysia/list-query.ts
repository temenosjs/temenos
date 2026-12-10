/** `filter[year]` → the field `filter` and the property `year`. Anything else is left alone. */
const BRACKET = /^([A-Za-z_][A-Za-z0-9_]*)\[([^\]]+)\]$/

/** The object properties of a schema, when it has any. */
function objectProperties(schema: unknown): Record<string, unknown> | undefined {
  const properties = (schema as { properties?: Record<string, unknown> } | undefined)?.properties
  return properties && typeof properties === 'object' ? properties : undefined
}

/**
 * The query-schema fields that are themselves objects (`listQuery`'s `filter`). Elysia hands over
 * `?filter[year]=1925` as the flat key `'filter[year]'`, so those keys have to be folded into the
 * nested object the schema declares before validation runs — otherwise they are stripped as unknown.
 */
export function nestedQueryFields(schema: unknown): Set<string> {
  const properties = objectProperties(schema)
  if (!properties) return new Set()
  const nested = new Set<string>()
  // t.Optional(t.Object(...)) keeps `properties`, so one check covers both
  for (const [name, field] of Object.entries(properties)) {
    if (objectProperties(field)) nested.add(name)
  }
  return nested
}

/**
 * Folds `filter[year]=1925` into `{ filter: { year: '1925' } }` for the fields the schema declares
 * as objects. Keys of any other field are left where they are, so they are stripped as the unknown
 * fields they are instead of quietly becoming a filter.
 */
export function foldBracketKeys(query: unknown, nested: ReadonlySet<string>): unknown {
  if (nested.size === 0 || typeof query !== 'object' || query === null) return query
  let folded: Record<string, unknown> | undefined
  for (const [key, value] of Object.entries(query as Record<string, unknown>)) {
    const match = BRACKET.exec(key)
    if (!match) continue
    const field = match[1] as string
    const property = match[2] as string
    if (!nested.has(field)) continue
    folded ??= { ...(query as Record<string, unknown>) }
    const group = folded[field]
    folded[field] =
      typeof group === 'object' && group !== null
        ? { ...(group as Record<string, unknown>), [property]: value }
        : { [property]: value }
    delete folded[key]
  }
  return folded ?? query
}
