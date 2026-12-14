import { cache, cron } from 'temenos'

// The end-to-end fixture's logic (scripts/e2e.sh): state that must be shared across instances lives
// in the cache, so the checks can see whether two instances behind a proxy agree.
const instance = process.env.E2E_INSTANCE ?? String(process.pid)
let cronRuns = 0
let cronDoubles = 0

export const finesService = {
  instance: () => instance,
  cron: () => ({ runs: cronRuns, doubles: cronDoubles }),
  async create(memberId: string, amount: number) {
    // a shared sequence: a second run of the same request would take a new id
    const id = await cache.increment('e2e:fine-ids', { ttl: 3600 })
    return { id, memberId, amount }
  },
  served: () => cache.wrap('e2e:served', () => ({ instance, at: Date.now() }), { ttl: 120 }),
  async slow(ms: number) {
    await Bun.sleep(ms)
    return { slept: ms }
  },
}

// Asked for every second; the Postgres lock lets one instance run an occurrence and holds it a few
// seconds past it (clock skew), so runs are seconds apart. A second instance running the same
// occurrence would count the same second twice.
export const finesTick = cron('e2e-tick', '* * * * * *', async () => {
  cronRuns++
  const second = Math.floor(Date.now() / 1000)
  if ((await cache.increment(`e2e:cron:${second}`, { ttl: 600 })) > 1) cronDoubles++
})
