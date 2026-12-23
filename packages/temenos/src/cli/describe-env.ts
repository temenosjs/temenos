import { basename } from 'node:path'
import { loadProjectConfig } from './config'
import { launchEnv, readDotenvFiles } from './dotenv'
import type { EnvSource, EnvVariableInfo, WorkerEnvVariable } from './env-describe'
import { CliError } from './errors'
import { inspectApp } from './inspect/worker'

/** What `describeEnv` found. */
export interface EnvDescription {
  /** Every variable of the app (`defineEnv`) and of its plugins, in declaration order. */
  readonly variables: readonly EnvVariableInfo[]
  /** The dotenv files Bun loads for this project, highest priority first (paths). */
  readonly files: readonly string[]
  /** False when the app failed to load for a reason other than its environment (see `error`). */
  readonly loaded: boolean
  readonly error: string | undefined
}

export interface DescribeEnvOptions {
  /**
   * Values to check instead of the current ones, e.g. an edit before it is saved. They are given to
   * the app's own validation exactly as a start would see them; nothing is written.
   */
  values?: Readonly<Record<string, string>>
  /**
   * The `NODE_ENV` to describe, which decides the dotenv files (`.env.<NODE_ENV>`; no `.env.local` for
   * `test`). Default: the current `NODE_ENV`, else `development`, as `tmn dev` runs the app.
   */
  nodeEnv?: string
}

/**
 * Every environment variable the project's app and its plugins declare: owner, type, default,
 * whether it is required or secret, its current value and where it comes from, and whether a start
 * would accept it. Loads the app in a separate process that does not start it; an invalid
 * environment is reported, not fatal. Secret values never leave that process.
 *
 * @example
 * import { describeEnv } from 'temenos/cli'
 *
 * const { variables } = await describeEnv(process.cwd(), { values: { FINE_PER_DAY: '15' } })
 * const fine = variables.find((v) => v.name === 'FINE_PER_DAY')
 * if (!fine?.valid) console.log(fine?.problem)
 */
export async function describeEnv(
  cwd: string,
  options: DescribeEnvOptions = {},
): Promise<EnvDescription> {
  const config = await loadProjectConfig(cwd)
  if (!config.file)
    throw new CliError(
      'NO_PROJECT',
      `no temenos.config.ts in ${cwd} or any folder above it. Run this inside a Temenos JS project.`,
    )
  const values = { ...(options.values ?? {}) }
  for (const [name, value] of Object.entries(values))
    if (typeof value !== 'string')
      throw new CliError('USAGE', `describeEnv: the value of ${name} must be a string.`, 2)
  const base = await launchEnv(config.root)
  const nodeEnv = options.nodeEnv ?? (process.env.NODE_ENV || 'development')
  const files = await readDotenvFiles(config.root, nodeEnv)
  const answer = await inspectApp<{
    loaded: boolean
    failure?: string
    variables: WorkerEnvVariable[]
  }>(config.root, config.app, 'env', undefined, { NODE_ENV: nodeEnv, ...values })

  const sourceOf = (variable: WorkerEnvVariable): EnvSource => {
    const shell = base[variable.name]
    if (shell !== undefined && shell !== '') return 'environment'
    for (const { file, values } of files) {
      const value = values[variable.name]
      if (value !== undefined && value !== '') return basename(file) as EnvSource
    }
    return variable.hasDefault ? 'default' : 'unset'
  }
  return {
    variables: answer.variables.map(({ hasDefault: _, ...v }) => ({
      ...v,
      source: sourceOf({ ...v, hasDefault: _ }),
    })),
    files: files.map((f) => f.file),
    loaded: answer.loaded,
    error: answer.failure,
  }
}
