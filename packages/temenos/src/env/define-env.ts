import { Value } from '@sinclair/typebox/value'
import type { t } from 'elysia'
import { TypeCompiler } from 'elysia/type-system'
import { TemenosConfigError } from '../errors/config-error'
import { registerSecretValue } from '../logger'
import { readFromFile } from './secret-files'

type TProperties = Parameters<typeof t.Object>[0]

/** The typed values of an environment schema. */
export type Env<Schema extends TProperties> = Readonly<
  ReturnType<typeof t.Object<Schema>>['static']
>

export interface DefineEnvOptions {
  /**
   * Where to read variables from. Default: the real environment (`process.env`; Bun also loads
   * `.env` into it). When you pass a source (tests, tools) problems throw a `TemenosConfigError`
   * instead of printing and exiting.
   */
  source?: Record<string, string | undefined>
}

export interface EnvVariableMeta {
  name: string
  secret: boolean
}

const metas = new WeakMap<object, EnvVariableMeta[]>()

/** The declared variables of an env object made by `defineEnv`, for redaction and `tmn doctor`. */
export function getEnvMeta(env: object): readonly EnvVariableMeta[] {
  return metas.get(env) ?? []
}

const OPTIONAL = Symbol.for('TypeBox.Optional')

/** One variable as `describeEnv` sees it, recorded only in collect mode. */
export interface CollectedEnvVariable {
  owner: string
  name: string
  schema: Record<string | symbol, unknown>
  problem: string | undefined
}

/**
 * Set by the inspect worker (`describeEnv`) before it loads the app: `defineEnv` then records every
 * variable here and keeps going on a problem instead of printing and exiting. Never set in an app.
 */
export const ENV_COLLECTOR = Symbol.for('temenos.env.collect')

function collector(): CollectedEnvVariable[] | undefined {
  return (globalThis as Record<symbol, CollectedEnvVariable[] | undefined>)[ENV_COLLECTOR]
}

type AnySchema = Record<string | symbol, unknown>

function problemFor(name: string, schema: AnySchema, raw: string, error: unknown): string {
  if (schema.secret === true) return `${name} is invalid (value hidden)`
  // a failed transform (t.Numeric with minimum, ...) wraps a validation error whose own message
  // is a JSON report; its first problem is the readable part
  const wrapped = (error as { error?: { valueError?: { message?: string }; message?: string } })
    .error
  const inner = wrapped?.valueError?.message ?? wrapped?.message ?? (error as Error).message
  return `${name} is invalid: ${inner} (got '${raw}')`
}

/**
 * Reads, validates and types the environment once at startup. Every problem is reported at once.
 * With the real environment a problem prints the list and exits with code 1.
 *
 * - Values come from strings: use `t.Numeric()` for numbers, `t.CommaList(...)` for lists.
 * - An empty variable counts as not set. A schema `default` is used when it is not set.
 * - Variables marked `secret: true` are never printed, and are hidden from `Object.keys`,
 *   `JSON.stringify` and `console.log`; read them directly (`env.BETTER_AUTH_SECRET`).
 * - Any variable can come from a file instead (Docker and Kubernetes secrets): when `NAME` is not
 *   set and `NAME_FILE` is, the value is the file's content, without a trailing newline. A value read
 *   from a file is never logged. Setting both is a problem.
 *
 * @example
 * import { defineEnv, t } from 'temenos'
 *
 * export const env = defineEnv({
 *   DATABASE_URL: t.String(),
 *   PORT: t.Numeric({ default: 3000 }),
 *   CORS_ORIGINS: t.CommaList(t.String({ format: 'uri' })),
 *   BETTER_AUTH_SECRET: t.String({ minLength: 32, secret: true }),
 * })
 */
export function defineEnv<const Schema extends TProperties>(
  schema: Schema,
  options: DefineEnvOptions = {},
): Env<Schema> {
  return defineEnvOf('app', schema, options)
}

/** `defineEnv` for an owner other than the app (a plugin's own variables). */
export function defineEnvOf<const Schema extends TProperties>(
  owner: string,
  schema: Schema,
  options: DefineEnvOptions = {},
): Env<Schema> {
  const collected = options.source === undefined ? collector() : undefined
  const source = options.source ?? process.env
  const values: Record<string, unknown> = {}
  const problems: string[] = []

  for (const [name, property] of Object.entries(schema)) {
    const prop = property as unknown as AnySchema
    const before = problems.length
    // `NAME_FILE=/run/secrets/name`: the value is in a file (Docker and Kubernetes secrets, ADR-130)
    const fromFile = readFromFile(name, source)
    if (fromFile?.problem !== undefined) {
      problems.push(fromFile.problem)
      collected?.push({ owner, name, schema: prop, problem: problems[before] })
      continue
    }
    const raw = fromFile?.value ?? (source[name] === '' ? undefined : source[name])

    if (raw === undefined) {
      if ('default' in prop) values[name] = prop.default
      else if (!(OPTIONAL in prop)) problems.push(`${name} is required`)
      collected?.push({ owner, name, schema: prop, problem: problems[before] })
      continue
    }

    const compiled = TypeCompiler.Compile(property)
    try {
      // a variable is always a string: `t.Boolean()` takes 'true'/'false'/'1'/'0' and `t.Number()`
      // a numeric string, as `t.BooleanString()` and `t.Numeric()` do
      const value = compiled.Check(raw) ? raw : Value.Convert(property, raw)
      if (!compiled.Check(value)) {
        const first = compiled.Errors(raw).First()
        throw new Error(first?.message ?? 'invalid value')
      }
      values[name] = compiled.Decode(value)
    } catch (error) {
      // a value from a file is a secret: the problem never shows it
      problems.push(problemFor(name, fromFile ? { ...prop, secret: true } : prop, raw, error))
    }
    collected?.push({ owner, name, schema: prop, problem: problems[before] })
  }

  if (problems.length > 0 && !collected) {
    const message =
      `Invalid environment variables:\n${problems.map((p) => `  - ${p}`).join('\n')}\n` +
      'Fix them in your .env file or the environment, then start again.'
    if (options.source !== undefined) throw new TemenosConfigError(message)
    console.error(message)
    process.exit(1)
  }

  const env: Record<string, unknown> = {}
  const meta: EnvVariableMeta[] = []
  for (const [name, property] of Object.entries(schema)) {
    const secret = (property as unknown as AnySchema).secret === true
    meta.push({ name, secret })
    if (!(name in values)) continue
    Object.defineProperty(env, name, { value: values[name], enumerable: !secret })
    if (secret && typeof values[name] === 'string') registerSecretValue(values[name] as string)
  }
  metas.set(env, meta)
  return Object.freeze(env) as Env<Schema>
}
