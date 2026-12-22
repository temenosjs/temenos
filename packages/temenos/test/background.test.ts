import { describe, expect, it } from 'bun:test'
import {
  Auth,
  Broker,
  background,
  createApp,
  cron,
  defineNotification,
  definePlugin,
  job,
  type LogRecord,
  Mail,
  mail,
  notifications,
  notify,
  Push,
  Queue,
  queue,
  runWithContext,
  Sms,
  t,
  tenantFromHeader,
} from '../src'
import type { BrokerMessage, OutboxStore } from '../src/plugins/contracts'
import { memoryBroker } from '../src/testing'
import { fakeDatabase, fakeOutbox } from './fixtures/fake-outbox'

const quiet = { logger: { level: 'silent' as const } }
const once = { retry: { attempts: 1 } }

const until = async (check: () => boolean | Promise<boolean>, ms = 3000) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await check()) return
    await Bun.sleep(5)
  }
  throw new Error('waited too long')
}

const entry = (id: string, payload: unknown) => ({
  id,
  name: 'loan.overdue',
  payload,
  requestId: `req-${id}`,
  userId: 'm-1',
  tenantId: null,
})

/** An outbox holding events that were given up on. */
async function failedOutbox(events: Record<string, unknown>) {
  const { rows, store } = fakeOutbox()
  for (const [id, payload] of Object.entries(events)) {
    await store.write(undefined, entry(id, payload) as Parameters<OutboxStore['write']>[1])
    const row = rows.get(id)
    if (row) row.attempts = 8
    await store.fail(id, { done: [], error: `Key (loan_id)=(l-${id}-hunter2) already exists` })
  }
  return { rows, plugin: fakeDatabase(store).plugin }
}

describe('background: jobs run from memory', () => {
  it('lists a failed job with its payload redacted, runs it again and forgets it', async () => {
    let broken = true
    const seen: unknown[] = []
    const reminder = job(
      'send-reminder',
      async (payload: { loanId: string; password: string }) => {
        seen.push(payload)
        if (broken) throw new Error('mail server answered 451')
      },
      once,
    )
    const app = createApp({ ...quiet, tenant: tenantFromHeader('x-tenant') })
      .use(reminder)
      .post('/', async () => {
        await queue.add(reminder, { loanId: 'l-1', password: 'hunter2' }, { key: 'r:1' })
        return 'ok'
      })
    await app.handle(
      new Request('http://localhost/', { method: 'POST', headers: { 'x-tenant': 'branch-7' } }),
    )
    await runWithContext(app, async () => {
      await until(async () => (await background.list({ state: 'failed' })).length === 1)
      const [found] = await background.list({ state: 'failed' })
      expect(found).toMatchObject({
        job: 'send-reminder',
        state: 'failed',
        key: 'r:1',
        attempts: 1,
        maxAttempts: 1,
        tenantId: 'branch-7',
        error: 'mail server answered 451',
        payload: { loanId: 'l-1', password: '[REDACTED]' },
      })
      const id = found?.id as string
      expect(await background.get('send-reminder', id)).toMatchObject({ id, tenantId: 'branch-7' })
      expect((await background.jobs())[0]).toMatchObject({
        name: 'send-reminder',
        inspectable: true,
        depth: { failed: 1 },
      })

      broken = false
      expect(await background.retry('send-reminder', id)).toBe(true)
      await until(async () => (await background.get('send-reminder', id)) === null)
      // the handler got the real data both times
      expect(seen).toEqual([
        { loanId: 'l-1', password: 'hunter2' },
        { loanId: 'l-1', password: 'hunter2' },
      ])
      expect(await background.retry('send-reminder', id)).toBe(false)
    })
  })

  it('cancels a delayed job, or runs it now', async () => {
    const ran: number[] = []
    const work = job('renew', async (n: number) => void ran.push(n), once)
    const app = createApp(quiet).use(work)
    await runWithContext(app, async () => {
      for (const n of [1, 2, 3]) await queue.add(work, n, { delay: `${n}h` })
      const [first, second, third] = await background.list({ state: 'delayed' })
      expect([first?.payload, second?.payload, third?.payload]).toEqual([1, 2, 3])
      expect(first?.runAt).toBeInstanceOf(Date)
      expect(await background.list({ state: 'delayed', limit: 1, offset: 1 })).toMatchObject([
        { payload: 2 },
      ])
      expect(await background.remove('renew', first?.id as string)).toBe(true)
      expect(await background.remove('renew', first?.id as string)).toBe(false)
      expect(await background.retry('renew', second?.id as string)).toBe(true)
      await until(() => ran.length === 1)
      expect(ran).toEqual([2])
      expect(await background.list({ state: 'delayed' })).toMatchObject([{ id: third?.id }])
      await background.remove('renew', third?.id as string)
    })
  })

  it('counts what finished and failed per half hour of the last day (ADR-164)', async () => {
    const work = job(
      'renew',
      async (ok: boolean) => {
        if (!ok) throw new Error('the member has a fine')
      },
      { retry: { attempts: 2, delay: 0.001 } },
    )
    const app = createApp(quiet)
      .use(work)
      .use(cron('daily-fines', '0 6 * * *', async () => {}))
    await runWithContext(app, async () => {
      const total = async (job?: string) => {
        const points = await background.history(job === undefined ? {} : { job })
        return {
          done: points?.reduce((sum, p) => sum + p.done, 0),
          failed: points?.reduce((sum, p) => sum + p.failed, 0),
        }
      }
      for (const ok of [true, true, false]) await queue.add(work, ok)
      await background.runCron('daily-fines')
      // a failed job counts once, not once a try
      await until(async () => (await total()).failed === 1 && (await total()).done === 3)
      expect(await total('renew')).toEqual({ done: 2, failed: 1 })
      expect(await total('daily-fines')).toEqual({ done: 1, failed: 0 })
      expect(await total('other')).toEqual({ done: 0, failed: 0 })

      const points = (await background.history()) ?? []
      expect(points).toHaveLength(48)
      const gaps = points.slice(1).map((p, i) => p.at.getTime() - (points[i]?.at.getTime() ?? 0))
      expect(new Set(gaps)).toEqual(new Set([30 * 60_000]))
      expect(Date.now() - (points.at(-1)?.at.getTime() ?? 0)).toBeLessThan(31 * 60_000)
      expect(await background.history({ hours: 1 })).toHaveLength(2)
    })
  })

  it('answers nothing for a job the app does not have', async () => {
    const app = createApp(quiet).use(job('renew', async () => {}))
    await runWithContext(app, async () => {
      expect(await background.list({ state: 'failed', job: 'other' })).toEqual([])
      expect(await background.get('other', 'x')).toBeNull()
      expect(await background.retry('other', 'x')).toBe(false)
      expect(await background.remove('other', 'x')).toBe(false)
      expect(await background.runCron('renew')).toBe(false)
    })
  })

  it('never shows the content of queued mail', async () => {
    const provider = definePlugin({
      name: 'broken-mail',
      provides: Mail,
      setup: ({ provide }) =>
        provide(Mail, {
          send: async () => {
            throw new Error('refused')
          },
        }),
    })
    const app = createApp(quiet).use(provider())
    await runWithContext(app, async () => {
      await mail.queue({
        to: 'ann@example.com',
        subject: 'Reset your password',
        html: '<a href="https://library.example/reset/s3cret">Reset</a>',
        text: 'https://library.example/reset/s3cret',
      })
      await until(async () => (await background.list({ state: 'delayed' })).length === 1)
      const listed = await background.list({ state: 'delayed' })
      expect(JSON.stringify(listed)).not.toContain('s3cret')
      expect(JSON.stringify(listed)).toContain('Reset your password')
      expect(JSON.stringify(listed)).toContain('[HIDDEN]')
      await background.remove('mail-send', listed[0]?.id as string)
    })
  })

  it('never shows the content of queued notifications, on any channel', async () => {
    const refuse = async () => {
      throw new Error('refused')
    }
    const broken = definePlugin({
      name: 'broken-providers',
      provides: [Mail, Sms, Push],
      setup: ({ provide }) => {
        provide(Mail, { send: refuse })
        provide(Sms, { send: refuse })
        provide(Push, { send: refuse })
      },
    })
    const Code = defineNotification('sign-in-code', {
      data: t.Object({ code: t.String() }),
      title: 'Your sign-in code',
      body: (d) => `It is ${d.code}`,
      channels: { email: true, sms: 'code', push: (d) => ({ data: { code: d.code } }) },
    })
    const app = createApp(quiet)
      .use(broken())
      .use(notifications({ types: [Code] }))
      .use(
        definePlugin({
          name: 'fake-login',
          provides: Auth,
          setup: ({ provide }) => provide(Auth, { getSession: () => ({ user: { id: 'ann' } }) }),
        })(),
      )
    const registered = await app.handle(
      new Request('http://localhost/notifications/devices', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: 'phone-1', platform: 'ios' }),
      }),
    )
    expect(registered.status).toBe(201)
    await runWithContext(app, async () => {
      const ann = { id: 'ann', email: 'ann@example.com', phone: '+919876543210' }
      await notify(ann, Code, { code: 's3cret' })
      await until(async () => (await background.list({ state: 'delayed' })).length === 3)
      const listed = JSON.stringify(await background.list({ state: 'delayed' }))
      expect(listed).not.toContain('s3cret')
      expect(listed).toContain('Your sign-in code')
      for (const queued of await background.list({ state: 'delayed' })) {
        await background.remove('notification-send', queued.id)
      }
    })
  })

  it('says how to call it when there is no app', () => {
    expect(background.jobs()).rejects.toThrow('runWithContext(app, fn)')
  })
})

describe('background: crons', () => {
  it('shows the schedule, runs one now and remembers how it went', async () => {
    let fail = false
    const app = createApp(quiet)
      .use(
        cron(
          'daily-fines',
          '0 6 * * *',
          async () => {
            if (fail) throw new Error('Key (email)=(ann@example.com) already exists')
          },
          { timezone: 'Asia/Kolkata' },
        ),
      )
      .use(job('renew', async () => {}))
    await runWithContext(app, async () => {
      const cronOf = async () => (await background.jobs()).find((j) => j.cron)?.cron
      expect(await cronOf()).toMatchObject({
        expression: '0 6 * * *',
        timezone: 'Asia/Kolkata',
        lastRun: null,
      })
      expect((await cronOf())?.next?.toISOString()).toEndWith('T00:30:00.000Z')
      expect(await background.runCron('daily-fines')).toBe(true)
      await until(async () => (await cronOf())?.lastRun?.outcome === 'ok')
      fail = true
      await background.runCron('daily-fines')
      await until(async () => (await cronOf())?.lastRun?.outcome === 'failed')
      expect((await cronOf())?.lastRun?.error).toBe('Key (email)=([REDACTED]) already exists')
    })
  })
})

describe('background: a queue plugin that cannot list', () => {
  const bare = definePlugin({
    name: 'bare-queue',
    provides: Queue,
    setup: ({ provide }) =>
      provide(Queue, {
        add: async () => {},
        process: async () => {},
        cancel: async () => {},
        depth: async () => ({ waiting: 4 }) as never,
      }),
  })

  it('still counts, and says why it cannot change a job', async () => {
    const app = createApp(quiet)
      .use(bare())
      .use(job('renew', async () => {}))
    await runWithContext(app, async () => {
      expect(await background.jobs()).toMatchObject([
        { name: 'renew', inspectable: false, depth: { waiting: 4 } },
      ])
      expect(await background.list({ state: 'failed' })).toEqual([])
      expect(await background.get('renew', '1')).toBeNull()
      expect(await background.history()).toBeNull()
      expect(background.retry('renew', '1')).rejects.toThrow('cannot list, retry or remove')
      expect(background.remove('renew', '1')).rejects.toThrow('@temenosjs/bullmq')
    })
  })
})

describe('background: failed messages', () => {
  it('lists, sends again and deletes events of the outbox, and logs who did it', async () => {
    const records: LogRecord[] = []
    const spy = definePlugin({
      name: 'spy',
      setup: ({ onLog }) => onLog((record) => void records.push(record)),
    })
    const { rows, plugin } = await failedOutbox({
      a: { loanId: 'l-1', token: 'abc' },
      b: { loanId: 'l-2' },
      c: { loanId: 'l-3' },
    })
    const app = createApp({ logger: { level: 'info' } })
      .use(spy())
      .use(plugin)
    await runWithContext(app, async () => {
      const { messages, total } = await background.messages({ limit: 2 })
      expect(total).toBe(3)
      expect(messages).toHaveLength(2)
      expect(messages.find((m) => m.id === 'a')).toMatchObject({
        source: 'outbox',
        name: 'loan.overdue',
        attempts: 8,
        payload: { loanId: 'l-1', token: '[REDACTED]' },
        requestId: 'req-a',
        userId: 'm-1',
      })
      expect(JSON.stringify(messages)).not.toContain('hunter2')
      expect(await background.retryMessage({ source: 'outbox', id: 'a' })).toBe(true)
      expect(rows.get('a')).toMatchObject({ state: 'ready', attempts: 0 })
      expect(await background.retryMessage({ source: 'outbox', id: 'a' })).toBe(false)
      expect(await background.discardMessage({ source: 'outbox', id: 'b' })).toBe(true)
      expect((await background.messages()).total).toBe(1)
    })
    expect(records.map((r) => r.msg)).toEqual([
      'failed message sent again by hand',
      'failed message deleted by hand',
    ])
  })

  it('shows and changes only the dead letters of this service', async () => {
    const letters = ['notifications', 'billing'].map((group) => ({
      id: `for-${group}`,
      group,
      message: { topic: 'loans.loan-opened.v1', payload: { loanId: 'l-1' } } as BrokerMessage,
      attempts: 5,
      reason: 'no address',
      failedAt: new Date().toISOString(),
    }))
    const calls: string[] = []
    const broker = memoryBroker()
    Object.assign(broker.deadLetters, {
      list: async ({ group }: { group?: string } = {}) =>
        letters.filter((letter) => !group || letter.group === group),
      count: async ({ group }: { group?: string } = {}) =>
        letters.filter((letter) => !group || letter.group === group).length,
      retry: async (id: string) => calls.push(`retry ${id}`) > 0,
      discard: async (id: string) => calls.push(`discard ${id}`) > 0,
    })
    const plugin = definePlugin({
      name: 'fake-broker',
      provides: Broker,
      setup: ({ provide }) => provide(Broker, broker),
    })
    const app = createApp({ service: { name: 'notifications' }, ...quiet }).use(plugin())
    const theirs = { source: 'broker', id: 'for-billing' } as const
    const mine = { source: 'broker', id: 'for-notifications' } as const
    await runWithContext(app, async () => {
      expect(await background.messages()).toMatchObject({
        total: 1,
        messages: [{ ...mine, name: 'loans.loan-opened.v1', error: 'no address' }],
      })
      expect(await background.retryMessage(theirs)).toBe(false)
      expect(await background.discardMessage(theirs)).toBe(false)
      expect(await background.retryMessage(mine)).toBe(true)
      expect(await background.discardMessage(mine)).toBe(true)
    })
    expect(calls).toEqual(['retry for-notifications', 'discard for-notifications'])
  })
})
