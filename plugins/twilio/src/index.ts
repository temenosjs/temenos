import { definePlugin, Sms, t } from 'temenos'

/** How long the provider may take to answer one call, as in the other provider plugins. */
const TIMEOUT_MS = 30_000

/** Thrown when Twilio refuses a text. `retryable` is true for 429 and 5xx. */
export class TwilioError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryable: boolean,
    /** Twilio's own error code (such as 21211, an invalid number), when it gave one. */
    readonly code?: number,
  ) {
    super(message)
    this.name = 'TwilioError'
  }
}

const CONTENT_SID = /^HX[0-9a-fA-F]{32}$/

/**
 * Sends texts through Twilio's Messages API (no SDK). The credentials are read from
 * `TWILIO_ACCOUNT_SID` and `TWILIO_AUTH_TOKEN`.
 *
 * A message names a template. Map each name in `templates` to either a **text** with `{{variable}}`
 * placeholders (`'Return {{title}} by Friday.'`) or a Twilio **Content template** (`{ contentSid:
 * 'HX…' }`, sent with the variables as its `ContentVariables`). A name that is not listed is sent as a
 * Content SID if it looks like one, and refused otherwise. Set the sender with `from` (a number,
 * short code or alphanumeric id) or `messagingServiceSid`.
 *
 * Twilio has no idempotency header: a retry after a lost answer can send twice.
 *
 * @example
 * // src/app.ts
 * import { twilio } from '@temenosjs/twilio'
 *
 * export const app = createApp()
 *   .use(twilio({ from: '+15005550006', templates: { 'due-reminder': 'Return {{title}} by Friday.' } }))
 *   .use(loanModule)
 */
export const twilio = definePlugin({
  name: 'twilio',
  temenos: '^1',
  provides: Sms,
  options: t.Object({
    /** The sender: a Twilio number, short code or alphanumeric sender id. */
    from: t.Optional(t.String({ minLength: 1 })),
    /** A Messaging Service (`MG…`) to send from instead of `from`. */
    messagingServiceSid: t.Optional(t.String({ pattern: '^MG[0-9a-fA-F]{32}$' })),
    /** App template names → a text with `{{variable}}` placeholders, or `{ contentSid: 'HX…' }`. */
    templates: t.Record(
      t.String(),
      t.Union([t.String(), t.Object({ contentSid: t.String({ pattern: '^HX[0-9a-fA-F]{32}$' }) })]),
      { default: {} },
    ),
    /** Replaces `https://api.twilio.com` (a proxy, or a test server). */
    baseUrl: t.String({ default: 'https://api.twilio.com' }),
  }),
  env: {
    TWILIO_ACCOUNT_SID: t.String({ minLength: 1 }),
    TWILIO_AUTH_TOKEN: t.String({ minLength: 1, secret: true }),
  },
  setup: ({ provide, options, env }) => {
    if (!options.from && !options.messagingServiceSid) {
      throw new Error(
        'twilio() needs a sender: set `from` (a Twilio number or sender id) or `messagingServiceSid`.',
      )
    }
    const url = `${options.baseUrl.replace(/\/$/, '')}/2010-04-01/Accounts/${encodeURIComponent(env.TWILIO_ACCOUNT_SID)}/Messages.json`
    const authorization = `Basic ${Buffer.from(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`).toString('base64')}`

    provide(Sms, {
      async send(message) {
        const known = options.templates[message.template]
        const form = new URLSearchParams({ To: message.to })
        if (options.messagingServiceSid)
          form.set('MessagingServiceSid', options.messagingServiceSid)
        else if (options.from) form.set('From', options.from)

        const content =
          typeof known === 'object'
            ? known.contentSid
            : known === undefined && CONTENT_SID.test(message.template)
              ? message.template
              : undefined
        if (content) {
          form.set('ContentSid', content)
          if (message.variables) form.set('ContentVariables', JSON.stringify(message.variables))
        } else if (typeof known === 'string') {
          const variables = message.variables ?? {}
          form.set(
            'Body',
            known.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, name: string) => variables[name] ?? ''),
          )
        } else {
          throw new TwilioError(
            `no SMS template named '${message.template}': list it in twilio({ templates }) as a text or { contentSid }`,
            400,
            false,
          )
        }

        const response = await fetch(url, {
          method: 'POST',
          signal: AbortSignal.timeout(TIMEOUT_MS),
          headers: {
            authorization,
            accept: 'application/json',
            'content-type': 'application/x-www-form-urlencoded',
          },
          body: form,
        })
        const body = (await response.json().catch(() => ({}))) as {
          sid?: string
          message?: string
          code?: number
        }
        if (!response.ok) {
          throw new TwilioError(
            `Twilio answered ${response.status}${body.code ? ` (${body.code})` : ''}: ${body.message ?? response.statusText}`,
            response.status,
            response.status === 429 || response.status >= 500,
            body.code,
          )
        }
        return body.sid ? { id: body.sid } : undefined
      },
    })
  },
})
