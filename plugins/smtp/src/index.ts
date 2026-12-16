import { createTransport, type Transporter } from 'nodemailer'
import { definePlugin, Mail, t } from 'temenos'

/** Thrown when the mail server refuses a mail or cannot be reached. */
export class SmtpError extends Error {
  constructor(
    message: string,
    /** The server's reply code (such as 550), when it answered. */
    readonly responseCode: number | undefined,
    /** `true` for a temporary failure (a 4xx reply, or no connection): the same mail may succeed later. */
    readonly retryable: boolean,
    /** nodemailer's code, such as `EAUTH`, `ECONNECTION` or `ETIMEDOUT`. */
    readonly code?: string,
  ) {
    super(message)
    this.name = 'SmtpError'
  }
}

const transports = new WeakMap<object, Transporter>()

/** A 5xx reply, or a login that was refused, will not change on a retry; everything else may. */
function toSmtpError(error: unknown): SmtpError {
  const e = (error ?? {}) as { message?: string; responseCode?: number; code?: string }
  // the server's own answer decides (5xx refuses, 4xx may pass later); without one, a refused login or a
  // message nodemailer itself rejects will not change on a retry, and a lost connection may
  const permanent =
    e.responseCode !== undefined
      ? e.responseCode >= 500
      : e.code === 'EAUTH' || e.code === 'EENVELOPE' || e.code === 'EMESSAGE'
  return new SmtpError(
    `SMTP: ${e.message ?? 'the mail was not sent'}`,
    e.responseCode,
    !permanent,
    e.code,
  )
}

/**
 * Sends mail through any SMTP server (your own, Amazon SES, Mailgun, Postmark, Gmail...) with
 * nodemailer. The connection is read from `SMTP_URL` (`smtp://user:pass@host:587`, or `smtps://` for
 * TLS from the start). `from` is the default sender; a mail can override it. Failures throw an
 * `SmtpError` (`retryable` tells a 4xx or a lost connection from a refusal), so `mail.queue` retries
 * them.
 *
 * SMTP has no idempotency: a mail with an `idempotencyKey` gets a `Message-ID` made from it, which
 * lets a receiving server drop a duplicate, but a retry after a lost reply can still deliver twice.
 *
 * @example
 * // src/app.ts
 * import { smtp } from '@temenosjs/smtp'
 *
 * export const app = createApp().use(smtp({ from: 'Library <library@example.com>' })).use(loanModule)
 */
export const smtp = definePlugin({
  name: 'smtp',
  temenos: '^1',
  provides: Mail,
  options: t.Object({
    from: t.String({ minLength: 3 }),
    replyTo: t.Optional(t.String()),
    /** Keep connections open and reuse them (for a busy app sending many mails). Default: off. */
    pool: t.Boolean({ default: false }),
  }),
  env: { SMTP_URL: t.String({ minLength: 1, secret: true }) },
  setup: (ctx) => {
    const { provide, options, env } = ctx
    // nodemailer reads `pool=true` from the URL's query
    const url = options.pool
      ? `${env.SMTP_URL}${env.SMTP_URL.includes('?') ? '&' : '?'}pool=true`
      : env.SMTP_URL
    const transport = createTransport(url)
    transports.set(ctx, transport)
    provide(Mail, {
      async send(message) {
        const domain = (options.from.match(/@([^>\s]+)/)?.[1] ?? 'localhost').toLowerCase()
        try {
          const info = await transport.sendMail({
            from: message.from ?? options.from,
            to: typeof message.to === 'string' ? message.to : [...message.to],
            subject: message.subject,
            ...(message.html && { html: message.html }),
            ...(message.text && { text: message.text }),
            ...((message.replyTo ?? options.replyTo) && {
              replyTo: message.replyTo ?? options.replyTo,
            }),
            ...(message.idempotencyKey && {
              messageId: `<${encodeURIComponent(message.idempotencyKey)}@${domain}>`,
            }),
          })
          return info.messageId ? { id: info.messageId } : undefined
        } catch (error) {
          throw toSmtpError(error)
        }
      },
    })
  },
  onStop: (ctx) => {
    transports.get(ctx)?.close()
    transports.delete(ctx)
  },
})
