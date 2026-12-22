// Outgoing webhooks in an app: an emitted event reaches the customer's server, signed and logged.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test'
import type { AnyElysia } from 'elysia'
import {
  createApp,
  emit,
  event,
  on,
  routes,
  runWithContext,
  t,
  tenantFromHeader,
  verifyWebhook,
} from 'temenos'
import { testApp } from 'temenos/testing'
import {
  deliverWebhooks,
  memoryWebhookStore,
  WebhookEndpointDisabled,
  type WebhooksOptions,
  webhookDeliveries,
  webhookEndpoints,
  webhookEvent,
  webhookRoutes,
  webhooks,
} from '../src'

process.env.ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString('base64')

const LoanCreated = event('loan.created', t.Object({ loanId: t.String(), memberId: t.String() }))
const FinePaid = event('fine.paid', t.Object({ fineId: t.String(), memberId: t.String() }))

/** The customer's server. */
const got: { id: string | null; body: { type: string; timestamp: string; data: unknown } }[] = []
let answer: (request: Request) => Response | Promise<Response> = () => new Response('ok')
let server: ReturnType<typeof Bun.serve>
beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(request) {
      const copy = request.clone()
      got.push({ id: request.headers.get('webhook-id'), body: (await copy.json()) as never })
      return answer(request)
    },
  })
})
afterAll(() => server.stop(true))
const open: { stop(): Promise<unknown> }[] = []
afterEach(async () => {
  got.length = 0
  answer = () => new Response('ok')
  for (const app of open.splice(0)) await app.stop()
})

const hook = (path = '/') => `http://localhost:${server.port}${path}`

function library(options: Partial<WebhooksOptions> = {}, more?: AnyElysia) {
  const store = options.store ?? memoryWebhookStore()
  const app = createApp({ tenant: tenantFromHeader(), logger: { level: 'silent' } })
    .use(webhooks({ store, events: [LoanCreated, FinePaid], ...options }))
    .use(webhookRoutes('/webhooks', { role: 'admin' }))
    .use(
      routes('/loans').post(
        '/',
        ({ body }) => {
          emit(LoanCreated, body)
          return { ok: true }
        },
        { body: t.Object({ loanId: t.String(), memberId: t.String() }) },
      ),
    )
  if (more) app.use(more)
  const test = testApp(app)
  open.push(test)
  /** Calls the app over HTTP as a user of `tenant`. */
  const as =
    (tenant: string, role = 'admin') =>
    async (method: string, path: string, body?: unknown) => {
      const response = await test.request(path, {
        method,
        user: { id: 'u1', role } as never,
        headers: {
          'x-tenant-id': tenant,
          ...(body !== undefined && { 'content-type': 'application/json' }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      })
      // biome-ignore lint/suspicious/noExplicitAny: raw JSON of many routes
      return { status: response.status, body: (await response.json()) as any }
    }
  /** Runs code as work of the app, for a tenant. */
  const run = <T>(tenantId: string, fn: () => T | Promise<T>) =>
    runWithContext(test, { tenantId }, fn)
  /** Delivers events to listeners, then everything that is due. */
  const settle = async () => {
    await test.events.flush()
    return runWithContext(test, deliverWebhooks)
  }
  /** Makes every waiting delivery due now, as if its wait were over. */
  const skipWait = async (id: string) => {
    await store.updateDelivery(id, { nextAttemptAt: new Date() })
  }
  return { app, test, store, as, run, settle, skipWait }
}

const loan = { loanId: 'l-1', memberId: 'm-1' }

describe('delivering events', () => {
  it("sends an emitted event to the tenant's endpoints, and to nobody else's", async () => {
    const { as, run, settle } = library()
    await run('acme', () => webhookEndpoints.create({ url: hook('/a') }))
    await run('acme', () => webhookEndpoints.create({ url: hook('/b'), events: ['fine.paid'] }))
    await run('other', () => webhookEndpoints.create({ url: hook('/c') }))
    expect((await as('acme')('POST', '/loans', loan)).status).toBe(201)
    expect(await settle()).toBe(1)
    expect(got).toHaveLength(1)
    expect(got[0]?.body).toEqual({
      type: 'loan.created',
      timestamp: expect.any(String),
      data: loan,
    })
    expect(got[0]?.id).toMatch(/^msg_[0-9a-f]{32}$/)
  })

  it("is accepted by verifyWebhook('standard'), during a secret rotation too", async () => {
    const { run, settle } = library()
    const { id, secret } = await run('acme', () => webhookEndpoints.create({ url: hook() }))
    const received: unknown[] = []
    /** The customer's app: the same framework on the other side. */
    const customer = (secretInUse: string) =>
      createApp({ logger: { level: 'silent' } }).use(
        routes('/', { public: true }).post(
          '/',
          ({ body }) => {
            received.push(body)
            return 'ok'
          },
          { webhook: verifyWebhook('standard', secretInUse), body: t.Any() },
        ),
      )
    const old = customer(secret)
    answer = (request) => old.handle(request)
    await run('acme', () => webhookEndpoints.test(id))
    await settle()
    expect(received).toHaveLength(1)

    const rotated = await run('acme', () => webhookEndpoints.rotateSecret(id))
    expect(rotated.secret).not.toBe(secret)
    const both = [customer(secret), customer(rotated.secret)]
    for (const app of both) {
      answer = (request) => app.handle(request)
      await run('acme', () => webhookEndpoints.test(id))
      await settle()
    }
    expect(received).toHaveLength(3)

    // after a leak the old secret stops at once
    await run('acme', () => webhookEndpoints.rotateSecret(id, { keepOldFor: 0 }))
    answer = (request) => (both[1] as (typeof both)[0]).handle(request)
    await run('acme', () => webhookEndpoints.test(id))
    await settle()
    expect(received).toHaveLength(3)
  })

  it('owner, data and name of webhookEvent decide who gets what', async () => {
    const { as, run, settle } = library({
      events: [
        webhookEvent(LoanCreated, {
          name: 'loan.opened',
          owner: (l) => [l.memberId, 'auditor', l.memberId],
          data: async (l) => ({ id: l.loanId, book: 'Dune' }),
        }),
        webhookEvent(FinePaid, { owner: () => null }),
      ],
    })
    for (const owner of ['m-1', 'auditor', 'm-2'])
      await run('acme', () => webhookEndpoints.create({ url: hook(), owner }))
    await as('acme')('POST', '/loans', loan)
    await settle()
    expect(got.map((g) => g.body.data)).toEqual([
      { id: 'l-1', book: 'Dune' },
      { id: 'l-1', book: 'Dune' },
    ])
    expect(got[0]?.body.type).toBe('loan.opened')
    await run('acme', () => emit(FinePaid, { fineId: 'f', memberId: 'm-1' }))
    expect(await settle()).toBe(0)
  })

  it('a listener that runs again for the same event adds no second delivery', async () => {
    const { run, settle, store } = library()
    await run('acme', () => webhookEndpoints.create({ url: hook() }))
    // the store fails after the rows are written: to the event system the listener failed
    const insert = store.insertDeliveries
    const ids: string[] = []
    store.insertDeliveries = async (rows) => {
      ids.push(...rows.map((r) => r.id))
      await insert(rows)
      await insert(rows)
    }
    await run('acme', () => emit(LoanCreated, loan))
    await settle()
    expect(new Set(ids).size).toBe(1)
    expect(got).toHaveLength(1)
  })
})

describe('retries', () => {
  it('waits and tries again, with the same webhook-id, until it works', async () => {
    const { run, settle, skipWait } = library({ retry: ['1m', '10m'] })
    await run('acme', () => webhookEndpoints.create({ url: hook() }))
    answer = () => new Response('down', { status: 503 })
    await run('acme', () => emit(LoanCreated, loan))
    expect(await settle()).toBe(1)
    const read = async () => (await run('acme', () => webhookDeliveries.list())).data[0]
    const first = await read()
    expect(first).toMatchObject({ status: 'pending', attempts: 1 })
    const wait = Number(first?.nextAttemptAt) - Date.now()
    expect(wait).toBeGreaterThan(55_000)
    expect(wait).toBeLessThan(67_000)
    expect(await settle()).toBe(0) // not due yet
    expect((await run('acme', () => webhookEndpoints.list()))[0]?.failingSince).toBeInstanceOf(Date)

    answer = () => new Response('ok')
    await skipWait(first?.id as string)
    expect(await settle()).toBe(1)
    const second = await read()
    expect(second).toMatchObject({ status: 'delivered', attempts: 2, nextAttemptAt: null })
    expect(second?.log.map((l) => [l.status, l.response, l.error])).toEqual([
      [503, 'down', 'the endpoint answered 503'],
      [200, 'ok', null],
    ])
    expect(got[0]?.id).toBe(got[1]?.id as string)
    expect(got[0]?.body).toEqual(got[1]?.body as never)
    expect((await run('acme', () => webhookEndpoints.list()))[0]?.failingSince).toBeNull()
  })

  it('gives up after the last wait, and resend starts over', async () => {
    const { run, settle, skipWait } = library({ retry: ['1m'] })
    await run('acme', () => webhookEndpoints.create({ url: hook() }))
    answer = () => new Response('no', { status: 500 })
    await run('acme', () => emit(LoanCreated, loan))
    await settle()
    const { data } = await run('acme', () => webhookDeliveries.list())
    const id = data[0]?.id as string
    await expect(run('acme', () => webhookDeliveries.resend(id))).rejects.toMatchObject({
      code: 'WEBHOOK_DELIVERY_PENDING',
    })
    await skipWait(id)
    await settle()
    expect(await run('acme', () => webhookDeliveries.get(id))).toMatchObject({
      status: 'failed',
      attempts: 2,
    })
    answer = () => new Response('ok')
    await run('acme', () => webhookDeliveries.resend(id))
    await settle()
    const done = await run('acme', () => webhookDeliveries.get(id))
    expect(done).toMatchObject({ status: 'delivered', attempts: 1 })
    expect(done.log).toHaveLength(3)
  })

  it('waits as long as Retry-After asks when that is longer', async () => {
    const { run, settle } = library({ retry: ['5s'] })
    await run('acme', () => webhookEndpoints.create({ url: hook() }))
    answer = () => new Response('', { status: 429, headers: { 'retry-after': '3600' } })
    await run('acme', () => emit(LoanCreated, loan))
    await settle()
    const { data } = await run('acme', () => webhookDeliveries.list())
    expect(Number(data[0]?.nextAttemptAt) - Date.now()).toBeGreaterThan(3_500_000)
  })

  it('410 Gone and days of failures switch the endpoint off and tell the app', async () => {
    const told: { url: string; reason: string }[] = []
    const { run, settle, store } = library(
      { disableAfter: '5d' },
      on(WebhookEndpointDisabled, function tell(e) {
        told.push(e)
      }) as unknown as AnyElysia,
    )
    const gone = await run('acme', () => webhookEndpoints.create({ url: hook('/gone') }))
    const dead = await run('acme', () => webhookEndpoints.create({ url: hook('/dead') }))
    await store.updateEndpoint(dead.id, { failingSince: new Date(Date.now() - 6 * 86_400_000) })
    answer = (request) =>
      new Response('', { status: new URL(request.url).pathname === '/gone' ? 410 : 500 })
    await run('acme', () => emit(LoanCreated, loan))
    await settle()
    await settle()
    expect(told.map((x) => x.reason).sort()).toEqual([
      expect.stringMatching(/^every delivery has failed since/),
      'the endpoint answered 410 Gone',
    ])
    expect((await run('acme', () => webhookEndpoints.list())).map((e) => e.enabled)).toEqual([
      false,
      false,
    ])
    // nothing new is queued for them, and what waits is not sent
    got.length = 0
    await run('acme', () => emit(LoanCreated, loan))
    expect(await settle()).toBe(0)
    await expect(run('acme', () => webhookEndpoints.test(gone.id))).rejects.toMatchObject({
      code: 'WEBHOOK_ENDPOINT_DISABLED',
    })
    const back = await run('acme', () => webhookEndpoints.update(dead.id, { enabled: true }))
    expect(back).toMatchObject({ enabled: true, disabledReason: null, failingSince: null })
  })
})

describe('sending on its own', () => {
  it('delivers without being asked, keeps to the limits, and finishes on stop', async () => {
    let open = 0
    let most = 0
    answer = async (request) => {
      const slow = new URL(request.url).pathname === '/slow'
      if (slow) most = Math.max(most, ++open)
      await Bun.sleep(slow ? 40 : 1)
      if (slow) open--
      return new Response('ok')
    }
    const { run, test, store } = library({
      deliver: true,
      concurrency: 4,
      concurrencyPerEndpoint: 2,
    })
    await run('acme', () => webhookEndpoints.create({ url: hook('/slow') }))
    await run('other', () => webhookEndpoints.create({ url: hook('/fast') }))
    await run('acme', () => {
      for (let i = 0; i < 10; i++) emit(LoanCreated, { loanId: `l-${i}`, memberId: 'm' })
    })
    await run('other', () => emit(LoanCreated, loan))
    const finished = async (owner: string) =>
      (await store.listDeliveries({ owner, status: 'delivered', limit: 50, offset: 0 })).total
    const until = async (check: () => Promise<boolean>) => {
      const end = Date.now() + 4_000
      while (!(await check())) {
        if (Date.now() > end) throw new Error('not delivered in time')
        await Bun.sleep(5)
      }
    }
    // the other tenant does not wait for the slow endpoint's backlog
    await until(async () => (await finished('other')) === 1)
    expect(await finished('acme')).toBeLessThan(10)
    await until(async () => (await finished('acme')) === 10)
    expect(most).toBe(2)

    // stopping waits for the request that is open
    await run('acme', () => emit(LoanCreated, loan))
    await test.events.flush()
    await until(async () => open > 0)
    await test.stop()
    expect(await finished('acme')).toBe(11)
  })
})

describe('managing endpoints over HTTP', () => {
  it('creates, lists, changes and removes; the secret is shown once and stored encrypted', async () => {
    const { as, store } = library()
    const acme = as('acme')
    const created = await acme('POST', '/webhooks', { url: hook(), events: ['loan.created'] })
    expect(created.status).toBe(201)
    expect(created.body.secret).toMatch(/^whsec_/)
    const { id, secret } = created.body
    expect((await store.getEndpoint(id))?.secret).not.toContain(secret.slice(6))
    const list = await acme('GET', '/webhooks')
    expect(list.body).toHaveLength(1)
    expect(JSON.stringify(list.body)).not.toContain('secret')
    expect(
      (await acme('PATCH', `/webhooks/${id}`, { events: [], enabled: false })).body,
    ).toMatchObject({ events: [], enabled: false, disabledReason: 'switched off' })
    expect((await acme('GET', '/webhooks/event-types')).body).toMatchObject([
      { name: 'loan.created', schema: { type: 'object' } },
      { name: 'fine.paid' },
    ])
    expect((await acme('DELETE', `/webhooks/${id}`)).status).toBe(200)
    expect((await acme('GET', `/webhooks/${id}`)).status).toBe(404)
  })

  it('test, log, resend and rotate', async () => {
    const { as, settle } = library()
    const acme = as('acme')
    const { id } = (await acme('POST', '/webhooks', { url: hook() })).body
    const sent = await acme('POST', `/webhooks/${id}/test`)
    expect(sent.body).toMatchObject({ eventType: 'webhook.test', status: 'pending' })
    await settle()
    expect((await acme('GET', `/webhooks/${id}/deliveries`)).body.meta.total).toBe(1) // any status
    const log = await acme('GET', `/webhooks/${id}/deliveries?status=delivered&limit=5`)
    expect(log.body).toMatchObject({
      data: [{ id: sent.body.id, log: [{ status: 200 }] }],
      meta: { page: 1, limit: 5, total: 1, totalPages: 1 },
    })
    const path = `/webhooks/${id}/deliveries/${sent.body.id}`
    expect((await acme('GET', path)).body.payload.type).toBe('webhook.test')
    expect((await acme('POST', `${path}/resend`)).body.status).toBe('pending')
    await settle()
    expect(got).toHaveLength(2)
    expect((await acme('POST', `/webhooks/${id}/rotate-secret`)).body.secret).toMatch(/^whsec_/)
    expect((await acme('POST', `/webhooks/${id}/rotate-secret`, { revokeOld: true })).status).toBe(
      201,
    )
  })

  it("another tenant's endpoints and deliveries do not exist", async () => {
    const { as, settle } = library()
    const { id } = (await as('acme')('POST', '/webhooks', { url: hook() })).body
    const { id: own } = (await as('other')('POST', '/webhooks', { url: hook() })).body
    const { id: delivery } = (await as('acme')('POST', `/webhooks/${id}/test`)).body
    await settle()
    const other = as('other')
    for (const [method, path, body] of [
      ['GET', `/webhooks/${id}`],
      ['PATCH', `/webhooks/${id}`, { url: hook('/steal') }],
      ['DELETE', `/webhooks/${id}`],
      ['POST', `/webhooks/${id}/rotate-secret`],
      ['POST', `/webhooks/${id}/test`],
      ['GET', `/webhooks/${id}/deliveries`],
      ['GET', `/webhooks/${id}/deliveries/${delivery}`],
      ['GET', `/webhooks/${own}/deliveries/${delivery}`],
      ['POST', `/webhooks/${own}/deliveries/${delivery}/resend`],
    ] as const) {
      expect([method, path, (await other(method, path, body)).status]).toEqual([method, path, 404])
    }
    expect((await other('GET', '/webhooks')).body).toHaveLength(1)
    expect((await as('acme')('GET', `/webhooks/${id}`)).body.url).toBe(hook())
  })

  it('needs the role, and answers 400 and 409 with codes', async () => {
    const { as } = library({ maxEndpoints: 1 })
    expect((await as('acme', 'member')('GET', '/webhooks')).status).toBe(403)
    const acme = as('acme')
    const add = async (body: unknown) => (await acme('POST', '/webhooks', body)).body.code
    expect(await add({ url: hook(), events: ['loan.lost'] })).toBe('WEBHOOK_EVENT_UNKNOWN')
    expect(await add({ url: 'ftp://example.com' })).toBe('WEBHOOK_URL_NOT_ALLOWED')
    expect(await add({ url: hook() })).toBeUndefined()
    expect(await add({ url: hook() })).toBe('WEBHOOK_ENDPOINT_LIMIT')
  })

  it('refuses internal addresses when they are not allowed, on create and on change', async () => {
    const { as, store } = library({ allowInternal: false })
    const acme = as('acme')
    for (const url of [
      hook(),
      'https://localhost/',
      'https://169.254.169.254/latest/meta-data',
      'https://[::1]/',
      'https://10.0.0.1/',
    ])
      expect((await acme('POST', '/webhooks', { url })).body.code).toBe('WEBHOOK_URL_NOT_ALLOWED')
    const { id } = (await acme('POST', '/webhooks', { url: 'https://1.1.1.1/' })).body
    const moved = await acme('PATCH', `/webhooks/${id}`, { url: 'https://127.0.0.1/' })
    expect(moved.body.code).toBe('WEBHOOK_URL_NOT_ALLOWED')
    expect((await store.getEndpoint(id))?.url).toBe('https://1.1.1.1/')
  })

  it('refuses at send time too: a row that got past the check is not delivered', async () => {
    const { run, settle, store } = library({ allowInternal: false, retry: [] })
    const { id } = await run('acme', () => webhookEndpoints.create({ url: 'https://1.1.1.1/' }))
    await store.updateEndpoint(id, { url: hook() })
    await run('acme', () => webhookEndpoints.test(id))
    await settle()
    const { data } = await run('acme', () => webhookDeliveries.list())
    expect(data[0]?.status).toBe('failed')
    expect(data[0]?.log[0]?.error).toContain('the URL is not allowed')
    expect(got).toHaveLength(0)
  })
})

describe('setup', () => {
  it('internal addresses are refused unless NODE_ENV says development or test', () => {
    const before = process.env.NODE_ENV as string
    const store = memoryWebhookStore()
    const allowed = async (env: string) => {
      process.env.NODE_ENV = env
      const app = createApp({ logger: { level: 'silent' } }).use(webhooks({ store, events: [] }))
      process.env.NODE_ENV = before
      const test = testApp(app)
      open.push(test)
      return runWithContext(test, { tenantId: 'acme' }, () =>
        webhookEndpoints.create({ url: hook() }).then(
          () => true,
          () => false,
        ),
      )
    }
    return Promise.all([allowed('test'), allowed('production'), allowed('staging')]).then((r) =>
      expect(r).toEqual([true, false, false]),
    )
  })

  it('explains bad options', () => {
    const store = memoryWebhookStore()
    expect(() => webhooks({ store, events: [LoanCreated, LoanCreated] })).toThrow(
      "two events are named 'loan.created'",
    )
    expect(() => webhooks({ store, events: [], retry: ['soon' as never] })).toThrow('retry must be')
    expect(() => webhooks({ store, events: [], timeout: '5m' })).toThrow('timeout')
    expect(() => webhooks({ store, events: [], concurrency: 0 })).toThrow('concurrency')
  })

  it('needs ENCRYPTION_KEY before the first request is served', async () => {
    const key = process.env.ENCRYPTION_KEY as string
    delete process.env.ENCRYPTION_KEY
    try {
      const app = createApp({ logger: { level: 'silent' } })
        .use(webhooks({ store: memoryWebhookStore(), events: [] }))
        .get('/', () => 'ok')
      const test = testApp(app)
      open.push(test)
      expect((await test.request('/')).status).toBe(500)
    } finally {
      process.env.ENCRYPTION_KEY = key
    }
  })

  it('without a tenant, the owner has to be named', async () => {
    const { test } = library()
    await expect(
      runWithContext(test, () => webhookEndpoints.create({ url: hook() })),
    ).rejects.toThrow('pass { owner }')
  })
})
