import { isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ResolvedProjectConfig, ToolEntry } from './config'
import { CliError } from './errors'
import type { Command } from './runner'
import { belongsToProject } from './trust'

/** What a tool's `dev` hook receives inside `tmn dev`. */
export interface DevContext {
  /** The project folder (where `temenos.config.ts` is). */
  readonly root: string
  /** The project settings. */
  readonly config: ResolvedProjectConfig
  /**
   * Stops the app gracefully (SIGTERM, then waits for it to exit) and starts it again, reading the
   * dotenv files afresh. Calls made while a restart runs share it.
   */
  restart(reason: string): Promise<void>
  /** Writes a line on stderr, prefixed with the tool's name. */
  log(text: string): void
}

/** A development tool for `tmn` (ADR-094): top-level commands and a hook in `tmn dev`. */
export interface Tool {
  /** Lower-case, dashes allowed; used in messages. */
  name: string
  /** Top-level commands: `tmn <command>`. A name clashing with a built-in or another tool is an error. */
  commands?: readonly Command[]
  /** Runs inside `tmn dev` once the app has started. May return a function called when `tmn dev` stops. */
  dev?(ctx: DevContext): void | (() => unknown) | Promise<void | (() => unknown)>
}

const TOOL = Symbol.for('temenos.tool')

/** A tool package's default export: a function from the options in `temenos.config.ts` to the tool. */
export type ToolFactory<Options = Record<string, unknown>> = ((options: Options) => Tool) & {
  readonly [TOOL]: true
}

/**
 * Declares a development tool. Its package's default export must be the result. Users name the
 * package in `temenos.config.ts` (`tools: ['@temenosjs/devtools']`); `tmn` imports it only when one of
 * its commands or `tmn dev` runs, so it never reaches the app or a production install.
 *
 * @example
 * import { defineCommand, defineTool } from 'temenos/cli'
 *
 * export default defineTool((options: { port?: number }) => ({
 *   name: 'loan-desk',
 *   commands: [defineCommand({ name: 'overdue', summary: 'List overdue loans', run: () => [] })],
 *   dev(ctx) {
 *     ctx.log(`watching on port ${options.port ?? 4500}`)
 *     return () => ctx.log('stopped')
 *   },
 * }))
 */
export function defineTool<Options = Record<string, unknown>>(
  factory: (options: Options) => Tool,
): ToolFactory<Options> {
  return Object.assign((options: Options) => factory(options), { [TOOL]: true as const })
}

/** A tool from `temenos.config.ts` after `tmn` tried to load it. */
export type LoadedTool =
  | { readonly entry: ToolEntry; readonly tool: Tool; readonly missing?: undefined }
  | { readonly entry: ToolEntry; readonly tool?: undefined; readonly missing: true }

/**
 * Imports the tools named in the config, from the project's own dependencies. A package that is not
 * installed comes back as `missing`; one that is installed but is not a tool is a `CONFIG_INVALID`
 * error, and so is a command name used twice or by a built-in command.
 */
export async function loadTools(
  config: ResolvedProjectConfig,
  builtIn: readonly string[],
): Promise<LoadedTool[]> {
  const loaded: LoadedTool[] = []
  const owners = new Map<string, string>()
  for (const entry of config.tools) {
    let resolved: string
    try {
      // Bun's resolver, with the import conditions: a tool published as ESM only (exports with
      // "import" and no "require", like @temenosjs/devtools) is not found by require.resolve
      resolved = Bun.resolveSync(entry.package, config.root)
    } catch {
      loaded.push({ entry, missing: true })
      continue
    }
    // a tool named as a package is the project's own: one found in a folder above the project (or
    // its workspace) was not installed by it and is not loaded. A path the project's own config
    // file writes out is the project's choice.
    const byPath = entry.package.startsWith('.') || isAbsolute(entry.package)
    if (!byPath && !belongsToProject(config.root, resolved)) {
      loaded.push({ entry, missing: true })
      continue
    }
    const module = (await import(pathToFileURL(resolved).href)) as { default?: unknown }
    const factory = module.default as ToolFactory | undefined
    if (typeof factory !== 'function' || factory[TOOL] !== true)
      throw new CliError(
        'CONFIG_INVALID',
        `${entry.package} is listed in 'tools' but is not a tmn tool (its default export must come from defineTool).`,
      )
    const tool = factory(entry.options as Record<string, unknown>)
    for (const command of tool.commands ?? []) {
      const clash = builtIn.includes(command.name)
        ? 'the built-in command'
        : owners.has(command.name)
          ? `the command of ${owners.get(command.name)}`
          : undefined
      if (clash)
        throw new CliError(
          'CONFIG_INVALID',
          `${entry.package} adds the command '${command.name}', which clashes with ${clash}. Remove one of them from 'tools' in temenos.config.ts.`,
        )
      owners.set(command.name, entry.package)
    }
    loaded.push({ entry, tool })
  }
  return loaded
}

/** The commands of the tools of the project in `cwd`, for the command line. */
export async function toolCommands(
  cwd: string,
  builtIn: readonly string[],
  loadConfig: (cwd: string) => Promise<ResolvedProjectConfig>,
): Promise<{ commands: Command[]; missing: string[] }> {
  const config = await loadConfig(cwd)
  if (!config.file || config.tools.length === 0) return { commands: [], missing: [] }
  const tools = await loadTools(config, builtIn)
  return {
    commands: tools.flatMap((t) => t.tool?.commands ?? []),
    missing: tools.filter((t) => t.missing).map((t) => t.entry.package),
  }
}
