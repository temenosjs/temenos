import type { Static, TObject, TSchema, TUnsafe } from '@sinclair/typebox'
import { getTableColumns, type Table } from 'drizzle-orm'
import { createSchemaFactory } from 'drizzle-typebox'
import { t } from 'elysia'

/** Built against Elysia's TypeBox so dates and numbers validate the way the rest of the app does. */
const factory = createSchemaFactory({ typeboxInstance: t })

export interface FromTableOptions {
  /**
   * `'select'` (default) describes a row as the API returns it; `'insert'` and `'update'` describe
   * what a client may send (columns with a default become optional).
   */
  mode?: 'select' | 'insert' | 'update'
  /** Columns to leave out, for example `['id', 'createdAt']` on a create input. */
  omit?: readonly string[]
  /** Replaces a column's schema, for rules the database does not know (`Email`, `Phone`, …). */
  overrides?: Readonly<Record<string, TSchema>>
}

/** Drizzle reports every `customType` as `custom`, which drizzle-typebox turns into `t.Any()`. */
function customColumnSchema(column: unknown): TSchema | undefined {
  const c = column as { dataType?: string; getSQLType?: () => string }
  if (c.dataType !== 'custom' || typeof c.getSQLType !== 'function') return undefined
  const sqlType = c.getSQLType()
  return /^(text|varchar|char|citext)/i.test(sqlType) ? t.String() : undefined
}

/**
 * The schema of a table, so a route's `response` or `body` follows the database instead of being
 * written twice. Column types, nullability and defaults come from your Drizzle table.
 *
 * Columns made with `customType` (including `encrypted()`) are described as strings when they are
 * stored as text, and as `t.Any()` otherwise — give those an `overrides` entry.
 *
 * @example
 * import { fromTable } from '@temenosjs/drizzle'
 *
 * const Book = fromTable(books)
 * const BookCreate = fromTable(books, {
 *   mode: 'insert',
 *   omit: ['id', 'createdAt', 'updatedAt', 'version'],
 *   overrides: { email: Email },
 * })
 */
export function fromTable<
  const T extends Table,
  const Options extends FromTableOptions = Record<never, never>,
>(table: T, options: Options = {} as Options): TUnsafe<TableSchema<T, Options>> {
  const base = (
    options.mode === 'insert'
      ? factory.createInsertSchema(table)
      : options.mode === 'update'
        ? factory.createUpdateSchema(table)
        : factory.createSelectSchema(table)
  ) as TObject<Record<string, TSchema>>

  const columns = getTableColumns(table) as Record<string, unknown>
  const omit = new Set(options.omit ?? [])
  const properties: Record<string, TSchema> = {}
  for (const [name, schema] of Object.entries(base.properties)) {
    if (omit.has(name)) continue
    properties[name] =
      options.overrides?.[name] ?? customColumnSchema(columns[name]) ?? (schema as TSchema)
  }
  for (const [name, schema] of Object.entries(options.overrides ?? {})) {
    if (!omit.has(name) && !(name in properties)) properties[name] = schema
  }
  return t.Object(properties) as unknown as TUnsafe<TableSchema<T, Options>>
}

/** The row a mode describes: what a client sends (`insert`, `update`) or what the API returns. */
type RowOf<T extends Table, Mode> = Mode extends 'insert'
  ? T['$inferInsert']
  : Mode extends 'update'
    ? Partial<T['$inferInsert']>
    : T['$inferSelect']

/** What `fromTable()` validates: the row, without the omitted columns, with the overrides applied. */
export type TableSchema<T extends Table, Options extends FromTableOptions> = Omit<
  RowOf<T, Options['mode']>,
  | (Options['omit'] extends readonly string[] ? Options['omit'][number] : never)
  | keyof Options['overrides']
> & {
  [K in keyof Options['overrides'] as K extends (
    Options['omit'] extends readonly string[]
      ? Options['omit'][number]
      : never
  )
    ? never
    : K]: Options['overrides'][K] extends TSchema ? Static<Options['overrides'][K]> : never
}
