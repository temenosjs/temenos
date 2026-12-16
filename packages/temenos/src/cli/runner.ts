import { parseArgs } from 'node:util'
import { loadProjectConfig, type ResolvedProjectConfig } from './config'
import { CliError } from './errors'
import type { Example } from './examples'
import { createPrompter, type Prompter } from './prompts'

export { CliError }

/** A command-line flag a command accepts (besides the global ones). */
export interface FlagSpec {
  type: 'boolean' | 'string'
  short?: string
  description: string
}

/** What a command's `run` receives. */
export interface CommandContext {
  /** The words after the command name that are not flags. */
  readonly args: readonly string[]
  /** The command's own flags, by name. */
  readonly flags: Readonly<Record<string, string | boolean | undefined>>
  /** Where the command runs (`--cwd`, else the current folder). */
  readonly cwd: string
  /** `--json`: the answer is one JSON object; `print` writes nothing. */
  readonly json: boolean
  /** `--yes` or `-y`: take the default for every question. */
  readonly yes: boolean
  /** True only when a person is at a terminal and has not asked for `--json` or `--yes`: prompting is allowed. */
  readonly interactive: boolean
  /** Questions for a person. Only call it when `interactive` is true; otherwise take the flags and defaults. */
  readonly ask: Prompter
  /** The settings found for this folder, with defaults applied (`file` is `undefined` outside a project). */
  readonly config: ResolvedProjectConfig
  /** The project settings, or a `NO_PROJECT` error when this folder is not inside a Temenos project. */
  project(): ResolvedProjectConfig & { readonly file: string }
  /** Writes a line for people on stdout. Silent with `--json`. */
  print(text: string): void
  /** Writes progress or a warning on stderr (never mixed into the JSON answer). */
  log(text: string): void
}

/**
 * Declares a CLI command (the commands of a plugin go in `definePlugin({ commands })`). Returns it unchanged,
 * so its `flags` and `run` are checked against `Command`.
 *
 * @example
 * import { defineCommand } from 'temenos/cli'
 *
 * export const reconcile = defineCommand({
 *   name: 'reconcile',
 *   summary: 'Match captured payments with the bank file',
 *   flags: { day: { type: 'string', description: 'the day to reconcile, YYYY-MM-DD' } },
 *   async run(ctx) {
 *     ctx.print('reconciled')
 *     return { matched: 0 }
 *   },
 * })
 */
export function defineCommand(command: Command): Command {
  return command
}

export interface Command {
  name: string
  /** One line for the command list. */
  summary: string
  /** For `<command> --help`, e.g. `gen module <name> [--force]`. Default: the name. */
  usage?: string
  flags?: Readonly<Record<string, FlagSpec>>
  /** Returns the data for `--json`; shows text with `ctx.print`. */
  run(ctx: CommandContext): Promise<unknown> | unknown
}

export interface RunOptions {
  commands: readonly Command[]
  version: string
  cwd: string
  /** Is a person typing at a terminal? */
  tty: boolean
  stdout: (text: string) => void
  stderr: (text: string) => void
  /**
   * More commands that depend on the project (the commands of its plugins). Asked once, with the folder
   * `tmn` runs in, when the name is not in `commands` or the command list is shown.
   */
  discover?: (cwd: string) => Promise<readonly Command[]>
  /**
   * The commands of the project's tools (`tools` in `temenos.config.ts`), asked before `discover`. `missing`
   * names tools that are listed but not installed.
   */
  tools?: (cwd: string) => Promise<{ commands: readonly Command[]; missing: readonly string[] }>
  /** Where answers to questions are read from. Default: the process's stdin. */
  stdin?: NodeJS.ReadableStream
  /** Worked examples by command name, printed by `<command> --help` (the built-in commands' own). */
  examples?: Readonly<Record<string, readonly Example[]>>
}

const GLOBAL = {
  json: { type: 'boolean' },
  yes: { type: 'boolean', short: 'y' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
  cwd: { type: 'string' },
} as const

function helpText(commands: readonly Command[]): string {
  const width = Math.max(0, ...commands.map((c) => c.name.length))
  const list = commands.length
    ? commands.map((c) => `  ${c.name.padEnd(width)}  ${c.summary}`).join('\n')
    : '  (none yet)'
  return `Usage: tmn <command> [arguments] [flags]

Commands:
${list}

Flags for every command:
  --json         print one JSON object ({ "ok": true, "data": ... } or { "ok": false, "error": ... }), no prompts
  -y, --yes      take the default for every question
  --cwd <dir>    run as if started in <dir>
  -h, --help     show this help (or a command's help after its name)
  -v, --version  show the version

Run 'tmn <command> --help' for its flags and examples.
`
}

function commandHelp(command: Command, examples: readonly Example[] = []): string {
  const flags = Object.entries(command.flags ?? {})
  const lines = flags.map(
    ([name, f]) =>
      `  ${f.short ? `-${f.short}, ` : '    '}--${name}${f.type === 'string' ? ' <value>' : ''}  ${f.description}`,
  )
  const shown = examples.map(([line, does]) => `  tmn ${line}\n      ${does}`)
  return `Usage: tmn ${command.usage ?? command.name}

${command.summary}
${lines.length ? `\nFlags:\n${lines.join('\n')}\n` : ''}${shown.length ? `\nExamples:\n${shown.join('\n')}\n` : ''}`
}

/**
 * Runs the command line `argv` (without `bun` and the script) and returns the process exit code:
 * `0` done, `1` the command failed, `2` wrong usage.
 */
export async function runCli(argv: readonly string[], options: RunOptions): Promise<number> {
  const { stdout, stderr } = options
  // the global flags are read first so `--json` also shapes a usage error
  const first = parseArgs({
    args: [...argv],
    options: GLOBAL,
    strict: false,
    allowPositionals: true,
  })
  const json = first.values.json === true

  const fail = (error: unknown): number => {
    const e =
      error instanceof CliError
        ? error
        : new CliError('INTERNAL', error instanceof Error ? error.message : String(error))
    if (json)
      stdout(
        `${JSON.stringify({ ok: false, error: { code: e.code, message: e.message, ...(e.details === undefined ? {} : { details: e.details }) } })}\n`,
      )
    else
      stderr(
        `error: ${e.message}${e.code === 'USAGE' || e.code === 'INTERNAL' ? '' : ` (${e.code})`}\n`,
      )
    return e.exitCode
  }

  try {
    const name = first.positionals[0]
    const cwdFlag = typeof first.values.cwd === 'string' ? first.values.cwd : options.cwd
    let commands = options.commands
    let missingTools: readonly string[] = []
    let toolsLoaded = false
    const withTools = async () => {
      if (toolsLoaded || !options.tools) return
      toolsLoaded = true
      const tools = await options.tools(cwdFlag)
      missingTools = tools.missing
      commands = [...commands, ...tools.commands]
    }
    let discovered = false
    const withPlugins = async () => {
      await withTools()
      if (discovered || !options.discover) return
      discovered = true
      commands = [...commands, ...(await options.discover(cwdFlag))]
    }
    if (name !== undefined && !commands.some((c) => c.name === name)) await withTools()
    if (name !== undefined && !commands.some((c) => c.name === name)) await withPlugins()
    if (name === undefined || first.values.help === true) await withPlugins()
    if (first.values.version === true) {
      stdout(
        json
          ? `${JSON.stringify({ ok: true, data: { version: options.version } })}\n`
          : `${options.version}\n`,
      )
      return 0
    }
    if (
      name === undefined ||
      (first.values.help === true && !commands.some((c) => c.name === name))
    ) {
      stdout(helpText(commands))
      return 0
    }
    const command = commands.find((c) => c.name === name)
    if (!command)
      throw new CliError(
        'USAGE',
        `unknown command '${name}'. Commands: ${commands.map((c) => c.name).join(', ') || '(none yet)'}. Try 'tmn --help'.${missingTools.length ? ` Not installed (listed in 'tools' in temenos.config.ts): ${missingTools.join(', ')}; run 'bun install'.` : ''}`,
        2,
      )
    if (first.values.help === true) {
      // the examples belong to the built-in commands, never to a tool's or a plugin's
      stdout(
        commandHelp(
          command,
          options.commands.includes(command) ? options.examples?.[command.name] : undefined,
        ),
      )
      return 0
    }

    let parsed: ReturnType<typeof parseArgs>
    try {
      parsed = parseArgs({
        args: [...argv],
        options: { ...GLOBAL, ...(command.flags as Record<string, never>) },
        strict: true,
        allowPositionals: true,
      })
    } catch (error) {
      throw new CliError(
        'USAGE',
        `${error instanceof Error ? error.message.split('. To specify')[0] : String(error)}. Try 'tmn ${command.name} --help'.`,
        2,
      )
    }

    const cwd = typeof parsed.values.cwd === 'string' ? parsed.values.cwd : options.cwd
    const config = await loadProjectConfig(cwd)
    const yes = parsed.values.yes === true
    let prompter: Prompter | undefined
    const prompts = (): Prompter => {
      if (!prompter) prompter = createPrompter(options.stdin ?? process.stdin, stderr)
      return prompter
    }
    const ask: Prompter = {
      select: (q, c, d) => prompts().select(q, c, d),
      confirm: (q, d) => prompts().confirm(q, d),
      close: () => prompter?.close(),
    }
    const context: CommandContext = {
      args: parsed.positionals.slice(1),
      flags: parsed.values as CommandContext['flags'],
      cwd,
      json,
      yes,
      interactive: options.tty && !json && !yes,
      config,
      ask,
      project() {
        if (!config.file)
          throw new CliError(
            'NO_PROJECT',
            `no temenos.config.ts in ${cwd} or any folder above it. Run this inside a Temenos project, or create one with 'tmn new'.`,
          )
        return config as ResolvedProjectConfig & { readonly file: string }
      },
      print: (text) => {
        if (!json) stdout(`${text}\n`)
      },
      log: (text) => stderr(`${text}\n`),
    }
    let data: unknown
    try {
      data = await command.run(context)
    } finally {
      ask.close()
    }
    if (json) stdout(`${JSON.stringify({ ok: true, data: data ?? null })}\n`)
    return 0
  } catch (error) {
    return fail(error)
  }
}
