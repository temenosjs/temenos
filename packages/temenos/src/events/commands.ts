import type { Static, TSchema } from '@sinclair/typebox'
import { TemenosConfigError } from '../errors/config-error'
import { isServiceName } from '../services/names'
import {
  type AlsoAs,
  define,
  type EventDefinition,
  type ListenerOptions,
  listen,
  raise,
} from './index'

/** A command: a request to one service to do something (MICROSERVICES §4.2). Make one with `command()`. */
export interface CommandDefinition<Schema extends TSchema = TSchema>
  extends EventDefinition<Schema> {
  readonly kind: 'command'
  /** The service that handles it: the only one with a `handle` for it. */
  readonly owner: string
  readonly version: number
}

/** Options of `command()`. */
export interface CommandOptions<Payload = unknown, Old extends TSchema = TSchema> {
  /** The service that handles the command (its `createApp({ service: { name } })`). */
  owner: string
  /** The command's version, a whole number from 1 (its topic is `<name>.v<version>`). */
  version: number
  /**
   * Send an earlier version too while the owner moves to this one: `send` of this version also
   * sends `command`, with the data `map` makes. Same rules as `event(…, { alsoAs })`.
   */
  alsoAs?: AlsoAs<Payload, Old>
}

/**
 * Declares a command: "please do this", sent by any service, handled by exactly one, its `owner`.
 * Declare it once, in the system's contracts package. Delivery is the events' (outbox after
 * commit, retries, dead-letter queue, inbox), to the owner's service only.
 *
 * @example
 * // packages/contracts/src/commands/billing.commands.ts
 * import { command, t } from 'temenos'
 *
 * export const ChargeLateFine = command(
 *   'billing.charge-late-fine',
 *   t.Object({ memberId: t.String(), loanId: t.String(), amount: t.Integer() }),
 *   { owner: 'billing', version: 1 },
 * )
 */
export function command<const Schema extends TSchema, Old extends TSchema = TSchema>(
  name: string,
  schema: Schema,
  options: CommandOptions<Static<Schema>, Old>,
): CommandDefinition<Schema> {
  if (!options || !isServiceName(options.owner)) {
    throw new TemenosConfigError(
      `command('${name}'): owner must name the service that handles it (lower-case letters, digits and dashes), got ${JSON.stringify(options?.owner)}.`,
    )
  }
  if (options.version === undefined) {
    throw new TemenosConfigError(
      `command('${name}'): a command needs a version, such as { owner: '${options.owner}', version: 1 }.`,
    )
  }
  return define('command', name, schema, options as never, {
    kind: 'command',
    owner: options.owner,
  }) as CommandDefinition<Schema>
}

/**
 * Asks the command's owner service to do something; the result is not awaited. Like `emit`: inside
 * `transaction()` it is stored with your data and sent after the commit, dropped on rollback. With
 * a broker plugin it goes to the owner's service; without one, to this app's `handle`.
 *
 * @example
 * await transaction(async () => {
 *   await db.update(loans).set({ status: 'late' }).where(eq(loans.id, loanId))
 *   send(ChargeLateFine, { memberId, loanId, amount: 50 })
 * })
 */
export function send<const Schema extends TSchema>(
  definition: CommandDefinition<Schema>,
  payload: Static<Schema>,
): void {
  if (definition?.kind !== 'command') {
    throw new TemenosConfigError(
      `send(${definition?.name}): that is an event; send takes a command(). Use emit for an event.`,
    )
  }
  raise('send', definition, payload)
}

/**
 * Handles a command, in its owner service: the one handler of the command in the system
 * (`tmn doctor --system` checks it). Returns an Elysia plugin, like `on`. Delivery is at least
 * once: with an inbox table a message delivered twice runs once, but make the handler safe to
 * repeat. A handler that throws is retried, then the command goes to the dead-letter queue.
 *
 * @example
 * export const fineCommands = handle(ChargeLateFine, async function chargeLateFine(cmd) {
 *   await fineService.charge(cmd)
 * })
 */
export function handle<const Schema extends TSchema>(
  definition: CommandDefinition<Schema>,
  handler: (payload: Static<Schema>) => unknown,
  options: ListenerOptions = {},
) {
  if (definition?.kind !== 'command') {
    throw new TemenosConfigError(
      `handle(${definition?.name}): that is an event; handle takes a command(). Use on for an event.`,
    )
  }
  return listen(definition, handler, { ...options, single: true })
}
