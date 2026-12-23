import { existsSync } from 'node:fs'
import { mkdir, readFile, stat } from 'node:fs/promises'
import { basename, dirname, join, relative } from 'node:path'
import { launchEnv } from '../dotenv'
import { CliError } from '../errors'
import type { Command, CommandContext } from '../runner'
import { loadTools } from '../tools'
import { err, success } from '../ui'
import { systemDefaults } from '../workspace'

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
  usage:
    'dev\n  dev --all | dev <service...> [--grep <text>] [--no-setup]   (in a system of services)',
  flags: {
    all: { type: 'boolean', description: 'run every service of the workspace, one log' },
    'no-setup': {
      type: 'boolean',
      description:
        'with --all or services: do not create missing local databases or apply migrations first',
    },
    grep: {
      type: 'string',
      description: 'with --all or services: only show lines with this text (a request id)',
    },
  },
  async run(ctx) {
    noJson(ctx, 'dev')
    if (ctx.flags.all === true || ctx.args.length > 0) {
      const { devSystem } = await import('./system')
      return devSystem(ctx)
    }
    const entry = requireEntry(ctx)
    const config = ctx.project()
    // first, before anything can change a dotenv file: what tmn's own Bun loaded from them
    const base = await launchEnv(config.root)
    // a service of a system run on its own gets the system's settings too
    const system = await systemDefaults(config.root)
    const env = { ...base, ...system, NODE_ENV: process.env.NODE_ENV ?? 'development' }
    const spawn = () =>
      Bun.spawn([bun(), '--watch', entry], {
        cwd: config.root,
        env,
        stdin: 'inherit',
        stdout: 'inherit',
        stderr: 'inherit',
      })

    let child = spawn()
    let stopping = false
    let restarting: Promise<void> | undefined
    const signals = (['SIGINT', 'SIGTERM'] as const).map((signal) => {
      const handler = () => {
        stopping = true
        child.kill(signal)
      }
      process.on(signal, handler)
      return [signal, handler] as const
    })

    const restart = (reason: string): Promise<void> => {
      if (stopping) return Promise.resolve()
      restarting ??= (async () => {
        ctx.log(
          `${err.enabled ? `${err.cyan('↻')} ` : ''}${err.bold('Restarting the app:')} ${reason}`,
        )
        const old = child
        old.kill('SIGTERM')
        await old.exited
        if (!stopping) child = spawn()
      })().finally(() => {
        restarting = undefined
      })
      return restarting
    }

    const cleanups: (() => unknown)[] = []
    // imported here: the command list imports this file
    const { commands } = await import('../commands')
    const tools = await loadTools(
      config,
      commands.map((c) => c.name),
    )
    for (const { entry: toolEntry, tool } of tools) {
      if (!tool) {
        ctx.log(
          `${toolEntry.package} is listed in 'tools' in temenos.config.ts but is not installed; skipped.`,
        )
        continue
      }
      if (!tool.dev) continue
      const log = (text: string) => ctx.log(`${err.magenta(`[${tool.name}]`)} ${text}`)
      try {
        const cleanup = await tool.dev({ root: config.root, config, restart, log })
        if (typeof cleanup === 'function') cleanups.push(cleanup)
      } catch (error) {
        log(`failed to start: ${error instanceof Error ? error.message : String(error)}`)
      }
    }

    if (config.clients.length > 0) {
      const { watchClients } = await import('./client')
      cleanups.push(watchClients(config, (text) => ctx.log(text)))
    }

    let exitCode = 0
    try {
      for (;;) {
        const current = child
        exitCode = await current.exited
        if (stopping) break
        if (restarting) await restarting
        if (child !== current) continue
        break
      }
    } finally {
      for (const [signal, handler] of signals) process.off(signal, handler)
      for (const cleanup of cleanups.reverse()) {
        try {
          await cleanup()
        } catch {
          // a tool failing to stop must not hide the app's exit code
        }
      }
    }
    if (exitCode !== 0 && !stopping) throw failed('the app', { exitCode, output: '' })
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
  usage:
    'build [--binary [--target <bun-target>] [--outfile <path>]]\n  build --all | build <service...> [--binary [--target <bun-target>]]   (in a system of services)',
  flags: {
    all: { type: 'boolean', description: 'build every service of the workspace' },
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
    if (ctx.flags.all === true || ctx.args.length > 0) {
      if (ctx.flags.outfile !== undefined)
        throw new CliError('USAGE', '--outfile names one file: use it in one service.', 2)
      const { buildSystem } = await import('./system')
      return buildSystem(ctx)
    }
    const { root } = ctx.project()
    const entry = requireEntry(ctx)
    const binary = ctx.flags.binary === true
    if (!binary && (ctx.flags.target !== undefined || ctx.flags.outfile !== undefined))
      throw new CliError('USAGE', '--target and --outfile are for --binary.', 2)
    // Bun replaces `process.env.NODE_ENV` with "development" when it bundles, which would freeze every
    // production check (error stacks, /docs, CORS) in the bundle. Keep it a run-time lookup.
    const cmd = [bun(), 'build', entry, '--define', 'process.env.NODE_ENV=process.env.NODE_ENV']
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
      // a binary is for production, like `tmn start`: NODE_ENV is production unless the host sets it
      cmd.push(
        '--compile',
        '--outfile',
        output,
        '--banner',
        'process.env.NODE_ENV ??= "production";',
      )
      if (typeof ctx.flags.target === 'string') cmd.push(`--target=${ctx.flags.target}`)
    } else {
      output = bundleOf(root, entry)
      // dependencies stay in node_modules, as they do for `tmn start` from source
      cmd.push('--target', 'bun', '--packages', 'external', '--outdir', join(root, 'dist'))
    }
    const result = await runProgram(ctx, cmd)
    if (result.exitCode !== 0) throw failed('bun build', result)
    const bytes = (await stat(output)).size
    ctx.print(
      success(`Built ${relative(ctx.cwd, output)} (${(bytes / 1024 / 1024).toFixed(1)} MB).`),
    )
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
