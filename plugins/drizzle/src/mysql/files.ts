import { getTableName, type SQL, sql } from 'drizzle-orm'
import { bigint, boolean, datetime, index, mysqlTable, varchar } from 'drizzle-orm/mysql-core'
import type { FileRecord, FilesStore } from 'temenos'
import type { DrizzleClient } from './plugin'
import { rowsOf, utc } from './rows'

/**
 * The table that records every file `storage.put` keeps (MySQL and MariaDB). Spread it into your
 * schema, generate a migration, and pass it to `drizzle(db, { files })`. Times are UTC.
 *
 * @example
 * // src/database/schema.ts
 * export const files = filesTable()
 */
export function filesTable(name = 'files') {
  return mysqlTable(
    name,
    {
      key: varchar('key', { length: 512 }).primaryKey(),
      size: bigint('size', { mode: 'number' }).notNull(),
      contentType: varchar('content_type', { length: 255 }).notNull(),
      private: boolean('private').notNull().default(true),
      pii: boolean('pii').notNull().default(false),
      ownerType: varchar('owner_type', { length: 255 }),
      ownerId: varchar('owner_id', { length: 255 }),
      createdAt: datetime('created_at', { fsp: 3 }).notNull().default(sql`(utc_timestamp(3))`),
      /** Null until the file's transaction committed or `storage.keep()` was called. */
      confirmedAt: datetime('confirmed_at', { fsp: 3 }),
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
export function filesStore(db: DrizzleClient, table: FilesTable): FilesStore {
  const t = sql.identifier(getTableName(table))
  return {
    async record(file: FileRecord) {
      await db.execute(
        sql`insert ignore into ${t} (\`key\`, size, content_type, private, pii, owner_type, owner_id)
            values (${file.key}, ${file.size}, ${file.contentType}, ${file.private}, ${file.pii},
                    ${file.owner?.type ?? null}, ${file.owner?.id ?? null})`,
      )
    },
    async confirm(keys) {
      if (keys.length === 0) return
      const list: SQL = sql.join(
        keys.map((key) => sql`${key}`),
        sql`, `,
      )
      await db.execute(
        sql`update ${t} set confirmed_at = utc_timestamp(3) where \`key\` in (${list}) and confirmed_at is null`,
      )
    },
    async remove(key) {
      await db.execute(sql`delete from ${t} where \`key\` = ${key}`)
    },
    async pending({ olderThan, limit }) {
      const result = await db.execute(
        sql`select \`key\` from ${t} where confirmed_at is null and created_at < ${utc(olderThan)}
            order by created_at limit ${limit}`,
      )
      return rowsOf(result).map((r) => String(r.key))
    },
  }
}
