import { TemenosConfigError } from '../errors/config-error'

const NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/

/** `true` for a valid service name: lowercase letters and digits, words joined by `-` (`'catalog'`, `'late-fines'`). */
export function isServiceName(name: unknown): name is string {
  return typeof name === 'string' && name.length <= 63 && NAME.test(name)
}

/** Throws a `TemenosConfigError` naming `where` when `name` is not a valid service name. */
export function assertServiceName(name: unknown, where: string): asserts name is string {
  if (!isServiceName(name)) {
    throw new TemenosConfigError(
      `${where}: '${String(name)}' is not a service name. Use lowercase letters and digits, words joined by '-', such as 'catalog' or 'late-fines' (at most 63 characters).`,
    )
  }
}

/** The environment variable that holds a service's address: `'late-fines'` → `LATE_FINES_URL`. */
export function urlVariable(name: string): string {
  return `${name.toUpperCase().replace(/-/g, '_')}_URL`
}
