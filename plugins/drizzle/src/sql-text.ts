import {
  Column,
  is,
  Name,
  Param,
  Placeholder,
  SQL,
  StringChunk,
  Subquery,
  Table,
  View,
} from 'drizzle-orm'
import { isPgEnum } from 'drizzle-orm/pg-core'

/** The part of Drizzle's build configuration the walk reads (`sqlToQuery` of each dialect makes it). */
interface Build {
  casing: { getColumnCasing(column: Column): string }
  escapeName(name: string): string
  escapeParam(index: number, value: unknown): string
  escapeString(text: string): string
  prepareTyping?: (encoder: unknown) => string
  inlineParams?: boolean
  paramStartIndex?: { value: number }
  invokeSource?: string
}

/** What `sqlToQuery` answers. */
interface Text {
  sql: string
  params: unknown[]
  typings?: string[]
}

type Loose = Record<PropertyKey, unknown>
type Inline = (value: unknown, config: Build) => string

const REPLACED = Symbol.for('temenos.drizzle.sqlText')
const TABLE = (Table as unknown as { Symbol: Record<'Schema' | 'Name', symbol> }).Symbol
const IS_ALIAS = Symbol.for('drizzle:IsAlias')
const VIEW = Symbol.for('drizzle:ViewBaseConfig')

type Kind =
  | 'text'
  | 'name'
  | 'sql'
  | 'table'
  | 'column'
  | 'view'
  | 'param'
  | 'placeholder'
  | 'aliased'
  | 'subquery'
  | 'other'

/** Drizzle's checks, in the order it makes them. */
function kindOf(chunk: object): Kind {
  if (is(chunk, StringChunk)) return 'text'
  if (is(chunk, Name)) return 'name'
  if (is(chunk, SQL)) return 'sql'
  if (is(chunk, Table)) return 'table'
  if (is(chunk, Column)) return 'column'
  if (is(chunk, View)) return 'view'
  if (is(chunk, Param)) return 'param'
  if (is(chunk, Placeholder)) return 'placeholder'
  if (is(chunk, SQL.Aliased)) return 'aliased'
  if (is(chunk, Subquery)) return 'subquery'
  return 'other'
}

/** What a class is never changes, so it is worked out once per class. */
const kinds = new WeakMap<object, Kind>()

function kindOfClass(chunk: object): Kind {
  const type = (Object.getPrototypeOf(chunk) as object | null)?.constructor
  if (typeof type !== 'function') return kindOf(chunk)
  let kind = kinds.get(type)
  if (kind === undefined) {
    kind = kindOf(chunk)
    kinds.set(type, kind)
  }
  return kind
}

/** A table's or view's name, after its schema's when it has one and is not an alias. */
function qualified(config: Build, schema: unknown, name: unknown, alias: unknown): string {
  return schema === undefined || alias
    ? config.escapeName(name as string)
    : `${config.escapeName(schema as string)}.${config.escapeName(name as string)}`
}

/** Writes one piece of a query at the end of `out`. */
function write(
  chunk: unknown,
  config: Build,
  index: { value: number },
  inline: boolean,
  out: Text,
  inlined: Inline,
): void {
  if (chunk === undefined) return
  const addParam = (value: unknown, typing: string) => {
    out.sql += config.escapeParam(index.value++, value)
    out.params.push(value)
    out.typings ??= []
    out.typings.push(typing)
  }
  if (typeof chunk === 'object' && chunk !== null) {
    if (Array.isArray(chunk)) {
      out.sql += '('
      for (let i = 0; i < chunk.length; i++) {
        if (i > 0) out.sql += ', '
        write(chunk[i], config, index, inline, out, inlined)
      }
      out.sql += ')'
      return
    }
    switch (kindOfClass(chunk)) {
      case 'text': {
        const { value } = chunk as { value: string[] }
        // `join` writes nothing for a `null` or `undefined` piece (`sql.raw(undefined)`), and so
        // must the one-piece shortcut: string concatenation would write the word instead
        out.sql += value.length === 1 ? (value[0] ?? '') : value.join('')
        return
      }
      case 'name':
        out.sql += config.escapeName((chunk as { value: string }).value)
        return
      case 'sql': {
        const { queryChunks, shouldInlineParams } = chunk as unknown as {
          queryChunks: unknown[]
          shouldInlineParams: boolean
        }
        const nested = inline || shouldInlineParams
        for (let i = 0; i < queryChunks.length; i++)
          write(queryChunks[i], config, index, nested, out, inlined)
        return
      }
      case 'table': {
        const table = chunk as Loose
        out.sql += qualified(config, table[TABLE.Schema], table[TABLE.Name], table[IS_ALIAS])
        return
      }
      case 'column': {
        const column = chunk as Column
        const name = config.escapeName(config.casing.getColumnCasing(column))
        if (config.invokeSource === 'indexes') {
          out.sql += name
          return
        }
        const table = column.table as unknown as Loose
        out.sql += `${qualified(config, table[TABLE.Schema], table[TABLE.Name], table[IS_ALIAS])}.${name}`
        return
      }
      case 'view': {
        const view = (chunk as Loose)[VIEW] as { schema?: string; name: string; isAlias?: boolean }
        out.sql += qualified(config, view.schema, view.name, view.isAlias)
        return
      }
      case 'param': {
        const param = chunk as Param
        if (is(param.value, Placeholder)) {
          addParam(param, 'none')
          return
        }
        const value = param.value === null ? null : param.encoder.mapToDriverValue(param.value)
        if (is(value, SQL)) write(value, config, index, inline, out, inlined)
        else if (inline) out.sql += inlined(value, config)
        else addParam(value, config.prepareTyping ? config.prepareTyping(param.encoder) : 'none')
        return
      }
      case 'placeholder':
        addParam(chunk, 'none')
        return
      case 'aliased': {
        const { fieldAlias } = chunk as { fieldAlias?: string }
        if (fieldAlias === undefined) break
        out.sql += config.escapeName(fieldAlias)
        return
      }
      case 'subquery': {
        const query = (chunk as { _: { isWith?: boolean; alias: string; sql: SQL } })._
        if (!query.isWith) {
          out.sql += '('
          write(query.sql, config, index, inline, out, inlined)
          out.sql += ') '
        }
        out.sql += config.escapeName(query.alias)
        return
      }
    }
  }
  if (isPgEnum(chunk)) {
    out.sql += qualified(config, chunk.schema || undefined, chunk.enumName, false)
    return
  }
  const wrapper = chunk as { getSQL?: () => SQL; shouldOmitSQLParens?: () => boolean } | null
  if (wrapper !== null && typeof wrapper.getSQL === 'function') {
    const bare = wrapper.shouldOmitSQLParens?.()
    if (!bare) out.sql += '('
    write(wrapper.getSQL(), config, index, inline, out, inlined)
    if (!bare) out.sql += ')'
    return
  }
  if (inline) out.sql += inlined(chunk, config)
  else addParam(chunk, 'none')
}

/**
 * Makes Drizzle write its queries in one pass (ADR-199). Its own `buildQueryFromSourceParams` makes a
 * `{ sql, params }` for every piece of a query (a comma is one), asks up to twelve class checks of
 * each, and merges the lists level by level: about half of what building a query costs. This walks
 * the same pieces in the same order and writes one text and one list. A test compares the two.
 */
export function writeSqlInOnePass(): void {
  const proto = SQL.prototype as unknown as Loose
  if (Object.hasOwn(proto, REPLACED) || typeof proto.buildQueryFromSourceParams !== 'function')
    return
  proto[REPLACED] = proto.buildQueryFromSourceParams
  proto.buildQueryFromSourceParams = function (
    this: { shouldInlineParams: boolean; mapInlineParam: Inline },
    chunks: unknown[],
    config: Build,
  ): Text {
    const out: Text = { sql: '', params: [] }
    const index = config.paramStartIndex || { value: 0 }
    const inline = config.inlineParams || this.shouldInlineParams
    const inlined: Inline = (value, build) => this.mapInlineParam(value, build)
    for (const chunk of chunks) write(chunk, config, index, inline, out, inlined)
    return out
  }
}
