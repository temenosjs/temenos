import { existsSync } from 'node:fs'
import { mkdir, readFile, stat } from 'node:fs/promises'
import { basename, dirname, join, relative } from 'node:path'
import { CliError } from '../errors'
import type { Command, CommandContext } from '../runner'

/** Forwards Ctrl+C and a stop request to the child, so the app's own graceful shutdown runs. */
function forwardSignals(child: { kill(signal?: number | NodeJS.Signals): void }): () => void {
  const signals = ['SIGINT', 'SIGTERM'] as const
  const handlers = signals.map((signal) => {
    const handler = () => child.kill(signal)
    process.on(signal, handler)
    return [signal, handler] as const
  })
  return () => {
    for (const [signal, handler] of handlers) process.off(signal, handler)
  }
}

interface RunResult {
  exitCode: number
  output: string
}

/**
 * Runs a program in the project folder and waits for it. For people its output goes straight to the
 * terminal; with `--json` it is collected, so stdout holds only the JSON answer.
 */
async function runProgram(
  ctx: CommandContext,
  cmd: string[],
  env: Record<string, string> = {},
  options: { forward?: boolean } = {},
): Promise<RunResult> {
  const cwd = ctx.project().root
  const child = Bun.spawn(cmd, {
    cwd,
    env: { ...process.env, ...env },
    stdin: ctx.json ? 'ignore' : 'inherit',
    stdout: ctx.json ? 'pipe' : 'inherit',
    stderr: ctx.json ? 'pipe' : 'inherit',
  })
  const stop = options.forward ? forwardSignals(child) : () => {}
  try {
    const collected = ctx.json
      ? Promise.all([
          new Response(child.stdout as ReadableStream).text(),
          new Response(child.stderr as ReadableStream).text(),
        ])
      : Promise.resolve(['', ''])
    const exitCode = await child.exited
    const [out, err] = await collected
    return { exitCode, output: `${out}${err}`.slice(-4000) }
  } finally {
    stop()
  }
}

function failed(what: string, result: RunResult): CliError {
  return new CliError('COMMAND_FAILED', `${what} exited with code ${result.exitCode}.`)
}

const bun = () => process.execPath

function requireEntry(ctx: CommandContext): string {
  const entry = ctx.project().entry
  if (!existsSync(entry))
    throw new CliError(
      'NO_ENTRY',
      `${relative(ctx.cwd, entry)} does not exist. It is the file that starts the server; set 'entry' in temenos.config.ts if it is somewhere else.`,
    )
  return entry
}

/** Where `tmn build` writes the bundle, and the file `tmn start` looks for. */
const bundleOf = (root: string, entry: string) =>
  join(root, 'dist', `${basename(entry).replace(/\.[cm]?[jt]sx?$/, '')}.js`)

function noJson(ctx: CommandContext, name: string) {
  if (ctx.json)
    throw new CliError('USAGE', `--json does not apply to '${name}': it runs until you stop it.`, 2)
}

export const devCommand: Command = {
  name: 'dev',
  summary: 'Run the app and restart it when a file changes',
  usage: 'dev',
  async run(ctx) {
    noJson(ctx, 'dev')
    const entry = requireEntry(ctx)
    const result = await runProgram(
      ctx,
      [bun(), '--watch', entry],
      { NODE_ENV: process.env.NODE_ENV ?? 'development' },
      { forward: true },
    )
    if (result.exitCode !== 0) throw failed('the app', result)
  },
}

export const startCommand: Command = {
  name: 'start',
  summary: 'Run the app for production (the built bundle if there is one)',
  usage: 'start',
  async run(ctx) {
    noJson(ctx, 'start')
    const { root } = ctx.project()
    const entry = requireEntry(ctx)
    const bundle = bundleOf(root, entry)
    const file = existsSync(bundle) ? bundle : entry
    if (file === entry)
      ctx.log(
        `No ${relative(ctx.cwd, bundle)} (run 'tmn build'): starting ${relative(ctx.cwd, entry)} from source.`,
      )
    const result = await runProgram(
      ctx,
      [bun(), file],
      { NODE_ENV: process.env.NODE_ENV ?? 'production' },
      { forward: true },
    )
    if (result.exitCode !== 0) throw failed('the app', result)
  },
}

export const buildCommand: Command = {
  name: 'build',
  summary: 'Bundle the app into dist/, or into one executable with --binary',
  usage: 'build [--binary [--target <bun-target>] [--outfile <path>]]',
  flags: {
    binary: {
      type: 'boolean',
      description: 'compile one executable that needs no Bun or node_modules',
    },
    target: {
      type: 'string',
      description: "with --binary: the platform, e.g. 'bun-linux-x64' (default: this machine)",
    },
    outfile: {
      type: 'string',
      description: 'with --binary: where to write it (default dist/<app name>)',
    },
  },
  async run(ctx) {
    const { root } = ctx.project()
    const entry = requireEntry(ctx)
    const binary = ctx.flags.binary === true
    if (!binary && (ctx.flags.target !== undefined || ctx.flags.outfile !== undefined))
      throw new CliError('USAGE', '--target and --outfile are for --binary.', 2)
    const cmd = [bun(), 'build', entry]
    let output: string
    if (binary) {
      const pkg = JSON.parse(
        await readFile(join(root, 'package.json'), 'utf8').catch(() => '{}'),
      ) as { name?: string }
      const name = (pkg.name ?? basename(root)).replace(/^@[^/]+\//, '')
      output =
        typeof ctx.flags.outfile === 'string'
          ? join(ctx.cwd, ctx.flags.outfile)
          : join(root, 'dist', name)
      await mkdir(dirname(output), { recursive: true })
      cmd.push('--compile', '--outfile', output)
      if (typeof ctx.flags.target === 'string') cmd.push(`--target=${ctx.flags.target}`)
    } else {
      output = bundleOf(root, entry)
      // dependencies stay in node_modules, as they do for `tmn start` from source
      cmd.push('--target', 'bun', '--packages', 'external', '--outdir', join(root, 'dist'))
    }
    const result = await runProgram(ctx, cmd)
    if (result.exitCode !== 0) throw failed('bun build', result)
    const bytes = (await stat(output)).size
    ctx.print(`Built ${relative(ctx.cwd, output)} (${(bytes / 1024 / 1024).toFixed(1)} MB).`)
    return { entry: relative(root, entry), output: relative(root, output), binary, bytes }
  },
}

export const testCommand: Command = {
  name: 'test',
  summary: "Run the app's tests (bun test); put bun's own flags after --",
  usage: 'test [files or patterns] [-- <bun test flags>]',
  async run(ctx) {
    const result = await runProgram(ctx, [bun(), 'test', ...ctx.args])
    if (ctx.json) {
      if (result.exitCode !== 0)
        throw new CliError(
          'COMMAND_FAILED',
          `the tests failed (exit code ${result.exitCode}).\n${result.output}`,
        )
      return { exitCode: 0, output: result.output }
    }
    if (result.exitCode !== 0) throw failed('bun test', result)
  },
}
