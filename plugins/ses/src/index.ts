import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2'
import { definePlugin, Mail, t } from 'temenos'

/** Thrown when Amazon SES refuses a mail or cannot be reached. */
export class SesError extends Error {
  constructor(
    message: string,
    /** The HTTP status, or `undefined` when no answer came. */
    readonly status: number | undefined,
    /** `true` for throttling, 5xx and a lost connection: the same mail may succeed later. */
    readonly retryable: boolean,
    /** The AWS error name, such as `MessageRejected` or `MailFromDomainNotVerifiedException`. */
    readonly code?: string,
  ) {
    super(message)
    this.name = 'SesError'
  }
}

function toSesError(error: unknown): SesError {
  const e = (error ?? {}) as {
    name?: string
    message?: string
    $metadata?: { httpStatusCode?: number }
  }
  const status = e.$metadata?.httpStatusCode
  const throttled = status === 429 || /Throttl|TooManyRequests/.test(e.name ?? '')
  // without an answer the connection was lost, which may pass; missing credentials will not
  const retryable =
    throttled || (status === undefined ? e.name !== 'CredentialsProviderError' : status >= 500)
  return new SesError(
    `Amazon SES: ${e.name ? `${e.name}: ` : ''}${e.message ?? 'the mail was not sent'}`,
    status,
    retryable,
    e.name,
  )
}

/** Printable ASCII, which SES takes as it is. */
const ASCII = /^[\x20-\x7e]*$/

/** SES takes only ASCII in an address: a name in another script is written as RFC 2047 encoded words. */
function encodeAddress(value: string): string {
  const match = /^\s*(?:"((?:[^"\\]|\\.)*)"|([^<]*?))\s*<([^<>]+)>\s*$/.exec(value)
  const name = match?.[1]?.replace(/\\(.)/g, '$1') ?? match?.[2]
  if (!match || !name || ASCII.test(name)) return value
  // an encoded word is at most 75 characters: 45 bytes of text, never cut inside a character
  const words: string[] = []
  let part = ''
  for (const char of name) {
    if (Buffer.byteLength(part + char) > 45) {
      words.push(part)
      part = ''
    }
    part += char
  }
  words.push(part)
  const encoded = words.map((w) => `=?UTF-8?B?${Buffer.from(w).toString('base64')}?=`)
  return `${encoded.join(' ')} <${(match[3] as string).trim()}>`
}

const clients = new WeakMap<object, SESv2Client>()

/**
 * Sends mail through Amazon SES (API v2). The AWS region and credentials come from the usual places
 * (environment, shared config, an IAM role of the task or pod); the role needs `ses:SendEmail`.
 * `from` is the default sender (a verified address or domain); a mail can override it. Failures throw
 * a `SesError`, so `mail.queue` retries them.
 *
 * A new SES account is in the sandbox: it only sends to verified addresses until AWS lifts that. SES
 * has no idempotency keys: a retry after a lost answer can deliver a mail twice.
 *
 * @example
 * // src/app.ts
 * import { ses } from '@temenosjs/ses'
 *
 * export const app = createApp()
 *   .use(ses({ from: 'Library <library@example.com>', region: 'ap-south-1' }))
 *   .use(loanModule)
 */
export const ses = definePlugin({
  name: 'ses',
  temenos: '^1',
  provides: Mail,
  options: t.Object({
    from: t.String({ minLength: 3 }),
    replyTo: t.Optional(t.String()),
    /** The AWS region. Default: `AWS_REGION`, then `AWS_DEFAULT_REGION`. */
    region: t.Optional(t.String({ minLength: 1 })),
    /** A configuration set, for bounce, complaint and delivery events. */
    configurationSet: t.Optional(t.String({ minLength: 1 })),
    /** Another address of the API: a VPC endpoint, or a local stand-in for SES. */
    endpoint: t.Optional(t.String({ minLength: 1 })),
  }),
  setup: (ctx) => {
    const { provide, options } = ctx
    const region = options.region ?? process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION
    if (!region && !options.endpoint) {
      throw new Error(
        'ses(): no AWS region. Pass ses({ region }) or set the AWS_REGION environment variable.',
      )
    }
    const client = new SESv2Client({
      region: region ?? 'us-east-1',
      ...(options.endpoint && { endpoint: options.endpoint }),
    })
    clients.set(ctx, client)
    provide(Mail, {
      async send(message) {
        const replyTo = message.replyTo ?? options.replyTo
        const utf8 = (Data: string) => ({ Data, Charset: 'UTF-8' })
        try {
          const { MessageId } = await client.send(
            new SendEmailCommand({
              FromEmailAddress: encodeAddress(message.from ?? options.from),
              Destination: {
                ToAddresses: (typeof message.to === 'string' ? [message.to] : [...message.to]).map(
                  encodeAddress,
                ),
              },
              ...(replyTo && { ReplyToAddresses: [encodeAddress(replyTo)] }),
              ...(options.configurationSet && { ConfigurationSetName: options.configurationSet }),
              Content: {
                Simple: {
                  Subject: utf8(message.subject),
                  Body: {
                    ...(message.html && { Html: utf8(message.html) }),
                    ...(message.text && { Text: utf8(message.text) }),
                  },
                },
              },
            }),
            { abortSignal: AbortSignal.timeout(30_000) },
          )
          return MessageId ? { id: MessageId } : undefined
        } catch (error) {
          throw toSesError(error)
        }
      },
    })
  },
  onStop: (ctx) => {
    clients.get(ctx)?.destroy()
    clients.delete(ctx)
  },
})
