const KIND = Symbol.for('TypeBox.Kind')

export type TypeBoxSchema = Schema
type Schema = {
  type?: string
  trim?: boolean
  secret?: boolean
  properties?: Record<string, Schema>
  items?: Schema
  anyOf?: Schema[]
  allOf?: Schema[]
  [key: symbol]: unknown
}

/** True for TypeBox schemas. Other schema libraries (Zod) are left alone. */
export function isTypeBoxSchema(schema: unknown): schema is Schema {
  return typeof schema === 'object' && schema !== null && KIND in schema
}

const keepsWhitespace = (schema: Schema) => schema.trim === false || schema.secret === true

function matches(schema: Schema, value: unknown): boolean {
  if (typeof value === 'string') return schema.type === 'string'
  if (Array.isArray(value)) return schema.type === 'array'
  return typeof value === 'object' && value !== null && schema.type === 'object'
}

/**
 * Trims the strings in `value` that `schema` declares as strings. Objects and arrays are changed in
 * place; the (possibly new) value is returned so a plain string can be replaced too.
 * Strings marked `trim: false` or `secret: true` are kept as sent.
 */
export function trimBySchema(schema: Schema | undefined, value: unknown): unknown {
  if (!schema || value === null || value === undefined) return value
  if (schema.anyOf) {
    if (typeof value === 'string') {
      return schema.anyOf.some((m) => m.type === 'string' && keepsWhitespace(m))
        ? value
        : value.trim()
    }
    const member = schema.anyOf.find((m) => matches(m, value))
    return member ? trimBySchema(member, value) : value
  }
  if (typeof value === 'string') {
    return schema.type === 'string' && !keepsWhitespace(schema) ? value.trim() : value
  }
  if (Array.isArray(value)) {
    if (schema.type !== 'array' || !schema.items) return value
    for (let i = 0; i < value.length; i++) value[i] = trimBySchema(schema.items, value[i])
    return value
  }
  if (typeof value === 'object' && schema.properties) {
    const record = value as Record<string, unknown>
    for (const key of Object.keys(schema.properties)) {
      if (key in record) record[key] = trimBySchema(schema.properties[key], record[key])
    }
  }
  return value
}
