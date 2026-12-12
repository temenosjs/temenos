import { getTableName, type SQL, sql } from 'drizzle-orm'
import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import type { FileRecord, FilesStore } from 'temenos'
import { type Executor, NOW_MS, rowsOf } from './rows'

/**
 * The table that records every file `storage.put` keeps (SQLite). Spread it into your schema,
 * generate a migration, and pass it to `drizzle(db, { files })`. Times are milliseconds since the epoch.
 *
 * @example
 * // src/database/schema.ts
 * export const files = filesTable()
 */
export function filesTable(name = 'files') {
  return sqliteTable(
    name,
    {
      key: text('key').primaryKey(),
      size: integer('size').notNull(),
      contentType: text('content_type').notNull(),
      private: integer('private', { mode: 'boolean' }).notNull().default(true),
      pii: integer('pii', { mode: 'boolean' }).notNull().default(false),
      ownerType: text('owner_type'),
      ownerId: text('owner_id'),
      createdAt: integer('created_at', { mode: 'timestamp_ms' })
        .notNull()
        .default(sql.raw(`(${NOW_MS})`)),
      /** Null until the file's transaction committed or `storage.keep()` was called. */
      confirmedAt: integer('confirmed_at', { mode: 'timestamp_ms' }),
    },
    (table) => [
      index(`${name}_owner_idx`).on(table.ownerType, table.ownerId),
      index(`${name}_pending_idx`).on(table.confirmedAt, table.createdAt),
    ],
  )
}

/** The files table's type, whatever its name. */
export type FilesTable = ReturnType<typeof filesTable>

/** The store `storage` uses: plain SQL on the files table. */
export function filesStore(db: Executor, table: FilesTable): FilesStore {
  const t = sql.identifier(getTableName(table))
  const clock = sql.raw(NOW_MS)
  return {
    async record(file: FileRecord) {
      await db.run(
        sql`insert or ignore into ${t} (key, size, content_type, private, pii, owner_type, owner_id)
            values (${file.key}, ${file.size}, ${file.contentType}, ${file.private ? 1 : 0}, ${file.pii ? 1 : 0},
                    ${file.owner?.type ?? null}, ${file.owner?.id ?? null})`,
      )
    },
    async confirm(keys) {
      if (keys.length === 0) return
      const list: SQL = sql.join(
        keys.map((key) => sql`${key}`),
        sql`, `,
      )
      await db.run(
        sql`update ${t} set confirmed_at = ${clock} where key in (${list}) and confirmed_at is null`,
      )
    },
    async remove(key) {
      await db.run(sql`delete from ${t} where key = ${key}`)
    },
    async pending({ olderThan, limit }) {
      const result = await db.all(
        sql`select key from ${t} where confirmed_at is null and created_at < ${olderThan.getTime()}
            order by created_at limit ${limit}`,
      )
      return rowsOf(result).map((r) => String(r.key))
    },
  }
}
