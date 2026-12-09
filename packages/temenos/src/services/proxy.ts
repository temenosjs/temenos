import { TemenosConfigError } from '../errors/config-error'
import type { Contract, ImplementationOf } from '../plugins/contracts'
import { currentRegistry, getProvider } from '../plugins/registry'

interface ServiceSpec<C extends Contract> {
  /** The name apps use: `mail`. */
  service: string
  contract: C
  methods: readonly (keyof ImplementationOf<C> & string)[]
  /** What to install, shown when no provider is there. */
  suggestion: string
}

/**
 * A service object that forwards every call to the app's provider of `contract`, looked up when
 * the call happens. A missing provider fails with a message that says what to install.
 */
export function serviceProxy<C extends Contract>(spec: ServiceSpec<C>): ImplementationOf<C> {
  const resolve = (method: string) => {
    const registry = currentRegistry()
    if (!registry) {
      throw new TemenosConfigError(
        `${spec.service}.${method}() was called outside a request or job, so there is no app to find the ${spec.contract.name} provider in. Call it from a route handler, a service called by one, or a job; in a script or test wrap it in runWithContext().`,
      )
    }
    const provider = getProvider(registry, spec.contract) as Record<string, unknown> | undefined
    if (!provider) {
      throw new TemenosConfigError(
        `${spec.service}.${method}() needs a ${spec.contract.name} provider, but none is installed. ${spec.suggestion} Plugins start in .use() order, so add it before the modules that use ${spec.service}.`,
      )
    }
    const fn = provider[method]
    if (typeof fn !== 'function') {
      const owner = registry.providers.get(spec.contract.name)?.plugin
      throw new TemenosConfigError(
        `The ${spec.contract.name} provider '${owner}' does not implement ${spec.service}.${method}(). Use a provider that does, or avoid that method.`,
      )
    }
    return (fn as (...args: unknown[]) => unknown).bind(provider)
  }

  const proxy: Record<string, unknown> = {}
  for (const method of spec.methods) {
    // every contract method is async, so a missing provider rejects instead of throwing synchronously
    proxy[method] = (...args: unknown[]) => {
      try {
        return resolve(method)(...args)
      } catch (error) {
        return Promise.reject(error)
      }
    }
  }
  return proxy as ImplementationOf<C>
}
