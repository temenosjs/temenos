import type { BetterAuthOptions } from 'better-auth'
import type { DBAdapter } from 'better-auth/adapters'
import type { getAuthTables } from 'better-auth/db'

type Tables = ReturnType<typeof getAuthTables>
type Field = Tables[string]['fields'][string]

export const modelOf = (name: string) => name.charAt(0).toUpperCase() + name.slice(1)
const columnOf = (name: string) => name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)

const SCALARS: Record<string, string> = {
  string: 'String',
  number: 'Int',
  boolean: 'Boolean',
  date: 'DateTime',
  // Better Auth writes JSON as text
  json: 'String',
  'string[]': 'String[]',
  'number[]': 'Int[]',
}
const ON_DELETE: Record<string, string> = {
  cascade: 'Cascade',
  restrict: 'Restrict',
  'no action': 'NoAction',
  'set null': 'SetNull',
  'set default': 'SetDefault',
}

function defaultOf({ defaultValue: value, type }: Field): string {
  if (type === 'date') return typeof value === 'function' ? ' @default(now())' : ''
  if (typeof value === 'boolean' || typeof value === 'number') return ` @default(${value})`
  return typeof value === 'string' ? ` @default(${JSON.stringify(value)})` : ''
}

/**
 * The models Better Auth and its plugins need, for `prisma/schema.prisma`: what Better Auth's own
 * `generate` command writes when `auth.ts` uses the adapter.
 */
export function prismaModels(tables: Tables, options: BetterAuthOptions): string {
  const numbered = options.advanced?.database?.generateId === 'serial'
  /** Fields a model gets because another one points to it. */
  const pointedAt = new Map<string, string[]>()
  const own = new Map<string, { name: string; fields: string[]; rules: string[] }>()

  for (const [key, table] of Object.entries(tables)) {
    const name = modelOf(table.modelName)
    const nameOf = (field: string) => table.fields[field]?.fieldName ?? field
    const fields = [`id ${numbered ? 'Int @id @default(autoincrement())' : 'String @id'}`]
    const rules: string[] = []
    const entries = Object.entries(table.fields)
    for (const [fieldKey, field] of entries) {
      const column = field.fieldName ?? fieldKey
      const { references } = field
      const parent = references && tables[references.model]
      const scalar = Array.isArray(field.type) ? 'String' : (SCALARS[field.type] ?? 'String')
      const type = numbered && references?.field === 'id' ? 'Int' : field.bigint ? 'BigInt' : scalar
      const optional = field.required === false && !type.endsWith('[]') ? '?' : ''
      const map = columnOf(column) === column ? '' : ` @map("${columnOf(column)}")`
      fields.push(
        `${column} ${type}${optional}${field.unique ? ' @unique' : ''}${defaultOf(field)}${map}`,
      )
      if (field.index && !field.unique) rules.push(`@@index([${column}])`)
      if (!references || !parent) continue

      // two fields that point to the same model need a name for each relation
      const twins = entries.filter(([, f]) => f.references?.model === references.model)
      const relation =
        twins.length > 1 || references.model === key ? `${name}_${column}` : undefined
      const label = relation ? `name: "${relation}", ` : ''
      const link = column.endsWith('Id') ? column.slice(0, -2) : `${column}Of`
      const onDelete = ON_DELETE[references.onDelete ?? 'cascade']
      const target = tables[references.model]?.fields[references.field]?.fieldName
      fields.push(
        `${link} ${modelOf(parent.modelName)}${optional} @relation(${label}fields: [${column}], references: [${target ?? references.field}], onDelete: ${onDelete})`,
      )
      const back = `${table.modelName}${relation ? `As${modelOf(link)}` : ''}${field.unique ? '' : 's'}`
      const list = pointedAt.get(references.model) ?? []
      list.push(
        `${back} ${name}${field.unique ? '?' : '[]'}${relation ? ` @relation(name: "${relation}")` : ''}`,
      )
      pointedAt.set(references.model, list)
    }
    for (const index of table.indexes ?? [])
      rules.push(`@@${index.unique ? 'unique' : 'index'}([${index.fields.map(nameOf).join(', ')}])`)
    rules.push(`@@map("${table.modelName}")`)
    own.set(key, { name, fields, rules: [...new Set(rules)] })
  }

  return [...own]
    .map(([key, { name, fields, rules }]) => {
      const lines = [...fields, ...(pointedAt.get(key) ?? []), '', ...rules]
      return `model ${name} {\n${lines.map((line) => (line ? `  ${line}` : '')).join('\n')}\n}\n`
    })
    .join('\n')
}

/** What Better Auth's `generate` command asks an adapter for. */
export async function createSchema(
  { file, tables }: { file?: string; tables: Tables },
  options: BetterAuthOptions,
): ReturnType<NonNullable<DBAdapter['createSchema']>> {
  return {
    path: file ?? 'auth-models.prisma',
    overwrite: true,
    code: `// The models Better Auth needs: copy what is missing to prisma/schema.prisma.\n\n${prismaModels(tables, options)}`,
  }
}
