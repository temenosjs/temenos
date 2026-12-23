import { definePlugin, Sms, t } from 'temenos'

/** How long the provider may take to answer one call, as in the other provider plugins. */
const TIMEOUT_MS = 30_000

const ENDPOINT = 'https://control.msg91.com/api/v5/flow'

/** Thrown when MSG91 refuses a text. `retryable` is true for 429 and 5xx. */
export class Msg91Error extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryable: boolean,
  ) {
    super(message)
    this.name = 'Msg91Error'
  }
}

/**
 * Sends texts through MSG91's Flow API. The auth key is read from `MSG91_AUTH_KEY`.
 *
 * MSG91 (and India's DLT rules) send **registered templates**: the text, the sender id and the
 * variables are fixed when you register the template, so a message only names the template and
 * gives its variable values. `sms.send({ template })` takes MSG91's template id, or a name you map
 * to one with the `templates` option, so app code never holds an opaque id.
 *
 * @example
 * // src/app.ts
 * import { msg91 } from '@temenosjs/msg91'
 *
 * export const app = createApp()
 *   .use(msg91({ templates: { 'due-reminder': '64f0c0ffee...' } }))
 *   .use(loanModule)
 */
export const msg91 = definePlugin({
  name: 'msg91',
  temenos: '^1',
  provides: Sms,
  options: t.Object({
    /** App template names → MSG91 template ids. A name that is not listed is sent as the id itself. */
    templates: t.Record(t.String(), t.String(), { default: {} }),
  }),
  env: { MSG91_AUTH_KEY: t.String({ minLength: 1, secret: true }) },
  setup: ({ provide, options, env }) => {
    provide(Sms, {
      async send(message) {
        const response = await fetch(ENDPOINT, {
          method: 'POST',
          signal: AbortSignal.timeout(TIMEOUT_MS),
          headers: {
            authkey: env.MSG91_AUTH_KEY,
            accept: 'application/json',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            template_id: options.templates[message.template] ?? message.template,
            recipients: [
              {
                // MSG91 wants the country code and no `+`
                mobiles: message.to.replace(/^\+/, ''),
                ...message.variables,
              },
            ],
          }),
        })
        const body = (await response.json().catch(() => ({}))) as {
          type?: string
          message?: string
        }
        // MSG91 can answer 200 with `type: 'error'`
        if (!response.ok || body.type !== 'success') {
          throw new Msg91Error(
            `MSG91 answered ${response.status}${body.type ? ` (${body.type})` : ''}: ${body.message ?? response.statusText}`,
            response.status,
            response.status === 429 || response.status >= 500,
          )
        }
        return body.message ? { id: body.message } : undefined
      },
    })
  },
})
