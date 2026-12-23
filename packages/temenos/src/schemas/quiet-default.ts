/**
 * A `default` Elysia does not apply itself (ADR-144).
 *
 * Elysia applies the defaults of a route's `query` with a generic walk of the whole schema and value
 * on every request (`applySchemaDefaults`): about 6% of a `resource()` list route over Postgres, only
 * to put `page: 1` and `limit: 20` on a request that sent neither. A default made quiet stays on the
 * schema as a non-enumerable property, in its place: the route's own schema still has it (Temenos JS
 * applies it before validation, in `validationDefaults()`, with one check per field, and the API
 * reference shows it), while the copy Elysia validates the query with is made with a spread, which
 * leaves it behind, so Elysia sees no default and skips the walk. Where Elysia does see it, it
 * applies the same value to a field Temenos JS has already filled, so the answer is the same either way.
 */
type Schema = Record<PropertyKey, unknown> & { anyOf?: unknown[] }

/** Makes `schema`'s `default` (and its union members') quiet; returns the schema. */
export function quietDefault<S>(schema: S): S {
  const quiet = (part: unknown) => {
    if (!part || typeof part !== 'object' || !Object.hasOwn(part, 'default')) return
    Object.defineProperty(part, 'default', { enumerable: false })
  }
  quiet(schema)
  const members = (schema as Schema | undefined)?.anyOf
  if (Array.isArray(members)) for (const member of members) quiet(member)
  return schema
}

/** A property whose `default` was made quiet: it has one, and a spread would not copy it. */
function isQuiet(part: unknown): boolean {
  if (!part || typeof part !== 'object') return false
  const descriptor = Object.getOwnPropertyDescriptor(part, 'default')
  return descriptor !== undefined && !descriptor.enumerable
}

/** The quiet defaults of an object schema's own properties, as `[field, value]`. */
export function quietDefaults(schema: unknown): [string, unknown][] {
  const properties = (schema as { properties?: Record<string, unknown> } | undefined)?.properties
  if (!properties || typeof properties !== 'object') return []
  const found: [string, unknown][] = []
  for (const [field, part] of Object.entries(properties)) {
    if (isQuiet(part)) found.push([field, (part as { default: unknown }).default])
  }
  return found
}

/**
 * `generated` (a JSON schema made from `original` by a copy that left its quiet defaults behind)
 * with those defaults back, in the place they have in `original`, members of a union included.
 */
export function withQuietDefaults(original: unknown, generated: unknown): unknown {
  if (!original || typeof original !== 'object' || !generated || typeof generated !== 'object')
    return generated
  const from = original as Schema
  const to = generated as Schema
  let result: Schema = to
  if (isQuiet(from) && !('default' in to)) {
    result = {}
    for (const key of Object.getOwnPropertyNames(from)) {
      if (key === 'default') result.default = from.default
      else if (key in to) result[key] = to[key]
    }
    for (const key of Object.keys(to)) if (!(key in result)) result[key] = to[key]
  }
  if (Array.isArray(from.anyOf) && Array.isArray(result.anyOf)) {
    const members = from.anyOf
    result.anyOf = result.anyOf.map((member, i) => withQuietDefaults(members[i], member))
  }
  return result
}
