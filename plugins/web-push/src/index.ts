import { createHash } from 'node:crypto'
import { definePlugin, Push, type PushDevice, type PushMessage, t } from 'temenos'
import { encrypt, MAX_PAYLOAD, validKeys } from './encrypt'
import { checkVapidKeys, vapidAuthorization } from './vapid'

export { generateVapidKeys, type VapidKeys } from './vapid'

/** Thrown when a push service refuses a message. `retryable` is true for 429 and 5xx. */
export class WebPushError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryable: boolean,
  ) {
    super(message)
    this.name = 'WebPushError'
  }
}

/**
 * The push services of the browsers: Chrome and others on Chromium, Firefox, Safari, Edge. A name
 * with a leading dot covers every host under it. An endpoint comes from the client, and the server
 * sends a request to it, so only these are accepted.
 */
const SERVICES = [
  'fcm.googleapis.com',
  'jmt17.google.com',
  '.push.services.mozilla.com',
  '.push.apple.com',
  '.notify.windows.com',
]

function allowed(endpoint: string, services: readonly string[]): boolean {
  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    return false
  }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return false
  return services.some((s) => (s.startsWith('.') ? url.hostname.endsWith(s) : url.hostname === s))
}

/** The JSON a service worker reads with `event.data.json()`, within the size services accept. */
function payloadOf(message: PushMessage): Uint8Array {
  const encode = (value: PushMessage) => new TextEncoder().encode(JSON.stringify(value))
  const bytes = encode(message)
  if (bytes.length > MAX_PAYLOAD) {
    throw new WebPushError(
      `a push message is at most ${MAX_PAYLOAD} bytes, this one is ${bytes.length}: send less \`data\` and let the app load the rest`,
      413,
      false,
    )
  }
  return bytes
}

/**
 * Sends push notifications to browsers with the Web Push protocol: no SDK, no account, encrypted
 * for each browser. Make a pair of keys once with `bunx @temenosjs/web-push` and set
 * `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`.
 *
 * Browsers register with the routes of `notifications()`. A subscription the service reports as
 * gone is forgotten.
 *
 * @example
 * // src/app.ts
 * import { webPush } from '@temenosjs/web-push'
 *
 * export const app = createApp()
 *   .use(webPush({ subject: 'mailto:help@library.example' }))
 *   .use(notifications({ types: [LoanDue] }))
 */
export const webPush = definePlugin({
  name: 'web-push',
  temenos: '^1',
  provides: Push,
  options: t.Object({
    /** How a push service can reach you: `mailto:` and an address, or an `https:` page. */
    subject: t.String({ pattern: '^(mailto:.+@.+|https://.+)$' }),
    /** Seconds a message waits for a browser that is offline. Default 7 days, at most 28. */
    ttl: t.Integer({ default: 7 * 24 * 60 * 60, minimum: 0, maximum: 28 * 24 * 60 * 60 }),
    /** More push services to accept, by host name (`.example.com` covers every host under it). */
    services: t.Array(t.String({ minLength: 1 }), { default: [] }),
  }),
  env: {
    VAPID_PUBLIC_KEY: t.String({ minLength: 1 }),
    VAPID_PRIVATE_KEY: t.String({ minLength: 1, secret: true }),
  },
  setup: ({ provide, options, env }) => {
    const keys = { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY }
    checkVapidKeys(keys)
    const authorization = vapidAuthorization(keys, options.subject)
    const services = [...SERVICES, ...options.services]
    const accepts = (device: Pick<PushDevice, 'platform' | 'token' | 'keys'>) =>
      device.platform === 'web' &&
      device.keys !== null &&
      validKeys(device.keys) &&
      allowed(device.token, services)

    provide(Push, {
      publicKey: keys.publicKey,
      accepts,
      async send(device, message) {
        if (!accepts(device) || !device.keys) {
          throw new WebPushError(
            'this device is not a subscription of a known push service',
            400,
            false,
          )
        }
        const response = await fetch(device.token, {
          method: 'POST',
          // a redirect could point anywhere
          redirect: 'manual',
          signal: AbortSignal.timeout(10_000),
          headers: {
            authorization: await authorization(device.token),
            'content-encoding': 'aes128gcm',
            'content-type': 'application/octet-stream',
            ttl: String(options.ttl),
            ...(message.tag && {
              topic: createHash('sha256').update(message.tag).digest('base64url').slice(0, 32),
            }),
          },
          body: encrypt(payloadOf(message), device.keys) as Uint8Array<ArrayBuffer>,
        })
        if (response.status === 404 || response.status === 410) return { gone: true }
        if (!response.ok) {
          const reason = (await response.text().catch(() => '')).slice(0, 200)
          throw new WebPushError(
            `${new URL(device.token).hostname} answered ${response.status}: ${reason || response.statusText}`,
            response.status,
            response.status === 429 || response.status >= 500,
          )
        }
        return undefined
      },
    })
  },
})
