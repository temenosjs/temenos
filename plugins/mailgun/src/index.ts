import { definePlugin, Mail, t } from 'temenos'

const HOSTS = { us: 'https://api.mailgun.net', eu: 'https://api.eu.mailgun.net' } as const
/** A call that takes longer than this is given up, so a job never hangs on it. */
const TIMEOUT_MS = 30_000

/** Thrown when Mailgun refuses a mail or cannot be reached. */
export class MailgunError extends Error {
  constructor(
    message: string,
    /** The HTTP status, or `undefined` when no answer came. */
    readonly status: number | undefined,
    /** `true` for 429, 5xx and a lost connection: the same mail may succeed later. */
    readonly retryable: boolean,
  ) {
    super(message)
    this.name = 'MailgunError'
  }
}

/**
 * Sends mail through Mailgun's HTTP API (no SDK). The key is read from `MAILGUN_API_KEY` (a sending
 * key of the domain is enough) and the sending domain from `MAILGUN_DOMAIN`. `from` is the default
 * sender; a mail can override it. Failures throw a `MailgunError`, so `mail.queue` retries them.
 *
 * Mailgun has no idempotency keys: a retry after a lost answer can deliver a mail twice.
 *
 * @example
 * // src/app.ts
 * import { mailgun } from '@temenosjs/mailgun'
 *
 * export const app = createApp()
 *   .use(mailgun({ from: 'Library <library@mg.example.com>', region: 'eu' }))
 *   .use(loanModule)
 */
export const mailgun = definePlugin({
  name: 'mailgun',
  temenos: '^1',
  provides: Mail,
  options: t.Object({
    from: t.String({ minLength: 3 }),
    replyTo: t.Optional(t.String()),
    /** Where the domain was created in Mailgun. Default: `us`. */
    region: t.Union([t.Literal('us'), t.Literal('eu')], { default: 'us' }),
  }),
  env: {
    MAILGUN_API_KEY: t.String({ minLength: 1, secret: true }),
    MAILGUN_DOMAIN: t.String({ minLength: 1 }),
  },
  setup: ({ provide, options, env }) => {
    const url = `${HOSTS[options.region]}/v3/${encodeURIComponent(env.MAILGUN_DOMAIN)}/messages`
    const authorization = `Basic ${Buffer.from(`api:${env.MAILGUN_API_KEY}`).toString('base64')}`
    provide(Mail, {
      async send(message) {
        const form = new FormData()
        form.append('from', message.from ?? options.from)
        for (const to of typeof message.to === 'string' ? [message.to] : message.to)
          form.append('to', to)
        form.append('subject', message.subject)
        if (message.text) form.append('text', message.text)
        if (message.html) form.append('html', message.html)
        const replyTo = message.replyTo ?? options.replyTo
        if (replyTo) form.append('h:Reply-To', replyTo)

        let response: Response
        let text: string
        try {
          response = await fetch(url, {
            method: 'POST',
            headers: { authorization },
            body: form,
            signal: AbortSignal.timeout(TIMEOUT_MS),
          })
          text = await response.text()
        } catch (error) {
          throw new MailgunError(
            `Mailgun could not be reached: ${error instanceof Error ? error.message : error}`,
            undefined,
            true,
          )
        }
        const body = parse(text)
        if (!response.ok) {
          throw new MailgunError(
            // a refused key is answered in plain text, not JSON
            `Mailgun answered ${response.status}: ${body.message ?? (text.slice(0, 200) || response.statusText)}`,
            response.status,
            response.status === 429 || response.status >= 500,
          )
        }
        return body.id ? { id: body.id } : undefined
      },
    })
  },
})

function parse(text: string): { id?: string; message?: string } {
  try {
    return (JSON.parse(text) ?? {}) as { id?: string; message?: string }
  } catch {
    return {}
  }
}
