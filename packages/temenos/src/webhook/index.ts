import { createHmac, timingSafeEqual } from 'node:crypto'
import { type Duration, toMilliseconds } from '../duration'
import { TemenosConfigError } from '../errors/config-error'
import { HttpException } from '../errors/http-exception'

/** The providers whose signature scheme `verifyWebhook` knows. */
export type WebhookProvider = 'stripe' | 'github' | 'razorpay' | 'standard'

const PROVIDERS: readonly WebhookProvider[] = ['stripe', 'github', 'razorpay', 'standard']

/** Options of `verifyWebhook`. */
export interface WebhookOptions {
  /**
   * How long a delivery counts as fresh, and how long it is remembered to refuse a repeat.
   * Default `'5m'` for Stripe and Standard Webhooks (which sign a timestamp: older or newer than this
   * is expired), `'24h'` for GitHub and Razorpay (which sign none: a repeated delivery id inside this
   * time is a replay).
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

const timestamped = (provider: WebhookProvider) => provider === 'stripe' || provider === 'standard'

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
): string {
  return createHmac('sha256', key).update(prefix).update(body).digest(encoding)
}

/** What a provider's request says: the signatures it carries, how to recompute one, and its id. */
interface Claim {
  /** Signatures in the request. */
  signatures: string[]
  /** The signature this secret would produce. */
  expected: (secret: Secret, body: Uint8Array) => string
  /** Signed timestamp in seconds, for providers that sign one. */
  timestamp?: number
  /** The delivery id, when the provider sends one. */
  id?: string
}

/** A secret as given, and as the HMAC key. */
interface Secret {
  readonly text: string
  /** Standard Webhooks: the base64 part after `whsec_`, decoded. */
  readonly decoded: Buffer
}

function claimOf(provider: WebhookProvider, headers: Headers): Claim | undefined {
  switch (provider) {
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
      const id = headers.get('x-github-delivery') ?? undefined
      return {
        signatures: [header.slice(7)],
        ...(id && { id }),
        expected: (s, body) => mac(s.text, '', body, 'hex'),
      }
    }
    case 'razorpay': {
      const header = headers.get('x-razorpay-signature')
      if (!header) return undefined
      const id = headers.get('x-razorpay-event-id') ?? undefined
      return {
        signatures: [header],
        ...(id && { id }),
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
  const defaultWindow: Duration = timestamped(provider) ? '5m' : '24h'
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

  const verifier: Omit<WebhookVerifier, typeof guardBrand> = {
    provider,
    async release(key, shared) {
      seen.delete(key)
      if (shared) await shared.delete(`temenos:webhook:${provider}:${key}`).catch(() => {})
    },
    check(headers, body, shared) {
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
      const now = Date.now()
      if (
        claim.timestamp !== undefined &&
        Math.abs(now / 1000 - claim.timestamp) * 1000 > windowMs
      ) {
        fail('WEBHOOK_EXPIRED', 'Webhook timestamp is outside the allowed window')
      }
      const key = claim.id ?? `sig:${matched}`
      const remember = () => {
        if (now >= nextSweep) {
          nextSweep = now + 60_000
          for (const [k, until] of seen) if (until <= now) seen.delete(k)
        }
        const until = seen.get(key)
        if (until !== undefined && until > now)
          fail('WEBHOOK_REPLAYED', 'This webhook was already received')
        seen.set(key, now + windowMs)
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
            seen.set(key, now + windowMs)
            return key
          },
          () => remember(),
        )
    },
  }
  return verifier as WebhookVerifier
}
