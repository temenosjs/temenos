import type { SQL } from 'bun'
import type {
  BrokerDelivery,
  BrokerMessage,
  BrokerOutcome,
  BrokerProvider,
  BrokerSubscription,
  DeadLetter,
} from 'temenos'

/** Settings of `postgresBroker()`. */
export interface PostgresBrokerSettings {
  /** The schema the broker's tables live in. */
  schema: string
  /** How often a subscription looks for due messages when nothing woke it, in ms. */
  pollMs: number
  /** How long a delivery is reserved for the instance handling it, in seconds. */
  leaseSeconds: number
  /** Days messages are kept (and duplicate ids dropped). Dead letters stay until retried or discarded. */
  retentionDays: number
  /**
   * Where the broker says that its connection to Postgres dropped and came back (as JSON lines,
   * through the app's logger). Without one, it says nothing.
   */
  logger?: BrokerLog
}

/** The part of the app's logger the broker uses. */
export interface BrokerLog {
  /** The connection dropped (once per outage). */
  warn(message: string, fields?: Record<string, unknown>): void
  /** The connection is back. */
  info(message: string, fields?: Record<string, unknown>): void
  /** A retry that failed again. */
  debug(message: string, fields?: Record<string, unknown>): void
}

/** The provider, with what the plugin needs to start and stop it. */
export interface PostgresBroker extends BrokerProvider {
  /** Creates the schema and tables (idempotent) and starts listening and pruning. */
  start(): Promise<void>
  /** Stops every subscription, the listener and the pruning. */
  stop(): Promise<void>
  /** Deletes messages past retention that no group still has to handle; resolves how many. */
  prune(): Promise<number>
  /** A connection to Postgres closed (the `onclose` of its `SQL`): logged once per outage. */
  connectionClosed(error: Error | null): void
}

/**
 * Bun's `sql.listen()` reconnects by itself, and says so with a plain-text `console.warn`
 * (`bun:sql LISTEN "<channel>" failed, retrying: <why>`), which breaks a JSON log. While a broker
 * runs, those lines for its channel go to its handler instead; any other line is printed as before.
 */
const listenRetries = new Map<string, Set<(reason: string) => void>>()
let plainWarn: typeof console.warn | undefined
const LISTEN_RETRY = /^bun:sql LISTEN "((?:[^"]|"")+)" failed, retrying: ([\s\S]*)$/

function onListenRetry(channel: string, handler: (reason: string) => void): () => void {
  if (!plainWarn) {
    const original = console.warn
    plainWarn = original
    console.warn = (...args: unknown[]) => {
      const found = typeof args[0] === 'string' ? LISTEN_RETRY.exec(args[0]) : null
      const handlers = found
        ? listenRetries.get((found[1] as string).replaceAll('""', '"'))
        : undefined
      if (!found || !handlers?.size) return original.apply(console, args)
      for (const handle of handlers) handle(found[2] as string)
    }
  }
  const handlers = listenRetries.get(channel) ?? new Set<(reason: string) => void>()
  listenRetries.set(channel, handlers)
  handlers.add(handler)
  return () => {
    handlers.delete(handler)
    if (handlers.size === 0) listenRetries.delete(channel)
    if (listenRetries.size === 0 && plainWarn) {
      console.warn = plainWarn
      plainWarn = undefined
    }
  }
}

const IDENTIFIER = /^[a-z_][a-z0-9_]{0,40}$/

interface Row {
  delivery: string
  attempt: number
  body: BrokerMessage | string
}

const parse = (body: BrokerMessage | string): BrokerMessage =>
  typeof body === 'string' ? (JSON.parse(body) as BrokerMessage) : body

/**
 * A broker on Postgres tables (ADR-099): a `messages` table (one row per message, kept for the
 * retention), a `subscriptions` table (one row per topic and group) and a `deliveries` table (one
 * row per message and group, claimed with `FOR UPDATE SKIP LOCKED`). `pg_notify` wakes the
 * subscriptions of a topic after a publish; a short poll covers delayed redeliveries.
 */
export function postgresBroker(sql: SQL, settings: PostgresBrokerSettings): PostgresBroker {
  if (!IDENTIFIER.test(settings.schema)) {
    throw new Error(
      `brokerPostgres: schema must be lower-case letters, digits and underscores, got '${settings.schema}'.`,
    )
  }
  const s = `"${settings.schema}"`
  const channel = `${settings.schema}_wake`
  const waiters = new Map<string, Set<() => void>>()
  const loops = new Set<{ stop(): Promise<void> }>()
  let listening: { unlisten(): Promise<void> } | undefined
  let pruneTimer: ReturnType<typeof setInterval> | undefined
  const log = settings.logger
  /** When the connection dropped (`undefined` while it is up), and whether the broker runs. */
  let lostAt: number | undefined
  let running = false
  let unhook: (() => void) | undefined

  const lost = (reason: string) => {
    if (!running) return
    if (lostAt !== undefined) {
      log?.debug('broker still cannot reach Postgres; retrying', { reason })
      return
    }
    lostAt = Date.now()
    log?.warn('broker lost its connection to Postgres; reconnecting', { reason })
  }
  /** The LISTEN is acknowledged: at start, and again after every reconnect. */
  const listened = () => {
    if (!running) return
    if (lostAt === undefined) {
      log?.info('broker reconnected to Postgres')
      return
    }
    log?.info('broker reconnected to Postgres', { downMs: Date.now() - lostAt })
    lostAt = undefined
  }

  const wake = (topic: string) => {
    for (const fn of waiters.get(topic) ?? []) fn()
  }

  const settle = async (row: Row, outcome: BrokerOutcome) => {
    if (outcome.type === 'ack') {
      await sql.unsafe(`delete from ${s}.deliveries where id = $1`, [row.delivery])
    } else if (outcome.type === 'retry') {
      await sql.unsafe(
        `update ${s}.deliveries set attempt = attempt + 1, locked_until = null,
           available_at = clock_timestamp() + make_interval(secs => $2::double precision / 1000)
         where id = $1`,
        [row.delivery, Math.max(0, outcome.delayMs)],
      )
    } else {
      await sql.unsafe(
        `update ${s}.deliveries set dead_at = clock_timestamp(), reason = $2, locked_until = null
         where id = $1`,
        [row.delivery, outcome.reason],
      )
    }
  }

  const letterOf = (r: Record<string, unknown>): DeadLetter => ({
    id: String(r.id),
    group: String(r.grp),
    message: parse(r.body as string),
    attempts: Number(r.attempt),
    reason: String(r.reason ?? ''),
    failedAt: new Date(r.dead_at as string).toISOString(),
  })

  const groupFilter = (group: string | undefined, at: number) =>
    group === undefined ? '' : ` and d.grp = $${at}`

  return {
    async start() {
      // two instances starting together must not race on the DDL
      await sql.begin(async (tx) => {
        await tx.unsafe('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
          `temenos-broker:${settings.schema}`,
        ])
        await tx.unsafe(`create schema if not exists ${s}`)
        await tx.unsafe(`create table if not exists ${s}.messages (
          id text primary key,
          topic text not null,
          body jsonb not null,
          published_at timestamptz not null default clock_timestamp())`)
        await tx.unsafe(
          `create index if not exists messages_published_idx on ${s}.messages (published_at)`,
        )
        await tx.unsafe(`create table if not exists ${s}.subscriptions (
          topic text not null,
          grp text not null,
          created_at timestamptz not null default clock_timestamp(),
          primary key (topic, grp))`)
        await tx.unsafe(`create table if not exists ${s}.deliveries (
          id bigserial primary key,
          message_id text not null,
          topic text not null,
          grp text not null,
          attempt integer not null default 1,
          available_at timestamptz not null default clock_timestamp(),
          locked_until timestamptz,
          dead_at timestamptz,
          reason text)`)
        await tx.unsafe(`create index if not exists deliveries_due_idx
          on ${s}.deliveries (topic, grp, available_at) where dead_at is null`)
        await tx.unsafe(`create index if not exists deliveries_dead_idx
          on ${s}.deliveries (dead_at) where dead_at is not null`)
        await tx.unsafe(
          `create index if not exists deliveries_message_idx on ${s}.deliveries (message_id)`,
        )
        // ordering keys (ADR-112): a delivery of a key waits for the earlier ones of that key
        await tx.unsafe(`alter table ${s}.deliveries add column if not exists key text`)
        await tx.unsafe(`create index if not exists deliveries_key_idx
          on ${s}.deliveries (topic, grp, key, id) where dead_at is null and key is not null`)
      })
      unhook = onListenRetry(channel, lost)
      listening = await sql.listen(channel, (topic) => wake(topic), listened)
      running = true
      lostAt = undefined
      pruneTimer = setInterval(() => void this.prune().catch(() => undefined), 10 * 60 * 1000)
      pruneTimer.unref?.()
    },

    connectionClosed(error) {
      if (error) lost(error.message)
    },

    async stop() {
      running = false
      unhook?.()
      unhook = undefined
      if (pruneTimer) clearInterval(pruneTimer)
      pruneTimer = undefined
      await Promise.allSettled([...loops].map((loop) => loop.stop()))
      await listening?.unlisten().catch(() => undefined)
      listening = undefined
    },

    async prune() {
      const rows = await sql.unsafe(
        `with gone as (
           delete from ${s}.messages m
           where m.published_at < clock_timestamp() - make_interval(days => $1)
             and not exists (select 1 from ${s}.deliveries d where d.message_id = m.id)
           returning 1)
         select count(*)::int as n from gone`,
        [settings.retentionDays],
      )
      return Number((rows[0] as { n?: number } | undefined)?.n ?? 0)
    },

    async publish(message) {
      await sql.begin(async (tx) => {
        await tx.unsafe(
          `with stored as (
             insert into ${s}.messages (id, topic, body) values ($1, $2, $3::jsonb)
             on conflict (id) do nothing
             returning id, topic)
           insert into ${s}.deliveries (message_id, topic, grp, key)
           select stored.id, stored.topic, sub.grp, $4::text
           from stored join ${s}.subscriptions sub on sub.topic = stored.topic`,
          [message.id, message.topic, JSON.stringify(message), message.key ?? null],
        )
        // delivered on commit only
        await tx.unsafe('select pg_notify($1, $2)', [channel, message.topic])
      })
    },

    async subscribe({ topic, group, prefetch, ordered }, handler): Promise<BrokerSubscription> {
      await sql.unsafe(
        `insert into ${s}.subscriptions (topic, grp) values ($1, $2) on conflict do nothing`,
        [topic, group],
      )
      const limit = Math.max(1, prefetch)
      const running = new Set<Promise<void>>()
      let stopped = false
      let woken: (() => void) | undefined
      const signal = () => woken?.()
      let set = waiters.get(topic)
      if (!set) {
        set = new Set()
        waiters.set(topic, set)
      }
      set.add(signal)

      // an ordered subscription takes only the oldest live delivery of each key
      const headOfKey = ordered
        ? `
               and (key is null or not exists (
                 select 1 from ${s}.deliveries e
                 where e.topic = $1 and e.grp = $2 and e.key = deliveries.key
                   and e.dead_at is null and e.id < deliveries.id))`
        : ''
      const claim = async (n: number): Promise<Row[]> => {
        const rows = await sql.unsafe(
          // the picked rows are a materialized CTE: as an `in (subquery)` Postgres may run the
          // subquery more than once, and with skip locked each run picks other rows, so one claim
          // could take more than `limit` deliveries and break prefetch.
          // A lease that ran out (its instance crashed) counts as a failed attempt.
          `with picked as materialized (
             select id from ${s}.deliveries
             where topic = $1 and grp = $2 and dead_at is null
               and available_at <= clock_timestamp()
               and (locked_until is null or locked_until < clock_timestamp())${headOfKey}
             order by available_at, id
             limit $3
             for update skip locked)
           update ${s}.deliveries d set locked_until = clock_timestamp() + make_interval(secs => $4),
             attempt = case when d.locked_until is null then d.attempt else d.attempt + 1 end
           from picked, ${s}.messages m
           where d.id = picked.id and m.id = d.message_id
           returning d.id::text as delivery, d.attempt, m.body`,
          [topic, group, n, settings.leaseSeconds],
        )
        return rows as Row[]
      }

      const handle = async (row: Row) => {
        let outcome: BrokerOutcome
        try {
          const delivery: BrokerDelivery = {
            message: parse(row.body),
            attempt: Number(row.attempt),
          }
          outcome = await handler(delivery)
        } catch {
          outcome = { type: 'retry', delayMs: 1000 }
        }
        try {
          await settle(row, outcome)
        } catch {
          // the lease expires and the delivery is claimed again: at least once holds
        }
      }

      const loop = (async () => {
        while (!stopped) {
          const free = limit - running.size
          let claimed: Row[] = []
          if (free > 0) {
            try {
              claimed = await claim(free)
            } catch {
              claimed = []
            }
          }
          for (const row of claimed) {
            const work = handle(row).finally(() => {
              running.delete(work)
              signal()
            })
            running.add(work)
          }
          if (stopped) break
          // more may be waiting: look again at once when this batch was full
          if (claimed.length > 0 && claimed.length === free) continue
          await new Promise<void>((resolve) => {
            const timer = setTimeout(done, settings.pollMs)
            function done() {
              clearTimeout(timer)
              woken = undefined
              resolve()
            }
            woken = done
          })
        }
      })()

      const handleStop = {
        async stop() {
          stopped = true
          signal()
          set?.delete(signal)
          await loop
          while (running.size > 0) await Promise.allSettled([...running])
          loops.delete(handleStop)
        },
      }
      loops.add(handleStop)
      return { close: () => handleStop.stop() }
    },

    async ping() {
      await sql`select 1`
    },

    async backlog({ topic, group }) {
      const rows = await sql.unsafe(
        `select count(*)::int as n,
           (extract(epoch from min(m.published_at)) * 1000)::float8 as oldest
         from ${s}.deliveries d join ${s}.messages m on m.id = d.message_id
         where d.topic = $1 and d.grp = $2 and d.dead_at is null`,
        [topic, group],
      )
      const row = rows[0] as { n?: number; oldest?: number | null } | undefined
      return {
        pending: Number(row?.n ?? 0),
        oldestAt: row?.oldest == null ? null : new Date(Number(row.oldest)),
      }
    },

    async replay({ topic, since }, handler) {
      // pages in publish order: (published_at, id) is the key, so equal times never repeat or skip
      let after: { at: string; id: string } | undefined
      let count = 0
      for (;;) {
        const rows = (await sql.unsafe(
          `select id, body, published_at::text as at from ${s}.messages
           where topic = $1 and ($2::timestamptz is null or published_at >= $2::timestamptz)
             and ($3::timestamptz is null or (published_at, id) > ($3::timestamptz, $4::text))
           order by published_at, id limit 500`,
          [topic, since?.toISOString() ?? null, after?.at ?? null, after?.id ?? ''],
        )) as { id: string; body: unknown; at: string }[]
        for (const row of rows) {
          const body = typeof row.body === 'string' ? JSON.parse(row.body) : row.body
          await handler(body as BrokerMessage)
          count++
        }
        const last = rows.at(-1)
        if (!last || rows.length < 500) return count
        after = { at: last.at, id: last.id }
      }
    },

    deadLetters: {
      async list(options = {}) {
        const rows = await sql.unsafe(
          `select d.id::text as id, d.grp, d.attempt, d.reason, d.dead_at, m.body
           from ${s}.deliveries d join ${s}.messages m on m.id = d.message_id
           where d.dead_at is not null${groupFilter(options.group, 2)}
           order by d.dead_at desc, d.id desc limit $1`,
          options.group === undefined
            ? [options.limit ?? 100]
            : [options.limit ?? 100, options.group],
        )
        return (rows as Record<string, unknown>[]).map(letterOf)
      },
      async count(options = {}) {
        const rows = await sql.unsafe(
          `select count(*)::int as n from ${s}.deliveries d
           where d.dead_at is not null${groupFilter(options.group, 1)}`,
          options.group === undefined ? [] : [options.group],
        )
        return Number((rows[0] as { n?: number } | undefined)?.n ?? 0)
      },
      async retry(id) {
        if (!/^\d+$/.test(id)) return false
        const rows = await sql.unsafe(
          `update ${s}.deliveries set dead_at = null, reason = null, attempt = 1,
             available_at = clock_timestamp(), locked_until = null
           where id = $1 and dead_at is not null returning topic`,
          [id],
        )
        const topic = (rows[0] as { topic?: string } | undefined)?.topic
        if (!topic) return false
        await sql.unsafe('select pg_notify($1, $2)', [channel, topic])
        return true
      },
      async discard(id) {
        if (!/^\d+$/.test(id)) return false
        const rows = await sql.unsafe(
          `delete from ${s}.deliveries where id = $1 and dead_at is not null returning id`,
          [id],
        )
        return rows.length > 0
      },
    },
  }
}
