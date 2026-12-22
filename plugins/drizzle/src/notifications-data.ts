import { getTableName, type SQL, sql, type Table } from 'drizzle-orm'
import type {
  NotificationChannel,
  NotificationOwner,
  NotificationRecord,
  NotificationStore,
  PushDevice,
} from 'temenos'

type Row = Record<string, unknown>

/** The three tables of `notificationTables()`, under the names your schema exports them by. */
export interface NotificationTableSet<
  Notifications extends Table = Table,
  Preferences extends Table = Table,
  Devices extends Table = Table,
> {
  notifications: Notifications
  notificationPreferences: Preferences
  pushDevices: Devices
}

/** What differs between the databases; the queries themselves are shared. */
export interface NotificationDialect {
  /** Runs a query and returns its rows. */
  rows(tx: unknown, query: SQL): Promise<Row[]>
  /** Runs an `update` or `delete` and resolves how many rows it touched. */
  touched(tx: unknown, query: SQL): Promise<number>
  /** `insert` leaving out rows that conflict; resolves the ids that were stored. */
  insertNew(
    tx: unknown,
    into: SQL,
    values: SQL,
    ids: readonly string[],
    table: SQL,
  ): Promise<string[]>
  /** The end of an `insert` that replaces the row with the same key. */
  replace(key: SQL, columns: readonly string[]): SQL
  date(value: Date | null): SQL
  json(value: unknown): SQL
  bool(value: boolean): SQL
  /** Selects a time column in a form `toDate` reads, whatever the driver makes of dates. */
  readDate(column: string): SQL
}

const CHUNK = 500

const chunks = <T>(list: readonly T[], size = CHUNK): T[][] => {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}
const list = (values: readonly string[]) =>
  sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  )
const col = (name: string) => sql.identifier(name)

/** Milliseconds since the epoch (a number, or its text) or an ISO time. */
const toDate = (value: unknown): Date => {
  const ms = Number(value)
  return new Date(Number.isFinite(ms) ? Math.round(ms) : String(value))
}
const fromJson = (value: unknown): unknown =>
  typeof value === 'string' ? JSON.parse(value) : value
const text = (value: unknown): string | null =>
  value === null || value === undefined ? null : String(value)
const truthy = (value: unknown) => value === true || value === 't' || Number(value) === 1

/** Whose rows: the tenant's and those of no tenant; only rows shown in the app. */
const visible = (dialect: NotificationDialect, { userId, tenantId }: NotificationOwner): SQL =>
  sql`user_id = ${userId} and in_app = ${dialect.bool(true)} and ${
    tenantId === null ? sql`tenant_id is null` : sql`(tenant_id is null or tenant_id = ${tenantId})`
  }`

/** The notification store over three tables, for any dialect. */
export function notificationStore(
  dialect: NotificationDialect,
  tables: NotificationTableSet,
): NotificationStore {
  const notifications = sql`${col(getTableName(tables.notifications))}`
  const preferences = sql`${col(getTableName(tables.notificationPreferences))}`
  const devices = sql`${col(getTableName(tables.pushDevices))}`

  const readRecord = (row: Row): NotificationRecord => ({
    id: String(row.id),
    userId: String(row.user_id),
    tenantId: text(row.tenant_id),
    type: String(row.type),
    title: String(row.title),
    body: text(row.body),
    url: text(row.url),
    data: fromJson(row.data),
    inApp: truthy(row.in_app),
    dedupeKey: text(row.dedupe_key),
    readAt: row.read_ms === null || row.read_ms === undefined ? null : toDate(row.read_ms),
    createdAt: toDate(row.created_ms),
  })

  return {
    async insert(tx, records) {
      const stored: string[] = []
      for (const part of chunks(records)) {
        const values = sql.join(
          part.map(
            (r) =>
              sql`(${r.id}, ${r.userId}, ${r.tenantId}, ${r.type}, ${r.title}, ${r.body}, ${r.url}, ${dialect.json(r.data)}, ${dialect.bool(r.inApp)}, ${r.dedupeKey}, ${dialect.date(r.readAt)}, ${dialect.date(r.createdAt)})`,
          ),
          sql`, `,
        )
        stored.push(
          ...(await dialect.insertNew(
            tx,
            sql`${notifications} (id, user_id, tenant_id, type, title, body, url, data, in_app, dedupe_key, read_at, created_at)`,
            values,
            part.map((r) => r.id),
            notifications,
          )),
        )
      }
      return stored
    },
    async list(tx, { unread, before, limit, ...owner }) {
      const rows = await dialect.rows(
        tx,
        sql`select id, user_id, tenant_id, type, title, body, url, data, in_app, dedupe_key,
              ${dialect.readDate('read_at')} as read_ms, ${dialect.readDate('created_at')} as created_ms
            from ${notifications} where ${visible(dialect, owner)}
              ${unread ? sql`and read_at is null` : sql``}
              ${before === undefined ? sql`` : sql`and id < ${before}`}
            order by id desc limit ${limit}`,
      )
      return rows.map(readRecord)
    },
    async unread(tx, owner) {
      const rows = await dialect.rows(
        tx,
        sql`select count(*) as total from ${notifications}
            where ${visible(dialect, owner)} and read_at is null`,
      )
      return Number(rows[0]?.total ?? 0)
    },
    async markRead(tx, { ids, at, ...owner }) {
      return dialect.touched(
        tx,
        sql`update ${notifications} set read_at = ${dialect.date(at)}
            where ${visible(dialect, owner)} and read_at is null
              ${ids ? sql`and id in (${list(ids)})` : sql``}`,
      )
    },
    async remove(tx, { id, ...owner }) {
      const gone = await dialect.touched(
        tx,
        sql`delete from ${notifications} where ${visible(dialect, owner)} and id = ${id}`,
      )
      return gone > 0
    },
    async prune(olderThan) {
      return dialect.touched(
        undefined,
        sql`delete from ${notifications} where created_at < ${dialect.date(olderThan)}`,
      )
    },
    async preferences(tx, userIds) {
      const rows: Row[] = []
      for (const part of chunks(userIds)) {
        rows.push(
          ...(await dialect.rows(
            tx,
            sql`select user_id, category, channel, enabled from ${preferences}
                where user_id in (${list(part)})`,
          )),
        )
      }
      return rows.map((row) => ({
        userId: String(row.user_id),
        category: String(row.category),
        channel: String(row.channel) as NotificationChannel,
        enabled: truthy(row.enabled),
      }))
    },
    async setPreference(tx, { userId, category, channel, enabled }) {
      await dialect.rows(
        tx,
        sql`insert into ${preferences} (user_id, category, channel, enabled, updated_at)
            values (${userId}, ${category}, ${channel}, ${dialect.bool(enabled)}, ${dialect.date(new Date())})
            ${dialect.replace(sql`user_id, category, channel`, ['enabled', 'updated_at'])}`,
      )
    },
    async devices(tx, userIds) {
      const rows: Row[] = []
      for (const part of chunks(userIds)) {
        rows.push(
          ...(await dialect.rows(
            tx,
            sql`select id, user_id, platform, token, subscription_keys,
                  ${dialect.readDate('updated_at')} as updated_ms
                from ${devices} where user_id in (${list(part)}) order by updated_at desc`,
          )),
        )
      }
      return rows.map((row) => ({
        id: String(row.id),
        userId: String(row.user_id),
        platform: String(row.platform) as PushDevice['platform'],
        token: String(row.token),
        keys: (fromJson(row.subscription_keys) ?? null) as PushDevice['keys'],
        updatedAt: toDate(row.updated_ms),
      }))
    },
    async saveDevice(tx, device) {
      const keys = device.keys === null ? sql`null` : dialect.json(device.keys)
      await dialect.rows(
        tx,
        sql`insert into ${devices} (id, user_id, platform, token, subscription_keys, updated_at)
            values (${device.id}, ${device.userId}, ${device.platform}, ${device.token}, ${keys}, ${dialect.date(device.updatedAt)})
            ${dialect.replace(sql`id`, ['user_id', 'platform', 'token', 'subscription_keys', 'updated_at'])}`,
      )
    },
    async removeDevice(tx, { userId, id }) {
      const gone = await dialect.touched(
        tx,
        sql`delete from ${devices} where user_id = ${userId} and id = ${id}`,
      )
      return gone > 0
    },
  }
}

/** Shared by Postgres and SQLite, which have `on conflict` and `returning`. */
export const onConflict = {
  replace: (key: SQL, columns: readonly string[]): SQL =>
    sql`on conflict (${key}) do update set ${sql.join(
      columns.map((c) => sql`${col(c)} = excluded.${col(c)}`),
      sql`, `,
    )}`,
  insertNew: (into: SQL, values: SQL): SQL =>
    sql`insert into ${into} values ${values} on conflict do nothing returning id`,
}
