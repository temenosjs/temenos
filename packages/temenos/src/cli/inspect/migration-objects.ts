/**
 * What a database looks like after each migration, read from the SQL alone: which tables and columns
 * the migration leaves behind, and which it takes away. `tmn doctor` uses it to judge which
 * migrations are applied when the app's database user may not read Drizzle's migrations table (a
 * least-privilege user): the system catalog, which every user can read, shows which tables and
 * columns exist (ADR-145).
 */

/** A table (no `column`) or a column of one. Names as the database stores them. */
export interface DbObject {
  schema: string
  table: string
  column?: string
}

/** What must be true of the database once a migration is applied, and nothing after it is. */
export interface MigrationSignature {
  /** The tables and columns this migration created or renamed into being (and nothing later changed). */
  present: DbObject[]
  /** The tables and columns this migration dropped or renamed away (and nothing later brought back). */
  absent: DbObject[]
}

// "quoted ""name""" or bare_name (folded to lower case, as Postgres does)
const IDENT = String.raw`(?:"(?:[^"]|"")+"|[A-Za-z_][\w$]*)`
const QUALIFIED = String.raw`(${IDENT})(?:\s*\.\s*(${IDENT}))?`

const unquote = (name: string): string =>
  name.startsWith('"') ? name.slice(1, -1).replace(/""/g, '"') : name.toLowerCase()

function tableOf(first: string, second: string | undefined, schema: string) {
  return second === undefined
    ? { schema, table: unquote(first) }
    : { schema: unquote(first), table: unquote(second) }
}

const keyOf = (o: DbObject): string =>
  o.column === undefined
    ? `${o.schema}\u0000${o.table}`
    : `${o.schema}\u0000${o.table}\u0000${o.column}`

/** The statements of a drizzle-kit migration file: split on its breakpoints and on `;`, comments dropped. */
function statements(sql: string): string[] {
  return sql
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--') || line.includes('statement-breakpoint'))
    .join('\n')
    .split(/-->\s*statement-breakpoint|;/)
    .map((s) => s.trim())
    .filter(Boolean)
}

const RE = {
  createTable: new RegExp(
    String.raw`^CREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?${QUALIFIED}`,
    'i',
  ),
  dropTable: /^DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?(.+?)(?:\s+(?:CASCADE|RESTRICT))?$/is,
  alterTable: new RegExp(
    String.raw`^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?${QUALIFIED}\s+(.*)$`,
    'is',
  ),
  addColumn: new RegExp(String.raw`^ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(${IDENT})`, 'i'),
  dropColumn: new RegExp(String.raw`^DROP\s+(?:COLUMN\s+)?(?:IF\s+EXISTS\s+)?(${IDENT})`, 'i'),
  renameTo: new RegExp(String.raw`^RENAME\s+TO\s+(${IDENT})`, 'i'),
  renameColumn: new RegExp(String.raw`^RENAME\s+(?:COLUMN\s+)?(${IDENT})\s+TO\s+(${IDENT})`, 'i'),
  setSchema: new RegExp(String.raw`^SET\s+SCHEMA\s+(${IDENT})`, 'i'),
}

/** Table constraints an ALTER TABLE ... ADD may name instead of a column. */
const NOT_A_COLUMN = /^(CONSTRAINT|PRIMARY|UNIQUE|FOREIGN|CHECK|EXCLUDE)$/i

/**
 * For each migration (the SQL of each file, in the order they apply), what the database must show
 * once that migration is the last one applied. A migration whose signature is empty (only indexes,
 * data, grants) cannot be told applied or not from the catalog.
 */
export function migrationSignatures(
  files: readonly string[],
  defaultSchema = 'public',
): MigrationSignature[] {
  // the tables and columns that exist after the migrations so far, with the migration that made each
  const state = new Map<string, { object: DbObject; origin: number }>()
  const out: MigrationSignature[] = []
  files.forEach((sql, index) => {
    const gone = new Map<string, DbObject>()
    const add = (object: DbObject) => {
      state.set(keyOf(object), { object, origin: index })
      gone.delete(keyOf(object))
    }
    const remove = (object: DbObject) => {
      // a table takes its columns with it
      if (object.column === undefined)
        for (const [key, entry] of state)
          if (entry.object.schema === object.schema && entry.object.table === object.table)
            state.delete(key)
      state.delete(keyOf(object))
      gone.set(keyOf(object), object)
    }
    const move = (from: DbObject, to: DbObject) => {
      if (from.column === undefined) {
        for (const [key, entry] of [...state]) {
          const o = entry.object
          if (o.column === undefined || o.schema !== from.schema || o.table !== from.table) continue
          state.delete(key)
          const moved = { ...to, column: o.column }
          state.set(keyOf(moved), { object: moved, origin: entry.origin })
        }
      }
      remove(from)
      add(to)
    }
    for (const statement of statements(sql)) {
      const create = RE.createTable.exec(statement)
      if (create) {
        add(tableOf(create[1] as string, create[2], defaultSchema))
        continue
      }
      const drop = RE.dropTable.exec(statement)
      if (drop) {
        for (const name of (drop[1] as string).split(',')) {
          const m = new RegExp(`^\\s*${QUALIFIED}\\s*$`).exec(name)
          if (m) remove(tableOf(m[1] as string, m[2], defaultSchema))
        }
        continue
      }
      const alter = RE.alterTable.exec(statement)
      if (!alter) continue
      const table = tableOf(alter[1] as string, alter[2], defaultSchema)
      const action = (alter[3] as string).trim()
      const addColumn = RE.addColumn.exec(action)
      if (addColumn && !NOT_A_COLUMN.test(addColumn[1] as string)) {
        add({ ...table, column: unquote(addColumn[1] as string) })
        continue
      }
      const renameTo = RE.renameTo.exec(action)
      if (renameTo) {
        move(table, { schema: table.schema, table: unquote(renameTo[1] as string) })
        continue
      }
      const setSchema = RE.setSchema.exec(action)
      if (setSchema) {
        move(table, { schema: unquote(setSchema[1] as string), table: table.table })
        continue
      }
      const renameColumn = RE.renameColumn.exec(action)
      if (renameColumn && !/^CONSTRAINT$/i.test(renameColumn[1] as string)) {
        move(
          { ...table, column: unquote(renameColumn[1] as string) },
          { ...table, column: unquote(renameColumn[2] as string) },
        )
        continue
      }
      const dropColumn = RE.dropColumn.exec(action)
      if (dropColumn && !/^CONSTRAINT$/i.test(dropColumn[1] as string))
        remove({ ...table, column: unquote(dropColumn[1] as string) })
    }
    out.push({
      present: [...state.values()].filter((e) => e.origin === index).map((e) => e.object),
      absent: [...gone.values()],
    })
  })
  return out
}

/** What the catalog shows: the tables and the columns that exist, as `DbObject`s. */
export interface Catalog {
  has(object: DbObject): boolean
}

export function catalogOf(objects: Iterable<DbObject>): Catalog {
  const keys = new Set<string>()
  for (const o of objects) keys.add(keyOf(o))
  return { has: (o) => keys.has(keyOf(o)) }
}

/**
 * How many migrations look applied: the last one whose signature the catalog shows in full (its
 * tables and columns exist, the ones it dropped do not), and how many after it have an empty
 * signature, so cannot be told either way.
 */
export function judgeApplied(
  signatures: readonly MigrationSignature[],
  catalog: Catalog,
): { applied: number; unsure: number } {
  let unsure = 0
  for (let i = signatures.length - 1; i >= 0; i--) {
    const s = signatures[i] as MigrationSignature
    if (s.present.length === 0 && s.absent.length === 0) {
      unsure++
      continue
    }
    if (s.present.every((o) => catalog.has(o)) && !s.absent.some((o) => catalog.has(o)))
      return { applied: i + 1, unsure }
    // this one is not applied: the empty ones counted so far come after it, so they are not either
    unsure = 0
  }
  // nothing shows: at most the first migrations with empty signatures could be applied
  return { applied: 0, unsure }
}
