import type { CollectedEnvVariable } from '../env/define-env'
import { COMMA_LIST } from '../schemas/t'

/** Where a variable's value comes from, as `describeEnv` reports it. */
export type EnvSource = 'environment' | `.env${string}` | 'default' | 'unset'

/** One environment variable of the app or a plugin (`describeEnv`). */
export interface EnvVariableInfo {
  /** The variable's name, e.g. `FINE_PER_DAY`. */
  readonly name: string
  /** `'app'` for `defineEnv`, otherwise the plugin's name. */
  readonly owner: string
  /** A short type: `string`, `number`, `integer`, `boolean`, `list`, `enum`, `object` or `unknown`. */
  readonly type:
    | 'string'
    | 'number'
    | 'integer'
    | 'boolean'
    | 'list'
    | 'enum'
    | 'object'
    | 'unknown'
  /** The allowed values when `type` is `enum`. */
  readonly values: readonly string[] | undefined
  /** The schema as JSON (symbols dropped), e.g. for a form's `minLength` or `format`. */
  readonly schema: unknown
  /** The schema default; `undefined` when there is none or the variable is secret. */
  readonly default: unknown
  /** True when the variable has no default and is not optional. */
  readonly required: boolean
  /** `secret: true` in the schema: its value is never reported. */
  readonly secret: boolean
  /** A non-empty value is present (from the environment or a dotenv file). */
  readonly set: boolean
  /** The raw value as the app reads it; always `undefined` for a secret. */
  readonly value: string | undefined
  /** Where the value comes from (the shell environment, a dotenv file, the default) or `unset`. */
  readonly source: EnvSource
  /** False when a start would refuse this variable. */
  readonly valid: boolean
  /** Why it is not valid, as a start prints it (never contains a secret value). */
  readonly problem: string | undefined
}

/** What the inspect worker sends back per variable (`source` is added by `describeEnv`). */
export type WorkerEnvVariable = Omit<EnvVariableInfo, 'source'> & { hasDefault: boolean }

type Schema = Record<string | symbol, unknown>

const OPTIONAL = Symbol.for('TypeBox.Optional')

function typeOf(schema: Schema): Pick<EnvVariableInfo, 'type' | 'values'> {
  if (schema[COMMA_LIST] === true) return { type: 'list', values: undefined }
  const options = (schema.anyOf as Schema[] | undefined) ?? [schema]
  if (options.every((o) => 'const' in o))
    return { type: 'enum', values: options.map((o) => String(o.const)) }
  if (schema.enum !== undefined && Array.isArray(schema.enum))
    return { type: 'enum', values: (schema.enum as unknown[]).map(String) }
  const kinds = new Set(
    options.map((o) =>
      o.format === 'numeric'
        ? 'number'
        : o.format === 'integer'
          ? 'integer'
          : o.format === 'boolean'
            ? 'boolean'
            : o.type,
    ),
  )
  if (kinds.size === 1) {
    const [kind] = kinds
    if (
      kind === 'string' ||
      kind === 'number' ||
      kind === 'integer' ||
      kind === 'boolean' ||
      kind === 'object'
    )
      return { type: kind, values: undefined }
    if (kind === 'array') return { type: 'list', values: undefined }
  }
  return { type: 'unknown', values: undefined }
}

/** Runs in the inspect worker: what one collected variable looks like to a tool. */
export function describeVariable(variable: CollectedEnvVariable): WorkerEnvVariable {
  const { schema } = variable
  const secret = schema.secret === true
  const raw = process.env[variable.name]
  const set = raw !== undefined && raw !== ''
  const json = JSON.parse(JSON.stringify(schema)) as Record<string, unknown>
  if (secret) delete json.default
  return {
    name: variable.name,
    owner: variable.owner,
    ...typeOf(schema),
    schema: json,
    default: secret || !('default' in schema) ? undefined : schema.default,
    required: !('default' in schema) && !(OPTIONAL in schema),
    secret,
    set,
    value: secret || !set ? undefined : raw,
    hasDefault: 'default' in schema,
    valid: variable.problem === undefined,
    problem: variable.problem,
  }
}
