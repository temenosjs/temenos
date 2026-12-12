import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative } from 'node:path'
import { DIALECT_LABELS, type Dialect, readDialect } from '../dialect'
import { CliError } from '../errors'
import { migrationFiles, scanMigrations } from '../inspect/migrations'
import { inspectApp } from '../inspect/worker'
import type { Command, CommandContext } from '../runner'

/** The driver packages Drizzle Studio can use per database, and the one to install when there is none. */
const STUDIO_DRIVERS: Readonly<Record<Dialect, readonly [string[], string]>> = {
  postgres: [['pg', 'postgres'], 'pg'],
  mysql: [['mysql2'], 'mysql2'],
  sqlite: [['@libsql/client', 'better-sqlite3'], '@libsql/client'],
}

const SUBCOMMANDS = ['generate', 'migrate', 'seed', 'studio'] as const

function needDrizzleConfig(root: string): void {
  if (!existsSync(join(root, 'drizzle.config.ts')))
    throw new CliError(
      'NO_DB_CONFIG',
      `no drizzle.config.ts in ${root}. This project has no database set up: 'tmn add drizzle' adds it.`,
    )
}

/** `drizzle-kit`'s own script, from the project's `node_modules` (the project chooses the version). */
function drizzleKit(root: string): string {
  try {
    const pkg = createRequire(join(root, 'package.json')).resolve('drizzle-kit/package.json')
    return join(dirname(pkg), 'bin.cjs')
  } catch {
    throw new CliError(
      'NO_DRIZZLE_KIT',
      "drizzle-kit is not installed here. Run 'bun add -d drizzle-kit'.",
    )
  }
}

function hasPackage(root: string, name: string): boolean {
  try {
    createRequire(join(root, 'package.json')).resolve(`${name}/package.json`)
    return true
  } catch {
    return false
  }
}

async function runKit(
  ctx: CommandContext,
  args: string[],
  forward = false,
): Promise<{ exitCode: number; output: string }> {
  const root = ctx.project().root
  const child = Bun.spawn([process.execPath, drizzleKit(root), ...args], {
    cwd: root,
    env: process.env,
    stdin: forward && !ctx.json ? 'inherit' : 'ignore',
    stdout: ctx.json ? 'pipe' : 'inherit',
    stderr: ctx.json ? 'pipe' : 'inherit',
  })
  const handlers = forward
    ? (['SIGINT', 'SIGTERM'] as const).map((signal) => {
        const handler = () => child.kill(signal)
        process.on(signal, handler)
        return [signal, handler] as const
      })
    : []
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
    for (const [signal, handler] of handlers) process.off(signal, handler)
  }
}

async function generate(ctx: CommandContext) {
  const { root, srcDir } = ctx.project()
  needDrizzleConfig(root)
  const folder = join(srcDir, 'database', 'migrations')
  const before = new Set(await migrationFiles(folder))
  const args = ['generate']
  if (typeof ctx.flags.name === 'string') args.push('--name', ctx.flags.name)
  if (ctx.flags.custom === true) args.push('--custom')
  const result = await runKit(ctx, args)
  if (result.exitCode !== 0)
    throw new CliError(
      'COMMAND_FAILED',
      `drizzle-kit generate exited with code ${result.exitCode}.${ctx.json ? ` ${result.output}` : ''}`,
    )
  const created = (await migrationFiles(folder)).filter((f) => !before.has(f))
  const warnings = (await scanMigrations(folder, readDialect(root) ?? 'postgres'))
    .filter((w) => created.includes(w.file))
    .map((w) => ({ ...w, file: relative(root, join(folder, w.file)) }))
  for (const w of warnings) ctx.log(`warning: ${w.file}:${w.line} ${w.problem}`)
  if (created.length === 0) ctx.print('The schema matches the migrations: nothing to generate.')
  return { created: created.map((f) => relative(root, join(folder, f))), warnings }
}

async function migrate(ctx: CommandContext) {
  const { root, srcDir } = ctx.project()
  needDrizzleConfig(root)
  const folder = join(srcDir, 'database', 'migrations')
  if (!existsSync(join(folder, 'meta', '_journal.json')))
    throw new CliError(
      'NO_MIGRATIONS',
      `no migrations in ${relative(root, folder)}: run 'tmn db generate' first.`,
    )
  const result = await inspectApp<{ total: number; applied: number; pending: number }>(
    root,
    folder,
    'migrate',
  )
  ctx.print(
    result.applied > 0
      ? `Applied ${result.applied} migration${result.applied === 1 ? '' : 's'} (${result.total} in total).`
      : 'The database is up to date.',
  )
  return { total: result.total, applied: result.applied }
}

async function seed(ctx: CommandContext) {
  const { root, srcDir } = ctx.project()
  const file =
    typeof ctx.flags.file === 'string'
      ? join(root, ctx.flags.file)
      : join(srcDir, 'database', 'seed.ts')
  if (!existsSync(file))
    throw new CliError(
      'NO_SEED',
      `${relative(root, file)} does not exist. Create it and export seeds made with defineSeed() from '@temenos/drizzle'.`,
    )
  const result = await inspectApp<{ ran: string[] }>(root, file, 'seed')
  ctx.print(
    result.ran.length
      ? `Ran ${result.ran.length} seed${result.ran.length === 1 ? '' : 's'}: ${result.ran.join(', ')}.`
      : `No seeds exported from ${relative(root, file)}.`,
  )
  return { ran: result.ran }
}

async function studio(ctx: CommandContext) {
  const { root } = ctx.project()
  needDrizzleConfig(root)
  if (ctx.json)
    throw new CliError(
      'USAGE',
      "'tmn db studio' runs until stopped, so it has no --json answer.",
      2,
    )
  const dialect = readDialect(root) ?? 'postgres'
  const [drivers, install] = STUDIO_DRIVERS[dialect]
  if (!drivers.some((name) => hasPackage(root, name)))
    throw new CliError(
      'MISSING_DRIVER',
      `Drizzle Studio needs a ${DIALECT_LABELS[dialect]} driver package in this project (it cannot use Bun's built-in client). Run 'bun add -d ${install}' and try again.`,
    )
  const result = await runKit(ctx, ['studio'], true)
  if (result.exitCode !== 0)
    throw new CliError('COMMAND_FAILED', `drizzle-kit studio exited with code ${result.exitCode}.`)
  return { stopped: true }
}

export const dbCommand: Command = {
  name: 'db',
  summary: 'Database: generate migrations, apply them, run seeds, open Drizzle Studio',
  usage: 'db generate [--name <name>] [--custom] | migrate | seed [--file <path>] | studio',
  flags: {
    name: { type: 'string', description: 'generate: name for the migration file' },
    custom: { type: 'boolean', description: 'generate: an empty migration to write by hand' },
    file: {
      type: 'string',
      description: 'seed: the file that exports the seeds (default src/database/seed.ts)',
    },
  },
  async run(ctx) {
    const sub = ctx.args[0]
    if (!sub || !(SUBCOMMANDS as readonly string[]).includes(sub))
      throw new CliError(
        'USAGE',
        `use one of: ${SUBCOMMANDS.map((s) => `tmn db ${s}`).join(', ')}.`,
        2,
      )
    if (sub === 'generate') return generate(ctx)
    if (sub === 'migrate') return migrate(ctx)
    if (sub === 'seed') return seed(ctx)
    return studio(ctx)
  },
}
