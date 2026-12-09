import type { t } from 'elysia'
import { TypeCompiler } from 'elysia/type-system'
import { TemenosConfigError } from '../errors/config-error'
import { registerSecretValue } from '../logger'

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

type AnySchema = Record<string | symbol, unknown>

function problemFor(name: string, schema: AnySchema, raw: string, error: unknown): string {
  if (schema.secret === true) return `${name} is invalid (value hidden)`
  const inner =
    (error as { error?: { message?: string } }).error?.message ?? (error as Error).message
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
  const source = options.source ?? process.env
  const values: Record<string, unknown> = {}
  const problems: string[] = []

  for (const [name, property] of Object.entries(schema)) {
    const prop = property as unknown as AnySchema
    const raw = source[name] === '' ? undefined : source[name]

    if (raw === undefined) {
      if ('default' in prop) values[name] = prop.default
      else if (!(OPTIONAL in prop)) problems.push(`${name} is required`)
      continue
    }

    const compiled = TypeCompiler.Compile(property)
    try {
      if (!compiled.Check(raw)) {
        const first = compiled.Errors(raw).First()
        throw new Error(first?.message ?? 'invalid value')
      }
      values[name] = compiled.Decode(raw)
    } catch (error) {
      problems.push(problemFor(name, prop, raw, error))
    }
  }

  if (problems.length > 0) {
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
