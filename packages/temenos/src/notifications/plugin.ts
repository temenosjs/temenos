import { createHash } from 'node:crypto'
import type { Static } from '@sinclair/typebox'
import { currentTenant } from '../context'
import { type Duration, toMilliseconds } from '../duration'
import { BadRequestException, ConflictException, NotFoundException } from '../errors'
import { TemenosConfigError } from '../errors/config-error'
import { cron } from '../jobs'
import {
  Mail,
  type NotificationChannel,
  type NotificationPreference,
  Push,
  type PushDevice,
  Sms,
} from '../plugins/contracts'
import { definePlugin } from '../plugins/define-plugin'
import { getProvider, registryOf } from '../plugins/registry'
import { realtime } from '../realtime'
import { routes } from '../routes/routes'
import { t } from '../schemas/t'
import { type AnyNotification, CHANNELS, channelsOf, type NotificationUser } from './define'
import {
  configure,
  makeSendJob,
  notificationChannel,
  notificationView,
  storeNow,
  viewOf,
  wants,
} from './notify'

/** Options of `notifications()`. */
export interface NotificationsOptions<Prefix extends string = '/notifications'> {
  /** Every notification the app sends. The list also makes the settings page people see. */
  types: readonly AnyNotification[]
  /**
   * Finds people by id, so `notify()` can be given ids. Return those you know, in any order, with
   * their `email` and `phone` and whatever else your notifications use.
   */
  users?: (ids: string[]) => Promise<readonly NotificationUser[]> | readonly NotificationUser[]
  /** Where the routes are. Default `'/notifications'`. */
  prefix?: Prefix
  /** Your app's address (`https://library.example`), to turn a notification's path into a link in emails. */
  appUrl?: string
  /** How long notifications are kept: a duration such as `'90d'` (the default), or `false` for ever. */
  keep?: Duration | false
}

/** Devices kept per person; registering one more forgets the one registered longest ago. */
const MAX_DEVICES = 20

const channelName = t.Union([
  t.Literal('inApp'),
  t.Literal('email'),
  t.Literal('sms'),
  t.Literal('push'),
])

const preferenceView = t.Object({
  category: t.String(),
  channels: t.Array(
    t.Object({ channel: channelName, enabled: t.Boolean(), required: t.Boolean() }),
  ),
})

/** What a browser's `subscription.toJSON()` gives, or a phone's token. */
const deviceBody = t.Union([
  t.Object({
    endpoint: t.String({ minLength: 1, maxLength: 2048 }),
    keys: t.Object({
      p256dh: t.String({ minLength: 1, maxLength: 200 }),
      auth: t.String({ minLength: 1, maxLength: 100 }),
    }),
    expirationTime: t.Optional(t.Union([t.Number(), t.Null()])),
  }),
  t.Object({
    token: t.String({ minLength: 1, maxLength: 2048 }),
    platform: t.Union([t.Literal('ios'), t.Literal('android'), t.Literal('web')]),
  }),
])

function deviceOf(body: Static<typeof deviceBody>, userId: string): PushDevice {
  const browser = 'endpoint' in body
  const token = browser ? body.endpoint : body.token
  return {
    id: createHash('sha256').update(token).digest('hex'),
    userId,
    platform: browser ? 'web' : body.platform,
    token,
    keys: browser ? { p256dh: body.keys.p256dh, auth: body.keys.auth } : null,
    updatedAt: new Date(),
  }
}

/** The settings of one person: each category with its channels, on or off. */
function settings(
  types: readonly AnyNotification[],
  userId: string,
  choices: readonly NotificationPreference[],
): Static<typeof preferenceView>[] {
  const categories = new Map<string, AnyNotification[]>()
  for (const type of types) {
    categories.set(type.category, [...(categories.get(type.category) ?? []), type])
  }
  return [...categories].map(([category, members]) => ({
    category,
    channels: CHANNELS.flatMap((channel) => {
      const using = members.filter((type) => channelsOf(type).includes(channel))
      if (using.length === 0) return []
      // several notifications share the setting: it can be turned off when it changes any of them
      const optional = using.filter((type) => !type.required.includes(channel))
      return [
        {
          channel,
          enabled:
            optional.length === 0 || optional.some((type) => wants(type, channel, userId, choices)),
          required: optional.length === 0,
        },
      ]
    }),
  }))
}

function notificationRoutes<const Prefix extends string>(
  prefix: Prefix,
  types: readonly AnyNotification[],
) {
  const owner = (user: { id: string }) => ({ userId: String(user.id), tenantId: currentTenant() })
  return routes(prefix, { tag: 'Notifications' })
    .get(
      '/',
      async ({ user, query }) => {
        const { store, tx } = storeNow('GET notifications')
        const limit = query.limit ?? 20
        const who = owner(user)
        const rows = await store.list(tx(), {
          ...who,
          limit: limit + 1,
          ...(query.unread && { unread: true }),
          ...(query.before && { before: query.before }),
        })
        const data = rows.slice(0, limit)
        return {
          data: data.map(viewOf),
          meta: {
            unread: await store.unread(tx(), who),
            /** Pass it as `?before=` to read on; `null` on the last page. */
            next: rows.length > limit ? (data.at(-1)?.id ?? null) : null,
          },
        }
      },
      {
        query: t.Object({
          limit: t.Optional(t.Integer({ minimum: 1, maximum: 100 })),
          before: t.Optional(t.String({ maxLength: 100 })),
          unread: t.Optional(t.Boolean()),
        }),
        response: t.Object({
          data: t.Array(notificationView),
          meta: t.Object({ unread: t.Integer(), next: t.Union([t.String(), t.Null()]) }),
        }),
        detail: { summary: 'My notifications, newest first' },
      },
    )
    .get('/stream', ({ request }) => realtime.stream(notificationChannel, request), {
      detail: { summary: 'New notifications as they arrive (Server-Sent Events)' },
    })
    .put(
      '/read',
      async ({ user, body }) => {
        const { store, tx } = storeNow('PUT notifications/read')
        const read = await store.markRead(tx(), {
          ...owner(user),
          at: new Date(),
          ...(body?.ids && { ids: body.ids }),
        })
        return { read }
      },
      {
        body: t.Optional(
          t.Object({
            ids: t.Optional(t.Array(t.String({ maxLength: 100 }), { minItems: 1, maxItems: 100 })),
          }),
        ),
        response: t.Object({ read: t.Integer() }),
        detail: { summary: 'Mark notifications read: those in `ids`, or all of them' },
      },
    )
    .get(
      '/preferences',
      async ({ user }) => {
        const { store, tx } = storeNow('GET notifications/preferences')
        const id = String(user.id)
        return { data: settings(types, id, await store.preferences(tx(), [id])) }
      },
      {
        response: t.Object({ data: t.Array(preferenceView) }),
        detail: { summary: 'What I am notified about, and how' },
      },
    )
    .put(
      '/preferences',
      async ({ user, body }) => {
        const { store, tx } = storeNow('PUT notifications/preferences')
        const id = String(user.id)
        const setting = settings(types, id, [])
          .find((s) => s.category === body.category)
          ?.channels.find((c) => c.channel === body.channel)
        if (!setting) {
          throw new NotFoundException(
            `There is no '${body.channel}' setting for '${body.category}'`,
            { code: 'NOTIFICATION_SETTING_NOT_FOUND' },
          )
        }
        if (setting.required && !body.enabled) {
          throw new ConflictException('These notifications cannot be turned off', {
            code: 'NOTIFICATION_REQUIRED',
          })
        }
        await store.setPreference(tx(), { userId: id, ...body })
        return { data: settings(types, id, await store.preferences(tx(), [id])) }
      },
      {
        body: t.Object({ category: t.String(), channel: channelName, enabled: t.Boolean() }),
        response: t.Object({ data: t.Array(preferenceView) }),
        detail: { summary: 'Turn one channel of a category on or off' },
      },
    )
    .get(
      '/push',
      () => {
        const { registry } = storeNow('GET notifications/push')
        return { publicKey: getProvider(registry, Push)?.publicKey ?? null }
      },
      {
        response: t.Object({ publicKey: t.Union([t.String(), t.Null()]) }),
        detail: { summary: 'The key a browser needs to subscribe to push notifications' },
      },
    )
    .post(
      '/devices',
      async ({ user, body }) => {
        const { registry, store, tx } = storeNow('POST notifications/devices')
        const device = deviceOf(body, String(user.id))
        if (getProvider(registry, Push)?.accepts?.(device) === false) {
          throw new BadRequestException('Push notifications cannot be sent to this device', {
            code: 'PUSH_DEVICE_REFUSED',
          })
        }
        await store.saveDevice(tx(), device)
        const mine = await store.devices(tx(), [device.userId])
        for (const old of mine.slice(MAX_DEVICES)) {
          await store.removeDevice(tx(), { userId: device.userId, id: old.id })
        }
        return { id: device.id }
      },
      {
        body: deviceBody,
        response: t.Object({ id: t.String() }),
        detail: { summary: 'Register this browser or phone for push notifications' },
      },
    )
    .delete(
      '/devices/:id',
      async ({ user, params }) => {
        const { store, tx } = storeNow('DELETE notifications/devices')
        // already gone is what the caller wanted
        await store.removeDevice(tx(), { userId: String(user.id), id: params.id })
      },
      {
        params: t.Object({ id: t.String({ maxLength: 100 }) }),
        detail: { summary: 'Stop push notifications on a device (call it on logout)' },
      },
    )
    .delete(
      '/:id',
      async ({ user, params }) => {
        const { store, tx } = storeNow('DELETE notifications')
        if (!(await store.remove(tx(), { ...owner(user), id: params.id }))) {
          throw new NotFoundException('Notification not found')
        }
      },
      {
        params: t.Object({ id: t.String({ maxLength: 100 }) }),
        detail: { summary: 'Delete a notification' },
      },
    )
}

const PLUGIN_FOR = {
  email: { contract: Mail, example: 'resend({ from })' },
  sms: { contract: Sms, example: 'twilio({ from })' },
  push: { contract: Push, example: 'webPush({ subject })' },
} as const

/**
 * Turns on `notify()`: knows the app's notifications, sends them in the background, and adds the
 * routes a client needs (the list, a live stream, what is read, each person's settings, their push
 * devices). Add it in `app.ts` once, after the database, queue, mail, SMS and push plugins and
 * before your modules.
 *
 * With `notificationTables()` passed to `drizzle(db, { notifications })` everything is stored in
 * your database; without it, in memory.
 *
 * @example
 * import { notifications } from 'temenos'
 *
 * createApp()
 *   .use(drizzle(db, { notifications: schema }))
 *   .use(resend({ from: env.MAIL_FROM }))
 *   .use(notifications({
 *     types: [LoanDue, BookReady],
 *     users: (ids) => db.select().from(members).where(inArray(members.id, ids)),
 *     appUrl: env.APP_URL,
 *   }))
 */
export function notifications<const Prefix extends string = '/notifications'>(
  options: NotificationsOptions<Prefix>,
) {
  const types = new Map<string, AnyNotification>()
  for (const type of options.types) {
    if (types.has(type.name)) {
      throw new TemenosConfigError(
        `notifications(): two notifications are named '${type.name}'. Names must be unique in an app.`,
      )
    }
    types.set(type.name, type)
  }
  if (options.appUrl !== undefined && !/^https?:\/\//.test(options.appUrl)) {
    throw new TemenosConfigError(
      `notifications({ appUrl }): '${options.appUrl}' is not a full address such as https://library.example.`,
    )
  }
  const keep = options.keep ?? '90d'
  const keepMs = keep === false ? undefined : toMilliseconds(keep, 'notifications() keep')
  const prefix = (options.prefix ?? '/notifications') as Prefix

  return definePlugin({
    name: 'notifications',
    routes: () => notificationRoutes(prefix, options.types),
    jobs: [
      makeSendJob(),
      ...(keepMs === undefined
        ? []
        : [
            cron('notifications-prune', '23 3 * * *', async () => {
              await storeNow('notifications-prune').store.prune(new Date(Date.now() - keepMs))
            }),
          ]),
    ],
    setup: ({ app }) => {
      const registry = registryOf(app)
      if (registry) configure(registry, { types, users: options.users, appUrl: options.appUrl })
    },
    onStart: ({ app }) => {
      if (process.env.NODE_ENV !== 'production') return
      const registry = registryOf(app)
      for (const type of options.types) {
        for (const channel of channelsOf(type)) {
          if (channel === 'inApp') continue
          const { contract, example } = PLUGIN_FOR[channel as Exclude<NotificationChannel, 'inApp'>]
          if (getProvider(registry, contract)) continue
          throw new TemenosConfigError(
            `The notification '${type.name}' is sent by ${channel}, but the app has no ${contract.name} provider. Add a plugin before notifications(), for example app.use(${example}), or take '${channel}' out of its channels.`,
          )
        }
      }
    },
  })()
}
