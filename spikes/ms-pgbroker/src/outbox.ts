// M0 spike: outbox relay design. Postgres outbox -> NATS JetStream.
// Questions: polling vs LISTEN/NOTIFY (publish latency), behaviour when the broker is down,
// a crash between publish and "mark sent", rollbacks, and two relays at once (ordering).
// Run: bun src/outbox.ts   (needs Postgres from the repo compose and a NATS container named `nats`)
import { AckPolicy, jetstream, jetstreamManager } from '@nats-io/jetstream'
import { connect } from '@nats-io/transport-node'
import postgres from 'postgres'
import { PG_URL } from './brokers'

const sql = postgres(PG_URL, { max: 20, onnotice: () => {} })
const nc = await connect({
  servers: 'localhost:4222',
  maxReconnectAttempts: -1,
  reconnectTimeWait: 250,
})
const jsm = await jetstreamManager(nc)
const js = jetstream(nc, { timeout: 2000 })
let failed = 0
const check = (name: string, pass: boolean, detail: unknown) => {
  if (!pass) failed++
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}  ${JSON.stringify(detail)}`)
}
const pct = (xs: number[], p: number) =>
  [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))]

async function reset() {
  await sql.unsafe(`
    drop table if exists outbox, loans, books;
    create table books (id text primary key, version int not null default 0);
    create table loans (id bigserial primary key, book_id text not null);
    create table outbox (id bigserial primary key, msg_id uuid not null default gen_random_uuid(),
      topic text not null, key text not null, payload jsonb not null,
      created_at timestamptz not null default clock_timestamp(), published_at timestamptz);
    create index outbox_pending on outbox (id) where published_at is null;
  `)
  await jsm.streams.delete('OUTBOX').catch(() => {})
  await jsm.streams.add({ name: 'OUTBOX', subjects: ['outbox.>'], duplicate_window: 120 * 1e9 })
  await jsm.consumers.add('OUTBOX', { durable_name: 'probe', ack_policy: AckPolicy.Explicit })
}

/** What `emit()` inside `transaction()` would do: the outbox row commits with the business row. */
async function createLoan(
  bookId: string,
  opts: { rollback?: boolean; notify?: boolean; lockKey?: boolean } = {},
) {
  await sql
    .begin(async (tx) => {
      // a real handler changes the aggregate (here: the book), which serializes writers per key
      if (opts.lockKey)
        await tx`insert into books (id) values (${bookId}) on conflict (id) do update set version = books.version + 1`
      const [loan] = await tx`insert into loans (book_id) values (${bookId}) returning id`
      await tx`insert into outbox (topic, key, payload)
               values ('outbox.loans.loan-created', ${bookId}, ${tx.json({ loanId: String(loan?.id), bookId, at: Date.now() })})`
      // NOTIFY is transactional: delivered only on commit, never on rollback
      if (opts.notify) await tx`select pg_notify('outbox', '')`
      if (opts.rollback) throw new Error('rollback')
    })
    .catch((e: Error) => {
      if (e.message !== 'rollback') throw e
    })
}

interface Relay {
  stop(): Promise<void>
  published: number
  errors: number
}
/** One relay loop. Claims pending rows with SKIP LOCKED, publishes with Nats-Msg-Id, marks sent. */
function startRelay(opts: {
  mode: 'poll' | 'notify'
  pollMs: number
  crashAfterPublishOnce?: boolean
  leaderLock?: boolean
}): Relay {
  let running = true
  let wake: (() => void) | undefined
  let crashArmed = opts.crashAfterPublishOnce ?? false
  const state: Relay = { published: 0, errors: 0, stop: async () => {} }
  const listener = postgres(PG_URL, { max: 1, onnotice: () => {} })
  const ready =
    opts.mode === 'notify' ? listener.listen('outbox', () => wake?.()) : Promise.resolve()
  const loop = (async () => {
    await ready
    while (running) {
      let claimed = 0
      try {
        await sql.begin(async (tx) => {
          if (opts.leaderLock) {
            const [l] = await tx`select pg_try_advisory_xact_lock(42) as ok`
            if (!l?.ok) return
          }
          const rows = await tx<{ id: string; msg_id: string; topic: string; payload: unknown }[]>`
            select id, msg_id, topic, payload from outbox where published_at is null
            order by id limit 100 for update skip locked`
          claimed = rows.length
          for (const r of rows) {
            await js.publish(r.topic, JSON.stringify(r.payload), { msgID: r.msg_id })
            state.published++
            if (crashArmed) {
              crashArmed = false
              throw new Error('crash after publish, before mark sent')
            }
          }
          if (rows.length)
            await tx`update outbox set published_at = now() where id in ${tx(rows.map((r) => r.id))}`
        })
      } catch {
        state.errors++
        claimed = 0
        await Bun.sleep(200) // broker down or crash: back off, rows stay pending
      }
      if (claimed === 100) continue // more waiting
      await new Promise<void>((r) => {
        wake = r
        setTimeout(r, opts.pollMs)
      })
    }
  })()
  state.stop = async () => {
    running = false
    wake?.()
    await loop
    await listener.end()
  }
  return state
}

/** Reads everything that reached the broker. */
async function brokerReceived() {
  const info = await jsm.streams.info('OUTBOX')
  return info.state.messages
}
async function arrivalLatencies(expected: number) {
  const c = await js.consumers.get('OUTBOX', 'probe')
  const lat: number[] = []
  const msgs = await c.consume({ max_messages: 500 })
  for await (const m of msgs) {
    const p = m.json<{ at: number }>()
    lat.push(Date.now() - p.at)
    m.ack()
    if (lat.length >= expected) break
  }
  return lat
}
const until = async (cond: () => Promise<boolean> | boolean, timeout = 30_000) => {
  const start = Date.now()
  while (!(await cond()) && Date.now() - start < timeout) await Bun.sleep(25)
  return cond()
}

// 1. Publish latency: commit -> arrival at the broker, 100 events/s for 5s.
for (const variant of [
  { mode: 'poll' as const, pollMs: 1000 },
  { mode: 'poll' as const, pollMs: 100 },
  { mode: 'notify' as const, pollMs: 5000 },
]) {
  await reset()
  const relay = startRelay(variant)
  await Bun.sleep(200)
  const total = 500
  const arrivals = arrivalLatencies(total)
  for (let i = 0; i < total; i++) {
    await createLoan(`b-${i % 10}`, { notify: variant.mode === 'notify' })
    await Bun.sleep(10)
  }
  const lat = await arrivals
  await relay.stop()
  const [{ idle }] =
    (await sql`select count(*)::int as idle from pg_stat_activity where datname = 'spike_broker'`) as unknown as [
      { idle: number },
    ]
  console.log(
    `INFO  relay ${variant.mode} ${variant.mode === 'poll' ? `${variant.pollMs}ms` : '(+5s poll backstop)'}: ` +
      `commit->broker ms p50 ${pct(lat, 50)} p95 ${pct(lat, 95)} p99 ${pct(lat, 99)} max ${Math.max(...lat)} (connections ${idle})`,
  )
}

// 2. Rollback: nothing is published.
{
  await reset()
  const relay = startRelay({ mode: 'notify', pollMs: 200 })
  for (let i = 0; i < 50; i++) await createLoan('b-r', { rollback: true, notify: true })
  await createLoan('b-ok', { notify: true })
  await until(async () => (await brokerReceived()) === 1, 5000)
  await Bun.sleep(500)
  check('rollback: no message for rolled-back work', (await brokerReceived()) === 1, {
    received: await brokerReceived(),
  })
  await relay.stop()
}

// 3. Broker down for 5s while the app keeps writing: nothing lost, nothing doubled, drains after.
{
  await reset()
  const relay = startRelay({ mode: 'notify', pollMs: 500 })
  const total = 600
  let pausedAt = 0
  let resumedAt = 0
  const writer = (async () => {
    for (let i = 0; i < total; i++) {
      await createLoan(`b-${i % 7}`, { notify: true })
      if (i === 100) {
        Bun.spawnSync(['sudo', 'docker', 'pause', 'nats'])
        pausedAt = Date.now()
      }
      if (i === 400) {
        Bun.spawnSync(['sudo', 'docker', 'unpause', 'nats'])
        resumedAt = Date.now()
      }
      await Bun.sleep(10)
    }
  })()
  await writer
  const drained = await until(async () => {
    const [r] = await sql`select count(*)::int as n from outbox where published_at is null`
    return r?.n === 0
  }, 60_000)
  const drainMs = Date.now() - resumedAt
  const received = await brokerReceived()
  check(
    'broker down (docker pause): every committed event reaches the broker once',
    drained && received === total,
    {
      outageMs: resumedAt - pausedAt,
      received,
      expected: total,
      relayErrors: relay.errors,
      drainedMsAfterResume: drainMs,
    },
  )
  await relay.stop()
}

// 4. Relay crashes after publishing but before marking sent: the retry re-publishes, and the
//    broker drops the duplicate by Nats-Msg-Id.
{
  await reset()
  const relay = startRelay({ mode: 'poll', pollMs: 100, crashAfterPublishOnce: true })
  for (let i = 0; i < 20; i++) await createLoan('b-c')
  await until(async () => {
    const [r] = await sql`select count(*)::int as n from outbox where published_at is null`
    return r?.n === 0
  })
  check(
    'crash between publish and mark-sent: broker keeps one copy (Nats-Msg-Id)',
    (await brokerReceived()) === 20,
    {
      publishCalls: relay.published,
      stored: await brokerReceived(),
    },
  )
  await relay.stop()
}

// 5. Two relays (two instances of the service) with 8 concurrent writers over 5 keys.
//    Per-key order needs both: writers serialized per key (the aggregate row is locked in the
//    transaction, as real handlers do) AND one active relay at a time (advisory-lock leader).
for (const c of [
  {
    leaderLock: false,
    lockKey: true,
    label: 'two relays, SKIP LOCKED only, per-key locked writes',
  },
  { leaderLock: true, lockKey: false, label: 'advisory-lock leader, unlocked concurrent writes' },
  { leaderLock: true, lockKey: true, label: 'advisory-lock leader, per-key locked writes' },
]) {
  await reset()
  const relays = [
    startRelay({ mode: 'poll', pollMs: 5, leaderLock: c.leaderLock }),
    startRelay({ mode: 'poll', pollMs: 5, leaderLock: c.leaderLock }),
  ]
  const total = 2000
  const t0 = Date.now()
  await Promise.all(
    Array.from({ length: 8 }, async (_, w) => {
      for (let i = w; i < total; i += 8) await createLoan(`k-${i % 5}`, { lockKey: c.lockKey })
    }),
  )
  await until(async () => (await brokerReceived()) === total, 60_000)
  const ms = Date.now() - t0
  // read the stream in order and check each key's outbox ids only go up
  const consumer = await js.consumers.get('OUTBOX', 'probe')
  const last = new Map<string, number>()
  let outOfOrder = 0
  let n = 0
  const msgs = await consumer.consume({ max_messages: 500 })
  for await (const m of msgs) {
    const p = m.json<{ loanId: string; bookId: string }>()
    const id = Number(p.loanId)
    if ((last.get(p.bookId) ?? 0) > id) outOfOrder++
    last.set(p.bookId, id)
    m.ack()
    if (++n >= total) break
  }
  const split = relays.map((r) => r.published)
  if (c.leaderLock && c.lockKey)
    check(`${c.label}: per-key order kept at the broker`, outOfOrder === 0, {
      outOfOrder,
      publishedBy: split,
      ms,
    })
  else
    console.log(
      `INFO  ${c.label}: out-of-order per key ${outOfOrder}/${total}, published by relay ${split.join(' / ')}, ${ms}ms`,
    )
  for (const r of relays) await r.stop()
}

console.log(`${failed} failed`)
await sql.end()
await nc.drain()
process.exit(failed ? 1 : 0)
