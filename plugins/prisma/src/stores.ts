import {
  type AuditEntry,
  type AuditStore,
  type FileRecord,
  type FilesStore,
  logger,
  type OutboxEntry,
  type OutboxStore,
} from 'temenos'

/** The raw-query methods the stores need; a Prisma client and a transaction handle both have them. */
export interface RawExecutor {
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>
  $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number>
}

/** A table name goes into SQL text, so it must be a plain identifier. */
export function quoteTable(name: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new Error(
      `prisma(): "${name}" is not a plain table name (letters, digits and underscores)`,
    )
  }
  return `"${name}"`
}

/** Reads a jsonb value whether the driver parsed it or left it as text. */
const json = (value: unknown): unknown => (typeof value === 'string' ? JSON.parse(value) : value)

/**
 * The store `emit()` uses, on the table a Prisma model maps to (`@@map("outbox_events")`): plain SQL,
 * claims leased with `FOR UPDATE SKIP LOCKED`. The columns are the ones in the docs' `schema.prisma`.
 */
export function outboxStore(db: RawExecutor, table: string): OutboxStore {
  const t = quoteTable(table)
  const tenants = tenantColumn(table, async (tx) => {
    const rows = await ((tx as RawExecutor | undefined) ?? db).$queryRawUnsafe<unknown[]>(
      `select 1 as found from information_schema.columns
       where table_name = $1 and column_name = 'tenant_id'
         and table_schema = any(current_schemas(false)) limit 1`,
      table,
    )
    return rows.length > 0
  })
  return {
    async write(tx, entry) {
      if (entry.tenantId && (await tenants(tx, true))) {
        await ((tx as RawExecutor | undefined) ?? db).$executeRawUnsafe(
          `insert into ${t} (id, name, payload, request_id, user_id, tenant_id)
           values ($1, $2, $3::text::jsonb, $4, $5, $6)`,
          entry.id,
          entry.name,
          JSON.stringify(entry.payload),
          entry.requestId,
          entry.userId,
          entry.tenantId,
        )
        return
      }
      await ((tx as RawExecutor | undefined) ?? db).$executeRawUnsafe(
        `insert into ${t} (id, name, payload, request_id, user_id)
         values ($1, $2, $3::text::jsonb, $4, $5)`,
        entry.id,
        entry.name,
        JSON.stringify(entry.payload),
        entry.requestId,
        entry.userId,
      )
    },
    async claim({ names, limit, leaseMs, ids }) {
      if (names.length === 0) return []
      const tenant = (await tenants()) ? ', tenant_id' : ''
      const values: unknown[] = [leaseMs / 1000, limit]
      const placeholders = (list: readonly string[]) =>
        list.map((item) => `$${values.push(item)}`).join(', ')
      const nameList = placeholders(names)
      const idFilter = ids?.length ? ` and id in (${placeholders(ids)})` : ''
      const rows = await db.$queryRawUnsafe<Record<string, unknown>[]>(
        `update ${t} set attempts = attempts + 1,
           locked_until = clock_timestamp() + make_interval(secs => $1::double precision)
         where id in (
           select id from ${t}
           where delivered_at is null and failed_at is null
             and name in (${nameList})
             and next_attempt_at <= clock_timestamp()
             and (locked_until is null or locked_until < clock_timestamp())${idFilter}
           order by next_attempt_at, created_at
           limit $2
           for update skip locked
         )
         returning id, name, payload, request_id, user_id, attempts, done${tenant}`,
        ...values,
      )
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
      await db.$executeRawUnsafe(
        `update ${t} set delivered_at = now(), locked_until = null, last_error = null where id = $1`,
        id,
      )
    },
    async retry(id, { done, error, retryAt }) {
      await db.$executeRawUnsafe(
        `update ${t} set done = $2::text::jsonb, last_error = $3,
           next_attempt_at = $4::timestamptz, locked_until = null where id = $1`,
        id,
        JSON.stringify(done),
        error,
        retryAt.toISOString(),
      )
    },
    async fail(id, { done, error }) {
      await db.$executeRawUnsafe(
        `update ${t} set done = $2::text::jsonb, last_error = $3,
           failed_at = now(), locked_until = null where id = $1`,
        id,
        JSON.stringify(done),
        error,
      )
    },
    deadLetters: {
      async list({ limit }) {
        const tenant = (await tenants()) ? ', tenant_id' : ''
        const rows = await db.$queryRawUnsafe<Record<string, unknown>[]>(
          `select id, name, payload, request_id, user_id, attempts, done, last_error,
             (extract(epoch from failed_at) * 1000)::float8 as failed_ms${tenant}
           from ${t} where failed_at is not null order by failed_at desc, id limit $1`,
          limit,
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
        const rows = await db.$queryRawUnsafe<{ n: number }[]>(
          `select count(*)::int as n from ${t} where failed_at is not null`,
        )
        return Number(rows[0]?.n ?? 0)
      },
      async retry(id) {
        const changed = await db.$executeRawUnsafe(
          `update ${t} set failed_at = null, attempts = 0, locked_until = null, next_attempt_at = now()
           where id = $1 and failed_at is not null`,
          id,
        )
        return changed > 0
      },
      async discard(id) {
        const gone = await db.$executeRawUnsafe(
          `delete from ${t} where id = $1 and failed_at is not null`,
          id,
        )
        return gone > 0
      },
    },
    async prune({ olderThan, limit }) {
      return db.$executeRawUnsafe(
        `with old as (
           select id from ${t} where delivered_at < $1::timestamptz
           limit $2 for update skip locked
         )
         delete from ${t} where id in (select id from old)`,
        olderThan.toISOString(),
        limit,
      )
    },
  }
}

/** The store `storage` uses, on the table a Prisma model maps to (`@@map("files")`). */
export function filesStore(db: RawExecutor, table: string): FilesStore {
  const t = quoteTable(table)
  return {
    async record(file: FileRecord) {
      await db.$executeRawUnsafe(
        `insert into ${t} (key, size, content_type, private, pii, owner_type, owner_id)
         values ($1, $2, $3, $4, $5, $6, $7)
         on conflict (key) do nothing`,
        file.key,
        file.size,
        file.contentType,
        file.private,
        file.pii,
        file.owner?.type ?? null,
        file.owner?.id ?? null,
      )
    },
    async confirm(keys) {
      if (keys.length === 0) return
      await db.$executeRawUnsafe(
        `update ${t} set confirmed_at = now() where key in (${keys.map((_, i) => `$${i + 1}`).join(', ')}) and confirmed_at is null`,
        ...keys,
      )
    },
    async remove(key) {
      await db.$executeRawUnsafe(`delete from ${t} where key = $1`, key)
    },
    async pending({ olderThan, limit }) {
      const rows = await db.$queryRawUnsafe<{ key: string }[]>(
        `select key from ${t} where confirmed_at is null and created_at < $1::timestamptz
         order by created_at limit $2`,
        olderThan.toISOString(),
        limit,
      )
      return rows.map((r) => r.key)
    },
  }
}

/** A row of the audit table as an entry. */
const auditEntry = (r: Record<string, unknown>): AuditEntry => {
  const text = (key: string) => (r[key] as string | null) ?? null
  return {
    id: String(r.id),
    action: String(r.action),
    actorId: text('actor_id'),
    apiKeyId: text('api_key_id'),
    target: r.target_type == null ? null : { type: String(r.target_type), id: String(r.target_id) },
    changes: json(r.changes ?? null) as AuditEntry['changes'],
    meta: json(r.meta ?? null) as AuditEntry['meta'],
    requestId: text('request_id'),
    ip: text('ip'),
    tenantId: text('tenant_id'),
    createdAt: new Date(Number(r.created_ms)),
  }
}

/** The entries as one JSON parameter: one statement writes them all or none, however many there are. */
const auditRows = (entries: readonly AuditEntry[]) =>
  JSON.stringify(
    entries.map((e) => ({
      id: e.id,
      action: e.action,
      actor_id: e.actorId,
      api_key_id: e.apiKeyId,
      target_type: e.target?.type ?? null,
      target_id: e.target?.id ?? null,
      changes: e.changes,
      meta: e.meta,
      request_id: e.requestId,
      ip: e.ip,
      tenant_id: e.tenantId,
      created_at: e.createdAt.toISOString(),
    })),
  )

/** Entries deleted per statement, so a large clean-up never holds one long lock. */
const AUDIT_BATCH = 500

/** The store `audit` uses, on the table a Prisma model maps to (`@@map("audit_log")`). */
export function auditStore(db: RawExecutor, table: string): AuditStore {
  const t = quoteTable(table)
  const on = (tx: unknown) => (tx as RawExecutor | undefined) ?? db
  return {
    async write(tx, entries) {
      if (entries.length === 0) return
      await on(tx).$executeRawUnsafe(
        `insert into ${t} (id, action, actor_id, api_key_id, target_type, target_id, changes, meta,
           request_id, ip, tenant_id, created_at)
         select id, action, actor_id, api_key_id, target_type, target_id, changes, meta,
           request_id, ip, tenant_id, created_at
         from jsonb_to_recordset($1::text::jsonb) as r(id text, action text, actor_id text,
           api_key_id text, target_type text, target_id text, changes jsonb, meta jsonb,
           request_id text, ip text, tenant_id text, created_at timestamptz)`,
        auditRows(entries),
      )
    },
    async list(tx, filter, limit) {
      const values: unknown[] = []
      const conditions: string[] = []
      const where = (condition: string, value: unknown, type = 'text') => {
        if (value !== undefined) conditions.push(`${condition} $${values.push(value)}::${type}`)
      }
      if (filter.tenantId === null) conditions.push('tenant_id is null')
      else where('tenant_id =', filter.tenantId)
      where('target_type =', filter.targetType)
      where('target_id =', filter.targetId)
      where('actor_id =', filter.actorId)
      where('action =', filter.action)
      where('request_id =', filter.requestId)
      where('created_at >=', filter.from?.toISOString(), 'timestamptz')
      where('created_at <=', filter.to?.toISOString(), 'timestamptz')
      where('id <', filter.beforeId)
      const rows = await on(tx).$queryRawUnsafe<Record<string, unknown>[]>(
        `select id, action, actor_id, api_key_id, target_type, target_id, changes, meta, request_id,
           ip, tenant_id, (extract(epoch from created_at) * 1000)::float8 as created_ms
         from ${t} ${conditions.length ? `where ${conditions.join(' and ')}` : ''}
         order by id desc limit $${values.push(limit)}`,
        ...values,
      )
      return rows.map(auditEntry)
    },
    async deleteBefore(tx, date, { tenantId }) {
      const tenant =
        tenantId === undefined
          ? ''
          : tenantId === null
            ? 'and tenant_id is null'
            : 'and tenant_id = $3'
      let deleted = 0
      for (;;) {
        const gone = await on(tx).$executeRawUnsafe(
          `delete from ${t} where id in (
             select id from ${t} where created_at < $1::timestamptz ${tenant}
             order by created_at limit $2)`,
          date.toISOString(),
          AUDIT_BATCH,
          ...(tenantId ? [tenantId] : []),
        )
        deleted += gone
        if (gone < AUDIT_BATCH) return deleted
      }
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
