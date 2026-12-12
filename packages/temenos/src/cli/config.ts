import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { CliError } from './errors'

/** `temenos.config.ts`: settings for the `tmn` command line. Every field is optional. */
export interface ProjectConfig {
  /** The file that exports the app, relative to this file. Default `'./src/app.ts'`. */
  app?: string
  /** The file that starts the server (`app.listen(...)`), relative to this file. Default `'./src/main.ts'`. */
  entry?: string
  /** The folder with the app's source (`modules/`, `db.ts`, ...). Default `'./src'`. */
  srcDir?: string
  /** Which schema library new code uses. Default `'typebox'`. */
  validation?: 'typebox' | 'zod'
}

/** The settings with defaults applied and paths made absolute. */
export interface ResolvedProjectConfig {
  /** The folder holding `temenos.config.ts` (or the folder the search began in, when there is none). */
  readonly root: string
  /** The config file, `undefined` when none was found: there is no project. */
  readonly file: string | undefined
  readonly app: string
  readonly entry: string
  readonly srcDir: string
  readonly validation: 'typebox' | 'zod'
}

/**
 * Declares the project's `tmn` settings in `temenos.config.ts`.
 * @example
 * export default defineProjectConfig({ validation: 'zod' })
 */
export function defineProjectConfig(config: ProjectConfig): ProjectConfig {
  return config
}

export const CONFIG_FILE = 'temenos.config.ts'
const KEYS = ['app', 'entry', 'srcDir', 'validation'] as const

function findConfig(from: string): string | undefined {
  let dir = resolve(from)
  for (;;) {
    const file = join(dir, CONFIG_FILE)
    if (existsSync(file)) return file
    const parent = dirname(dir)
    if (parent === dir) return undefined
    dir = parent
  }
}

function invalid(file: string, message: string): CliError {
  return new CliError('CONFIG_INVALID', `${file}: ${message}`)
}

function validate(file: string, value: unknown): ProjectConfig {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw invalid(
      file,
      'the default export must be an object, for example defineProjectConfig({ ... })',
    )
  const config = value as Record<string, unknown>
  for (const key of Object.keys(config)) {
    if (!(KEYS as readonly string[]).includes(key))
      throw invalid(file, `unknown setting '${key}'. The settings are ${KEYS.join(', ')}.`)
  }
  for (const key of ['app', 'entry', 'srcDir'] as const) {
    if (config[key] !== undefined && (typeof config[key] !== 'string' || config[key] === ''))
      throw invalid(file, `'${key}' must be a path string such as './src'.`)
  }
  if (
    config.validation !== undefined &&
    config.validation !== 'typebox' &&
    config.validation !== 'zod'
  )
    throw invalid(
      file,
      `'validation' must be 'typebox' or 'zod', not ${JSON.stringify(config.validation)}.`,
    )
  return config as ProjectConfig
}

/**
 * Looks for `temenos.config.ts` in `cwd` and the folders above it, loads and checks it.
 * With no file the defaults apply to `cwd` and `file` is `undefined`.
 */
export async function loadProjectConfig(cwd: string): Promise<ResolvedProjectConfig> {
  const file = findConfig(cwd)
  let config: ProjectConfig = {}
  if (file) {
    let module: { default?: unknown }
    try {
      module = (await import(pathToFileURL(file).href)) as { default?: unknown }
    } catch (error) {
      throw invalid(
        file,
        `could not be loaded: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    if (module.default === undefined)
      throw invalid(
        file,
        'it has no default export. Use: export default defineProjectConfig({ ... })',
      )
    config = validate(file, module.default)
  }
  const root = file ? dirname(file) : resolve(cwd)
  return {
    root,
    file,
    app: resolve(root, config.app ?? './src/app.ts'),
    entry: resolve(root, config.entry ?? './src/main.ts'),
    srcDir: resolve(root, config.srcDir ?? './src'),
    validation: config.validation ?? 'typebox',
  }
}
