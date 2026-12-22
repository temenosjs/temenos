import type { EventDefinition, Static } from 'temenos'

/** An event customers can receive, as `webhookEvent()` makes it. */
export interface WebhookEvent {
  readonly event: EventDefinition
  /** The type customers see and subscribe to. */
  readonly name: string
  readonly description: string | undefined
  readonly owner: ((payload: never) => OwnerAnswer | Promise<OwnerAnswer>) | undefined
  readonly data: ((payload: never) => unknown) | undefined
}

/** Whose endpoints receive an event: one owner, several, or `null` for nobody. */
export type OwnerAnswer = string | readonly string[] | null | undefined

/** Options of `webhookEvent()`. */
export interface WebhookEventOptions<Payload> {
  /**
   * Whose endpoints receive it. Default: the tenant the event was emitted in. An app without
   * tenants says it here: `(loan) => loan.memberId`.
   */
  owner?: (payload: Payload) => OwnerAnswer | Promise<OwnerAnswer>
  /**
   * What customers get as `data`. Default: the event's own data. Use it to send the whole object
   * instead of an id, or to leave internal fields out.
   */
  data?: (payload: Payload) => unknown
  /** The type customers see, when it should differ from the event's name. */
  name?: string
  /** One line for the list of event types. */
  description?: string
}

/**
 * Describes an event customers can receive, for `webhooks({ events })`. An event that needs none
 * of these options can be listed as it is.
 *
 * @example
 * webhookEvent(LoanCreated, {
 *   description: 'A member borrowed a book',
 *   owner: (loan) => loan.memberId,
 *   data: (loan) => loanService.publicView(loan.loanId),
 * })
 */
export function webhookEvent<const Event extends EventDefinition>(
  event: Event,
  options: WebhookEventOptions<Static<Event['schema']>> = {},
): WebhookEvent {
  return {
    event,
    name: options.name ?? event.name,
    description: options.description,
    owner: options.owner as WebhookEvent['owner'],
    data: options.data as WebhookEvent['data'],
  }
}
