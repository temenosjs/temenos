// ADR-159: notify() over every channel, people's settings, devices and the client's routes.
import { afterEach, describe, expect, it } from 'bun:test'
import {
  createApp,
  defineNotification,
  mailTemplate,
  type NotificationsOptions,
  type NotificationUser,
  notifications,
  notify,
  Push,
  type PushProvider,
  t,
  tenantFromHeader,
  withTenant,
} from '../src'
import { runWithContext } from '../src/app'
import { memoryNotificationStore, testApp, withEnv } from '../src/testing'
import { notificationStoreContract } from '../src/testing/contracts'

const quiet = { logger: { level: 'silent' as const } }
const loan = { loanId: 'l-1', title: 'Dune', dueOn: '5 Jan' }

const LoanDue = defineNotification('loan-due', {
  data: t.Object({ loanId: t.String(), title: t.String(), dueOn: t.String() }),
  title: (d) => `"${d.title}" is due`,
  body: (d) => `Please return it by ${d.dueOn}.`,
  url: (d) => `/loans/${d.loanId}`,
  channels: { inApp: true, email: true, push: true, sms: 'due-reminder' },
  category: 'loans',
  optIn: ['sms'],
})
const NewLogin = defineNotification('new-login', {
  data: t.Object({ city: t.String() }),
  title: 'New sign-in to your account',
  body: (d) => `Someone signed in from ${d.city}.`,
  channels: { inApp: true, email: true },
  category: 'security',
  required: ['email'],
})

const people: NotificationUser[] = [
  { id: 'ada', email: 'ada@example.com', phone: '+919876543210' },
  { id: 'ravi', email: 'ravi@example.com' },
  { id: 'noor' },
]
const users = (ids: string[]) => people.filter((p) => ids.includes(String(p.id)))

const open: { stop(): Promise<void> }[] = []
afterEach(async () => {
  for (const t of open.splice(0)) await t.stop()
})
type Options = { [K in keyof NotificationsOptions]?: NotificationsOptions[K] | undefined }
function start(options: Options = {}, app = createApp(quiet)) {
  const built = app.use(
    notifications({
      types: [LoanDue, NewLogin],
      users,
      appUrl: 'https://library.example',
      ...options,
    } as NotificationsOptions),
  )
  const test = testApp(built)
  open.push(test)
  const call = async (user: string, method: string, path = '', body?: unknown, headers = {}) => {
    const res = await test.request(`/notifications${path}`, {
      method,
      user,
      headers: { ...(body !== undefined && { 'content-type': 'application/json' }), ...headers },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    })
    const text = await res.text()
    return { status: res.status, body: text ? JSON.parse(text) : undefined }
  }
  const run = <T>(fn: () => T) => runWithContext(test as never, fn as never) as Promise<Awaited<T>>
  return { test, call, run, sent: () => test.queue.run('notification-send') }
}

describe('notify', () => {
  it('stores it, and sends mail and push but not a channel people have to turn on', async () => {
    const { test, call, run, sent } = start()
    await call('ada', 'POST', '/devices', { token: 'phone-1', platform: 'android' })
    await run(() => notify('ada', LoanDue, loan))

    expect(test.mail.sent).toHaveLength(0) // queued, not sent in the caller
    await sent()
    expect(test.mail.sent).toHaveLength(1)
    expect(test.mail.sent[0]).toMatchObject({
      to: 'ada@example.com',
      subject: '"Dune" is due',
      text: '"Dune" is due\n\nPlease return it by 5 Jan.\n\nhttps://library.example/loans/l-1',
    })
    expect(test.sms.sent).toHaveLength(0)
    const list = await call('ada', 'GET')
    expect(list.body).toEqual({
      data: [
        {
          id: expect.any(String),
          type: 'loan-due',
          title: '"Dune" is due',
          body: 'Please return it by 5 Jan.',
          url: '/loans/l-1',
          data: loan,
          readAt: null,
          createdAt: expect.any(String),
        },
      ],
      meta: { unread: 1, next: null },
    })
    expect(test.push.sent).toEqual([
      {
        device: expect.objectContaining({ token: 'phone-1', platform: 'android', userId: 'ada' }),
        message: {
          title: '"Dune" is due',
          body: 'Please return it by 5 Jan.',
          url: '/loans/l-1',
          data: { notificationId: list.body.data[0].id, type: 'loan-due' },
        },
      },
    ])
  })

  it('follows each person’s own settings, and never lets a required channel be turned off', async () => {
    const { test, call, run, sent } = start()
    const off = await call('ada', 'PUT', '/preferences', {
      category: 'loans',
      channel: 'email',
      enabled: false,
    })
    expect(off.body.data[0]).toEqual({
      category: 'loans',
      channels: [
        { channel: 'inApp', enabled: true, required: false },
        { channel: 'email', enabled: false, required: false },
        { channel: 'sms', enabled: false, required: false },
        { channel: 'push', enabled: true, required: false },
      ],
    })
    await call('ada', 'PUT', '/preferences', { category: 'loans', channel: 'sms', enabled: true })
    const refused = await call('ada', 'PUT', '/preferences', {
      category: 'security',
      channel: 'email',
      enabled: false,
    })
    expect([refused.status, refused.body.code]).toEqual([409, 'NOTIFICATION_REQUIRED'])
    const unknown = await call('ada', 'PUT', '/preferences', {
      category: 'security',
      channel: 'sms',
      enabled: true,
    })
    expect([unknown.status, unknown.body.code]).toEqual([404, 'NOTIFICATION_SETTING_NOT_FOUND'])

    await run(async () => {
      await notify(['ada', 'ravi'], LoanDue, loan)
      await notify('ada', NewLogin, { city: 'Kochi' })
    })
    await sent()
    expect(test.mail.sent.map((m) => [m.to, m.subject])).toEqual([
      ['ravi@example.com', '"Dune" is due'],
      ['ada@example.com', 'New sign-in to your account'],
    ])
    expect(test.sms.sent).toEqual([
      { to: '+919876543210', template: 'due-reminder', variables: loan },
    ])
  })

  it('takes people as objects, leaves out channels they have no address for', async () => {
    const { test, call, run, sent } = start({ users: undefined })
    await run(() => notify([{ id: 7, email: 'seven@example.com' }, { id: 'noor' }], LoanDue, loan))
    await sent()
    expect(test.mail.sent.map((m) => m.to)).toEqual(['seven@example.com'])
    expect((await call('7', 'GET')).body.meta.unread).toBe(1)
    expect((await call('noor', 'GET')).body.meta.unread).toBe(1)
    await expect(run(() => notify('ada', LoanDue, loan))).rejects.toThrow('notifications({ users')
  })

  it('sends once per person and key', async () => {
    const { test, call, run, sent } = start()
    await run(() => notify('ada', LoanDue, loan, { key: 'due:l-1' }))
    await run(() => notify(['ada', 'ravi'], LoanDue, loan, { key: 'due:l-1' }))
    await run(() => notify('ada', LoanDue, loan, { key: 'due:l-2' }))
    await sent()
    expect(test.mail.sent.map((m) => m.to)).toEqual([
      'ada@example.com',
      'ravi@example.com',
      'ada@example.com',
    ])
    expect((await call('ada', 'GET')).body.meta.unread).toBe(2)
  })

  it('remembers the key of a notification that is not shown in the app', async () => {
    const Quiet = defineNotification('receipt', {
      data: t.Object({}),
      title: 'Receipt',
      channels: { email: true },
    })
    const { test, call, run, sent } = start({ types: [Quiet] })
    for (let i = 0; i < 2; i++) await run(() => notify('ada', Quiet, {}, { key: 'r-1' }))
    await sent()
    expect(test.mail.sent).toHaveLength(1)
    expect((await call('ada', 'GET')).body).toEqual({ data: [], meta: { unread: 0, next: null } })
  })

  it('uses a mail template, and functions that see the person', async () => {
    const Ready = defineNotification('book-ready', {
      data: t.Object({ title: t.String() }),
      title: (d) => `${d.title} is ready`,
      channels: {
        email: mailTemplate('book-ready', {
          props: t.Object({ title: t.String() }),
          subject: (p) => `Ready: ${p.title}`,
          render: (p) => `<h1>${p.title}</h1>`,
        }),
        sms: (d, user) => ({
          template: 'ready',
          variables: { title: d.title, to: String(user.id) },
        }),
        push: (d) => ({ title: 'Ready', tag: `ready:${d.title}`, data: { shelf: 'A' } }),
      },
    })
    const { test, call, run, sent } = start({ types: [Ready] })
    await call('ada', 'POST', '/devices', { token: 'p', platform: 'ios' })
    await run(() => notify('ada', Ready, { title: 'Emma' }))
    await sent()
    expect(test.mail.sent[0]).toMatchObject({ subject: 'Ready: Emma', html: '<h1>Emma</h1>' })
    expect(test.sms.sent[0]).toMatchObject({ template: 'ready', variables: { to: 'ada' } })
    expect(test.push.sent[0]?.message).toMatchObject({
      title: 'Ready',
      tag: 'ready:Emma',
      data: { shelf: 'A', type: 'book-ready' },
    })
  })

  it('escapes the plain mail and links only to web addresses', async () => {
    const Note = defineNotification('note', {
      data: t.Object({ text: t.String(), url: t.String() }),
      title: (d) => d.text,
      url: (d) => d.url,
      channels: { email: true },
    })
    const { test, run, sent } = start({ types: [Note], appUrl: undefined })
    await run(() =>
      notify('ada', Note, { text: '<b>Hi</b>\r\nBcc: x', url: 'javascript:alert(1)' }),
    )
    await sent()
    expect(test.mail.sent[0]?.subject).toBe('<b>Hi</b> Bcc: x')
    expect(test.mail.sent[0]?.html).not.toContain('<b>')
    expect(test.mail.sent[0]?.html).not.toContain('javascript')
  })

  it('refuses wrong data, unlisted notifications and nobody', async () => {
    const { run } = start({ types: [LoanDue] })
    await expect(run(() => notify('ada', LoanDue, { loanId: 1 } as never))).rejects.toThrow(
      'does not match its schema',
    )
    await expect(run(() => notify('ada', NewLogin, { city: 'x' }))).rejects.toThrow('NewLogin')
    await expect(run(() => notify(undefined as never, LoanDue, loan))).rejects.toThrow('no one')
    await expect(notify('ada', LoanDue, loan)).rejects.toThrow('outside a request')
    await run(() => notify('nobody-we-know', LoanDue, loan))
    await run(() => notify([], LoanDue, loan))
  })
})

describe('the routes', () => {
  it('page, filter, mark read and delete a person’s own notifications only', async () => {
    const { call, run } = start()
    for (const title of ['A', 'B', 'C']) {
      await run(() => notify(['ada', 'ravi'], LoanDue, { ...loan, title }))
    }
    const first = (await call('ada', 'GET', '?limit=2')).body
    expect(first.data.map((n: { data: { title: string } }) => n.data.title)).toEqual(['C', 'B'])
    const rest = (await call('ada', 'GET', `?limit=2&before=${first.meta.next}`)).body
    expect(rest.data.map((n: { data: { title: string } }) => n.data.title)).toEqual(['A'])
    expect(rest.meta.next).toBeNull()

    const id = first.data[0].id
    expect((await call('ravi', 'PUT', '/read', { ids: [id] })).body).toEqual({ read: 0 })
    expect((await call('ravi', 'DELETE', `/${id}`)).status).toBe(404)
    expect((await call('ada', 'PUT', '/read', { ids: [id] })).body).toEqual({ read: 1 })
    expect((await call('ada', 'GET', '?unread=true')).body.data).toHaveLength(2)
    expect((await call('ada', 'PUT', '/read')).body).toEqual({ read: 2 })
    expect((await call('ada', 'DELETE', `/${id}`)).status).toBe(204)
    expect((await call('ada', 'GET')).body.data).toHaveLength(2)
    expect((await call('ravi', 'GET')).body.meta.unread).toBe(3)
  })

  it('need a login', async () => {
    const { test } = start()
    for (const path of ['', '/stream', '/preferences', '/push']) {
      expect((await test.request(`/notifications${path}`)).status).toBe(401)
    }
  })

  it('send a new notification live to that person only', async () => {
    const { test, run } = start()
    const read = async (user: string) => {
      const res = await test.request('/notifications/stream', { user })
      const reader = (res.body as ReadableStream<Uint8Array>).getReader()
      let text = ''
      void (async () => {
        for (;;) {
          const chunk = await reader.read()
          if (chunk.done) return
          text += new TextDecoder().decode(chunk.value)
        }
      })()
      return () => text
    }
    const [ada, ravi] = [await read('ada'), await read('ravi')]
    await run(() => notify('ada', NewLogin, { city: 'Kochi' }))
    await Bun.sleep(20)
    expect(ada()).toContain('event: notification')
    expect(ada()).toContain('Someone signed in from Kochi.')
    expect(ravi()).not.toContain('Kochi')
  })

  it('keep a tenant’s notifications in the tenant', async () => {
    const app = createApp({ ...quiet, tenant: tenantFromHeader('x-tenant') })
    const { call, run } = start({}, app as never)
    await run(() => withTenant('north', () => notify('ada', NewLogin, { city: 'Kochi' })))
    await run(() => notify('ada', NewLogin, { city: 'Pune' }))
    const seen = async (tenant?: string) =>
      (await call('ada', 'GET', '', undefined, tenant ? { 'x-tenant': tenant } : {})).body.data.map(
        (n: { data: { city: string } }) => n.data.city,
      )
    expect(await seen('north')).toEqual(['Pune', 'Kochi'])
    expect(await seen('south')).toEqual(['Pune'])
    expect(await seen()).toEqual(['Pune'])
  })
})

describe('push devices', () => {
  const push = (over: Partial<PushProvider> = {}) => {
    const sent: string[] = []
    const provider: PushProvider = {
      publicKey: 'public',
      accepts: (d) => d.platform !== 'web' || d.token.startsWith('https://push.example/'),
      async send(device) {
        sent.push(device.token)
        return undefined
      },
      ...over,
    }
    return { sent, provider }
  }
  const withPush = (provider: PushProvider) => {
    const built = createApp(quiet).use(notifications({ types: [LoanDue], users }))
    const test = testApp(built, { overrides: [[Push, provider]] })
    open.push(test)
    const register = (user: string, body: unknown) =>
      test.request('/notifications/devices', {
        method: 'POST',
        user,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    const send = async () => {
      await runWithContext(test as never, () => notify(['ada', 'ravi'], LoanDue, loan))
      await test.queue.run('notification-send')
    }
    return { test, register, send }
  }
  const keys = { p256dh: 'k', auth: 'a' }

  it('store a browser subscription as it is, and refuse an address the provider does not accept', async () => {
    const { sent, provider } = push()
    const { test, register, send } = withPush(provider)
    const good = { endpoint: 'https://push.example/1', expirationTime: null, keys }
    expect((await register('ada', good)).status).toBe(201)
    const bad = await register('ada', { endpoint: 'http://169.254.169.254/', keys })
    expect([bad.status, ((await bad.json()) as { code: string }).code]).toEqual([
      400,
      'PUSH_DEVICE_REFUSED',
    ])
    await send()
    expect(sent).toEqual(['https://push.example/1'])
    const key = await test.request('/notifications/push', { user: 'ada' })
    expect(await key.json()).toEqual({ publicKey: 'public' })
  })

  it('move to the person who registered last, and stop when removed', async () => {
    const { sent, provider } = push()
    const { test, register, send } = withPush(provider)
    await register('ada', { token: 'shared', platform: 'ios' })
    const { id } = (await (
      await register('ravi', { token: 'shared', platform: 'ios' })
    ).json()) as { id: string }
    await send()
    expect(sent).toEqual(['shared'])
    const remove = (user: string) =>
      test.request(`/notifications/devices/${id}`, { method: 'DELETE', user })
    expect((await remove('ada')).status).toBe(204) // not hers: nothing happens
    await send()
    expect(sent).toHaveLength(2)
    await remove('ravi')
    await send()
    expect(sent).toHaveLength(2)
  })

  it('are forgotten when the push service says they are gone', async () => {
    const gone: string[] = []
    const { provider } = push({
      async send(device) {
        gone.push(device.token)
        return { gone: true }
      },
    })
    const { register, send } = withPush(provider)
    await register('ada', { token: 'old', platform: 'android' })
    await send()
    await send()
    expect(gone).toEqual(['old'])
  })

  it('are at most 20 per person', async () => {
    const { sent, provider } = push()
    const { register, send } = withPush(provider)
    for (let i = 0; i < 22; i++) {
      await register('ada', { token: `t-${i}`, platform: 'ios' })
      await Bun.sleep(2)
    }
    await send()
    expect(sent).toHaveLength(20)
    expect(sent).not.toContain('t-0')
  })
})

describe('setup mistakes', () => {
  it('are refused where they are written', () => {
    const data = t.Object({})
    expect(() => defineNotification('Loan Due', { data, title: 'x' })).toThrow('lower-case')
    expect(() => defineNotification('a', { data, title: 'x', channels: {} })).toThrow('no channel')
    expect(() => defineNotification('a', { data, title: 'x', required: ['sms'] })).toThrow("'sms'")
    expect(() =>
      defineNotification('a', { data, title: 'x', required: true, optIn: ['inApp'] }),
    ).toThrow('both')
    expect(() => notifications({ types: [LoanDue, LoanDue] })).toThrow('unique')
    expect(() => notifications({ types: [], appUrl: 'library.example' })).toThrow('full address')
  })

  it('stop a production app whose notification has no provider for a channel', async () => {
    const answer = async (type: typeof NewLogin) => {
      const app = createApp(quiet).use(notifications({ types: [type], users }))
      return (await app.handle(new Request('http://localhost/notifications'))).status
    }
    const inAppOnly = defineNotification('new-login', {
      data: t.Object({ city: t.String() }),
      title: 'New sign-in',
    })
    await withEnv({ NODE_ENV: 'production' }, async () => {
      expect(await answer(inAppOnly)).toBe(401) // started: only the login is missing
      expect(await answer(NewLogin)).toBe(500)
    })
  })
})

notificationStoreContract('memory', () => ({ store: memoryNotificationStore() }))

it('each testApp() starts with no notifications', async () => {
  const app = createApp(quiet).use(notifications({ types: [NewLogin], users }))
  for (const _ of [1, 2]) {
    const test = testApp(app)
    await runWithContext(test as never, () => notify('ada', NewLogin, { city: 'Kochi' }))
    const list = await test.as('ada').notifications.get({ query: {} })
    expect(list.data?.meta.unread).toBe(1)
    await test.stop()
  }
})
