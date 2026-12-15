// Three minimal brokers behind one tiny interface, so one benchmark can drive them all.
// Not the real Broker contract: just publish, and subscribe(topic, group, handler).
import { AckPolicy, jetstream, jetstreamManager } from '@nats-io/jetstream'
import { connect } from '@nats-io/transport-node'
import { PgBoss } from 'pg-boss'
import postgres from 'postgres'

export type Handler = (payload: { n: number; at: number }) => void | Promise<void>
export interface BenchBroker {
  name: string
  setup(topic: string, groups: string[]): Promise<void>
  publish(topic: string, payload: { n: number; at: number }): Promise<void>
  /** optional: many messages in one statement (what an outbox relay would do) */
  publishMany?(topic: string, payloads: { n: number; at: number }[]): Promise<void>
  /** one call = one instance of the group */
  subscribe(topic: string, group: string, handler: Handler): Promise<void>
  close(): Promise<void>
}

export const PG_URL =
  process.env.PG_URL ?? 'postgres://temenos:temenos@localhost:15429/spike_broker'

/**
 * A table broker: one row per message, one delivery row per subscribed group, claimed with
 * FOR UPDATE SKIP LOCKED, woken by LISTEN/NOTIFY (poll every second as a backstop).
 */
export function tableBroker(opts: { batch?: number } = {}): BenchBroker {
  const batch = opts.batch ?? 50
  const sql = postgres(PG_URL, { max: 20, onnotice: () => {} })
  const listeners: ReturnType<typeof postgres>[] = []
  let closed = false
  return {
    name: `table(batch ${batch})`,
    async setup(topic, groups) {
      await sql.unsafe(`
        drop table if exists broker_deliveries, broker_messages, broker_subscriptions;
        create table broker_messages (id bigserial primary key, topic text not null, payload jsonb not null,
          created_at timestamptz not null default now());
        create table broker_subscriptions (topic text not null, grp text not null, primary key (topic, grp));
        create table broker_deliveries (id bigserial primary key, message_id bigint not null references broker_messages(id),
          grp text not null, attempts int not null default 0, visible_at timestamptz not null default now());
        create index broker_deliveries_claim on broker_deliveries (grp, visible_at, id);
      `)
      for (const g of groups) await sql`insert into broker_subscriptions values (${topic}, ${g})`
    },
    async publish(topic, payload) {
      await sql`
        with m as (insert into broker_messages (topic, payload) values (${topic}, ${sql.json(payload)}) returning id),
        d as (insert into broker_deliveries (message_id, grp)
              select m.id, s.grp from m, broker_subscriptions s where s.topic = ${topic} returning grp)
        select pg_notify('broker_' || grp, '') from d`
    },
    async publishMany(topic, payloads) {
      await sql`
        with m as (insert into broker_messages (topic, payload)
                   select ${topic}, p from jsonb_array_elements(${sql.json(payloads)}) as p returning id),
        d as (insert into broker_deliveries (message_id, grp)
              select m.id, s.grp from m, broker_subscriptions s where s.topic = ${topic} returning grp)
        select pg_notify('broker_' || grp, '') from (select distinct grp from d) g`
    },
    async subscribe(_topic, group, handler) {
      const listener = postgres(PG_URL, { max: 1, onnotice: () => {} })
      listeners.push(listener)
      let wake: (() => void) | undefined
      await listener.listen(`broker_${group}`, () => wake?.())
      void (async () => {
        while (!closed) {
          const rows = await sql<{ id: string; payload: { n: number; at: number } }[]>`
            with c as (
              select id from broker_deliveries where grp = ${group} and visible_at <= now()
              order by id limit ${batch} for update skip locked)
            update broker_deliveries d set visible_at = now() + interval '30 seconds', attempts = d.attempts + 1
            from c, broker_messages m where d.id = c.id and m.id = d.message_id
            returning d.id, m.payload`.catch(() => [])
          if (rows.length === 0) {
            await new Promise<void>((r) => {
              wake = r
              setTimeout(r, 1000)
            })
            continue
          }
          for (const r of rows) await handler(r.payload)
          await sql`delete from broker_deliveries where id in ${sql(rows.map((r) => r.id))}`.catch(
            () => {},
          )
        }
      })()
    },
    async close() {
      closed = true
      await Bun.sleep(1100)
      await Promise.all(listeners.map((l) => l.end()))
      await sql.end()
    },
  }
}

/** pg-boss 12 publish/subscribe: one queue per group, LISTEN/NOTIFY on, burst fetching. */
export function pgBossBroker(opts: { batch?: number } = {}): BenchBroker {
  const batch = opts.batch ?? 50
  const bosses: PgBoss[] = []
  const make = async () => {
    const b = new PgBoss({
      connectionString: PG_URL,
      schema: 'spike_boss',
      useListenNotify: true,
      max: 10,
    })
    b.on('error', () => {})
    await b.start()
    bosses.push(b)
    return b
  }
  let pub: PgBoss | undefined
  return {
    name: `pg-boss(batch ${batch})`,
    async setup(topic, groups) {
      const sql = postgres(PG_URL, { max: 1, onnotice: () => {} })
      await sql`drop schema if exists spike_boss cascade`
      await sql.end()
      pub = await make()
      for (const g of groups) {
        await pub.createQueue(g, { notify: true })
        await pub.subscribe(topic, g)
      }
    },
    async publish(topic, payload) {
      await pub?.publish(topic, payload)
    },
    async subscribe(_topic, group, handler) {
      const b = await make()
      await b.work<{ n: number; at: number }>(
        group,
        { batchSize: batch, burstWhenBatchFull: true, pollingIntervalSeconds: 0.5 },
        async (jobs) => {
          for (const j of jobs) await handler(j.data)
        },
      )
    },
    async close() {
      await Promise.all(bosses.map((b) => b.stop({ graceful: false })))
    },
  }
}

/** NATS JetStream baseline: one durable consumer per group. */
export function natsBroker(): BenchBroker {
  let nc: Awaited<ReturnType<typeof connect>> | undefined
  const stops: (() => void)[] = []
  return {
    name: 'nats jetstream',
    async setup(topic, groups) {
      nc = await connect({ servers: process.env.NATS_URL ?? 'localhost:4222' })
      const jsm = await jetstreamManager(nc)
      await jsm.streams.delete('BENCH').catch(() => {})
      await jsm.streams.add({ name: 'BENCH', subjects: [`${topic}.>`, topic] })
      for (const g of groups)
        await jsm.consumers.add('BENCH', { durable_name: g, ack_policy: AckPolicy.Explicit })
    },
    async publish(topic, payload) {
      if (!nc) throw new Error('setup first')
      await jetstream(nc).publish(topic, JSON.stringify(payload))
    },
    async subscribe(_topic, group, handler) {
      if (!nc) throw new Error('setup first')
      const c = await jetstream(nc).consumers.get('BENCH', group)
      const msgs = await c.consume({ max_messages: 200 })
      stops.push(() => msgs.stop())
      void (async () => {
        for await (const m of msgs) {
          await handler(m.json())
          m.ack()
        }
      })()
    },
    async close() {
      for (const s of stops) s()
      await nc?.drain()
    },
  }
}
