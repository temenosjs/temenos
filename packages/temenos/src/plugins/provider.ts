import { TemenosConfigError } from '../errors/config-error'
import type { Contract, ImplementationOf } from './contracts'
import { currentRegistry, getProvider } from './registry'

/**
 * The installed implementation of a contract, for plugin and library authors. Resolves against the
 * app handling the current request or job, so two apps in one process keep their own providers.
 *
 * Throws a `TemenosConfigError` when it is called outside a request or job, or when no plugin
 * provides the contract. Application code uses `mail`, `sms`, `cache`, `storage` and `transaction`
 * instead; this is the way out for code that builds on a contract the proxies do not cover.
 *
 * @example
 * import { Database, provider } from 'temenos'
 *
 * const db = provider(Database).client
 */
export function provider<const C extends Contract>(contract: C): ImplementationOf<C> {
  const registry = currentRegistry()
  if (!registry) {
    throw new TemenosConfigError(
      `provider(${contract.name}) was called in a context that belongs to no app, so it cannot tell which app's provider to use. Call it from a route handler, a service called by one, or a job of an app made with createApp().`,
    )
  }
  const implementation = getProvider(registry, contract)
  if (!implementation) {
    throw new TemenosConfigError(
      `No ${contract.name} provider is installed. Add the plugin that provides it in app.ts, before the modules that use it.`,
    )
  }
  return implementation
}
