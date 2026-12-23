import { definePlugin, Mail, t } from 'temenos'

const ENDPOINT = 'https://api.postmarkapp.com/email'
/** A call that takes longer than this is given up, so a job never hangs on it. */
const TIMEOUT_MS = 30_000

/** Thrown when Postmark refuses a mail or cannot be reached. */
export class PostmarkError extends Error {
  constructor(
    message: string,
    /** The HTTP status, or `undefined` when no answer came. */
    readonly status: number | undefined,
    /** `true` for 429, 5xx and a lost connection: the same mail may succeed later. */
    readonly retryable: boolean,
    /** Postmark's own error code, such as 406 for an address that bounced before. */
    readonly code?: number,
  ) {
    super(message)
    this.name = 'PostmarkError'
  }
}

/**
 * Sends mail through Postmark's HTTP API (no SDK). The server token is read from
 * `POSTMARK_SERVER_TOKEN`; the token `POSTMARK_API_TEST` checks mails without delivering them.
 * `from` is the default sender (a confirmed sender signature or domain); a mail can override it.
 * Failures throw a `PostmarkError`, so `mail.queue` retries them.
 *
 * Postmark has no idempotency keys: a retry after a lost answer can deliver a mail twice.
 *
 * @example
 * // src/app.ts
 * import { postmark } from '@temenosjs/postmark'
 *
 * export const app = createApp().use(postmark({ from: 'Library <library@example.com>' })).use(loanModule)
 */
export const postmark = definePlugin({
  name: 'postmark',
  temenos: '^1',
  provides: Mail,
  options: t.Object({
    from: t.String({ minLength: 3 }),
    replyTo: t.Optional(t.String()),
    /** The message stream to send through. Default: Postmark's transactional stream, `outbound`. */
    messageStream: t.Optional(t.String({ minLength: 1 })),
  }),
  env: { POSTMARK_SERVER_TOKEN: t.String({ minLength: 1, secret: true }) },
  setup: ({ provide, options, env }) => {
    provide(Mail, {
      async send(message) {
        const replyTo = message.replyTo ?? options.replyTo
        let response: Response
        let body: { MessageID?: string; ErrorCode?: number; Message?: string }
        try {
          response = await fetch(ENDPOINT, {
            method: 'POST',
            headers: {
              accept: 'application/json',
              'content-type': 'application/json',
              'x-postmark-server-token': env.POSTMARK_SERVER_TOKEN,
            },
            body: JSON.stringify({
              From: message.from ?? options.from,
              To: typeof message.to === 'string' ? message.to : message.to.join(', '),
              Subject: message.subject,
              ...(message.html && { HtmlBody: message.html }),
              ...(message.text && { TextBody: message.text }),
              ...(replyTo && { ReplyTo: replyTo }),
              ...(options.messageStream && { MessageStream: options.messageStream }),
            }),
            signal: AbortSignal.timeout(TIMEOUT_MS),
          })
          const text = await response.text()
          body = parse(text)
        } catch (error) {
          throw new PostmarkError(
            `Postmark could not be reached: ${error instanceof Error ? error.message : error}`,
            undefined,
            true,
          )
        }
        if (!response.ok || body.ErrorCode) {
          throw new PostmarkError(
            `Postmark answered ${response.status}: ${body.Message ?? response.statusText}`,
            response.status,
            response.status === 429 || response.status >= 500,
            body.ErrorCode,
          )
        }
        return body.MessageID ? { id: body.MessageID } : undefined
      },
    })
  },
})

/** An answer that is not JSON (a proxy's error page) counts as empty. */
function parse(text: string) {
  try {
    return (JSON.parse(text) ?? {}) as { MessageID?: string; ErrorCode?: number; Message?: string }
  } catch {
    return {}
  }
}
