import type { AnyColumn } from 'drizzle-orm'
import { and, eq, type InferInsertModel, type InferSelectModel, type Table } from 'drizzle-orm'
import { ConflictException, Database, provider, transaction } from 'temenos'
import { type AuditedOptions, recordRows, selectForUpdate } from '../audit-writes'
import { updateReturning } from '../dialect'

/** A table with the columns `version()` adds, plus the `id` the row is found by. */
export type VersionedTable = Table & { id: AnyColumn; version: AnyColumn }

/** Options of `updateVersioned()`. */
export interface UpdateVersionedOptions<T extends Table = Table> extends AuditedOptions<T> {
  /**
   * Writes an audit entry with the change, in the same transaction, as `updateAudited()` does.
   * Needs `drizzle(db, { audit: auditTable() })`; `action`, `hide` and `meta` are for the entry.
   */
  audit?: boolean
}

/**
 * Updates a row only if nobody else changed it first, and raises its `version` by one. When another
 * write got there first the row no longer matches and you get a `409 STALE_VERSION` instead of
 * silently overwriting their change.
 *
 * Pass the `row` you read (its `id` and `version`); a row that was deleted meanwhile also gives
 * `409 STALE_VERSION`. Uses the database of the app's database plugin, and joins the open
 * `transaction()` when there is one.
 *
 * @example
 * import { updateVersioned } from '@temenosjs/drizzle/columns'
 *
 * export const bookService = {
 *   async rename(id: number, title: string) {
 *     const [book] = await db.select().from(books).where(eq(books.id, id))
 *     if (!book) throw new NotFoundException('Book not found')
 *     return updateVersioned(books, book, { title })
 *   },
 * }
 */
export async function updateVersioned<const T extends VersionedTable>(
  table: T,
  row: { id: T['id']['_']['data']; version: number },
  changes: Partial<Omit<InferInsertModel<T>, 'id' | 'version'>>,
  options: UpdateVersionedOptions<T> = {},
): Promise<InferSelectModel<T>> {
  if (!options.audit) return write(table, row, changes)
  return transaction(async () => {
    const [before] = await selectForUpdate(provider(Database).client, table, eq(table.id, row.id))
    const after = await write(table, row, changes)
    await recordRows(table, 'updated', [{ ...(before && { before }), after }], options)
    return after
  })
}

async function write<T extends VersionedTable>(
  table: T,
  row: { id: unknown; version: number },
  changes: object,
): Promise<InferSelectModel<T>> {
  const [updated] = await updateReturning(
    provider(Database).client,
    table,
    { ...changes, version: row.version + 1 },
    and(eq(table.id, row.id), eq(table.version, row.version)),
  )
  if (!updated) {
    throw new ConflictException(
      'This record was changed by someone else. Reload it and try again.',
      {
        code: 'STALE_VERSION',
      },
    )
  }
  return updated as InferSelectModel<T>
}
