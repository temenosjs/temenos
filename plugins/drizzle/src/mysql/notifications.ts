import { type SQL, sql } from 'drizzle-orm'
import {
  boolean,
  datetime,
  index,
  json,
  mysqlTable,
  primaryKey,
  text,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/mysql-core'
import type { NotificationStore } from 'temenos'
import { type NotificationTableSet, notificationStore } from '../notifications-data'
import type { DrizzleClient } from './plugin'
import { type Executor, rowsOf, utc } from './rows'

/**
 * The tables behind `notify()` (MySQL and MariaDB): what people were sent, the settings they chose,
 * and the browsers and phones that get push notifications. Export them from your schema under these
 * names, generate a migration, and pass the schema to `drizzle(db, { notifications })`. Times are UTC.
 *
 * @example
 * // src/database/schema.ts
 * export const { notifications, notificationPreferences, pushDevices } = notificationTables()
 */
export function notificationTables() {
  const time = (name: string) => datetime(name, { fsp: 3 })
  const user = () => varchar('user_id', { length: 255 }).notNull()
  return {
    notifications: mysqlTable(
      'notifications',
      {
        id: varchar('id', { length: 36 }).primaryKey(),
        userId: user(),
        /** The tenant it was sent in, or null. */
        tenantId: varchar('tenant_id', { length: 255 }),
        type: varchar('type', { length: 100 }).notNull(),
        title: text('title').notNull(),
        body: text('body'),
        url: text('url'),
        data: json('data').notNull(),
        /** False for a row that only remembers its key (`notify(…, { key })`). */
        inApp: boolean('in_app').notNull(),
        dedupeKey: varchar('dedupe_key', { length: 64 }),
        readAt: time('read_at'),
        createdAt: time('created_at').notNull(),
      },
      (table) => [
        index('notifications_user_idx').on(table.userId, table.id),
        index('notifications_created_idx').on(table.createdAt),
        uniqueIndex('notifications_key_idx').on(table.userId, table.dedupeKey),
      ],
    ),
    notificationPreferences: mysqlTable(
      'notification_preferences',
      {
        userId: user(),
        category: varchar('category', { length: 100 }).notNull(),
        channel: varchar('channel', { length: 16 }).notNull(),
        enabled: boolean('enabled').notNull(),
        updatedAt: time('updated_at').notNull(),
      },
      (table) => [primaryKey({ columns: [table.userId, table.category, table.channel] })],
    ),
    pushDevices: mysqlTable(
      'push_devices',
      {
        id: varchar('id', { length: 64 }).primaryKey(),
        userId: user(),
        platform: varchar('platform', { length: 16 }).notNull(),
        token: text('token').notNull(),
        subscriptionKeys: json('subscription_keys'),
        updatedAt: time('updated_at').notNull(),
      },
      (table) => [index('push_devices_user_idx').on(table.userId)],
    ),
  }
}

type Tables = ReturnType<typeof notificationTables>
/** What `notificationTables()` returns: your schema can be passed as it is. */
export type NotificationTables = NotificationTableSet<
  Tables['notifications'],
  Tables['notificationPreferences'],
  Tables['pushDevices']
>

const affected = (result: unknown): number => {
  const header = Array.isArray(result) ? result[0] : result
  return Number((header as { affectedRows?: unknown } | null)?.affectedRows ?? 0)
}

/** Where `notify()` keeps everything on MySQL and MariaDB. */
export function mysqlNotifications(
  db: DrizzleClient,
  tables: NotificationTables,
): NotificationStore {
  const run = (tx: unknown, query: SQL) => ((tx as Executor | undefined) ?? db).execute(query)
  return notificationStore(
    {
      rows: async (tx, query) => rowsOf(await run(tx, query)),
      touched: async (tx, query) => affected(await run(tx, query)),
      // no `returning`: read back which of the ids are there
      async insertNew(tx, into, values, ids, table) {
        await run(tx, sql`insert ignore into ${into} values ${values}`)
        const rows = rowsOf(
          await run(
            tx,
            sql`select id from ${table} where id in (${sql.join(
              ids.map((id) => sql`${id}`),
              sql`, `,
            )})`,
          ),
        )
        return rows.map((r) => String(r.id))
      },
      // values() rather than a row alias: MariaDB has no alias
      replace: (_key, columns) =>
        sql`on duplicate key update ${sql.join(
          columns.map((c) => sql`${sql.identifier(c)} = values(${sql.identifier(c)})`),
          sql`, `,
        )}`,
      date: (value) => sql`${value ? utc(value) : null}`,
      json: (value) => sql`${JSON.stringify(value)}`,
      bool: (value) => (value ? sql`1` : sql`0`),
      readDate: (column) => sql`date_format(${sql.identifier(column)}, ${'%Y-%m-%dT%H:%i:%s.%fZ'})`,
    },
    tables,
  )
}
