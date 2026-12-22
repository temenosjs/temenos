import { createHash } from 'node:crypto'
import type { Static, TSchema } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { getContext, onCommit } from '../context'
import { transaction } from '../database'
import { activeTransaction, rawClient } from '../database/database'
import { TemenosConfigError } from '../errors/config-error'
import { storeOf as outboxOf } from '../events/engine'
import { job, queue } from '../jobs'
import { deliver as deliverMail, prepare as prepareMail } from '../mail'
import {
  Database,
  type MailMessage,
  type NotificationChannel,
  type NotificationPreference,
  type NotificationRecord,
  type NotificationStore,
  Push,
  type PushMessage,
} from '../plugins/contracts'
import { currentRegistry, getProvider, type Registry, warnOnce } from '../plugins/registry'
import { defineChannel, realtime } from '../realtime'
import { t } from '../schemas/t'
import { E164, maskPhone, type SmsMessage, sms } from '../sms'
import {
  type AnyNotification,
  channelsOf,
  type NotificationDefinition,
  type NotificationUser,
} from './define'
import { memoryNotificationStore } from './memory'

/** An app's notification settings, from `notifications()`. */
export interface NotificationConfig {
  readonly types: ReadonlyMap<string, AnyNotification>
  readonly users: ((ids: string[]) => unknown) | undefined
  readonly appUrl: string | undefined
}

const configs = new WeakMap<Registry, NotificationConfig>()
const memory = new WeakMap<Registry, NotificationStore>()

/** Starts an app with no tables empty again: each `testApp()` does, so tests do not see each other's. */
export const forgetNotifications = (registry: Registry): void => void memory.delete(registry)

export const configure = (registry: Registry, config: NotificationConfig): void =>
  void configs.set(registry, config)

/** Notifications as the client reads them. */
export const notificationView = t.Object({
  id: t.String(),
  type: t.String(),
  title: t.String(),
  body: t.Union([t.String(), t.Null()]),
  url: t.Union([t.String(), t.Null()]),
  data: t.Unknown(),
  readAt: t.Union([t.String(), t.Null()]),
  createdAt: t.String(),
})

/** The realtime channel (and SSE event) new in-app notifications are sent on. */
export const notificationChannel = defineChannel('notification', notificationView)

export const viewOf = (record: NotificationRecord): Static<typeof notificationView> => ({
  id: record.id,
  type: record.type,
  title: record.title,
  body: record.body,
  url: record.url,
  data: record.data,
  readAt: record.readAt?.toISOString() ?? null,
  createdAt: record.createdAt.toISOString(),
})

/** The store of the app handling this request or job, and the handle of its open transaction. */
export function storeNow(what: string): {
  registry: Registry
  store: NotificationStore
  durable: boolean
  tx: () => unknown
} {
  const registry = currentRegistry()
  if (!registry) {
    throw new TemenosConfigError(
      `${what} was called outside a request or job, so there is no app to send from. Call it from a route handler, a service called by one, a listener or a job; in a script or test wrap it in runWithContext(app, fn).`,
    )
  }
  const database = getProvider(registry, Database)
  if (database?.notifications) {
    const client = rawClient(database.client)
    return {
      registry,
      store: database.notifications,
      durable: true,
      tx: () => activeTransaction(client),
    }
  }
  if (process.env.NODE_ENV === 'production') {
    warnOnce(
      registry,
      'notifications:memory',
      "notifications, people's preferences and push devices are kept in this process's memory: they are lost on a restart and not shared between instances. Add the tables: notificationTables() from @temenosjs/drizzle, passed to drizzle(db, { notifications }).",
    )
  }
  let store = memory.get(registry)
  if (!store) {
    store = memoryNotificationStore()
    memory.set(registry, store)
  }
  return { registry, store, durable: false, tx: () => undefined }
}

/** Whether a person gets a notification on a channel, given the choices they made. */
export function wants(
  definition: AnyNotification,
  channel: NotificationChannel,
  userId: string,
  choices: readonly NotificationPreference[],
): boolean {
  if (definition.required.includes(channel)) return true
  const choice = choices.find(
    (c) => c.userId === userId && c.category === definition.category && c.channel === channel,
  )
  return choice ? choice.enabled : !definition.optIn.includes(channel)
}

/** One message on its way out: what the queue keeps. */
type Outgoing =
  | { channel: 'email'; message: MailMessage }
  | { channel: 'sms'; message: SmsMessage }
  | { channel: 'push'; userId: string; deviceId: string; message: PushMessage }

/** The name of the job that sends emails, texts and pushes of notifications. */
export const SEND_JOB = 'notification-send'

/** Sends one email, text or push: each is a job of its own, so one that fails is retried alone. */
export const makeSendJob = () =>
  job(
    SEND_JOB,
    async (outgoing: Outgoing) => {
      const { registry, store, tx } = storeNow('a notification')
      if (outgoing.channel === 'email') return void (await deliverMail(registry, outgoing.message))
      if (outgoing.channel === 'sms') return void (await sms.send(outgoing.message))
      const { userId, deviceId, message } = outgoing
      // read again: by now the device may be gone, or signed in as someone else
      const device = (await store.devices(tx(), [userId])).find((d) => d.id === deviceId)
      if (!device) return
      const provider = getProvider(registry, Push)
      if (!provider) {
        if (process.env.NODE_ENV === 'production') {
          throw new TemenosConfigError(
            'a push notification needs a Push provider, but none is installed. Add one before notifications(), for example app.use(webPush({ subject: "mailto:help@library.example" })).',
          )
        }
        registry.logger.info('push not sent: no Push plugin is installed (development)', {
          platform: device.platform,
          title: message.title,
          body: message.body,
        })
        return
      }
      const result = await provider.send(device, message)
      if (result?.gone) await store.removeDevice(tx(), { userId, id: deviceId })
    },
    { retry: { attempts: 5, backoff: 'exponential', delay: 30 } },
  )

/** Queues one message; with an outbox, a part of the open transaction. */
async function dispatch(registry: Registry, outgoing: Outgoing, joined: boolean): Promise<void> {
  const add = () => queue.add<Outgoing>({ jobName: SEND_JOB }, outgoing)
  // the caller's transaction, and no outbox to write the job in: hand it over once it commits
  if (joined && !outboxOf(registry) && onCommit(add)) return
  await add()
}

/** Longest push body: what a phone shows, and well inside the 4 KB services accept. */
const PUSH_BODY = 500
const PUSH_TITLE = 200
const cut = (text: string, max: number) => {
  const letters = [...text]
  return letters.length > max ? `${letters.slice(0, max - 1).join('')}…` : text
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

function absolute(url: string | null, appUrl: string | undefined): string | undefined {
  if (!url) return undefined
  try {
    const full = new URL(url, appUrl)
    return full.protocol === 'https:' || full.protocol === 'http:' ? full.href : undefined
  } catch {
    return undefined
  }
}

/** The mail of `email: true`: the notification's own words, and a link when there is a full one. */
function plainMail(title: string, body: string | null, link: string | undefined) {
  const paragraphs = (body ?? '')
    .split(/\n{2,}/)
    .filter((p) => p.trim())
    .map((p) => `<p>${escapeHtml(p).replaceAll('\n', '<br>')}</p>`)
  const html = [
    `<p><strong>${escapeHtml(title)}</strong></p>`,
    ...paragraphs,
    ...(link ? [`<p><a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p>`] : []),
  ].join('\n')
  const text = [title, body, link].filter(Boolean).join('\n\n')
  return { subject: oneLine(title), html, text }
}

function smsVariables(data: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries((data ?? {}) as Record<string, unknown>)) {
    if (typeof value === 'string' || typeof value === 'number') out[key] = String(value)
  }
  return out
}

/** What one notification says to one person. */
function render(definition: AnyNotification, data: unknown, user: NotificationUser) {
  const say = (value: unknown): string | null => {
    const text = typeof value === 'function' ? value(data, user) : value
    return text === undefined || text === null || text === '' ? null : String(text)
  }
  return {
    title: say(definition.title) ?? definition.name,
    body: say(definition.body),
    url: say(definition.url),
  }
}

/** Options of `notify`. */
export interface NotifyOptions {
  /**
   * Sends it once per person: a later `notify` of this notification with the same key does nothing
   * for those who got it. Use it where the code may run twice, such as a listener, a job or a cron
   * (`key: \`due:${loan.id}\``). Remembered for as long as notifications are kept (90 days by default).
   */
  key?: string
}

/** Who to notify: an id (looked up with `notifications({ users })`) or the person's own fields. */
type Recipient = string | number | NotificationUser

async function resolveRecipients(
  registry: Registry,
  config: NotificationConfig,
  definition: AnyNotification,
  to: Recipient | readonly Recipient[],
): Promise<Map<string, NotificationUser>> {
  const people = new Map<string, NotificationUser>()
  const ids: string[] = []
  for (const one of (Array.isArray(to) ? to : [to]) as readonly Recipient[]) {
    if (typeof one === 'object' && one !== null) {
      if (one.id === undefined || one.id === null || one.id === '') {
        throw new TemenosConfigError(`notify(${definition.name}): a person has no \`id\`.`)
      }
      people.set(String(one.id), one)
    } else if (one === undefined || one === null || one === '') {
      throw new TemenosConfigError(
        `notify(${definition.name}): there is no one to notify (${String(one)}). Pass a user id, a user, or a list of them.`,
      )
    } else ids.push(String(one))
  }
  const missing = [...new Set(ids)].filter((id) => !people.has(id))
  if (missing.length === 0) return people
  if (!config.users) {
    const needs = channelsOf(definition).filter((c) => c === 'email' || c === 'sms')
    if (needs.length > 0) {
      throw new TemenosConfigError(
        `notify(${definition.name}) was given a user id, but it sends by ${needs.join(' and ')} and there is no way to find the address. Set notifications({ users: (ids) => ... }) to look people up, or pass the person: { id, email, phone }.`,
      )
    }
    for (const id of missing) people.set(id, { id } as NotificationUser)
    return people
  }
  const found = (await config.users(missing)) as readonly NotificationUser[]
  for (const user of found) {
    if (missing.includes(String(user.id))) people.set(String(user.id), user)
  }
  const unknown = missing.filter((id) => !people.has(id))
  if (unknown.length > 0) {
    registry.logger.warn('not notified: `users` did not return these people', {
      notification: definition.name,
      userIds: unknown.slice(0, 20),
      count: unknown.length,
    })
  }
  return people
}

/**
 * Notifies one person or many: in the app, by email, by text message and on their devices, as
 * `defineNotification()` says and as each person's own settings allow. Resolves once everything is
 * stored and queued; emails, texts and pushes are sent by a background job, each retried on its own.
 *
 * Inside `transaction()` it belongs to the transaction: nothing is sent when it rolls back.
 *
 * @example
 * import { notify } from 'temenos'
 *
 * await notify(loan.memberId, LoanDue, { loanId: loan.id, title: book.title, dueOn: '5 Jan' })
 * await notify([ada, ravi], LoanDue, data, { key: `due:${loan.id}` })
 */
export async function notify<Schema extends TSchema>(
  to: Recipient | readonly Recipient[],
  definition: NotificationDefinition<Schema>,
  data: Static<Schema>,
  options: NotifyOptions = {},
): Promise<void> {
  const { registry, store, durable, tx } = storeNow(`notify(${definition.name})`)
  const config = configs.get(registry)
  if (config?.types.get(definition.name) !== definition) {
    throw new TemenosConfigError(
      config
        ? `notify(${definition.name}): this notification is not in the app's list. Add it: notifications({ types: [..., ${definition.name.replace(/[.-](.)/g, (_, c: string) => c.toUpperCase()).replace(/^./, (c) => c.toUpperCase())}] }).`
        : `notify(${definition.name}): the app has no notifications. Add them in app.ts, after your mail, SMS and push plugins and before your modules: app.use(notifications({ types: [...] })).`,
    )
  }
  if (options.key !== undefined && !options.key) {
    throw new TemenosConfigError(`notify(${definition.name}): \`key\` is empty.`)
  }
  const json = JSON.parse(JSON.stringify(data ?? null)) as Static<Schema>
  if (!Value.Check(definition.data, json)) {
    const first = [...Value.Errors(definition.data, json)][0]
    throw new TemenosConfigError(
      `notify(${definition.name}): the data does not match its schema (${first?.path.replace(/^\//, '') || 'data'}: ${first?.message ?? 'invalid'}). It is kept as JSON, so dates must be ISO strings.`,
    )
  }

  const people = await resolveRecipients(registry, config, definition, to)
  if (people.size === 0) return
  const userIds = [...people.keys()]
  const channels = channelsOf(definition)
  const choices = await store.preferences(tx(), userIds)
  const devices = channels.includes('push') ? await store.devices(tx(), userIds) : []
  const tenantId = getContext()?.tenantId ?? null
  const dedupeKey =
    options.key === undefined
      ? null
      : createHash('sha256')
          .update(JSON.stringify([definition.name, tenantId, options.key]))
          .digest('hex')

  // everything is worked out before anything is stored, so a template that throws sends nothing
  const records: NotificationRecord[] = []
  const outgoing = new Map<string, Outgoing[]>()
  for (const [userId, user] of people) {
    const { title, body, url } = render(definition, json, user)
    const skip = (channel: NotificationChannel, reason: string) =>
      registry.logger.debug('notification channel skipped', {
        notification: definition.name,
        userId,
        channel,
        reason,
      })
    const on = channels.filter((channel) => {
      const wanted = wants(definition, channel, userId, choices)
      if (!wanted) skip(channel, 'turned off by the person')
      return wanted
    })
    const id = Bun.randomUUIDv7()
    const messages: Outgoing[] = []
    if (on.includes('email')) {
      if (!user.email) skip('email', 'no email address')
      else {
        const { email } = definition.channels
        const content =
          typeof email === 'function'
            ? email(json, user)
            : typeof email === 'object'
              ? { template: email, props: json as Record<string, unknown> }
              : plainMail(title, body, absolute(url, config.appUrl))
        const { props: _props, ...message } = await prepareMail({ to: user.email, ...content })
        messages.push({ channel: 'email', message: { ...message, idempotencyKey: id } })
      }
    }
    if (on.includes('sms')) {
      if (!user.phone) skip('sms', 'no phone number')
      else if (!E164.test(user.phone)) {
        registry.logger.warn('text not sent: the phone number is not in international format', {
          notification: definition.name,
          userId,
          phone: maskPhone(user.phone),
        })
      } else {
        const { sms: text } = definition.channels
        const content =
          typeof text === 'function'
            ? text(json, user)
            : { template: text as string, variables: smsVariables(json) }
        messages.push({ channel: 'sms', message: { to: user.phone, ...content } })
      }
    }
    if (on.includes('push')) {
      const mine = devices.filter((device) => device.userId === userId)
      if (mine.length === 0) skip('push', 'no device')
      else {
        const { push } = definition.channels
        const own = typeof push === 'function' ? push(json, user) : {}
        const text = own.body ?? body
        const link = own.url ?? url
        const message: PushMessage = {
          title: cut(own.title ?? title, PUSH_TITLE),
          ...(text && { body: cut(text, PUSH_BODY) }),
          ...(link && { url: link }),
          ...(own.tag && { tag: own.tag }),
          data: { ...own.data, notificationId: id, type: definition.name },
        }
        for (const device of mine) {
          messages.push({ channel: 'push', userId, deviceId: device.id, message })
        }
      }
    }
    const inApp = on.includes('inApp')
    if (inApp || (dedupeKey !== null && messages.length > 0)) {
      records.push({
        id,
        userId,
        tenantId,
        type: definition.name,
        title,
        body,
        url,
        data: json,
        inApp,
        dedupeKey,
        readAt: null,
        createdAt: new Date(),
      })
    }
    if (inApp || messages.length > 0) outgoing.set(id, messages)
  }
  if (outgoing.size === 0) return

  const joined = Boolean(getContext()?.commit)
  const write = async () => {
    const stored = new Set(records.length > 0 ? await store.insert(tx(), records) : [])
    const shown = new Map(records.map((record) => [record.id, record]))
    for (const [id, messages] of outgoing) {
      const record = shown.get(id)
      // this person already got it (`key`)
      if (record && !stored.has(id)) continue
      for (const message of messages) await dispatch(registry, message, joined)
      if (record?.inApp) {
        const show = () => showLive(registry, record)
        if (!onCommit(show)) await show()
      }
    }
  }
  // stored and queued together, or not at all
  if (durable && !joined) await transaction(write)
  else await write()
}

/** Sends a stored notification to the person's open streams and sockets. Never fails the caller. */
async function showLive(registry: Registry, record: NotificationRecord): Promise<void> {
  try {
    await realtime.publish(notificationChannel, viewOf(record), {
      to: { userId: record.userId, ...(record.tenantId !== null && { tenantId: record.tenantId }) },
    })
  } catch (error) {
    registry.logger.warn('a notification was stored but could not be sent live', {
      notification: record.type,
      err: error,
    })
  }
}
