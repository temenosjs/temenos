import { type RawBuilder, sql } from 'kysely'
import {
  type FileRecord,
  type FilesStore,
  logger,
  type OutboxEntry,
  type OutboxStore,
} from 'temenos'

/** What the stores run queries on: a Kysely instance or a transaction (anything `sql\`\`.execute()` accepts). */
export type Executor = Parameters<RawBuilder<unknown>['execute']>[0]

/** A table name goes into SQL text, so it must be a plain identifier. */
export function checkTable(name: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new Error(
      `kysely(): "${name}" is not a plain table name (letters, digits and underscores)`,
    )
  }
  return name
}

const json = (value: unknown): unknown => (typeof value === 'string' ? JSON.parse(value) : value)
const list = (items: readonly string[]) => sql.join(items.map((item) => sql`${item}`))

/**
 * The store `emit()` uses: plain SQL on the outbox table, claims leased with `FOR UPDATE SKIP LOCKED`.
 * The columns are the ones in the docs' `CREATE TABLE`.
 */
export function outboxStore(db: Executor, name: string): OutboxStore {
  const t = sql.id(checkTable(name))
  const tenants = tenantColumn(name, async (tx) => {
    const { rows } = await sql`select 1 as found from information_schema.columns
      where table_name = ${name} and column_name = 'tenant_id'
        and table_schema = any(current_schemas(false)) limit 1`.execute(
      (tx as Executor | undefined) ?? db,
    )
    return rows.length > 0
  })
  return {
    async write(tx, entry) {
      if (entry.tenantId && (await tenants(tx, true))) {
        await sql`insert into ${t} (id, name, payload, request_id, user_id, tenant_id)
          values (${entry.id}, ${entry.name}, ${JSON.stringify(entry.payload)}::text::jsonb, ${entry.requestId}, ${entry.userId}, ${entry.tenantId})`.execute(
          (tx as Executor | undefined) ?? db,
        )
        return
      }
      await sql`insert into ${t} (id, name, payload, request_id, user_id)
        values (${entry.id}, ${entry.name}, ${JSON.stringify(entry.payload)}::text::jsonb, ${entry.requestId}, ${entry.userId})`.execute(
        (tx as Executor | undefined) ?? db,
      )
    },
    async claim({ names, limit, leaseMs, ids }) {
      if (names.length === 0) return []
      const idFilter = ids?.length ? sql` and id in (${list(ids)})` : sql``
      const tenant = (await tenants()) ? sql`, tenant_id` : sql``
      const { rows } = await sql<Record<string, unknown>>`
        update ${t} set attempts = attempts + 1,
          locked_until = clock_timestamp() + make_interval(secs => ${leaseMs / 1000}::double precision)
        where id in (
          select id from ${t}
          where delivered_at is null and failed_at is null
            and name in (${list(names)})
            and next_attempt_at <= clock_timestamp()
            and (locked_until is null or locked_until < clock_timestamp())${idFilter}
          order by next_attempt_at, created_at
          limit ${limit}
          for update skip locked
        )
        returning id, name, payload, request_id, user_id, attempts, done${tenant}`.execute(db)
      return rows.map(
        (r): OutboxEntry => ({
          id: String(r.id),
          name: String(r.name),
          payload: json(r.payload),
          requestId: (r.request_id as string | null) ?? null,
          userId: (r.user_id as string | null) ?? null,
          tenantId: (r.tenant_id as string | null | undefined) ?? null,
          attempts: Number(r.attempts),
          done: json(r.done) as string[],
        }),
      )
    },
    async complete(id) {
      await sql`update ${t} set delivered_at = now(), locked_until = null, last_error = null where id = ${id}`.execute(
        db,
      )
    },
    async retry(id, { done, error, retryAt }) {
      await sql`update ${t} set done = ${JSON.stringify(done)}::text::jsonb, last_error = ${error},
        next_attempt_at = ${retryAt.toISOString()}::timestamptz, locked_until = null where id = ${id}`.execute(
        db,
      )
    },
    async fail(id, { done, error }) {
      await sql`update ${t} set done = ${JSON.stringify(done)}::text::jsonb, last_error = ${error},
        failed_at = now(), locked_until = null where id = ${id}`.execute(db)
    },
    deadLetters: {
      async list({ limit }) {
        const tenant = (await tenants()) ? sql`, tenant_id` : sql``
        const { rows } = await sql<Record<string, unknown>>`
          select id, name, payload, request_id, user_id, attempts, done, last_error,
            (extract(epoch from failed_at) * 1000)::float8 as failed_ms${tenant}
          from ${t} where failed_at is not null order by failed_at desc, id limit ${limit}`.execute(
          db,
        )
        return rows.map((r) => ({
          id: String(r.id),
          name: String(r.name),
          payload: json(r.payload),
          requestId: (r.request_id as string | null) ?? null,
          userId: (r.user_id as string | null) ?? null,
          tenantId: (r.tenant_id as string | null | undefined) ?? null,
          attempts: Number(r.attempts),
          done: json(r.done) as string[],
          error: String(r.last_error ?? ''),
          failedAt: new Date(Number(r.failed_ms)),
        }))
      },
      async count() {
        const { rows } = await sql<{ n: number }>`
          select count(*)::int as n from ${t} where failed_at is not null`.execute(db)
        return Number(rows[0]?.n ?? 0)
      },
      async retry(id) {
        const { rows } = await sql`
          update ${t} set failed_at = null, attempts = 0, locked_until = null, next_attempt_at = now()
          where id = ${id} and failed_at is not null returning id`.execute(db)
        return rows.length > 0
      },
      async discard(id) {
        const { rows } = await sql`
          delete from ${t} where id = ${id} and failed_at is not null returning id`.execute(db)
        return rows.length > 0
      },
    },
    async prune({ olderThan, limit }) {
      const { rows } = await sql<{ n: number }>`with old as (
          select id from ${t} where delivered_at < ${olderThan.toISOString()}::timestamptz
          limit ${limit} for update skip locked
        ), gone as (delete from ${t} where id in (select id from old) returning 1)
        select count(*)::int as n from gone`.execute(db)
      return Number(rows[0]?.n ?? 0)
    },
  }
}

/** The store `storage` uses: plain SQL on the files table. */
export function filesStore(db: Executor, name: string): FilesStore {
  const t = sql.id(checkTable(name))
  return {
    async record(file: FileRecord) {
      await sql`insert into ${t} (key, size, content_type, private, pii, owner_type, owner_id)
        values (${file.key}, ${file.size}, ${file.contentType}, ${file.private}, ${file.pii},
                ${file.owner?.type ?? null}, ${file.owner?.id ?? null})
        on conflict (key) do nothing`.execute(db)
    },
    async confirm(keys) {
      if (keys.length === 0) return
      await sql`update ${t} set confirmed_at = now() where key in (${list(keys)}) and confirmed_at is null`.execute(
        db,
      )
    },
    async remove(key) {
      await sql`delete from ${t} where key = ${key}`.execute(db)
    },
    async pending({ olderThan, limit }) {
      const { rows } = await sql<{ key: string }>`select key from ${t}
        where confirmed_at is null and created_at < ${olderThan.toISOString()}::timestamptz
        order by created_at limit ${limit}`.execute(db)
      return rows.map((r) => r.key)
    },
  }
}

/** Whether the outbox table has the `tenant_id` column (ADR-130), asked once on the caller's connection. */
function tenantColumn(
  table: string,
  ask: (tx?: unknown) => Promise<boolean>,
): (tx?: unknown, dropping?: boolean) => Promise<boolean> {
  let answer: Promise<boolean> | undefined
  let warned = false
  return async (tx, dropping = false) => {
    answer ??= ask(tx).catch((error: unknown) => {
      answer = undefined
      throw error
    })
    const found = await answer
    if (!found && dropping && !warned) {
      warned = true
      logger.warn(
        `the outbox table '${table}' has no tenant_id column, so events are delivered with no tenant. Add it: alter table ${table} add column tenant_id text`,
      )
    }
    return found
  }
}
