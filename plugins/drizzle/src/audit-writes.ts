import {
  and,
  type Column,
  eq,
  getTableColumns,
  getTableName,
  type InferInsertModel,
  type InferSelectModel,
  inArray,
  or,
  type SQL,
  type Table,
} from 'drizzle-orm'
import { audit, Database, provider, transaction } from 'temenos'
import { notDeleted, softDeleteColumn } from './columns/soft-delete'
import { deleteWhere, insertReturning, isMySql, isPostgres, updateReturning } from './dialect'
import { isEncrypted } from './encrypted-driver'

type Row = Record<string, unknown>

/** Options of `insertAudited()`, `updateAudited()` and `deleteAudited()`. */
export interface AuditedOptions<T extends Table = Table> {
  /** The action's name. Default: the table's name and what happened, such as `books.updated`. */
  action?: string
  /** Columns whose values are not stored, only that they changed. `encrypted()` columns never are. */
  hide?: readonly Extract<keyof T['_']['columns'], string>[]
  /** Anything else worth keeping, such as a reason. */
  meta?: Record<string, unknown>
}

export type AuditedOperation = 'created' | 'updated' | 'deleted'

/** Columns the framework fills in: they repeat what the entry says itself (who, when). */
const BOOKKEEPING = new Set(['createdAt', 'updatedAt', 'createdBy', 'updatedBy', 'version'])

const ACTIVE_TRANSACTION = Symbol.for('temenos.activeTransaction')

/** Rows handled per statement when they are found again by key. */
const BATCH = 500

/** The open transaction's handle. The change and its entry must share it, so without one this throws. */
function transactionClient(): unknown {
  const client = provider(Database).client as { [ACTIVE_TRANSACTION]?: unknown }
  const open = client[ACTIVE_TRANSACTION]
  if (open === undefined) {
    throw new Error(
      'An audited write needs the db you gave drizzle() to be wrapped with database() from temenos, so the change and its audit entry share one transaction.',
    )
  }
  return open
}

function primaryKeys(table: Table): [string, Column][] {
  const keys = Object.entries(getTableColumns(table) as Record<string, Column>).filter(
    ([, column]) => (column as unknown as { primary?: boolean }).primary,
  )
  if (keys.length > 0) return keys
  throw new Error(
    `Audited writes need a column marked .primaryKey(), and the table '${getTableName(table)}' has none. For a composite key, write with db inside transaction() and call audit.record().`,
  )
}

const idOf = (keys: [string, Column][], row: Row) => keys.map(([key]) => String(row[key])).join(':')

const without = (row: Row, names: ReadonlySet<string>): Row =>
  Object.fromEntries(Object.entries(row).filter(([key]) => !names.has(key)))

/** Writes one entry per changed row. `before` and `after` hold the same rows in the same order. */
export async function recordRows(
  table: Table,
  operation: AuditedOperation,
  rows: readonly { before?: Row; after?: Row }[],
  options: { action?: string; hide?: readonly string[]; meta?: Record<string, unknown> } = {},
): Promise<void> {
  const keys = primaryKeys(table)
  const type = getTableName(table)
  const encrypted = Object.entries(getTableColumns(table))
    .filter(([, column]) => isEncrypted(column))
    .map(([key]) => key)
  const hide = [...encrypted, ...(options.hide ?? [])]
  const entries = rows.flatMap(({ before, after }) => {
    // a removed row is kept whole: nothing else remembers it
    const trim = (row: Row) => (after ? without(row, BOOKKEEPING) : row)
    const from = before && trim(before)
    const to = after && trim(after)
    if (from && to && Bun.deepEquals(from, to)) return []
    return [
      {
        target: { type, id: idOf(keys, (after ?? before) as Row) },
        ...(from ? { before: from } : {}),
        ...(to ? { after: to } : {}),
        hide,
        ...(options.meta ? { meta: options.meta } : {}),
      },
    ]
  })
  await audit.record(options.action ?? `${type}.${operation}`, entries)
}

interface LockingClient {
  select(): {
    from(table: Table): {
      where(condition: SQL | undefined): PromiseLike<Row[]> & {
        for(strength: 'update'): PromiseLike<Row[]>
      }
    }
  }
}

/** Reads rows and keeps others from changing them until the transaction ends (SQLite has one writer anyway). */
export async function selectForUpdate(
  client: unknown,
  table: Table,
  where: SQL | undefined,
): Promise<Row[]> {
  const query = (client as LockingClient).select().from(table).where(where)
  return isPostgres(table) || isMySql(table) ? query.for('update') : query
}

function requireWhere(where: SQL | undefined, name: string): SQL {
  if (where === undefined) {
    throw new Error(
      `${name}() needs a condition: without one it would touch every row. To do that on purpose pass sql\`true\`.`,
    )
  }
  return where
}

/** `where` for exactly these rows, by primary key. */
function theseRows(keys: [string, Column][], rows: Row[]): SQL | undefined {
  const [first] = keys
  if (keys.length === 1 && first) {
    return inArray(
      first[1],
      rows.map((row) => row[first[0]]),
    )
  }
  return or(...rows.map((row) => and(...keys.map(([key, column]) => eq(column, row[key])))))
}

/** Locks the matching rows, runs `write` on them a batch at a time, and records each change. */
async function changeRows(
  table: Table,
  where: SQL,
  operation: AuditedOperation,
  options: AuditedOptions,
  write: (client: unknown, these: SQL | undefined) => Promise<Row[]>,
): Promise<Row[]> {
  const keys = primaryKeys(table)
  return transaction(async () => {
    const client = transactionClient()
    const before = await selectForUpdate(client, table, where)
    const result: Row[] = []
    for (let i = 0; i < before.length; i += BATCH) {
      const batch = before.slice(i, i + BATCH)
      const after = await write(client, theseRows(keys, batch))
      const byId = new Map(after.map((row) => [idOf(keys, row), row]))
      const pairs = batch.flatMap((row) => {
        const now = byId.get(idOf(keys, row))
        if (now) return [{ before: row, after: now }]
        return operation === 'deleted' ? [{ before: row }] : []
      })
      await recordRows(table, operation, pairs, options)
      result.push(...pairs.map((pair) => ('after' in pair ? pair.after : pair.before) as Row))
    }
    return result
  })
}

/**
 * Inserts a row, or a list of rows, and writes an audit entry for each in the same transaction.
 * Returns the rows as stored. Joins the open `transaction()`, or opens one.
 *
 * @example
 * const [book] = await insertAudited(books, { title: 'Emma' })
 */
export async function insertAudited<T extends Table>(
  table: T,
  values: InferInsertModel<T> | InferInsertModel<T>[],
  options: AuditedOptions<T> = {},
): Promise<InferSelectModel<T>[]> {
  primaryKeys(table)
  const rows = (Array.isArray(values) ? values : [values]) as Row[]
  if (rows.length === 0) return []
  return transaction(async () => {
    const stored = await insertReturning(transactionClient(), table, rows)
    await recordRows(
      table,
      'created',
      stored.map((after) => ({ after })),
      options,
    )
    return stored as InferSelectModel<T>[]
  })
}

/**
 * Updates the rows `where` matches and writes an audit entry for each one that changed, with the old
 * and new value of every changed column, in the same transaction. Returns the rows as stored (`[]`
 * when none matched). The rows are locked first, so the old values are the ones that were replaced.
 *
 * @example
 * const [book] = await updateAudited(books, eq(books.id, id), { title: 'Emma (2nd ed.)' })
 * if (!book) throw new NotFoundException('Book not found')
 */
export async function updateAudited<T extends Table>(
  table: T,
  where: SQL | undefined,
  changes: Partial<InferInsertModel<T>>,
  options: AuditedOptions<T> = {},
): Promise<InferSelectModel<T>[]> {
  for (const [key] of primaryKeys(table)) {
    if ((changes as Row)[key] !== undefined) {
      throw new Error(
        `updateAudited() cannot change the primary key '${key}': the entries before and after would be about different rows.`,
      )
    }
  }
  const condition = requireWhere(where, 'updateAudited')
  return changeRows(table, condition, 'updated', options as AuditedOptions, (client, these) =>
    updateReturning(client, table, changes as Row, these),
  ) as Promise<InferSelectModel<T>[]>
}

/**
 * Deletes the rows `where` matches and writes an audit entry for each, with the values it had, in
 * the same transaction. Returns the deleted rows. In a table with `softDelete()` it sets
 * `deletedAt` instead, as `resource()` does, and leaves rows that are already deleted alone.
 *
 * @example
 * await deleteAudited(books, eq(books.id, id), { meta: { reason: 'lost' } })
 */
export async function deleteAudited<T extends Table>(
  table: T,
  where: SQL | undefined,
  options: AuditedOptions<T> = {},
): Promise<InferSelectModel<T>[]> {
  const condition = requireWhere(where, 'deleteAudited')
  const soft = softDeleteColumn(table) !== undefined
  return changeRows(
    table,
    soft ? (and(condition, notDeleted(table)) as SQL) : condition,
    'deleted',
    options as AuditedOptions,
    async (client, these) => {
      if (soft) return updateReturning(client, table, { deletedAt: new Date() }, these)
      await deleteWhere(client, table, these)
      return []
    },
  ) as Promise<InferSelectModel<T>[]>
}
