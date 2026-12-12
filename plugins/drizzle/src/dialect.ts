import { eq, getTableColumns, inArray, is, type SQL, type Table } from 'drizzle-orm'
import { MySqlTable } from 'drizzle-orm/mysql-core'
import { PgTable } from 'drizzle-orm/pg-core'

type Row = Record<string, unknown>

/** The part of a Drizzle client the write helpers use; works on every dialect. */
interface WriteClient {
  select(): { from(table: Table): { where(condition: SQL | undefined): PromiseLike<Row[]> } }
  insert(table: Table): { values(values: Row | Row[]): unknown }
  update(table: Table): { set(values: Row): { where(condition: SQL | undefined): unknown } }
  delete(table: Table): { where(condition: SQL | undefined): unknown }
}

/** Postgres has `ILIKE`; MySQL and SQLite compare case-insensitively with `LIKE`. */
export const isPostgres = (table: Table): boolean => is(table, PgTable)

/** MySQL and MariaDB answer a write with a count, not the rows (no `RETURNING`). */
export const isMySql = (table: Table): boolean => is(table, MySqlTable)

interface PrimaryColumn {
  key: string
  // biome-ignore lint/suspicious/noExplicitAny: the column type differs per dialect
  column: any
}

function primaryColumns(table: Table): PrimaryColumn[] {
  const columns = getTableColumns(table) as Record<string, { primary?: boolean }>
  return Object.entries(columns)
    .filter(([, column]) => column.primary)
    .map(([key, column]) => ({ key, column }))
}

const wherePrimary = (keys: PrimaryColumn[], row: Row): SQL | undefined => {
  const [only] = keys
  if (keys.length !== 1 || !only) return undefined
  return eq(only.column, row[only.key])
}

/**
 * Inserts rows and returns them as stored. Postgres and SQLite give them back directly; MySQL has
 * no `RETURNING`, so each row is inserted and read again by its primary key (the generated id, or
 * the value you set).
 */
export async function insertReturning(db: unknown, table: Table, rows: Row[]): Promise<Row[]> {
  const client = db as WriteClient
  if (!isMySql(table)) {
    return (await (
      client.insert(table).values(rows) as { returning(): PromiseLike<Row[]> }
    ).returning()) as Row[]
  }
  const keys = primaryColumns(table)
  const [pk] = keys
  const out: Row[] = []
  for (const input of rows) {
    const values = { ...input }
    // a primary key made by `$defaultFn` (a uuid) is not in `values`: make it here so it is known
    for (const key of keys) {
      const made = (key.column as { defaultFn?: () => unknown }).defaultFn
      if (values[key.key] === undefined && made) values[key.key] = made()
    }
    const result = (await client.insert(table).values(values)) as unknown
    const header = (Array.isArray(result) ? result[0] : result) as { insertId?: number | string }
    if (pk && keys.length === 1 && values[pk.key] === undefined) {
      if (!header.insertId) {
        throw new Error(
          `The row was inserted, but its primary key "${pk.key}" is unknown: it is not auto-increment and was not given.`,
        )
      }
      values[pk.key] = Number(header.insertId)
    }
    const where = keys.length === 1 ? wherePrimary(keys, values) : undefined
    if (!where) {
      throw new Error('Reading a row back on MySQL needs a single-column primary key.')
    }
    const [row] = await client.select().from(table).where(where)
    if (row) out.push(row)
  }
  return out
}

/**
 * Updates the rows `where` matches and returns them as stored (`[]` when none matched). On MySQL
 * the matching keys are read first and the rows are read again after the update.
 */
export async function updateReturning(
  db: unknown,
  table: Table,
  values: Row,
  where: SQL | undefined,
): Promise<Row[]> {
  const client = db as WriteClient
  if (!isMySql(table)) {
    return (await (
      client.update(table).set(values).where(where) as { returning(): PromiseLike<Row[]> }
    ).returning()) as Row[]
  }
  const keys = primaryColumns(table)
  const [pk] = keys
  if (!pk || keys.length !== 1) {
    throw new Error('Updating and reading rows back on MySQL needs a single-column primary key.')
  }
  const before = await client.select().from(table).where(where)
  if (before.length === 0) return []
  await client.update(table).set(values).where(where)
  return client
    .select()
    .from(table)
    .where(
      inArray(
        pk.column,
        before.map((row) => row[pk.key]),
      ),
    )
}

/** Deletes the rows `where` matches. */
export async function deleteWhere(db: unknown, table: Table, where: SQL | undefined) {
  await (db as WriteClient).delete(table).where(where)
}
