import { afterAll, beforeAll, expect, it } from 'bun:test'
import {
  deliverWebhooks,
  webhookDeliveries,
  webhookEndpoints,
  webhookEvent,
} from '@temenosjs/webhooks'
import { emit, runWithContext } from 'temenos'
import { testApp } from 'temenos/testing'
import { app, FinePaid, LoanCreated } from './app'
import { connect, replaceLeaked, resendFailed, rotate } from './manage'
import { app as memberApp } from './owner'
import { handled, receiver } from './receiver'
import { webhookOptions } from './store'
import { isGenuine } from './verify'

process.env.ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString('base64')

// #region test
/** Stands in for a customer's server. */
const received: { headers: Headers; text: string }[] = []
let customer: ReturnType<typeof Bun.serve>
beforeAll(() => {
  customer = Bun.serve({
    port: 0,
    fetch: async (request) => {
      received.push({ headers: request.headers, text: await request.text() })
      return new Response('ok')
    },
  })
})
afterAll(() => customer.stop(true))

it('tells the customer about a loan', async () => {
  const test = testApp(app)
  await runWithContext(test, { tenantId: 'acme' }, async () => {
    await webhookEndpoints.create({ url: `http://localhost:${customer.port}/` })
    emit(LoanCreated, { loanId: 'l-7', memberId: 'm-1' })
  })
  await test.events.flush() // the event became a delivery
  await runWithContext(test, deliverWebhooks) // the delivery was sent
  expect(JSON.parse(received[0]?.text ?? '')).toMatchObject({
    type: 'loan.created',
    data: { loanId: 'l-7', memberId: 'm-1' },
  })
  await test.stop()
})
// #endregion test

it('the outgoing webhooks guide behaves as written', async () => {
  received.length = 0
  const test = testApp(app)
  const as = async (method: string, path: string, body?: unknown, role = 'admin') => {
    const response = await test.request(path, {
      method,
      user: { id: 'u1', role } as never,
      headers: { 'x-tenant-id': 'globex', 'content-type': 'application/json' },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    })
    // biome-ignore lint/suspicious/noExplicitAny: raw JSON of many routes
    return { status: response.status, body: (await response.json()) as any }
  }
  const run = <T>(fn: () => T | Promise<T>) => runWithContext(test, { tenantId: 'globex' }, fn)
  const url = `http://localhost:${customer.port}/`

  // only an admin manages endpoints; the answer carries the secret, once
  expect((await as('POST', '/webhooks', { url }, 'member')).status).toBe(403)
  const made = await as('POST', '/webhooks', { url, events: ['loan.created'] })
  expect(made.status).toBe(201)
  expect(made.body).toEqual({
    id: expect.stringMatching(/^whe_/),
    url,
    description: null,
    events: ['loan.created'],
    enabled: true,
    disabledReason: null,
    failingSince: null,
    createdAt: expect.any(String),
    updatedAt: expect.any(String),
    secret: expect.stringMatching(/^whsec_/),
  })
  const { id, secret } = made.body
  expect((await as('GET', `/webhooks/${id}`)).body.secret).toBeUndefined()
  expect((await as('GET', '/webhooks/event-types')).body[1]).toMatchObject({
    name: 'fine.paid',
    description: 'A member paid a fine',
  })

  // a loan over HTTP reaches the customer, whose two ways of checking both accept it
  expect((await as('POST', '/loans', { memberId: 'm-1' })).status).toBe(201)
  await test.events.flush()
  expect(await run(deliverWebhooks)).toBe(1)
  const sent = received[0] as (typeof received)[number]
  expect(sent.headers.get('webhook-id')).toMatch(/^msg_/)
  expect(isGenuine(sent.headers, sent.text, secret)).toBe(true)
  expect(isGenuine(sent.headers, `${sent.text} `, secret)).toBe(false)
  const accepted = await receiver(secret).handle(
    new Request('http://localhost/hooks/library', {
      method: 'POST',
      headers: sent.headers,
      body: sent.text,
    }),
  )
  expect(accepted.status).toBe(201)
  expect(handled).toEqual([{ loanId: 'l-7', memberId: 'm-1' }])

  // the log, as the guide prints it
  const log = await as('GET', `/webhooks/${id}/deliveries`)
  expect(log.body.data[0]).toMatchObject({
    eventType: 'loan.created',
    status: 'delivered',
    attempts: 1,
    log: [{ status: 200, error: null, response: 'ok' }],
  })

  // the functions on the page
  await run(async () => {
    const other = await connect(url)
    expect(await deliverWebhooks()).toBe(1)
    expect(await resendFailed(other.id)).toBe(0)
    expect((await rotate(other.id)).secret).not.toBe(other.secret)
    expect((await replaceLeaked(other.id)).secret).toMatch(/^whsec_/)
    // `data` leaves the internal field out
    received.length = 0
    await webhookEndpoints.update(other.id, { events: ['fine.paid'] })
    emit(FinePaid, { fineId: 'f-1', memberId: 'm-1', amount: 5000, gatewayRef: 'pay_9' })
  })
  await test.events.flush()
  await run(deliverWebhooks)
  expect(JSON.parse(received[0]?.text ?? '').data).toEqual({
    fineId: 'f-1',
    memberId: 'm-1',
    amount: 5000,
  })
  await test.stop()
  expect(webhookOptions.events).toHaveLength(2)
  expect(webhookEvent(LoanCreated).name).toBe('loan.created')
})

it('without tenants, the owner is a member', async () => {
  received.length = 0
  const test = testApp(memberApp)
  await runWithContext(test, async () => {
    for (const owner of ['m-1', 'm-2'])
      await webhookEndpoints.create({ owner, url: `http://localhost:${customer.port}/` })
    emit(LoanCreated, { loanId: 'l-1', memberId: 'm-1' })
  })
  await test.events.flush()
  expect(await runWithContext(test, deliverWebhooks)).toBe(1)
  const { data } = await runWithContext(test, () => webhookDeliveries.list({ owner: 'm-1' }))
  expect(data).toHaveLength(1)
  await test.stop()
})
