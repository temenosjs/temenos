import { definePlugin, Mail, t } from 'temenos'

/** How long the provider may take to answer one call, as in the other provider plugins. */
const TIMEOUT_MS = 30_000

const ENDPOINT = 'https://api.resend.com/emails'

/** Thrown when Resend refuses a mail for good (a bad request); retrying cannot help. */
export class ResendError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** `true` for 429 and 5xx: the same mail may succeed later. */
    readonly retryable: boolean,
  ) {
    super(message)
    this.name = 'ResendError'
  }
}

/**
 * Sends mail through Resend's HTTP API (no SDK). The API key is read from `RESEND_API_KEY`.
 * `from` is the default sender (a verified domain); a mail can override it. Failures throw, so
 * `mail.queue` retries them: a mail with an idempotency key is never sent twice by a retry.
 *
 * @example
 * // src/app.ts
 * import { resend } from '@temenosjs/resend'
 *
 * export const app = createApp().use(resend({ from: 'Library <library@example.com>' })).use(loanModule)
 */
export const resend = definePlugin({
  name: 'resend',
  temenos: '^1',
  provides: Mail,
  options: t.Object({
    from: t.String({ minLength: 3 }),
    replyTo: t.Optional(t.String()),
  }),
  env: { RESEND_API_KEY: t.String({ minLength: 1, secret: true }) },
  setup: ({ provide, options, env }) => {
    provide(Mail, {
      async send(message) {
        const response = await fetch(ENDPOINT, {
          method: 'POST',
          signal: AbortSignal.timeout(TIMEOUT_MS),
          headers: {
            authorization: `Bearer ${env.RESEND_API_KEY}`,
            'content-type': 'application/json',
            ...(message.idempotencyKey && { 'idempotency-key': message.idempotencyKey }),
          },
          body: JSON.stringify({
            from: message.from ?? options.from,
            to: message.to,
            subject: message.subject,
            ...(message.html && { html: message.html }),
            ...(message.text && { text: message.text }),
            ...((message.replyTo ?? options.replyTo) && {
              reply_to: message.replyTo ?? options.replyTo,
            }),
          }),
        })
        const body = (await response.json().catch(() => ({}))) as { id?: string; message?: string }
        if (!response.ok) {
          throw new ResendError(
            `Resend answered ${response.status}: ${body.message ?? response.statusText}`,
            response.status,
            response.status === 429 || response.status >= 500,
          )
        }
        return body.id ? { id: body.id } : undefined
      },
    })
  },
})
