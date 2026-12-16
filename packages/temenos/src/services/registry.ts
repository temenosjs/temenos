import { getAppConfig } from '../app/config'
import { currentRegistry } from '../plugins/registry'

/**
 * Every `service()` client made in this process, by target name: a check that its address can be
 * found. Kept apart from `temenos/services` so `createApp()` can run the checks at startup without
 * loading Eden.
 */
const declared = new Map<string, () => void>()

export function declareService(name: string, check: () => void): void {
  if (!declared.has(name)) declared.set(name, check)
}

/**
 * Throws the first `TemenosConfigError` of a client whose address cannot be found. Only when
 * `NODE_ENV` is `production`, where one app runs per process and a missing address is a deployment
 * mistake. Elsewhere a process may hold several apps (tests) and a call names the variable itself.
 */
export function checkServices(): void {
  if (process.env.NODE_ENV !== 'production') return
  for (const check of declared.values()) check()
}

/** Forgets a declared client (tests only). */
export function forgetService(name: string): void {
  declared.delete(name)
}

/** The name of the service this code runs in: the current app's, else `SERVICE_NAME`. */
export function ownServiceName(): string | undefined {
  const registry = currentRegistry()
  if (registry) return getAppConfig(registry.app).service.name
  return process.env.SERVICE_NAME || undefined
}

/** Errors of a `service()` client's answers, so the error handler knows them when thrown. */
const failures = new WeakMap<object, { service: string; status: number }>()

export function markServiceError(error: object, service: string, status: number): void {
  failures.set(error, { service, status })
}

/** `{ service, status }` when `error` is the `error` of a `service()` client's answer. */
export function serviceErrorOf(error: unknown): { service: string; status: number } | undefined {
  return typeof error === 'object' && error !== null ? failures.get(error) : undefined
}
