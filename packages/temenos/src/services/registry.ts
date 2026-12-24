import { getAppConfig } from '../app/config'
import { TemenosConfigError } from '../errors/config-error'
import { currentRegistry } from '../plugins/registry'
import { serviceSecrets } from './token'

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

/** Fewer different characters than this in a secret is a placeholder, not a random value. */
const MIN_DIFFERENT_CHARACTERS = 8

/**
 * A service of a system (an app with a service name) needs the system's shared secret: without
 * it every call it makes or receives is refused. In production that is said at start, before the
 * app reports ready, instead of on the first call. Also refuses a secret that is too short or
 * plainly not random. Elsewhere nothing is checked: a service is often run alone while developing.
 */
const EXAMPLE_SECRET =
  /\$\{|one-long-random-secret|change[-_ ]?me|changeme|replace[-_ ]?(?:me|this)|your[-_ ]?secret|example|placeholder/i

export function checkServiceSecret(name: string | undefined): void {
  if (process.env.NODE_ENV !== 'production' || !name) return
  const how =
    'Give every service of the system the same value, generated with: openssl rand -base64 32'
  // throws by itself for a secret that is too short
  const secrets = serviceSecrets()
  if (secrets.length === 0)
    throw new TemenosConfigError(
      `SERVICE_SECRET is not set, and this app is the service '${name}' of a system: every call to or from another service would be refused. ${how}`,
    )
  for (const secret of secrets) {
    const text = secret.toString()
    // a value copied from an example, or a `${VARIABLE}` nothing filled in, is known to everyone
    if (EXAMPLE_SECRET.test(text))
      throw new TemenosConfigError(
        `SERVICE_SECRET (or SERVICE_SECRET_PREVIOUS) looks like an example or an unfilled placeholder, not a secret of your own. ${how}`,
      )
    if (new Set(text).size < MIN_DIFFERENT_CHARACTERS)
      throw new TemenosConfigError(
        `SERVICE_SECRET (or SERVICE_SECRET_PREVIOUS) is not a random value: it has fewer than ${MIN_DIFFERENT_CHARACTERS} different characters, so it could be guessed. ${how}`,
      )
  }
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
