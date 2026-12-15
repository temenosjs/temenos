// M0 spike: Postgres broker throughput and latency, with NATS JetStream as a baseline.
// Scenario: one event topic, 3 subscribing services (groups), 2 instances each.
//   burst:  publish N events as fast as 16 concurrent publishers can, time until every group
//           has handled every event (deliveries/s), plus publish rate.
//   steady: publish R events/s for S seconds, latency from publish to handler (p50/p95/p99).
// Run: bun src/bench.ts [table|pgboss|nats] ...    (Postgres + NATS from the repo's compose / docker)
import { type BenchBroker, natsBroker, pgBossBroker, tableBroker } from './brokers'

const N = Number(process.env.N ?? 5000)
const RATE = Number(process.env.RATE ?? 200)
const SECONDS = Number(process.env.SECONDS ?? 10)
const GROUPS = ['notifications', 'billing', 'search']
const TOPIC = 'loans.loan-created'

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] ?? Number.NaN
}

async function scenario(make: () => BenchBroker) {
  // burst
  {
    const b = make()
    await b.setup(TOPIC, GROUPS)
    const handled = new Map<string, number>(GROUPS.map((g) => [g, 0]))
    for (const g of GROUPS)
      for (let i = 0; i < 2; i++)
        await b.subscribe(TOPIC, g, () => void handled.set(g, (handled.get(g) ?? 0) + 1))
    const t0 = performance.now()
    let next = 0
    await Promise.all(
      Array.from({ length: 16 }, async () => {
        while (next < N) {
          const n = next++
          await b.publish(TOPIC, { n, at: Date.now() })
        }
      }),
    )
    const tPub = performance.now() - t0
    const total = N * GROUPS.length
    const deadline = Date.now() + 120_000
    while ([...handled.values()].reduce((a, c) => a + c, 0) < total && Date.now() < deadline)
      await Bun.sleep(10)
    const tAll = performance.now() - t0
    const done = [...handled.values()].reduce((a, c) => a + c, 0)
    console.log(
      `${b.name.padEnd(20)} burst  ${N} events x ${GROUPS.length} groups: publish ${Math.round(N / (tPub / 1000))}/s, ` +
        `handled ${done}/${total} in ${(tAll / 1000).toFixed(2)}s = ${Math.round(done / (tAll / 1000))} deliveries/s`,
    )
    await b.close()
  }
  // burst, batched publish (100 per statement, 4 concurrent), if the broker has it
  if (make().publishMany) {
    const b = make()
    await b.setup(TOPIC, GROUPS)
    let done = 0
    for (const g of GROUPS)
      for (let i = 0; i < 2; i++) await b.subscribe(TOPIC, g, () => void done++)
    const t0 = performance.now()
    let next = 0
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        while (next < N) {
          const start = next
          next += 100
          const batch = Array.from({ length: Math.min(100, N - start) }, (_, k) => ({
            n: start + k,
            at: Date.now(),
          }))
          await b.publishMany?.(TOPIC, batch)
        }
      }),
    )
    const tPub = performance.now() - t0
    const total = N * GROUPS.length
    const deadline = Date.now() + 120_000
    while (done < total && Date.now() < deadline) await Bun.sleep(10)
    const tAll = performance.now() - t0
    console.log(
      `${b.name.padEnd(20)} burst  ${N} events, batched publish: publish ${Math.round(N / (tPub / 1000))}/s, ` +
        `handled ${done}/${total} in ${(tAll / 1000).toFixed(2)}s = ${Math.round(done / (tAll / 1000))} deliveries/s`,
    )
    await b.close()
  }
  // steady
  {
    const b = make()
    await b.setup(TOPIC, GROUPS)
    const lat: number[] = []
    for (const g of GROUPS)
      for (let i = 0; i < 2; i++)
        await b.subscribe(TOPIC, g, (p) => void lat.push(Date.now() - p.at))
    const total = RATE * SECONDS
    const interval = 1000 / RATE
    const t0 = Date.now()
    for (let n = 0; n < total; n++) {
      const due = t0 + n * interval
      const wait = due - Date.now()
      if (wait > 0) await Bun.sleep(wait)
      void b.publish(TOPIC, { n, at: Date.now() })
    }
    const deadline = Date.now() + 30_000
    while (lat.length < total * GROUPS.length && Date.now() < deadline) await Bun.sleep(10)
    console.log(
      `${b.name.padEnd(20)} steady ${RATE}/s for ${SECONDS}s: delivered ${lat.length}/${total * GROUPS.length}, ` +
        `latency ms p50 ${pct(lat, 50)} p95 ${pct(lat, 95)} p99 ${pct(lat, 99)} max ${Math.max(...lat)}`,
    )
    await b.close()
  }
}

const which = process.argv.slice(2)
const all: Record<string, () => BenchBroker> = {
  table: () => tableBroker(),
  pgboss: () => pgBossBroker(),
  nats: () => natsBroker(),
}
for (const name of which.length ? which : Object.keys(all)) {
  const make = all[name]
  if (make) await scenario(make)
}
process.exit(0)
