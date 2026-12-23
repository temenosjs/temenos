import { createHash } from 'node:crypto'
import { definePlugin, Mail, t } from 'temenos'

const ENDPOINT = 'https://api.brevo.com/v3/smtp/email'
/** A call that takes longer than this is given up, so a job never hangs on it. */
const TIMEOUT_MS = 30_000

/** Thrown when Brevo refuses a mail or cannot be reached. */
export class BrevoError extends Error {
  constructor(
    message: string,
    /** The HTTP status, or `undefined` when no answer came. */
    readonly status: number | undefined,
    /** `true` for 429, 5xx and a lost connection: the same mail may succeed later. */
    readonly retryable: boolean,
    /** Brevo's own error code, such as `invalid_parameter` or `not_enough_credits`. */
    readonly code?: string,
  ) {
    super(message)
    this.name = 'BrevoError'
  }
}

/** `Library <library@example.com>` as the object Brevo wants. */
function address(value: string): { email: string; name?: string } {
  const match = /^\s*(?:"((?:[^"\\]|\\.)*)"|([^<]*?))\s*<([^<>]+)>\s*$/.exec(value)
  if (!match) return { email: value.trim() }
  const name = match[1]?.replace(/\\(.)/g, '$1') ?? match[2]
  return { email: (match[3] as string).trim(), ...(name && { name }) }
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

/** Brevo's keys must be UUIDs; any other key becomes one, the same each time. */
function uuidOf(key: string): string {
  if (UUID.test(key)) return key
  const hex = createHash('sha256').update(key).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

/**
 * Sends mail through Brevo's HTTP API (no SDK; Brevo was called Sendinblue). The API key is read from
 * `BREVO_API_KEY`. `from` is the default sender (a verified sender or domain); a mail can override
 * it. Failures throw a `BrevoError`, so `mail.queue` retries them.
 *
 * A queued mail carries an idempotency key, which Brevo remembers for a short time (15 to 30
 * minutes): a retry of a mail it already took is not sent again.
 *
 * @example
 * // src/app.ts
 * import { brevo } from '@temenosjs/brevo'
 *
 * export const app = createApp().use(brevo({ from: 'Library <library@example.com>' })).use(loanModule)
 */
export const brevo = definePlugin({
  name: 'brevo',
  temenos: '^1',
  provides: Mail,
  options: t.Object({
    from: t.String({ minLength: 3 }),
    replyTo: t.Optional(t.String()),
  }),
  env: { BREVO_API_KEY: t.String({ minLength: 1, secret: true }) },
  setup: ({ provide, options, env }) => {
    provide(Mail, {
      async send(message) {
        const replyTo = message.replyTo ?? options.replyTo
        let response: Response
        let text: string
        try {
          response = await fetch(ENDPOINT, {
            method: 'POST',
            headers: {
              accept: 'application/json',
              'api-key': env.BREVO_API_KEY,
              'content-type': 'application/json',
            },
            body: JSON.stringify({
              sender: address(message.from ?? options.from),
              to: (typeof message.to === 'string' ? [message.to] : message.to).map(address),
              subject: message.subject,
              ...(message.html && { htmlContent: message.html }),
              ...(message.text && { textContent: message.text }),
              ...(replyTo && { replyTo: address(replyTo) }),
              // Brevo reads the key from the mail's headers, not from the request's
              ...(message.idempotencyKey && {
                headers: { idempotencyKey: uuidOf(message.idempotencyKey) },
              }),
            }),
            signal: AbortSignal.timeout(TIMEOUT_MS),
          })
          text = await response.text()
        } catch (error) {
          throw new BrevoError(
            `Brevo could not be reached: ${error instanceof Error ? error.message : error}`,
            undefined,
            true,
          )
        }
        const body = parse(text)
        // the answer to a key Brevo has seen: an earlier try of this mail was taken
        if (message.idempotencyKey && body.code === 'duplicate_parameter') return undefined
        if (!response.ok) {
          throw new BrevoError(
            `Brevo answered ${response.status}: ${body.message ?? response.statusText}`,
            response.status,
            response.status === 429 || response.status >= 500,
            body.code,
          )
        }
        const id = body.messageId ?? body.messageIds?.[0]
        return id ? { id } : undefined
      },
    })
  },
})

interface Answer {
  messageId?: string
  messageIds?: string[]
  code?: string
  message?: string
}

/** An answer that is not JSON (a proxy's error page) counts as empty. */
function parse(text: string): Answer {
  try {
    return (JSON.parse(text) ?? {}) as Answer
  } catch {
    return {}
  }
}
