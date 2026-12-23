import type { Static, TSchema } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { TemenosConfigError } from '../errors/config-error'
import { builtinJob, enqueue } from '../jobs/engine'
import { Mail, type MailProvider } from '../plugins/contracts'
import { currentRegistry, getProvider, type Registry } from '../plugins/registry'

type ProviderMessage = Parameters<MailProvider['send']>[0]

/** A named email: its data, subject and content. Make one with `mailTemplate()`. */
export interface MailTemplate<Schema extends TSchema = TSchema> {
  readonly name: string
  readonly props: Schema
  readonly subject: string | ((props: Static<Schema>) => string)
  readonly render: (props: Static<Schema>) => unknown
  readonly text?: ((props: Static<Schema>) => string) | undefined
}

const NAME = /^[a-z][a-z0-9]*([.-][a-z0-9]+)*$/

/**
 * Declares an email template. `render` returns a React Email element (needs `@react-email/render`
 * and `react` installed) or an HTML string. The text version is made from the element unless you
 * give `text`.
 *
 * @example
 * import { mailTemplate, t } from 'temenos'
 *
 * export const DueSoon = mailTemplate('due-soon', {
 *   props: t.Object({ title: t.String(), dueOn: t.String() }),
 *   subject: (p) => `"${p.title}" is due on ${p.dueOn}`,
 *   render: (p) => <DueSoonEmail {...p} />,
 * })
 *
 * await mail.send({ to: member.email, template: DueSoon, props: { title, dueOn } })
 */
export function mailTemplate<const Schema extends TSchema>(
  name: string,
  definition: {
    props: Schema
    subject: string | ((props: Static<Schema>) => string)
    render: (props: Static<Schema>) => unknown
    text?: (props: Static<Schema>) => string
  },
): MailTemplate<Schema> {
  if (!NAME.test(name)) {
    throw new TemenosConfigError(
      `mailTemplate('${name}'): the name must be lower-case words joined by dots or dashes, such as 'due-soon'.`,
    )
  }
  return Object.freeze({ name, ...definition })
}

/** Who a mail goes to, and who it is from. */
export interface MailAddressing {
  to: string | readonly string[]
  from?: string
  replyTo?: string
}

/** A message with its own subject and content. */
export type PlainMail = MailAddressing & { subject: string; html?: string; text?: string }

/** A message made from a template; `subject` overrides the template's. */
export type TemplateMail<Schema extends TSchema = TSchema> = MailAddressing & {
  template: MailTemplate<Schema>
  props: Static<Schema>
  subject?: string
}

const reactRender = async (element: unknown, plainText: boolean): Promise<string> => {
  let module: { render(element: unknown, options?: { plainText?: boolean }): Promise<string> }
  try {
    module = await import('@react-email/render')
  } catch {
    throw new TemenosConfigError(
      'This template renders a React element, which needs React Email. Add it with: tmn add react-email (or bun add @react-email/render react)',
    )
  }
  return module.render(element, plainText ? { plainText: true } : undefined)
}

const messageOf = (schema: TSchema, value: unknown): string =>
  [...Value.Errors(schema, value)]
    .slice(0, 3)
    .map((e) => `${e.path.replace(/^\//, '').replaceAll('/', '.') || 'props'}: ${e.message}`)
    .join('; ')

/** Turns a message into what a provider receives: templates rendered, subject known. */
export async function prepare(message: PlainMail | TemplateMail): Promise<ProviderMessage> {
  const address = {
    to: message.to,
    ...(message.from && { from: message.from }),
    ...(message.replyTo && { replyTo: message.replyTo }),
  }
  if (!('template' in message)) {
    return {
      ...address,
      subject: message.subject,
      ...(message.html && { html: message.html }),
      ...(message.text && { text: message.text }),
    }
  }
  const rendered = await renderMail(message.template, message.props as Record<string, unknown>)
  return {
    ...address,
    subject: message.subject ?? rendered.subject,
    html: rendered.html,
    ...(rendered.text && { text: rendered.text }),
    template: message.template.name,
    props: message.props as Record<string, unknown>,
  }
}

/** A template rendered with one set of props: what a provider would receive. */
export interface RenderedMail {
  subject: string
  html: string
  /** The plain-text version: the template's `text`, or made from the React element. */
  text?: string
}

/**
 * Renders a template exactly as `mail.send` would, without sending it: props checked against the
 * template's schema, subject worked out, React elements turned into `html` and `text`. Useful in tests
 * of a template and for previews. Needs no app or provider.
 *
 * @example
 * import { renderMail } from 'temenos'
 *
 * const { subject, html, text } = await renderMail(DueSoon, { title: 'Dune', dueOn: '5 Jan' })
 * expect(text).toContain('Dune')
 */
export async function renderMail<Schema extends TSchema>(
  template: MailTemplate<Schema>,
  props: Static<Schema>,
): Promise<RenderedMail> {
  if (!Value.Check(template.props, props)) {
    throw new TemenosConfigError(
      `mail template '${template.name}': the props do not match its schema (${messageOf(template.props, props)}).`,
    )
  }
  const subject =
    typeof template.subject === 'function' ? template.subject(props) : template.subject
  const rendered = template.render(props)
  const html = typeof rendered === 'string' ? rendered : await reactRender(rendered, false)
  const text =
    template.text?.(props) ??
    (typeof rendered === 'string' ? undefined : await reactRender(rendered, true))
  return { subject, html, ...(text && { text }) }
}

function registryFor(method: string): Registry {
  const registry = currentRegistry()
  if (!registry) {
    throw new TemenosConfigError(
      `mail.${method}() was called outside a request or job, so there is no app to find the Mail provider in. Call it from a route handler, a service called by one, or a job; in a script or test wrap it in runWithContext(app, fn).`,
    )
  }
  return registry
}

const preview = (text: string | undefined, html: string | undefined): string =>
  (text ?? html?.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ') ?? '').trim().slice(0, 500)

/** Sends one prepared message through the provider, or prints it when developing without one. */
export async function deliver(
  registry: Registry,
  message: ProviderMessage,
): Promise<{ id?: string } | undefined> {
  const provider = getProvider(registry, Mail)
  if (provider) return provider.send(message)
  if (process.env.NODE_ENV === 'production') {
    throw new TemenosConfigError(
      'mail.send() needs a Mail provider, but none is installed. Add a mail plugin to your app, for example app.use(resend({ from: "library@example.com" })). Plugins start in .use() order, so add it before the modules that use mail.',
    )
  }
  registry.logger.info('mail not sent: no Mail plugin is installed (development)', {
    to: message.to,
    subject: message.subject,
    ...(message.template && { template: message.template }),
    body: preview(message.text, message.html),
  })
  return { id: 'dev-print' }
}

/** Retry policy of queued mail: 5 tries, 30 s doubling. */
const QUEUED_RETRY = { attempts: 5, backoff: 'exponential', delay: 30 } as const
/** The job `mail.queue` adds. */
export const MAIL_JOB = 'mail-send'

/**
 * Sends email through the installed `Mail` provider (Resend, SendGrid, Amazon SES, SMTP and others). With no provider, outside
 * production, the mail is printed to the log instead, so development needs no setup.
 *
 * @example
 * import { mail } from 'temenos'
 *
 * await mail.send({ to: member.email, subject: 'Your book is due', html: '<p>...</p>' })
 * await mail.queue({ to: member.email, template: DueSoon, props: { title, dueOn } })
 */
export const mail = {
  /** Sends now and resolves when the provider has accepted it. Throws when it fails. */
  async send<Schema extends TSchema>(
    message: PlainMail | TemplateMail<Schema>,
  ): Promise<{ id?: string } | undefined> {
    const registry = registryFor('send')
    return deliver(registry, await prepare(message as PlainMail | TemplateMail))
  },

  /**
   * Sends in the background: the template is rendered now, then the mail is handed to the queue and
   * sent by a worker, retried up to 5 times if the provider fails. Resolves when queued, not sent.
   * With no queue plugin it is sent from memory in this process (lost on a crash).
   * The queued job holds the rendered mail, not the props.
   */
  async queue<Schema extends TSchema>(message: PlainMail | TemplateMail<Schema>): Promise<void> {
    const registry = registryFor('queue')
    const { props: _props, ...prepared } = await prepare(message as PlainMail | TemplateMail)
    const entry = await builtinJob(
      registry,
      MAIL_JOB,
      (payload: { message: ProviderMessage }) => deliver(registry, payload.message),
      QUEUED_RETRY,
    )
    // one key for every retry of this mail, so a provider that supports it never sends it twice
    await enqueue(registry, entry, {
      message: { ...prepared, idempotencyKey: crypto.randomUUID() },
    })
  },
}
