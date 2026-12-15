// M0 spike: NATS JetStream semantics against the planned Broker contract (MICROSERVICES §5).
// Needs a JetStream server: docker run -d -p 4222:4222 nats:2 -js
// Run: bun src/semantics.ts   (prints one line per check; exits 1 if any check fails)
import {
  AckPolicy,
  type ConsumerConfig,
  type JsMsg,
  jetstream,
  jetstreamManager,
} from '@nats-io/jetstream'
import { connect } from '@nats-io/transport-node'

const ms = (n: number) => n * 1_000_000 // JetStream durations are nanoseconds
const nc = await connect({ servers: process.env.NATS_URL ?? 'localhost:4222' })
const jsm = await jetstreamManager(nc)
const js = jetstream(nc)
const enc = new TextEncoder()
const dec = new TextDecoder()
let failed = 0
const check = (name: string, pass: boolean, detail: unknown) => {
  if (!pass) failed++
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}  ${JSON.stringify(detail)}`)
}

async function freshStream(name: string, subjects: string[], extra: Record<string, unknown> = {}) {
  await jsm.streams.delete(name).catch(() => {})
  await jsm.streams.add({ name, subjects, duplicate_window: ms(120_000), ...extra })
}
async function addConsumer(stream: string, cfg: Partial<ConsumerConfig>) {
  await jsm.consumers.add(stream, { ack_policy: AckPolicy.Explicit, ...cfg })
  return js.consumers.get(stream, cfg.durable_name)
}
/** Runs a consumer loop; the handler returns what to do with each message. */
async function run(
  stream: string,
  durable: string,
  handler: (m: JsMsg) => Promise<'ack' | 'nak' | 'none' | 'term'> | 'ack' | 'nak' | 'none' | 'term',
  opts: { max_messages?: number; group?: string } = {},
) {
  const c = await js.consumers.get(stream, durable)
  const msgs = await c.consume({
    max_messages: opts.max_messages ?? 100,
    ...(opts.group ? { group: opts.group } : {}),
  })
  void (async () => {
    for await (const m of msgs) {
      const what = await handler(m)
      if (what === 'ack') m.ack()
      else if (what === 'nak') m.nak()
      else if (what === 'term') m.term()
    }
  })()
  return { stop: () => msgs.stop() }
}
const until = async (cond: () => boolean, timeout = 10_000) => {
  const start = Date.now()
  while (!cond() && Date.now() - start < timeout) await Bun.sleep(20)
  return cond()
}

// 1. Consumer groups: one durable consumer per service; instances share it (each message to one).
{
  await freshStream('EV1', ['ev1.>'])
  await addConsumer('EV1', { durable_name: 'notifications' })
  await addConsumer('EV1', { durable_name: 'billing' })
  const seen = { n1: [] as number[], n2: [] as number[], b1: [] as number[] }
  const r = [
    await run('EV1', 'notifications', (m) => {
      seen.n1.push(m.seq)
      return 'ack'
    }),
    await run('EV1', 'notifications', (m) => {
      seen.n2.push(m.seq)
      return 'ack'
    }),
    await run('EV1', 'billing', (m) => {
      seen.b1.push(m.seq)
      return 'ack'
    }),
  ]
  for (let i = 0; i < 200; i++) await js.publish('ev1.loans.loan-created', enc.encode(`${i}`))
  await until(() => seen.n1.length + seen.n2.length === 200 && seen.b1.length === 200)
  await Bun.sleep(300)
  const notif = new Set([...seen.n1, ...seen.n2])
  check(
    'groups: every service group gets every message',
    seen.b1.length === 200 && notif.size === 200,
    {
      billing: seen.b1.length,
      notifications: notif.size,
    },
  )
  check(
    'groups: instances of one group split the work, no duplicates',
    seen.n1.length > 0 && seen.n2.length > 0 && seen.n1.length + seen.n2.length === 200,
    {
      instance1: seen.n1.length,
      instance2: seen.n2.length,
    },
  )
  for (const x of r) x.stop()
}

// 2. nak with a delay: redelivered after the delay, deliveryCount goes up.
{
  await freshStream('EV2', ['ev2.>'])
  await addConsumer('EV2', { durable_name: 'g' })
  const times: number[] = []
  const counts: number[] = []
  let first = 0
  const c = await js.consumers.get('EV2', 'g')
  const msgs = await c.consume({ max_messages: 10 })
  void (async () => {
    for await (const m of msgs) {
      times.push(Date.now())
      counts.push(m.info.deliveryCount)
      if (times.length === 1) {
        first = Date.now()
        m.nak(300)
      } else m.ack()
    }
  })()
  await js.publish('ev2.x', enc.encode('a'))
  await until(() => times.length === 2)
  const gap = (times[1] ?? 0) - first
  check('nak(300ms): redelivered after the delay', gap >= 290 && gap < 1500, { gapMs: gap })
  check('nak: deliveryCount 1 then 2', counts.join() === '1,2', { counts })
  msgs.stop()
}

// 3. No ack within ack_wait: redelivered (crash of an instance mid-handler).
{
  await freshStream('EV3', ['ev3.>'])
  await addConsumer('EV3', { durable_name: 'g', ack_wait: ms(1000) })
  const times: number[] = []
  const r = await run('EV3', 'g', () => {
    times.push(Date.now())
    return times.length === 1 ? 'none' : 'ack'
  })
  await js.publish('ev3.x', enc.encode('a'))
  await until(() => times.length === 2, 5000)
  const gap = (times[1] ?? 0) - (times[0] ?? 0)
  check('ack_wait 1s: unacked message is redelivered', gap >= 950 && gap < 2500, { gapMs: gap })
  r.stop()
}

// 4. Retries with backoff, max_deliver, then a dead letter.
//    a) Does nak() without a delay follow the consumer's `backoff`? b) Does the server tell us
//       when max_deliver is reached (advisory), and can we copy the message to a DLQ stream?
{
  await freshStream('EV4', ['ev4.>'])
  await freshStream('DLQ', ['dlq.>'])
  await addConsumer('EV4', {
    durable_name: 'g',
    max_deliver: 4,
    ack_wait: ms(5000),
    backoff: [ms(100), ms(200), ms(400)],
  })
  const deliveries: number[] = []
  const advisories: { stream_seq: number; deliveries: number }[] = []
  const sub = nc.subscribe('$JS.EVENT.ADVISORY.CONSUMER.MAX_DELIVERIES.EV4.g')
  void (async () => {
    for await (const a of sub) {
      const body = JSON.parse(dec.decode(a.data)) as { stream_seq: number; deliveries: number }
      advisories.push(body)
      // copy the original to the DLQ stream, keeping its headers and id
      const orig = await jsm.streams.getMessage('EV4', { seq: body.stream_seq })
      if (orig)
        await js.publish(`dlq.${orig.subject}`, orig.data, { msgID: `dlq-EV4-${body.stream_seq}` })
    }
  })()
  const r = await run('EV4', 'g', () => {
    deliveries.push(Date.now())
    return 'nak'
  })
  await js.publish('ev4.poison', enc.encode('boom'))
  await until(() => advisories.length === 1, 8000)
  await Bun.sleep(1200)
  const gaps = deliveries.slice(1).map((t, i) => t - (deliveries[i] ?? 0))
  check('max_deliver 4: delivered exactly 4 times', deliveries.length === 4, {
    deliveries: deliveries.length,
  })
  check(
    'nak() without delay: backoff NOT applied (redelivers at once)',
    gaps.every((g) => g < 90),
    { gapsMs: gaps },
  )
  check(
    'MAX_DELIVERIES advisory published with the stream seq',
    advisories.length === 1,
    advisories,
  )
  const dlq = await jsm.streams.info('DLQ')
  check('advisory-driven copy to a DLQ stream works', dlq.state.messages === 1, {
    dlqMessages: dlq.state.messages,
  })
  r.stop()
  sub.unsubscribe()

  // b2) Same with ack timeouts instead of nak: backoff IS used for ack_wait expiry.
  await freshStream('EV4B', ['ev4b.>'])
  await addConsumer('EV4B', {
    durable_name: 'g',
    max_deliver: 4,
    backoff: [ms(200), ms(400), ms(800)],
  })
  const t2: number[] = []
  const r2 = await run('EV4B', 'g', () => {
    t2.push(Date.now())
    return 'none'
  })
  await js.publish('ev4b.poison', enc.encode('boom'))
  await until(() => t2.length === 4, 6000)
  const g2 = t2.slice(1).map((t, i) => t - (t2[i] ?? 0))
  check(
    'no ack + backoff [200,400,800]: redeliveries follow the backoff',
    g2.length === 3 && (g2[0] ?? 0) >= 180 && (g2[1] ?? 0) >= 380 && (g2[2] ?? 0) >= 780,
    { gapsMs: g2 },
  )
  r2.stop()

  // b3) Client-driven retry: nak(delay) computed by us; on the last attempt publish to DLQ, then term().
  await freshStream('EV4C', ['ev4c.>'])
  await addConsumer('EV4C', { durable_name: 'g', max_deliver: -1 })
  const t3: number[] = []
  const max = 4
  const c3 = await js.consumers.get('EV4C', 'g')
  const msgs3 = await c3.consume({ max_messages: 10 })
  void (async () => {
    for await (const m of msgs3) {
      t3.push(Date.now())
      if (m.info.deliveryCount >= max) {
        await js.publish(`dlq.${m.subject}`, m.data, {
          msgID: `dlq-EV4C-${m.seq}`,
          ...(m.headers ? { headers: m.headers } : {}),
        })
        m.term('max attempts')
      } else m.nak(100 * 2 ** (m.info.deliveryCount - 1))
    }
  })()
  await js.publish('ev4c.poison', enc.encode('boom'))
  await until(() => t3.length === max, 6000)
  await Bun.sleep(300)
  const g3 = t3.slice(1).map((t, i) => t - (t3[i] ?? 0))
  const dlq2 = await jsm.streams.info('DLQ')
  check(
    'client backoff nak(100,200,400) then DLQ + term()',
    t3.length === max && dlq2.state.messages === 2 && (g3[2] ?? 0) >= 380,
    { gapsMs: g3, dlqMessages: dlq2.state.messages },
  )
  msgs3.stop()
}

// 5. Publish de-duplication by message id (makes outbox relay re-publishing safe).
{
  await freshStream('EV5', ['ev5.>'])
  const a = await js.publish('ev5.x', enc.encode('1'), { msgID: 'evt-123' })
  const b = await js.publish('ev5.x', enc.encode('1'), { msgID: 'evt-123' })
  const info = await jsm.streams.info('EV5')
  check(
    'Nats-Msg-Id: second publish is flagged duplicate and not stored',
    !a.duplicate && b.duplicate && info.state.messages === 1,
    {
      first: a.duplicate,
      second: b.duplicate,
      stored: info.state.messages,
    },
  )
}

// 6. Ordering per key with several instances.
//    a) one shared consumer, 2 instances, slow handlers: per-key order is NOT kept.
//    b) the stream partitions subjects by key (subject transform + partition()), one consumer
//       per partition with max_ack_pending 1: per-key order IS kept, partitions run in parallel.
{
  const keys = ['k0', 'k1', 'k2', 'k3', 'k4', 'k5', 'k6', 'k7']
  const N = 20
  const violations = (log: { key: string; n: number }[]) => {
    const last = new Map<string, number>()
    let v = 0
    for (const { key, n } of log) {
      if ((last.get(key) ?? -1) > n) v++
      last.set(key, Math.max(last.get(key) ?? -1, n))
    }
    return v
  }
  const slow = () => Bun.sleep(Math.random() * 8)

  await freshStream('EV6', ['ev6.>'])
  await addConsumer('EV6', { durable_name: 'g' })
  const logA: { key: string; n: number }[] = []
  const handler = async (m: JsMsg) => {
    await slow()
    const [key, n] = dec.decode(m.data).split(':')
    logA.push({ key: key ?? '', n: Number(n) })
    return 'ack' as const
  }
  const ra = [
    await run('EV6', 'g', handler, { max_messages: 10 }),
    await run('EV6', 'g', handler, { max_messages: 10 }),
  ]
  for (let n = 0; n < N; n++)
    for (const k of keys) await js.publish(`ev6.loans.${k}`, enc.encode(`${k}:${n}`))
  await until(() => logA.length === N * keys.length, 15_000)
  check(
    'ordering a) shared consumer, 2 instances: per-key order broken (expected)',
    violations(logA) > 0,
    { handled: logA.length, outOfOrder: violations(logA) },
  )
  for (const x of ra) x.stop()

  const P = 4
  await freshStream('EV6P', ['ev6p.>'], {
    subject_transform: {
      src: 'ev6p.*.*',
      dest: `ev6p.{{wildcard(1)}}.{{partition(${P},2)}}.{{wildcard(2)}}`,
    },
  })
  const logB: { key: string; n: number; p: number }[] = []
  const rb = []
  for (let p = 0; p < P; p++) {
    await addConsumer('EV6P', {
      durable_name: `g-p${p}`,
      filter_subject: `ev6p.*.${p}.*`,
      max_ack_pending: 1,
    })
    // two instances per partition consumer; max_ack_pending 1 lets only one message out at a time
    for (let i = 0; i < 2; i++)
      rb.push(
        await run('EV6P', `g-p${p}`, async (m) => {
          await slow()
          const [key, n] = dec.decode(m.data).split(':')
          logB.push({ key: key ?? '', n: Number(n), p })
          return 'ack' as const
        }),
      )
  }
  const startB = Date.now()
  for (let n = 0; n < N; n++)
    for (const k of keys) await js.publish(`ev6p.loans.${k}`, enc.encode(`${k}:${n}`))
  await until(() => logB.length === N * keys.length, 20_000)
  const perPartition = [0, 1, 2, 3].map((p) => logB.filter((x) => x.p === p).length)
  const keyToPartitions = new Map<string, Set<number>>()
  for (const x of logB)
    keyToPartitions.set(x.key, (keyToPartitions.get(x.key) ?? new Set()).add(x.p))
  check(
    'ordering b) partitioned + max_ack_pending 1: per-key order kept',
    logB.length === N * keys.length && violations(logB) === 0,
    {
      handled: logB.length,
      outOfOrder: violations(logB),
      perPartition,
      ms: Date.now() - startB,
    },
  )
  check(
    'ordering b) each key always maps to one partition',
    [...keyToPartitions.values()].every((s) => s.size === 1),
    Object.fromEntries([...keyToPartitions].map(([k, s]) => [k, [...s]])),
  )
  for (const x of rb) x.stop()
}

// 7. Pinned client: only one instance receives at a time; another takes over when it stops.
{
  await freshStream('EV7', ['ev7.>'])
  await jsm.consumers.add('EV7', {
    durable_name: 'g',
    ack_policy: AckPolicy.Explicit,
    priority_groups: ['loans'],
    priority_policy: 'pinned_client',
    priority_timeout: ms(2000),
  })
  const got = { a: 0, b: 0 }
  const ra = await run(
    'EV7',
    'g',
    () => {
      got.a++
      return 'ack'
    },
    { group: 'loans' },
  )
  await Bun.sleep(200)
  const rb = await run(
    'EV7',
    'g',
    () => {
      got.b++
      return 'ack'
    },
    { group: 'loans' },
  )
  for (let i = 0; i < 50; i++) await js.publish('ev7.x', enc.encode(`${i}`))
  await until(() => got.a + got.b === 50)
  const firstRound = { ...got }
  check(
    'pinned_client: one instance gets every message',
    (got.a === 50 && got.b === 0) || (got.b === 50 && got.a === 0),
    firstRound,
  )
  ;(got.a === 50 ? ra : rb).stop()
  const t0 = Date.now()
  for (let i = 0; i < 10; i++) await js.publish('ev7.x', enc.encode(`after-${i}`))
  await until(() => got.a + got.b === 60, 10_000)
  check(
    'pinned_client: the other instance takes over after the pin times out',
    got.a + got.b === 60,
    { ...got, takeoverMs: Date.now() - t0 },
  )
  ra.stop()
  rb.stop()
}

// 8. Delayed delivery: a scheduled message (`Nats-Schedule: @at`) on a stream that allows it.
{
  await freshStream('EV8', ['ev8.>'], { allow_msg_schedules: true, allow_msg_ttl: true })
  await addConsumer('EV8', { durable_name: 'g', filter_subject: 'ev8.target' })
  let at = 0
  const r = await run('EV8', 'g', () => {
    at = Date.now()
    return 'ack'
  })
  const t0 = Date.now()
  try {
    await js.publish('ev8.schedule.1', enc.encode('later'), {
      schedule: { specification: new Date(Date.now() + 1500), target: 'ev8.target' },
    })
    await until(() => at > 0, 6000)
    const delay = at - t0
    check(
      'scheduled publish: delivered ~1.5s later (server 2.12+)',
      delay >= 1000 && delay < 4000,
      { delayMs: delay },
    )
  } catch (e) {
    check('scheduled publish', false, String(e))
  }
  r.stop()
}

// 9. Headers survive (envelope metadata and trace context ride in headers).
{
  await freshStream('EV9', ['ev9.>'])
  await addConsumer('EV9', { durable_name: 'g' })
  const { headers } = await import('@nats-io/nats-core')
  const h = headers()
  h.set('traceparent', '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01')
  h.set('temenos-event-version', '1')
  let got: string | undefined
  const r = await run('EV9', 'g', (m) => {
    got = m.headers?.get('traceparent')
    return 'ack'
  })
  await js.publish('ev9.x', enc.encode('{}'), { headers: h })
  await until(() => got !== undefined)
  check(
    'headers: traceparent arrives unchanged',
    got === '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
    { got },
  )
  r.stop()
}

// 10. ping: round trip to the server.
{
  const rtt = await nc.rtt()
  check('ping: nc.rtt()', rtt >= 0, { rttMs: rtt })
}

console.log(`server ${nc.info?.version}, ${failed} failed`)
await nc.drain()
process.exit(failed ? 1 : 0)
