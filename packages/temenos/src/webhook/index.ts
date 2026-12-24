import { createHmac, timingSafeEqual } from 'node:crypto'
import { type Duration, toMilliseconds } from '../duration'
import { TemenosConfigError } from '../errors/config-error'
import { HttpException } from '../errors/http-exception'
import { verifyPaypal } from './paypal'

/** The providers whose signature scheme `verifyWebhook` knows. */
export type WebhookProvider =
  | 'stripe'
  | 'github'
  | 'razorpay'
  | 'standard'
  | 'paddle'
  | 'paypal'
  | 'paystack'
  | 'cashfree'

const PROVIDERS: readonly WebhookProvider[] = [
  'stripe',
  'github',
  'razorpay',
  'standard',
  'paddle',
  'paypal',
  'paystack',
  'cashfree',
]

/**
 * The most deliveries one guard remembers in this process, so a long window on a busy endpoint
 * cannot grow without end. A shared cache (the `Cache` provider) remembers all of them.
 */
const REPLAY_MEMORY = 100_000

/** Providers whose signed timestamp says how old a delivery is; the others get a day for their retries. */
const TIMESTAMPED: ReadonlySet<WebhookProvider> = new Set([
  'stripe',
  'standard',
  'paddle',
  'paystack',
])

/** Options of `verifyWebhook`. */
export interface WebhookOptions {
  /**
   * How long a delivery counts as fresh, and how long it is remembered to refuse a repeat.
   * Default `'5m'` for Stripe, Paddle, Paystack and Standard Webhooks (they sign a timestamp: older
   * or newer than this is expired), `'24h'` for GitHub, Razorpay and Cashfree (the same delivery
   * again inside this time is a replay), and `'4d'` for PayPal, which retries for three days: a
   * delivery whose signed time is older is expired, and the same one inside it is a replay.
   */
  tolerance?: Duration
}

declare const guardBrand: unique symbol

/**
 * What `verifyWebhook` returns: pass it as a route's `webhook` option. Only `verifyWebhook` makes
 * one; how it checks a delivery is internal.
 */
export interface WebhookGuard {
  readonly provider: WebhookProvider
  /** @internal */
  readonly [guardBrand]: true
}

/** The guard as the `webhook` route option uses it. @internal */
export interface WebhookVerifier extends WebhookGuard {
  readonly check: (
    headers: Headers,
    body: Uint8Array,
    shared?: ReplayStore,
  ) => string | Promise<string>
  readonly release: (key: string, shared?: ReplayStore) => void | Promise<void>
}

/**
 * Where deliveries are remembered when the app has a shared cache, so a replay sent to another
 * instance is still caught. Built from the app's `Cache` provider by `webhook` in `macros.ts`.
 * @internal
 */
export interface ReplayStore {
  increment(key: string, options: { ttl: number }): Promise<number>
  delete(key: string): Promise<void>
}

function fail(
  code: 'INVALID_SIGNATURE' | 'WEBHOOK_EXPIRED' | 'WEBHOOK_REPLAYED',
  message: string,
): never {
  throw new HttpException(message, 401, { code })
}

function same(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

function mac(
  key: string | Buffer,
  prefix: string,
  body: Uint8Array,
  encoding: 'hex' | 'base64',
  hash: 'sha256' | 'sha512' = 'sha256',
): string {
  return createHmac(hash, key).update(prefix).update(body).digest(encoding)
}

/** What a provider's request says: the signatures it carries, how to recompute one, and its id. */
interface Claim {
  /** Signatures in the request. */
  signatures: string[]
  /** The signature this secret would produce. */
  expected: (secret: Secret, body: Uint8Array) => string
  /** Signed timestamp in seconds, for providers that sign one. */
  timestamp?: number
  /** The delivery id, when the provider signs one. An id outside the signature is anyone's to change. */
  id?: string
}

/** `a=1;a=2;b=3` as pairs, in order. */
function pairs(header: string, separator: string): [name: string, value: string][] {
  return header.split(separator).map((part) => {
    const at = part.indexOf('=')
    return [part.slice(0, at).trim(), part.slice(at + 1).trim()]
  })
}

/** A header that carries one signed timestamp and one or more signatures. */
function stamped(header: string, separator: string, time: string, name: string) {
  const all = pairs(header, separator)
  const stamp = all.find(([key]) => key === time)?.[1]
  const signatures = all.filter(([key]) => key === name).map(([, value]) => value)
  if (!stamp || !Number.isFinite(Number(stamp)) || signatures.length === 0) return undefined
  return { stamp, timestamp: Number(stamp), signatures }
}

/** A secret as given, and as the HMAC key. */
interface Secret {
  readonly text: string
  /** Standard Webhooks: the base64 part after `whsec_`, decoded. */
  readonly decoded: Buffer
}

function claimOf(
  provider: Exclude<WebhookProvider, 'paypal'>,
  headers: Headers,
): Claim | undefined {
  switch (provider) {
    case 'paddle': {
      const found = stamped(headers.get('paddle-signature') ?? '', ';', 'ts', 'h1')
      if (!found) return undefined
      const { stamp, timestamp, signatures } = found
      return {
        signatures,
        timestamp,
        expected: (s, body) => mac(s.text, `${stamp}:`, body, 'hex'),
      }
    }
    case 'paystack': {
      const found = stamped(headers.get('paystack-signature') ?? '', ',', 't', 'v1')
      if (!found) return undefined
      const { stamp, timestamp, signatures } = found
      return {
        // each is `<key id>:<signature>`; two while a secret is being rotated
        signatures: signatures.map((value) => value.slice(value.indexOf(':') + 1)),
        timestamp,
        expected: (s, body) => mac(s.text, `${stamp}.`, body, 'hex', 'sha512'),
      }
    }
    case 'cashfree': {
      const header = headers.get('x-webhook-signature')
      const stamp = headers.get('x-webhook-timestamp')
      const at = Number(stamp)
      if (!header || !stamp || !Number.isFinite(at)) return undefined
      return {
        signatures: [header],
        timestamp: at > 1e11 ? at / 1000 : at, // sent in milliseconds
        expected: (s, body) => mac(s.text, stamp, body, 'base64'),
      }
    }
    case 'stripe': {
      const header = headers.get('stripe-signature')
      if (!header) return undefined
      const signatures: string[] = []
      let timestamp: number | undefined
      for (const part of header.split(',')) {
        const at = part.indexOf('=')
        const name = part.slice(0, at).trim()
        const value = part.slice(at + 1).trim()
        if (name === 't') timestamp = Number(value)
        else if (name === 'v1') signatures.push(value)
      }
      if (timestamp === undefined || !Number.isFinite(timestamp) || signatures.length === 0)
        return undefined
      const t = String(timestamp)
      return { signatures, timestamp, expected: (s, body) => mac(s.text, `${t}.`, body, 'hex') }
    }
    case 'github': {
      const header = headers.get('x-hub-signature-256')
      if (!header?.startsWith('sha256=')) return undefined
      // `x-github-delivery` is not signed: a copy sent again with another id must still be a repeat,
      // so the delivery is remembered by its signature
      return {
        signatures: [header.slice(7)],
        expected: (s, body) => mac(s.text, '', body, 'hex'),
      }
    }
    case 'razorpay': {
      const header = headers.get('x-razorpay-signature')
      if (!header) return undefined
      // `x-razorpay-event-id` is not signed, so the signature is what a delivery is remembered by
      return {
        signatures: [header],
        expected: (s, body) => mac(s.text, '', body, 'hex'),
      }
    }
    case 'standard': {
      // Resend (and Svix) send the same scheme under `svix-*` names
      const get = (name: string) => headers.get(`webhook-${name}`) ?? headers.get(`svix-${name}`)
      const id = get('id')
      const stamp = get('timestamp')
      const header = get('signature')
      if (!id || !stamp || !header) return undefined
      const timestamp = Number(stamp)
      if (!Number.isFinite(timestamp)) return undefined
      const signatures = header
        .split(' ')
        .filter((entry) => entry.startsWith('v1,'))
        .map((entry) => entry.slice(3))
      if (signatures.length === 0) return undefined
      return {
        signatures,
        timestamp,
        id,
        expected: (s, body) => mac(s.decoded, `${id}.${stamp}.`, body, 'base64'),
      }
    }
  }
}

const toSecret = (text: string): Secret => ({
  text,
  decoded: Buffer.from(text.replace(/^whsec_/, ''), 'base64'),
})

/**
 * Checks that a request really came from a payment or messaging provider, and answers `401` if not.
 * Pass the result as a route's `webhook` option; the route then needs no login and no CSRF check,
 * because the signature is the proof.
 *
 * The signature is checked over the exact bytes received (the body schema still sees parsed JSON),
 * before the handler runs. Failures: `INVALID_SIGNATURE` (forged, altered or unsigned),
 * `WEBHOOK_EXPIRED` (a genuine signature on a request too old or too new) and `WEBHOOK_REPLAYED`
 * (the same delivery again). A delivery whose handler then fails is not remembered, so the
 * provider's retry gets through.
 *
 * `secret` may be a list, to accept the old and new secret while one is being rotated. It may also
 * be a function, read on the first delivery, for a plugin that learns its secret when it starts.
 *
 * What to pass as `secret`: the signing secret of the endpoint. For Cashfree that is the API's secret
 * key, and for PayPal the webhook's id, since PayPal signs with a certificate, which is downloaded
 * from PayPal and kept.
 *
 * @example
 * import { env, routes, t, verifyWebhook } from 'temenos'
 *
 * export const paymentRoutes = routes('/payments').post('/stripe', ({ body }) => settle(body), {
 *   webhook: verifyWebhook('stripe', env.STRIPE_WEBHOOK_SECRET),
 *   body: t.Object({ type: t.String() }, { additionalProperties: true }),
 * })
 */
export function verifyWebhook(
  provider: WebhookProvider,
  secret: string | readonly string[] | (() => string | readonly string[]),
  options: WebhookOptions = {},
): WebhookGuard {
  if (!PROVIDERS.includes(provider)) {
    throw new TemenosConfigError(
      `verifyWebhook('${String(provider)}'): unknown provider. Use one of: ${PROVIDERS.join(', ')}.`,
    )
  }
  const load = (value: string | readonly string[]): Secret[] => {
    const list = typeof value === 'string' ? [value] : value
    if (
      !Array.isArray(list) ||
      list.length === 0 ||
      list.some((s) => typeof s !== 'string' || s === '')
    ) {
      throw new TemenosConfigError(
        `verifyWebhook('${provider}'): the secret is empty. Is the environment variable set? Pass the signing secret, or a list of them while rotating.`,
      )
    }
    return list.map(toSecret)
  }
  // a function is read on the first delivery: a plugin knows its secret only once it has started
  let loaded = typeof secret === 'function' ? undefined : load(secret)
  const secretsNow = () => {
    loaded ??= load((secret as () => string | readonly string[])())
    return loaded
  }
  // PayPal retries a failed delivery for three days, and its signed time may be the first try's
  const defaultWindow: Duration = TIMESTAMPED.has(provider)
    ? '5m'
    : provider === 'paypal'
      ? '4d'
      : '24h'
  const windowMs = toMilliseconds(
    options.tolerance ?? defaultWindow,
    `verifyWebhook('${provider}') tolerance`,
  )
  if (windowMs < 1) {
    throw new TemenosConfigError(
      `verifyWebhook('${provider}'): tolerance must be longer than zero, such as '5m'.`,
    )
  }

  /** Delivery key → when it may be forgotten. Per guard: ids are unique per provider endpoint. */
  const seen = new Map<string, number>()
  let nextSweep = 0

  /** Keeps the key; when the table is full the deliveries received longest ago are forgotten first. */
  const note = (key: string, now: number) => {
    seen.delete(key)
    if (seen.size >= REPLAY_MEMORY) {
      let drop = REPLAY_MEMORY / 10
      for (const old of seen.keys()) {
        seen.delete(old)
        if (--drop <= 0) break
      }
    }
    seen.set(key, now + windowMs)
  }

  /** Remembers a genuine delivery, and refuses it when it was here before. */
  function accept(key: string, shared?: ReplayStore): string | Promise<string> {
    const now = Date.now()
    const remember = () => {
      if (now >= nextSweep) {
        nextSweep = now + 60_000
        for (const [k, until] of seen) if (until <= now) seen.delete(k)
      }
      const until = seen.get(key)
      if (until !== undefined && until > now)
        fail('WEBHOOK_REPLAYED', 'This webhook was already received')
      note(key, now)
      return key
    }
    if (!shared) return remember()
    // the shared count is the truth across instances; if it is down, this process's memory still
    // catches replays that come back to the same instance
    return shared
      .increment(`temenos:webhook:${provider}:${key}`, { ttl: Math.ceil(windowMs / 1000) })
      .then(
        (count) => {
          if (count > 1) fail('WEBHOOK_REPLAYED', 'This webhook was already received')
          note(key, now)
          return key
        },
        () => remember(),
      )
  }

  const verifier: Omit<WebhookVerifier, typeof guardBrand> = {
    provider,
    async release(key, shared) {
      seen.delete(key)
      if (shared) await shared.delete(`temenos:webhook:${provider}:${key}`).catch(() => {})
    },
    check(headers, body, shared) {
      if (provider === 'paypal') {
        return verifyPaypal(
          headers,
          body,
          secretsNow().map((s) => s.text),
        ).then((id) => {
          if (!id) fail('INVALID_SIGNATURE', 'Invalid webhook signature')
          // the time is part of what PayPal signed. A delivery older than the window is no longer
          // remembered, so without this a copy of it would pass as new
          const sent = Date.parse(headers.get('paypal-transmission-time') ?? '')
          if (!Number.isFinite(sent) || Math.abs(Date.now() - sent) > windowMs) {
            fail('WEBHOOK_EXPIRED', 'Webhook timestamp is outside the allowed window')
          }
          return accept(id, shared)
        })
      }
      const claim = claimOf(provider, headers)
      if (!claim) fail('INVALID_SIGNATURE', 'Missing or malformed webhook signature')
      let matched: string | undefined
      for (const s of secretsNow()) {
        const expected = claim.expected(s, body)
        matched = claim.signatures.find((given) => same(given, expected))
        if (matched) break
      }
      // signature first: an unsigned caller learns nothing about timing or replay rules
      if (!matched) fail('INVALID_SIGNATURE', 'Invalid webhook signature')
      if (
        claim.timestamp !== undefined &&
        Math.abs(Date.now() / 1000 - claim.timestamp) * 1000 > windowMs
      ) {
        fail('WEBHOOK_EXPIRED', 'Webhook timestamp is outside the allowed window')
      }
      return accept(claim.id ?? `sig:${matched}`, shared)
    },
  }
  return verifier as WebhookVerifier
}
