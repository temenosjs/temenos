import type { Static, TSchema } from '@sinclair/typebox'
import { TemenosConfigError } from '../errors/config-error'
import type { MailTemplate, PlainMail } from '../mail'
import type { NotificationChannel } from '../plugins/contracts'

const NAME = /^[a-z][a-z0-9]*([.-][a-z0-9]+)*$/
/** Every channel, in the order the preference routes list them. */
export const CHANNELS: readonly NotificationChannel[] = ['inApp', 'email', 'sms', 'push']

/**
 * Someone who can be notified. Apps add the fields their notifications use:
 *
 * ```ts
 * declare module 'temenos' {
 *   interface NotificationUser {
 *     name: string
 *   }
 * }
 * ```
 */
export interface NotificationUser {
  id: string | number
  /** Without it, emails to this person are left out. */
  email?: string | null | undefined
  /** In international format (`+919876543210`). Without it, texts to this person are left out. */
  phone?: string | null | undefined
}

/** An email made by a notification's `email` function: a template with its props, or your own content. */
export type EmailContent =
  | {
      // biome-ignore lint/suspicious/noExplicitAny: a template of any schema; its props are checked when it is rendered
      template: MailTemplate<any>
      props: Record<string, unknown>
      subject?: string
    }
  | Pick<PlainMail, 'subject' | 'html' | 'text'>

/** What a notification's `push` function may change; the rest comes from `title`, `body` and `url`. */
export interface PushContent {
  title?: string
  body?: string
  url?: string
  /** A second message with the same tag replaces the first on the device. */
  tag?: string
  /** Extra values for the app's own code. */
  data?: Record<string, string>
}

/** Which channels a notification uses, and what it says there. A channel left out is not used. */
export interface NotificationChannels<Data = unknown> {
  /** Shown in the app: stored, listed by `GET /notifications` and sent live to open streams. */
  inApp?: boolean
  /**
   * `true` sends a plain mail with the title, body and link; a `mailTemplate()` is rendered with the
   * notification's data as its props; a function returns the content for this person.
   */
  // biome-ignore lint/suspicious/noExplicitAny: a template of any schema; its props are checked when it is rendered
  email?: boolean | MailTemplate<any> | ((data: Data, user: NotificationUser) => EmailContent)
  /**
   * The SMS provider's template: its name (the data's text and number fields fill its variables),
   * or a function that returns the template and its variables for this person.
   */
  sms?:
    | string
    | ((
        data: Data,
        user: NotificationUser,
      ) => { template: string; variables?: Record<string, string> })
  /** `true` sends the title, body and url to the person's devices; a function changes parts of it. */
  push?: boolean | ((data: Data, user: NotificationUser) => PushContent)
}

/** The fields of `defineNotification`. */
export interface NotificationOptions<Schema extends TSchema> {
  /** The data `notify()` takes. It is stored as JSON and sent to the person's app: no secrets. */
  data: Schema
  /** One line, also the subject of a plain mail. */
  title: string | ((data: Static<Schema>, user: NotificationUser) => string)
  /** The rest of the message. */
  body?: string | ((data: Static<Schema>, user: NotificationUser) => string)
  /** What it is about: a path of your app (`/loans/42`) or a full URL. */
  url?: string | ((data: Static<Schema>, user: NotificationUser) => string)
  /** Default `{ inApp: true }`. */
  channels?: NotificationChannels<Static<Schema>>
  /**
   * What people turn on and off. Notifications with the same category share one setting per
   * channel. Default: the notification's name.
   */
  category?: string
  /** Channels a person cannot turn off (`true`: all of them), such as the email of a security alert. */
  required?: true | readonly NotificationChannel[]
  /** Channels that stay off until a person turns them on. */
  optIn?: readonly NotificationChannel[]
}

/** A kind of notification. Make one with `defineNotification()`. */
export interface NotificationDefinition<Schema extends TSchema = TSchema>
  extends Omit<NotificationOptions<Schema>, 'channels' | 'category' | 'required' | 'optIn'> {
  readonly name: string
  readonly category: string
  readonly channels: NotificationChannels<Static<Schema>>
  readonly required: readonly NotificationChannel[]
  readonly optIn: readonly NotificationChannel[]
}

/** Any notification, whatever its data. */
// biome-ignore lint/suspicious/noExplicitAny: the functions take each notification's own data
export type AnyNotification = NotificationDefinition<any>

/** The channels a notification uses. */
export const channelsOf = (definition: AnyNotification): NotificationChannel[] =>
  CHANNELS.filter((channel) => Boolean(definition.channels[channel]))

/**
 * Declares a kind of notification: its data, what it says, and the channels it goes to. Put it in
 * the module's `*.notifications.ts`, list it in `notifications({ types })`, and send it with
 * `notify()`.
 *
 * @example
 * import { defineNotification, t } from 'temenos'
 *
 * export const LoanDue = defineNotification('loan-due', {
 *   data: t.Object({ loanId: t.String(), title: t.String(), dueOn: t.String() }),
 *   title: (d) => `"${d.title}" is due`,
 *   body: (d) => `Please return it by ${d.dueOn}.`,
 *   url: (d) => `/loans/${d.loanId}`,
 *   channels: { inApp: true, email: true, push: true, sms: 'due-reminder' },
 *   optIn: ['sms'],
 * })
 */
export function defineNotification<const Schema extends TSchema>(
  name: string,
  options: NotificationOptions<Schema>,
): NotificationDefinition<Schema> {
  const refuse = (problem: string): never => {
    throw new TemenosConfigError(`defineNotification('${name}'): ${problem}`)
  }
  if (!NAME.test(name) || name.length > 100) {
    refuse(
      "the name must be lower-case words joined by dashes or dots, such as 'loan-due', at most 100 characters.",
    )
  }
  const category = options.category ?? name
  if (!NAME.test(category) || category.length > 100) {
    refuse("the category must be lower-case words joined by dashes or dots, such as 'loans'.")
  }
  if (!options.title) refuse('give it a `title`: a text, or a function of the data.')
  const { required, optIn, ...rest } = options
  const definition: NotificationDefinition<Schema> = {
    ...rest,
    name,
    category,
    channels: options.channels ?? { inApp: true },
    required: [],
    optIn: optIn ?? [],
  }
  const used = channelsOf(definition)
  if (used.length === 0) refuse('it has no channel. Turn on at least one, such as { inApp: true }.')
  const must = required === true ? used : (required ?? [])
  for (const channel of [...must, ...definition.optIn]) {
    if (!used.includes(channel)) {
      refuse(`'${channel}' is in \`required\` or \`optIn\` but not in \`channels\`.`)
    }
    if (must.includes(channel) && definition.optIn.includes(channel)) {
      refuse(`'${channel}' cannot be both \`required\` and \`optIn\`.`)
    }
  }
  return Object.freeze({ ...definition, required: must })
}
