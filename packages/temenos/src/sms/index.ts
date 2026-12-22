import { TemenosConfigError } from '../errors/config-error'
import { builtinJob, enqueue } from '../jobs/engine'
import { Sms, type SmsProvider } from '../plugins/contracts'
import { currentRegistry, getProvider, type Registry } from '../plugins/registry'

type ProviderMessage = Parameters<SmsProvider['send']>[0]

/** A text message: `to` in E.164 (`+919876543210`), a template known to the SMS provider. */
export interface SmsMessage {
  /** The phone number in international format, with a leading `+`. `Phone()` gives this. */
  to: string
  /**
   * The template to send. SMS templates are registered with the provider (and, in India, with DLT),
   * so this is the provider's template id, or a name the plugin maps to one.
   */
  template: string
  /** Values for the template's variables. Values are strings. */
  variables?: Record<string, string>
}

export const E164 = /^\+[1-9]\d{6,14}$/

function check(message: SmsMessage): ProviderMessage {
  if (!E164.test(message.to)) {
    throw new TemenosConfigError(
      `sms: '${message.to}' is not an E.164 phone number (a leading + and country code, such as +919876543210). Use the Phone() schema on the field to normalize it.`,
    )
  }
  if (!message.template) throw new TemenosConfigError('sms: give the message a `template`.')
  for (const [name, value] of Object.entries(message.variables ?? {})) {
    if (typeof value !== 'string') {
      throw new TemenosConfigError(
        `sms: the variable '${name}' must be a string, got ${typeof value}.`,
      )
    }
  }
  return {
    to: message.to,
    template: message.template,
    ...(message.variables && { variables: message.variables }),
  }
}

function registryFor(method: string): Registry {
  const registry = currentRegistry()
  if (!registry) {
    throw new TemenosConfigError(
      `sms.${method}() was called outside a request or job, so there is no app to find the Sms provider in. Call it from a route handler, a service called by one, or a job; in a script or test wrap it in runWithContext(app, fn).`,
    )
  }
  return registry
}

/** `+919876543210` becomes `+91••••••3210`: enough to recognise, not enough to call. */
export const maskPhone = (phone: string): string =>
  phone.length <= 7
    ? '••••'
    : `${phone.slice(0, 3)}${'•'.repeat(phone.length - 7)}${phone.slice(-4)}`

/** Sends through the provider, or prints (with the number masked) when developing without one. */
async function deliver(
  registry: Registry,
  message: ProviderMessage,
): Promise<{ id?: string } | undefined> {
  const provider = getProvider(registry, Sms)
  if (provider) return provider.send(message)
  if (process.env.NODE_ENV === 'production') {
    throw new TemenosConfigError(
      'sms.send() needs a Sms provider, but none is installed. Add an SMS plugin to your app, for example app.use(msg91({ senderId: "LIBRARY" })). Plugins start in .use() order, so add it before the modules that use sms.',
    )
  }
  registry.logger.info('sms not sent: no Sms plugin is installed (development)', {
    to: maskPhone(message.to),
    template: message.template,
    // development only: lets you read an OTP while building a login flow
    variables: message.variables,
  })
  return { id: 'dev-print' }
}

/** Retry policy of queued texts: 3 tries, 30 s then 60 s (a late OTP is useless). */
const QUEUED_RETRY = { attempts: 3, backoff: 'exponential', delay: 30 } as const
/** The job `sms.queue` adds. */
export const SMS_JOB = 'sms-send'

/**
 * Sends text messages through the installed `Sms` provider (MSG91, Twilio). With no provider,
 * outside production, the message is printed to the log with the number masked.
 *
 * @example
 * import { sms } from 'temenos'
 *
 * await sms.send({ to: member.phone, template: 'due-reminder', variables: { title } })
 * await sms.queue({ to: member.phone, template: 'due-reminder', variables: { title } })
 */
export const sms = {
  /** Sends now and resolves when the provider has accepted it. Throws when it fails. */
  async send(message: SmsMessage): Promise<{ id?: string } | undefined> {
    const registry = registryFor('send')
    return deliver(registry, check(message))
  },

  /**
   * Sends in the background, retried up to 3 times if the provider fails. Resolves when queued, not
   * sent. With no queue plugin it is sent from memory in this process. Delivery is at least once:
   * a retry after a timeout can send the text twice. The queued job holds the number and variables,
   * so keep one-time codes' lifetime in mind.
   */
  async queue(message: SmsMessage): Promise<void> {
    const registry = registryFor('queue')
    const prepared = check(message)
    const entry = await builtinJob(
      registry,
      SMS_JOB,
      (payload: { message: ProviderMessage }) => deliver(registry, payload.message),
      QUEUED_RETRY,
    )
    await enqueue(registry, entry, { message: prepared })
  },
}
