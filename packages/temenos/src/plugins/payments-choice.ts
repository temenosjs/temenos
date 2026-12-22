import { TemenosConfigError } from '../errors/config-error'
import type { PaymentsProvider } from './contracts'

/** `'stripe', 'razorpay'` for messages. */
export const listed = (names: Iterable<string>) => [...names].map((name) => `'${name}'`).join(', ')

/**
 * Several Payments providers in one app (ADR-156). Which one a call means is never guessed, because
 * a guess charges a customer in the wrong account: `payments.*` and `subscriptions.*` pick by the
 * `provider` option before they get here, and a call that names none is refused.
 */
export function combinePayments(all: ReadonlyMap<string, PaymentsProvider>): PaymentsProvider {
  const paths = new Map<string, string>()
  for (const [name, { webhookPath }] of all) {
    if (!webhookPath) continue
    const other = paths.get(webhookPath)
    if (other) {
      throw new TemenosConfigError(
        `'${other}' and '${name}' both receive their webhooks at POST ${webhookPath}. Give one its own address, such as ${name}({ prefix: '/payments/${name}' }), and set POST /payments/${name}/webhook in its dashboard.`,
      )
    }
    paths.set(webhookPath, name)
  }
  const refuse = (): never => {
    throw new TemenosConfigError(
      `This app has several Payments providers (${listed(all.keys())}), so say which one is meant: { provider: '${[...all.keys()][0]}' }.`,
    )
  }
  // async: the caller gets a rejected promise, as from any provider
  const ask = async () => refuse()
  return {
    checkout: ask,
    get: ask,
    refund: ask,
    subscriptions: {
      start: ask,
      get: ask,
      change: ask,
      cancel: ask,
      uncancel: ask,
      manage: ask,
    },
  }
}
