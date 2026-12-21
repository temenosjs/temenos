/** The parts of a JSON Schema (a TypeBox schema is one) that sample props are made from. */
interface Schema {
  type?: string | string[]
  examples?: unknown
  default?: unknown
  const?: unknown
  enum?: unknown[]
  anyOf?: Schema[]
  oneOf?: Schema[]
  format?: string
  minLength?: number
  minimum?: number
  exclusiveMinimum?: number
  minItems?: number
  items?: Schema
  properties?: Record<string, Schema>
}

const words = (key: string) =>
  key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .toLowerCase()
    .trim()

function sampleString(schema: Schema, key: string): string {
  const today = new Date().toISOString()
  switch (schema.format) {
    case 'email':
      return 'member@example.com'
    case 'date-time':
      return today
    case 'date':
      return today.slice(0, 10)
    case 'time':
      return today.slice(11, 19)
    case 'uri':
    case 'url':
      return 'https://example.com'
    case 'uuid':
      return '00000000-0000-4000-8000-000000000000'
  }
  const text = key ? `Sample ${words(key)}` : 'Sample'
  return text.padEnd(schema.minLength ?? 0, '.')
}

/**
 * Props to preview a template with, made from its schema: a property's first `examples` entry, else
 * its `default`, else a placeholder of the right type. Optional properties are filled too, so the
 * preview shows everything the template can show.
 */
export function sampleOf(schema: Schema, key = ''): unknown {
  if (Array.isArray(schema.examples) && schema.examples.length > 0) return schema.examples[0]
  if (schema.examples !== undefined && !Array.isArray(schema.examples)) return schema.examples
  if ('default' in schema) return schema.default
  if ('const' in schema) return schema.const
  if (schema.enum?.length) return schema.enum[0]
  const options = schema.anyOf ?? schema.oneOf
  if (options?.length) {
    // Elysia-style coercing types are `anyOf: [string with a format, the real type]`: take the real one
    const first =
      options.find((o) => o.type !== 'null' && o.type !== 'string') ??
      options.find((o) => o.type !== 'null') ??
      options[0]
    return sampleOf(first as Schema, key)
  }
  const type = Array.isArray(schema.type)
    ? (schema.type.find((t) => t !== 'null') ?? 'null')
    : schema.type
  switch (type) {
    case 'string':
      return sampleString(schema, key)
    case 'number':
    case 'integer':
      return schema.minimum ?? (schema.exclusiveMinimum ?? 0) + 1
    case 'boolean':
      return true
    case 'null':
      return null
    case 'array': {
      const item = schema.items ? sampleOf(schema.items, key.replace(/s$/, '')) : null
      return Array.from({ length: Math.max(1, schema.minItems ?? 1) }, () => item)
    }
    case 'object': {
      const out: Record<string, unknown> = {}
      for (const [name, property] of Object.entries(schema.properties ?? {}))
        out[name] = sampleOf(property, name)
      return out
    }
    default:
      return null
  }
}
