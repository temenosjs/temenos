import { definePlugin, Mail, t } from 'temenos'

const HOSTS = { global: 'https://api.sendgrid.com', eu: 'https://api.eu.sendgrid.com' } as const
/** A call that takes longer than this is given up, so a job never hangs on it. */
const TIMEOUT_MS = 30_000

/** Thrown when SendGrid refuses a mail or cannot be reached. */
export class SendGridError extends Error {
  constructor(
    message: string,
    /** The HTTP status, or `undefined` when no answer came. */
    readonly status: number | undefined,
    /** `true` for 429, 5xx and a lost connection: the same mail may succeed later. */
    readonly retryable: boolean,
  ) {
    super(message)
    this.name = 'SendGridError'
  }
}

/** `Library <library@example.com>` as the object SendGrid wants. */
function address(value: string): { email: string; name?: string } {
  const match = /^\s*(?:"((?:[^"\\]|\\.)*)"|([^<]*?))\s*<([^<>]+)>\s*$/.exec(value)
  if (!match) return { email: value.trim() }
  const name = match[1]?.replace(/\\(.)/g, '$1') ?? match[2]
  return { email: (match[3] as string).trim(), ...(name && { name }) }
}

/** SendGrid refuses a mail that names one address twice. */
function recipients(to: string | readonly string[]) {
  const list = (typeof to === 'string' ? [to] : to).map(address)
  return [...new Map(list.map((a) => [a.email.toLowerCase(), a])).values()]
}

/**
 * Sends mail through Twilio SendGrid's HTTP API (no SDK). The API key is read from
 * `SENDGRID_API_KEY` and needs the "Mail Send" permission only. `from` is the default sender (a
 * verified sender or domain); a mail can override it. Failures throw a `SendGridError`, so
 * `mail.queue` retries them.
 *
 * SendGrid has no idempotency keys: a retry after a lost answer can deliver a mail twice.
 *
 * @example
 * // src/app.ts
 * import { sendgrid } from '@temenosjs/sendgrid'
 *
 * export const app = createApp().use(sendgrid({ from: 'Library <library@example.com>' })).use(loanModule)
 */
export const sendgrid = definePlugin({
  name: 'sendgrid',
  temenos: '^1',
  provides: Mail,
  options: t.Object({
    from: t.String({ minLength: 3 }),
    replyTo: t.Optional(t.String()),
    /** `eu` for the key of an EU subuser. Default: `global`. */
    region: t.Union([t.Literal('global'), t.Literal('eu')], { default: 'global' }),
  }),
  env: { SENDGRID_API_KEY: t.String({ minLength: 1, secret: true }) },
  setup: ({ provide, options, env }) => {
    provide(Mail, {
      async send(message) {
        const replyTo = message.replyTo ?? options.replyTo
        let response: Response
        let text: string
        try {
          response = await fetch(`${HOSTS[options.region]}/v3/mail/send`, {
            method: 'POST',
            headers: {
              authorization: `Bearer ${env.SENDGRID_API_KEY}`,
              'content-type': 'application/json',
            },
            body: JSON.stringify({
              personalizations: [{ to: recipients(message.to) }],
              from: address(message.from ?? options.from),
              ...(replyTo && { reply_to: address(replyTo) }),
              subject: message.subject,
              // SendGrid wants plain text first
              content: [
                ...(message.text ? [{ type: 'text/plain', value: message.text }] : []),
                ...(message.html ? [{ type: 'text/html', value: message.html }] : []),
              ],
            }),
            signal: AbortSignal.timeout(TIMEOUT_MS),
          })
          text = await response.text()
        } catch (error) {
          throw new SendGridError(
            `SendGrid could not be reached: ${error instanceof Error ? error.message : error}`,
            undefined,
            true,
          )
        }
        if (!response.ok) {
          throw new SendGridError(
            `SendGrid answered ${response.status}: ${reasons(text) || response.statusText}`,
            response.status,
            response.status === 429 || response.status >= 500,
          )
        }
        const id = response.headers.get('x-message-id')
        return id ? { id } : undefined
      },
    })
  },
})

/** The messages of an error answer: `{ errors: [{ message, field }] }`. */
function reasons(text: string): string {
  try {
    const { errors } = JSON.parse(text) as {
      errors?: { message?: string; field?: string | null }[]
    }
    return (errors ?? []).map((e) => (e.field ? `${e.field}: ${e.message}` : e.message)).join('; ')
  } catch {
    return ''
  }
}
