import { t } from 'elysia'

/** Flags go on the schema options; the names are plain TypeBox options (open-ended). */
export const Phone = t.String({ minLength: 10, pii: true })
export const Card = t.String({ pii: true, encrypt: true })

export const Member = t.Object({
  id: t.Number(),
  name: t.String({ pii: true }),
  phone: Phone,
  nested: t.Object({ card: Card, tags: t.Array(t.String({ pii: true })) }),
  maybe: t.Optional(t.String({ pii: true })),
  either: t.Union([t.String({ pii: true }), t.Number()]),
})

type Schema = Record<string, unknown>

/** Collect JSON-pointer-like paths of fields flagged with `flag` (arrays as `[]`). */
export function flaggedPaths(schema: Schema, flag: string, path = ''): string[] {
  const out: string[] = []
  if (schema[flag] === true) out.push(path || '$')
  const props = schema.properties as Record<string, Schema> | undefined
  if (props)
    for (const [k, v] of Object.entries(props)) out.push(...flaggedPaths(v, flag, `${path}.${k}`))
  if (schema.items) out.push(...flaggedPaths(schema.items as Schema, flag, `${path}[]`))
  for (const key of ['anyOf', 'oneOf', 'allOf'] as const) {
    const list = schema[key] as Schema[] | undefined
    if (list) for (const s of list) out.push(...flaggedPaths(s, flag, path))
  }
  return [...new Set(out)]
}
