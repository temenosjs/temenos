import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { loadProjectConfig, noProjectConfig, type ResolvedProjectConfig } from './config'
import { CliError } from './errors'
import type { Example } from './examples'
import { createPrompter, type Prompter } from './prompts'
import { configureUi, err, out, plain } from './ui'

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
  /** The project settings, or a `NO_PROJECT` error when this folder is not inside a Temenos JS project. */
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
  /**
   * Colour per stream (decided by `wantsColor`: a terminal, no `NO_COLOR`). `live` lets a spinner redraw
   * its line on stderr. Default: none, the plain output. `--json` always turns colour off.
   */
  color?: { stdout: boolean; stderr: boolean; live?: boolean }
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

/** The built-in commands under headings, in the order a project meets them. */
const GROUPS: readonly (readonly [string, readonly string[]])[] = [
  ['Start', ['new']],
  ['Build features', ['gen', 'add', 'remove', 'client', 'eject']],
  ['Run', ['dev', 'build', 'start', 'test']],
  ['Inspect', ['routes', 'doctor', 'graph', 'openapi', 'dlq']],
  ['Database', ['db']],
  ['Maintain', ['upgrade', 'plugin']],
  ['AI agents', ['ai', 'mcp']],
]

const GLOBAL_HELP: readonly (readonly [string, string])[] = [
  [
    '--json',
    'print one JSON object ({ "ok": true, "data": ... } or { "ok": false, "error": ... }), no prompts',
  ],
  ['-y, --yes', 'take the default for every question'],
  ['--cwd <dir>', 'run as if started in <dir>'],
  ['-h, --help', "show this help (or a command's help after its name)"],
  ['-v, --version', 'show the version'],
]

/** `<placeholders>` and `[optional parts]` dimmed, the rest of a usage line as it is. */
function usageLine(text: string): string {
  return out.enabled ? text.replace(/(<[^>]+>|\[[^\]]+\])/g, (part) => out.dim(part)) : text
}

function helpText(builtIn: readonly Command[], all: readonly Command[], version: string): string {
  const width = Math.max(0, ...all.map((c) => c.name.length))
  const row = (c: Command) => `  ${out.cyan(c.name.padEnd(width))}  ${c.summary}`
  const sections: string[] = []
  const placed = new Set<Command>()
  for (const [title, names] of GROUPS) {
    const found = names
      .map((n) => builtIn.find((c) => c.name === n))
      .filter((c): c is Command => c !== undefined)
    if (!found.length) continue
    for (const c of found) placed.add(c)
    sections.push(`${out.bold(`${title}:`)}\n${found.map(row).join('\n')}`)
  }
  const rest = builtIn.filter((c) => !placed.has(c))
  if (rest.length) sections.push(`${out.bold('Commands:')}\n${rest.map(row).join('\n')}`)
  const project = all.filter((c) => !builtIn.includes(c))
  if (project.length)
    sections.push(
      `${out.bold('From this project (tools and plugins):')}\n${project.map(row).join('\n')}`,
    )
  if (!sections.length) sections.push(`${out.bold('Commands:')}\n  (none yet)`)
  const flagWidth = Math.max(...GLOBAL_HELP.map(([f]) => f.length))
  const flags = GLOBAL_HELP.map(([f, d]) => `  ${out.yellow(f.padEnd(flagWidth))}  ${d}`)
  const header = out.enabled
    ? `${out.bold(out.cyan('tmn'))} ${out.dim(version)}  ${out.dim('the Temenos JS command line')}\n\n`
    : ''
  return `${header}${out.bold('Usage:')} tmn ${usageLine('<command> [arguments] [flags]')}

${sections.join('\n\n')}

${out.bold('Flags for every command:')}
${flags.join('\n')}

Run ${out.enabled ? `'${out.cyan('tmn <command> --help')}'` : "'tmn <command> --help'"} for its flags and examples.${
    project.length
      ? ''
      : "\nA project's tools and plugins add commands of their own: 'tmn <name> --help' inside the project."
  }
`
}

function commandHelp(command: Command, examples: readonly Example[] = []): string {
  const flags = Object.entries(command.flags ?? {})
  const names = flags.map(
    ([name, f]) => [`${f.short ? `-${f.short}, ` : ''}--${name}`, f.type === 'string'] as const,
  )
  const width = Math.max(0, ...names.map(([n, v]) => n.length + (v ? 8 : 0)))
  const lines = flags.map(([, f], i) => {
    const [name, value] = names[i] ?? ['', false]
    const room = ' '.repeat(width - name.length - (value ? 8 : 0))
    return `  ${out.yellow(name)}${value ? out.dim(' <value>') : ''}${room}  ${f.description}`
  })
  const shown = examples.map(
    ([line, does]) => `  ${out.cyan(`tmn ${line}`)}\n      ${out.dim(does)}`,
  )
  return `${out.bold('Usage:')} tmn ${usageLine(command.usage ?? command.name)}

${command.summary}
${lines.length ? `\n${out.bold('Flags:')}\n${lines.join('\n')}\n` : ''}${shown.length ? `\n${out.bold('Examples:')}\n${shown.join('\n')}\n` : ''}`
}

/** ` Did you mean 'tmn gen'?` for a name one or two typos away from a command, else ''. */
function closest(name: string, names: readonly string[]): string {
  const distance = (a: string, b: string): number => {
    // edits, with two swapped letters as one
    let before: number[] = []
    let row = Array.from({ length: b.length + 1 }, (_, i) => i)
    for (let i = 1; i <= a.length; i++) {
      const next = [i]
      for (let j = 1; j <= b.length; j++) {
        next[j] = Math.min(
          (row[j] ?? 0) + 1,
          (next[j - 1] ?? 0) + 1,
          (row[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
        )
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
          next[j] = Math.min(next[j] ?? 0, (before[j - 2] ?? 0) + 1)
      }
      before = row
      row = next
    }
    return row[b.length] ?? 0
  }
  const best = names
    .map((n) => [n, distance(name.toLowerCase(), n)] as const)
    .filter(([n, d]) => d <= (n.length > 4 ? 2 : 1))
    .sort((a, b) => a[1] - b[1])[0]
  return best ? ` Did you mean 'tmn ${best[0]}'?` : ''
}

/** An error for a person: `error: message (CODE)`, or with colour a red mark and the code dimmed. */
function errorText(e: CliError): string {
  const code = e.code === 'USAGE' || e.code === 'INTERNAL' ? '' : e.code
  // a message can quote stored text (an id, a saved error): it is printed cleaned
  const message = plain(e.message)
  if (!err.enabled) return `error: ${message}${code ? ` (${code})` : ''}\n`
  const [first, ...rest] = message.split('\n')
  return `${err.red(err.bold('✗ error'))} ${err.commands(first ?? '')}${rest.length ? `\n${rest.map((l) => `  ${l}`).join('\n')}` : ''}${code ? `  ${err.dim(code)}` : ''}\n`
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
  const color = options.color
  configureUi({
    stdout: !json && color?.stdout === true,
    stderr: !json && color?.stderr === true,
    live: !json && color?.stderr === true && color.live === true,
    write: stderr,
  })

  const fail = (error: unknown): number => {
    const e =
      error instanceof CliError
        ? error
        : new CliError('INTERNAL', error instanceof Error ? error.message : String(error))
    if (json)
      stdout(
        `${JSON.stringify({ ok: false, error: { code: e.code, message: e.message, ...(e.details === undefined ? {} : { details: e.details }) } })}\n`,
      )
    else stderr(errorText(e))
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
    // answered before anything of the project is looked at
    if (first.values.version === true) {
      stdout(
        json
          ? `${JSON.stringify({ ok: true, data: { version: options.version } })}\n`
          : `${options.version}\n`,
      )
      return 0
    }
    // the command list is the built-in one: it reads and runs nothing of the folder it is typed in
    if (name === undefined) {
      stdout(helpText(options.commands, options.commands, options.version))
      return 0
    }
    // only a name that is no built-in command can come from the project (its tools and plugins)
    if (!commands.some((c) => c.name === name)) await withTools()
    if (!commands.some((c) => c.name === name)) await withPlugins()
    if (first.values.help === true && !commands.some((c) => c.name === name)) {
      stdout(helpText(options.commands, commands, options.version))
      return 0
    }
    const command = commands.find((c) => c.name === name)
    if (!command)
      throw new CliError(
        'USAGE',
        `unknown command '${name}'.${closest(
          name,
          commands.map((c) => c.name),
        )} Commands: ${commands.map((c) => c.name).join(', ') || '(none yet)'}. Try 'tmn --help'.${missingTools.length ? ` Not installed (listed in 'tools' in temenos.config.ts): ${missingTools.join(', ')}; run 'bun install'.` : ''}`,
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
    // 'tmn new' makes a new app: the project it is typed in is not read
    const config =
      command.name === 'new' && options.commands.includes(command)
        ? noProjectConfig(cwd)
        : await loadProjectConfig(cwd)
    const yes = parsed.values.yes === true
    let prompter: Prompter | undefined
    const prompts = (): Prompter => {
      if (!prompter)
        prompter = createPrompter(options.stdin ?? process.stdin, stderr, {
          keys: err.enabled && options.color?.live === true,
        })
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
        if (!config.file) {
          const services = systemServicesAt(cwd)
          if (services)
            throw new CliError(
              'NO_PROJECT',
              services.length > 0
                ? `this is the root of a system: run it in one of its services, for example 'tmn ${command.name} --cwd ${services[0]}' (services: ${services.join(', ')}).`
                : "this is the root of a system with no service yet: add one with 'tmn gen service <name>'.",
            )
          throw new CliError(
            'NO_PROJECT',
            `no temenos.config.ts in ${cwd} or any folder above it. Run this inside a Temenos JS project, or create one with 'tmn new'.`,
          )
        }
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

/** The service folders of the system whose root is `dir`, or `undefined` when `dir` is no system root. */
function systemServicesAt(dir: string): string[] | undefined {
  const file = join(dir, 'temenos.workspace.ts')
  if (!existsSync(file)) return undefined
  const source = readFileSync(file, 'utf8')
  return [...source.matchAll(/\bpath\s*:\s*['"]([^'"]+)['"]/g)].map((m) => m[1] as string)
}
