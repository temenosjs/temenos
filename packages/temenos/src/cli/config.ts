import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { CliError } from './errors'
import { isWorkspaceRoot, listsTemenos, untrustedReason, warnUntrusted } from './trust'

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
  /**
   * The folder with `drizzle.config.ts`, relative to this file, when the schema and migrations live
   * in another package of a monorepo (`'../../packages/db'`). `tmn doctor` and `tmn db` read the
   * dialect, schema and migrations there. Default: this folder.
   */
  database?: string
  /**
   * Development tools `tmn` loads (ADR-094), by package name, with options as a pair:
   * `['@temenosjs/devtools']` or `[['@temenosjs/devtools', { port: 4400 }]]`. Never imported by the
   * app; a tool that is not installed (a production install) is skipped.
   */
  tools?: readonly (string | readonly [string, Record<string, unknown>])[]
  /**
   * The files with the API's types that sites use (`temenos/frontend`), relative to this file.
   * `tmn client <folder>` adds one; `tmn client` and `tmn dev` keep them current.
   */
  clients?: readonly string[]
}

/** A tool named in `temenos.config.ts`. */
export interface ToolEntry {
  /** The package name, e.g. `@temenosjs/devtools`. */
  readonly package: string
  readonly options: Readonly<Record<string, unknown>>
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
  /** The folder with `drizzle.config.ts` (`root` unless `database` says otherwise). */
  readonly database: string
  readonly tools: readonly ToolEntry[]
  /** The files `tmn client` writes the API's types to, as absolute paths. */
  readonly clients: readonly string[]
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
const KEYS = ['app', 'entry', 'srcDir', 'validation', 'database', 'tools', 'clients'] as const

/**
 * The nearest `temenos.config.ts` from `from` upwards. The search ends at the project root (a folder
 * whose `package.json` lists `temenos`) or at the root of a workspace: a file above the project is
 * not the project's. A file in a folder that fails the owner rule (`untrustedReason`) is not used.
 */
function findConfig(from: string): string | undefined {
  // set by the command file when it refused the project's own copy: no project code runs at all
  if (process.env.TMN_PROJECT_REFUSED === '1') return undefined
  let dir = resolve(from)
  for (;;) {
    const file = join(dir, CONFIG_FILE)
    if (existsSync(file)) {
      const reason = untrustedReason(dir) ?? untrustedReason(file)
      if (!reason) return file
      warnUntrusted(CONFIG_FILE, dir, reason)
      return undefined
    }
    if (listsTemenos(dir) || isWorkspaceRoot(dir)) return undefined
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
  for (const key of ['app', 'entry', 'srcDir', 'database'] as const) {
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
  if (
    config.clients !== undefined &&
    !(
      Array.isArray(config.clients) &&
      config.clients.every((path) => typeof path === 'string' && path.endsWith('.ts'))
    )
  )
    throw invalid(
      file,
      "'clients' must be a list of .ts files, for example ['../web/src/lib/api.gen.ts'].",
    )
  if (config.tools !== undefined) {
    const ok =
      Array.isArray(config.tools) &&
      config.tools.every(
        (entry) =>
          (typeof entry === 'string' && entry !== '') ||
          (Array.isArray(entry) &&
            entry.length === 2 &&
            typeof entry[0] === 'string' &&
            entry[0] !== '' &&
            entry[1] !== null &&
            typeof entry[1] === 'object' &&
            !Array.isArray(entry[1])),
      )
    if (!ok)
      throw invalid(
        file,
        "'tools' must be a list of package names or [name, options] pairs, for example ['@temenosjs/devtools'].",
      )
  }
  return config as ProjectConfig
}

/**
 * Looks for `temenos.config.ts` in `cwd` and the folders above it up to the project root, loads and
 * checks it. With no file the defaults apply to `cwd` and `file` is `undefined`.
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
  return resolved(file ? dirname(file) : resolve(cwd), file, config)
}

/** The settings of a folder that is no project: the defaults, with no file read or run. */
export function noProjectConfig(cwd: string): ResolvedProjectConfig {
  return resolved(resolve(cwd), undefined, {})
}

function resolved(
  root: string,
  file: string | undefined,
  config: ProjectConfig,
): ResolvedProjectConfig {
  return {
    root,
    file,
    app: resolve(root, config.app ?? './src/app.ts'),
    entry: resolve(root, config.entry ?? './src/main.ts'),
    srcDir: resolve(root, config.srcDir ?? './src'),
    validation: config.validation ?? 'typebox',
    database: resolve(root, config.database ?? '.'),
    clients: (config.clients ?? []).map((path) => resolve(root, path)),
    tools: (config.tools ?? []).map((entry) =>
      typeof entry === 'string'
        ? { package: entry, options: {} }
        : { package: entry[0], options: entry[1] },
    ),
  }
}
