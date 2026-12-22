import { createHash } from 'node:crypto'
import { definePlugin, Push, t } from 'temenos'
import { metadataTokens, parseServiceAccount, serviceAccountTokens } from './auth'

/** Thrown when Firebase refuses a message. `retryable` is true for 429 and 5xx. */
export class FcmError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryable: boolean,
    /** Firebase's own code, such as `SENDER_ID_MISMATCH`, when it gave one. */
    readonly code?: string,
  ) {
    super(message)
    this.name = 'FcmError'
  }
}

interface FcmFailure {
  error?: {
    message?: string
    status?: string
    details?: { errorCode?: string; fieldViolations?: { field?: string }[] }[]
  }
}

/**
 * Sends push notifications to iOS, Android and web apps through Firebase Cloud Messaging's HTTP v1
 * API (no SDK).
 *
 * **Credentials:** `FCM_CREDENTIALS` is the contents of a service account key file (JSON), from
 * Firebase console, Project settings, Service accounts. Without it, on Google Cloud, the workload's
 * own account is used; set `projectId` then.
 *
 * The app registers its token with the routes of `notifications()`. A token Firebase reports as
 * unregistered is forgotten.
 *
 * @example
 * // src/app.ts
 * import { fcm } from '@temenosjs/fcm'
 *
 * export const app = createApp().use(fcm()).use(notifications({ types: [LoanDue] }))
 */
export const fcm = definePlugin({
  name: 'fcm',
  temenos: '^1',
  provides: Push,
  options: t.Object({
    /** The Firebase project. Default: the one in `FCM_CREDENTIALS`. */
    projectId: t.Optional(t.String({ minLength: 1 })),
    /** Seconds a message waits for a device that is offline. Default 7 days, at most 28. */
    ttl: t.Integer({ default: 7 * 24 * 60 * 60, minimum: 0, maximum: 28 * 24 * 60 * 60 }),
    /** Replaces `https://fcm.googleapis.com` (a proxy, or a test server). */
    baseUrl: t.String({ default: 'https://fcm.googleapis.com' }),
  }),
  env: { FCM_CREDENTIALS: t.Optional(t.String({ minLength: 2, secret: true })) },
  setup: ({ provide, options, env }) => {
    const account = env.FCM_CREDENTIALS ? parseServiceAccount(env.FCM_CREDENTIALS) : undefined
    const project = options.projectId ?? account?.project_id
    if (!project) {
      throw new Error(
        'fcm() does not know the Firebase project: set FCM_CREDENTIALS to a service account key (JSON), or fcm({ projectId }) on Google Cloud.',
      )
    }
    const tokens = account ? serviceAccountTokens(account) : metadataTokens()
    const url = `${options.baseUrl.replace(/\/$/, '')}/v1/projects/${encodeURIComponent(project)}/messages:send`

    provide(Push, {
      accepts: (device) => device.keys === null && !/^https?:/i.test(device.token),
      async send(device, message) {
        // APNs takes at most 64 bytes
        const collapse = message.tag && createHash('sha256').update(message.tag).digest('hex')
        const response = await fetch(url, {
          method: 'POST',
          signal: AbortSignal.timeout(10_000),
          headers: {
            authorization: `Bearer ${await tokens()}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            message: {
              token: device.token,
              notification: { title: message.title, ...(message.body && { body: message.body }) },
              data: { ...message.data, ...(message.url && { url: message.url }) },
              android: {
                priority: 'HIGH',
                ttl: `${options.ttl}s`,
                ...(message.tag && { notification: { tag: message.tag } }),
              },
              apns: {
                headers: {
                  'apns-expiration': String(Math.floor(Date.now() / 1000) + options.ttl),
                  ...(collapse && { 'apns-collapse-id': collapse }),
                },
                payload: { aps: { sound: 'default' } },
              },
              webpush: {
                headers: { TTL: String(options.ttl) },
                ...(message.tag && { notification: { tag: message.tag } }),
                // Firebase takes only a full https address here; `data.url` always has it
                ...(message.url?.startsWith('https://') && {
                  fcm_options: { link: message.url },
                }),
              },
            },
          }),
        })
        const body = (await response.json().catch(() => ({}))) as FcmFailure & { name?: string }
        if (response.ok) return body.name ? { id: body.name } : undefined
        const details = body.error?.details ?? []
        const code = details.find((d) => d.errorCode)?.errorCode ?? body.error?.status
        const badToken = details.some((d) =>
          d.fieldViolations?.some((v) => v.field === 'message.token'),
        )
        if (code === 'UNREGISTERED' || badToken) return { gone: true }
        throw new FcmError(
          `Firebase answered ${response.status}${code ? ` (${code})` : ''}: ${body.error?.message ?? response.statusText}`,
          response.status,
          response.status === 429 || response.status >= 500,
          code,
        )
      },
    })
  },
})
