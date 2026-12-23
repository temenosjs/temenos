// One owner's endpoints that never answer must not hold up another owner's deliveries.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test'
import { createApp, event, runWithContext, t, tenantFromHeader } from 'temenos'
import { testApp } from 'temenos/testing'
import {
  deliverWebhooks,
  memoryWebhookStore,
  type WebhooksOptions,
  webhookDeliveries,
  webhookEndpoints,
  webhookRoutes,
  webhooks,
} from '../src'

process.env.ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString('base64')

const LoanCreated = event('loan.created', t.Object({ loanId: t.String() }))

/** A customer's server that answers, and one that never does. */
let fast: ReturnType<typeof Bun.serve>
let silent: ReturnType<typeof Bun.serve>
const hanging = new Set<() => void>()
beforeAll(() => {
  fast = Bun.serve({ port: 0, fetch: () => new Response('ok') })
  silent = Bun.serve({
    port: 0,
    idleTimeout: 0,
    fetch: () =>
      new Promise<Response>((resolve) => hanging.add(() => resolve(new Response('late')))),
  })
})
afterAll(() => {
  for (const answer of hanging) answer()
  fast.stop(true)
  silent.stop(true)
})
const open: { stop(): Promise<unknown> }[] = []
afterEach(async () => {
  for (const answer of hanging) answer()
  hanging.clear()
  for (const app of open.splice(0)) await app.stop()
})

function library(options: Partial<WebhooksOptions> = {}) {
  const store = memoryWebhookStore()
  const app = createApp({ tenant: tenantFromHeader(), logger: { level: 'silent' } })
    .use(webhooks({ store, events: [LoanCreated], deliver: true, ...options }))
    .use(webhookRoutes('/webhooks'))
  const test = testApp(app)
  open.push(test)
  const run = <T>(tenantId: string, fn: () => T | Promise<T>) =>
    runWithContext(test, { tenantId }, fn)
  const call = (tenant: string, method: string, path: string, body?: unknown) =>
    test.request(path, {
      method,
      user: { id: `admin-of-${tenant}` } as never,
      headers: {
        'x-tenant-id': tenant,
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    })
  return { test, store, run, call }
}

/** Milliseconds until the delivery is delivered (or `limit`). */
async function deliveredAfter(
  run: <T>(tenant: string, fn: () => Promise<T>) => Promise<T>,
  tenant: string,
  id: string,
  limit = 6000,
): Promise<number> {
  const start = Date.now()
  for (;;) {
    const delivery = await run(tenant, () => webhookDeliveries.get(id))
    if (delivery.status === 'delivered' || Date.now() - start > limit) return Date.now() - start
    await Bun.sleep(10)
  }
}

describe('fairness between owners', () => {
  it("ten endpoints that never answer do not delay another owner's delivery", async () => {
    const { run, test } = library({ timeout: '5s' })
    await test.request('/webhooks', { headers: { 'x-tenant-id': 'north' } }) // starts the app
    const slow = await run('south', () =>
      Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          webhookEndpoints.create({ url: `http://localhost:${silent.port}/shelf-${i}` }),
        ),
      ),
    )
    const mine = await run('north', () =>
      webhookEndpoints.create({ url: `http://localhost:${fast.port}/` }),
    )
    const before = await run('north', () => webhookEndpoints.test(mine.id))
    expect(await deliveredAfter(run, 'north', before.id)).toBeLessThan(1000)

    // 300 deliveries to servers that hold every request for the whole timeout
    await run('south', async () => {
      for (const endpoint of slow)
        for (let i = 0; i < 30; i++) await webhookEndpoints.test(endpoint.id)
    })
    await Bun.sleep(300)
    const during = await run('north', () => webhookEndpoints.test(mine.id))
    expect(await deliveredAfter(run, 'north', during.id)).toBeLessThan(1000)
  }, 20_000)

  it('an endpoint that keeps failing is given a pause, then tried again', async () => {
    const { run, test, store } = library({ timeout: '1s', retry: ['1s', '1s', '1s'] })
    await test.request('/webhooks', { headers: { 'x-tenant-id': 'north' } })
    let hits = 0
    let healthy = false
    const flaky = Bun.serve({
      port: 0,
      fetch: () => {
        hits++
        return new Response(healthy ? 'ok' : 'down', { status: healthy ? 200 : 503 })
      },
    })
    try {
      const endpoint = await run('south', () =>
        webhookEndpoints.create({ url: `http://localhost:${flaky.port}/` }),
      )
      const sent = await run('south', async () => {
        const all = []
        for (let i = 0; i < 20; i++) all.push(await webhookEndpoints.test(endpoint.id))
        return all
      })
      await Bun.sleep(1500)
      // three failures in a row pause the endpoint: the other deliveries wait instead of failing too
      expect(hits).toBeGreaterThanOrEqual(3)
      expect(hits).toBeLessThanOrEqual(10)
      const waiting = (await store.listDeliveries({ owner: 'south', limit: 100, offset: 0 })).rows
      expect(waiting.filter((d) => d.attempts === 0).length).toBeGreaterThanOrEqual(10)
      healthy = true
      const last = sent[sent.length - 1]
      expect(await deliveredAfter(run, 'south', last?.id as string, 15_000)).toBeLessThan(15_000)
    } finally {
      flaky.stop(true)
    }
  }, 30_000)
})

describe('the test and resend routes', () => {
  it('one owner can ask for 10 test deliveries a minute; another owner is not counted with them', async () => {
    const { call, run } = library({ deliver: false })
    const created = await call('south', 'POST', '/webhooks', {
      url: `http://localhost:${fast.port}/`,
    })
    const { id } = (await created.json()) as { id: string }
    const statuses: number[] = []
    for (let i = 0; i < 12; i++)
      statuses.push((await call('south', 'POST', `/webhooks/${id}/test`)).status)
    expect(statuses.slice(0, 10).every((status) => status === 201)).toBe(true)
    expect(statuses.slice(10)).toEqual([429, 429])
    const other = await call('north', 'POST', '/webhooks', {
      url: `http://localhost:${fast.port}/`,
    })
    const mine = (await other.json()) as { id: string }
    expect((await call('north', 'POST', `/webhooks/${mine.id}/test`)).status).toBe(201)
    await run('north', deliverWebhooks)
  })
})

describe('adding an endpoint by host name', () => {
  it('answers the same for a name that does not resolve and a name that resolves inside the network', async () => {
    const { resolveTarget } = await import('../src/address')
    const answers = await Promise.all(
      [async () => [], async () => [{ address: '10.0.0.7', family: 4 }]].map((resolve) =>
        resolveTarget(new URL('https://hooks.example.com/'), false, resolve as never).then(
          () => 'allowed',
          (error: Error) => `${error.name}: ${error.message}`,
        ),
      ),
    )
    expect(answers[0]).toBe(answers[1] as string)
    expect(answers[0]).toContain('does not resolve to a public internet address')
  })
})
