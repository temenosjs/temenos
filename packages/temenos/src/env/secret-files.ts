import { readFileSync } from 'node:fs'
import { registerSecretValue } from '../logger'

/**
 * Variables Temenos JS itself reads from the environment, which may also come from a file (ADR-130):
 * `SERVICE_SECRET_FILE=/run/secrets/service_secret` when `SERVICE_SECRET` is not set.
 */
export const FRAMEWORK_SECRETS = [
  'SERVICE_SECRET',
  'STORAGE_SECRET',
  'ENCRYPTION_KEY',
  'METRICS_TOKEN',
  'HEAP_TOKEN',
  'DATABASE_URL',
] as const

/** What `readFromFile` found: a value, nothing to read, or a problem to report. */
export type FileValue =
  | { value: string; problem?: undefined }
  | { value?: undefined; problem: string }
  | undefined

/**
 * The value of `name` from the file `<name>_FILE` points at (a Docker or Kubernetes secret), when
 * `name` itself is not set. One trailing newline is dropped, as editors and `echo` add one. The value
 * is treated as a secret: logs never show it.
 */
export function readFromFile(
  name: string,
  source: Record<string, string | undefined> = process.env,
): FileValue {
  const path = source[`${name}_FILE`]
  if (path === undefined || path === '') return undefined
  if (source[name] !== undefined && source[name] !== '') {
    return { problem: `${name} and ${name}_FILE are both set: keep one` }
  }
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    const code = (error as { code?: string }).code ?? (error as Error).message
    return { problem: `${name}_FILE points at ${path}, which cannot be read (${code})` }
  }
  const value = text.replace(/\r?\n$/, '')
  if (value === '') return { problem: `${name}_FILE points at ${path}, which is empty` }
  registerSecretValue(value)
  return { value }
}

/**
 * Fills the framework's own variables from their `_FILE` files, once, before anything reads them.
 * Throws on a problem: an app must not start with a secret it cannot read.
 */
export function loadFrameworkSecretFiles(): void {
  for (const name of FRAMEWORK_SECRETS) {
    const found = readFromFile(name)
    if (found?.problem !== undefined) throw new Error(found.problem)
    if (found?.value !== undefined) process.env[name] = found.value
  }
}
