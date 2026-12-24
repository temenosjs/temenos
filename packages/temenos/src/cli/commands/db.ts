import { existsSync } from 'node:fs'
import { readdir, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, relative } from 'node:path'
import {
  DIALECT_LABELS,
  type Dialect,
  migrationsFolder,
  otherDatabase,
  prismaVersion,
  readDialect,
  usesPrisma,
} from '../dialect'
import { CliError } from '../errors'
import { migrationFiles, scanMigrations } from '../inspect/migrations'
import { missingTableExports } from '../inspect/table-exports'
import { inspectApp } from '../inspect/worker'
import type { Command, CommandContext } from '../runner'
import { err, success } from '../ui'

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
function drizzleKit(root: string, database = root): string {
  for (const from of database === root ? [root] : [database, root]) {
    try {
      const pkg = createRequire(join(from, 'package.json')).resolve('drizzle-kit/package.json')
      return join(dirname(pkg), 'bin.cjs')
    } catch {}
  }
  throw new CliError(
    'NO_DRIZZLE_KIT',
    "drizzle-kit is not installed here. Run 'bun add -d drizzle-kit'.",
  )
}

/** Prisma's own script, from the project's `node_modules` (the project chooses the version). */
function prismaCli(root: string): string {
  try {
    const require = createRequire(join(root, 'package.json'))
    const pkg = require.resolve('prisma/package.json')
    const { bin } = require(pkg) as { bin: string | { prisma: string } }
    return join(dirname(pkg), typeof bin === 'string' ? bin : bin.prisma)
  } catch {
    throw new CliError(
      'NO_PRISMA',
      `prisma is not installed here. Run 'bun add -d prisma@${prismaVersion(root)}'.`,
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

/** Runs the project's migration tool: `prisma` for a Prisma app, else `drizzle-kit`. */
async function runKit(
  ctx: CommandContext,
  args: string[],
  /** `true`: the terminal is the tool's own. `'quiet'`: nothing is shown, the caller reads the answer. */
  forward: boolean | 'quiet' = false,
): Promise<{ exitCode: number; output: string; stdout: string }> {
  const { root, database } = ctx.project()
  const prisma = usesPrisma(root)
  const script = prisma ? prismaCli(root) : drizzleKit(root, database)
  // the output is kept (and shown as it comes, without --json): drizzle-kit can fail with exit code 0
  const shown = !ctx.json && !forward
  const terminal = forward === true && !ctx.json
  const child = Bun.spawn([process.execPath, script, ...args], {
    // drizzle-kit reads drizzle.config.ts (and the schema it names) from its working folder
    cwd: prisma ? root : database,
    env: process.env,
    stdin: terminal ? 'inherit' : 'ignore',
    stdout: terminal ? 'inherit' : 'pipe',
    stderr: terminal ? 'inherit' : 'pipe',
  })
  const handlers = terminal
    ? (['SIGINT', 'SIGTERM'] as const).map((signal) => {
        const handler = () => child.kill(signal)
        process.on(signal, handler)
        return [signal, handler] as const
      })
    : []
  const collect = async (stream: unknown, echo: NodeJS.WriteStream): Promise<string> => {
    if (!(stream instanceof ReadableStream)) return ''
    const decoder = new TextDecoder()
    let text = ''
    for await (const chunk of stream as ReadableStream<Uint8Array>) {
      if (shown) echo.write(chunk)
      text += decoder.decode(chunk, { stream: true })
    }
    return text + decoder.decode()
  }
  try {
    const collected = Promise.all([
      collect(child.stdout, process.stdout),
      collect(child.stderr, process.stderr),
    ])
    const exitCode = await child.exited
    const [out, err] = await collected
    return { exitCode, output: `${out}${err}`.slice(-4000), stdout: out }
  } finally {
    for (const [signal, handler] of handlers) process.off(signal, handler)
  }
}

/** Prisma keeps one folder per migration, with the SQL in `migration.sql`. */
async function prismaMigrations(root: string): Promise<string[]> {
  const folder = join(root, 'prisma', 'migrations')
  if (!existsSync(folder)) return []
  return (await readdir(folder, { withFileTypes: true }))
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort()
}

/** `--name` of `tmn db generate`: part of a file name, so letters, digits, `_` and `-` only. */
function migrationName(ctx: CommandContext): string | undefined {
  const name = ctx.flags.name
  if (typeof name !== 'string') return undefined
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(name))
    throw new CliError(
      'USAGE',
      `--name becomes part of the migration's file name: use letters, digits, '_' and '-' (at most 80), for example add_fines, not '${name}'.`,
      2,
    )
  return name
}

async function prismaGenerate(ctx: CommandContext) {
  const { root } = ctx.project()
  const before = new Set(await prismaMigrations(root))
  const name = migrationName(ctx) ?? 'migration'
  // --create-only: write the SQL for you to read; `tmn db migrate` applies it
  const result = await runKit(ctx, ['migrate', 'dev', '--create-only', '--name', name])
  if (result.exitCode !== 0)
    throw new CliError(
      'COMMAND_FAILED',
      `prisma migrate dev exited with code ${result.exitCode}.${ctx.json ? ` ${result.output}` : ''}`,
    )
  let created = (await prismaMigrations(root)).filter((f) => !before.has(f))
  if (ctx.flags.custom !== true) {
    // with nothing to change Prisma still writes an empty migration (for hand-written SQL): drop it
    const empty: string[] = []
    for (const f of created) {
      const sql = await readFile(join(root, 'prisma', 'migrations', f, 'migration.sql'), 'utf8')
      if (sql.replace(/--.*$/gm, '').trim() === '') empty.push(f)
    }
    for (const f of empty) await rm(join(root, 'prisma', 'migrations', f), { recursive: true })
    created = created.filter((f) => !empty.includes(f))
  }
  if (created.length === 0) ctx.print('The schema matches the migrations: nothing to generate.')
  return {
    created: created.map((f) => join('prisma', 'migrations', f, 'migration.sql')),
    warnings: [],
  }
}

async function prismaMigrate(ctx: CommandContext) {
  const { root } = ctx.project()
  if ((await prismaMigrations(root)).length === 0)
    throw new CliError(
      'NO_MIGRATIONS',
      "no migrations in prisma/migrations: run 'tmn db generate' first.",
    )
  const result = await runKit(ctx, ['migrate', 'deploy'])
  if (result.exitCode !== 0)
    throw new CliError(
      'COMMAND_FAILED',
      `prisma migrate deploy exited with code ${result.exitCode}.${ctx.json ? ` ${result.output}` : ''}`,
    )
  return { total: (await prismaMigrations(root)).length }
}

/** What Prisma 8 answers with `--json`. */
interface Prisma8Answer<Result> {
  ok: boolean
  result?: Result
  error?: { code: string; summary: string; why?: string; nextActions?: { label: string }[] }
}

/** Runs a command of Prisma 8 and gives its answer. */
async function prisma8<Result>(
  ctx: CommandContext,
  args: string[],
): Promise<Prisma8Answer<Result>> {
  const { exitCode, output, stdout } = await runKit(ctx, [...args, '--json'], 'quiet')
  try {
    return JSON.parse(stdout) as Prisma8Answer<Result>
  } catch {
    throw new CliError(
      'COMMAND_FAILED',
      `prisma ${args.slice(0, 2).join(' ')} exited with code ${exitCode}. ${output}`,
    )
  }
}

function prisma8Result<Result>(command: string, answer: Prisma8Answer<Result>): Result {
  if (answer.ok && answer.result) return answer.result
  const { summary = 'no reason given', why, nextActions = [] } = answer.error ?? {}
  throw new CliError(
    'COMMAND_FAILED',
    [
      `prisma ${command} failed: ${summary}`,
      ...(why ? [why] : []),
      ...nextActions.map((action) => `  - ${action.label}`),
    ].join('\n'),
  )
}

/** The folders of the app's migrations with Prisma 8, each with where it starts and ends. */
async function prisma8Migrations(root: string) {
  const config = await readFile(join(root, 'prisma.config.ts'), 'utf8')
  const dir = /\bmigrations:\s*\{\s*dir:\s*['"]([^'"]+)['"]/.exec(config)?.[1] ?? 'migrations'
  const folder = join(root, dir, 'app')
  if (!existsSync(folder)) return []
  const found: { path: string; from: string | null; to: string; createdAt: string }[] = []
  for (const name of (await readdir(folder)).sort()) {
    const file = join(folder, name, 'migration.json')
    if (!existsSync(file)) continue
    found.push({
      ...JSON.parse(await readFile(file, 'utf8')),
      path: relative(root, join(folder, name, 'migration.ts')),
    })
  }
  return found
}

/**
 * Where the next migration starts: at the end of the ones on disk. Prisma itself starts at the
 * database this folder last migrated, which refuses a second migration before the first has run.
 * `undefined` when two branches each added one: Prisma then says how to choose.
 */
function prisma8Origin(migrations: Awaited<ReturnType<typeof prisma8Migrations>>) {
  const ends = migrations.filter((m) => !migrations.some((other) => other.from === m.to))
  if (ends.length > 1) return undefined
  // no end: a later migration went back to an earlier state
  return (ends[0] ?? migrations.toSorted((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1))
    ?.to
}

async function prisma8Generate(ctx: CommandContext) {
  const { root } = ctx.project()
  prisma8Result('contract emit', await prisma8(ctx, ['contract', 'emit']))
  const before = await prisma8Migrations(root)
  const from = prisma8Origin(before)
  const custom = ctx.flags.custom === true
  const args = ['migration', custom ? 'new' : 'plan']
  const named = migrationName(ctx)
  if (named) args.push('--name', named)
  if (from) args.push('--from', from)

  const answer = await prisma8<{ preview?: { statements: { body: string }[] } }>(ctx, args)
  if (answer.error?.code === 'CLI.CONSENT_REQUIRED') {
    // it would lose data (a dropped or renamed field): Prisma asks a person what was meant
    if (ctx.interactive) await runKit(ctx, args, true)
    else
      throw new CliError(
        'NEEDS_ANSWER',
        [
          `${answer.error.why ?? answer.error.summary} Say what you mean, and Prisma writes the migration:`,
          ...(answer.error.nextActions ?? []).map(({ label }) =>
            label.replace('Run the command again with', `  bunx prisma ${args.join(' ')}`),
          ),
        ].join('\n'),
      )
  } else {
    const { preview } = prisma8Result(args.slice(0, 2).join(' '), answer)
    for (const { body } of preview?.statements ?? []) ctx.print(`${body};`)
  }
  const had = new Set(before.map((m) => m.path))
  const created = (await prisma8Migrations(root)).map((m) => m.path).filter((p) => !had.has(p))
  if (created.length === 0) ctx.print('The schema matches the migrations: nothing to generate.')
  for (const path of created)
    ctx.print(
      success(custom ? `Wrote ${path}. Fill it in, then run it: bun ${path}` : `Wrote ${path}`),
    )
  return { created, warnings: [] }
}

async function prisma8Migrate(ctx: CommandContext) {
  const { root } = ctx.project()
  const total = (await prisma8Migrations(root)).length
  if (total === 0)
    throw new CliError('NO_MIGRATIONS', "no migrations yet: run 'tmn db generate' first.")
  const answer = await prisma8<{ migrations: unknown[] }>(ctx, ['db', 'migrate'])
  const applied = prisma8Result('db migrate', answer).migrations.length
  ctx.print(
    success(
      applied > 0
        ? `Applied ${applied} migration${applied === 1 ? '' : 's'} (${total} in total).`
        : 'The database is up to date.',
    ),
  )
  return { total, applied }
}

async function generate(ctx: CommandContext) {
  const project = ctx.project()
  const { root } = project
  if (prismaVersion(root) === 8) return prisma8Generate(ctx)
  if (usesPrisma(root)) return prismaGenerate(ctx)
  needDrizzleConfig(project.database)
  const folder = migrationsFolder(project)
  // drizzle-kit reads only src/database/schema.ts: a module's table missing there is left out
  const missing = await missingTableExports(project.srcDir)
  if (missing.length > 0)
    throw new CliError(
      'TABLE_NOT_EXPORTED',
      [
        `${missing.map((m) => `'${m.table}' (${relative(root, m.file)})`).join(', ')} ${missing.length === 1 ? 'is' : 'are'} not exported from ${relative(root, join(project.srcDir, 'database', 'schema.ts'))}, so the migration would leave ${missing.length === 1 ? 'it' : 'them'} out. Add:`,
        ...missing.map((m) => `  ${m.fix}`),
      ].join('\n'),
    )
  const before = new Set(await migrationFiles(folder))
  const args = ['generate']
  const named = migrationName(ctx)
  if (named) args.push('--name', named)
  if (ctx.flags.custom === true) args.push('--custom')
  const result = await runKit(ctx, args)
  if (result.exitCode !== 0)
    throw new CliError(
      'COMMAND_FAILED',
      `drizzle-kit generate exited with code ${result.exitCode}.${ctx.json ? ` ${result.output}` : ''}`,
    )
  const created = (await migrationFiles(folder)).filter((f) => !before.has(f))
  const warnings = (await scanMigrations(folder, readDialect(project.database) ?? 'postgres'))
    .filter((w) => created.includes(w.file))
    .map((w) => ({ ...w, file: relative(root, join(folder, w.file)) }))
  for (const w of warnings)
    ctx.log(`${err.yellow('warning:')} ${err.cyan(`${w.file}:${w.line}`)} ${w.problem}`)
  if (created.length === 0) {
    // drizzle-kit exits 0 when it cannot load the schema (a SyntaxError, a missing export)
    if (!/no schema changes/i.test(result.output))
      throw new CliError(
        'COMMAND_FAILED',
        `drizzle-kit generate wrote no migration and did not say the schema is unchanged: it probably could not load your schema (see its output above).${ctx.json ? ` ${result.output}` : ''}`,
      )
    ctx.print('The schema matches the migrations: nothing to generate.')
  }
  return { created: created.map((f) => relative(root, join(folder, f))), warnings }
}

async function migrate(ctx: CommandContext) {
  const project = ctx.project()
  const { root } = project
  if (prismaVersion(root) === 8) return prisma8Migrate(ctx)
  if (usesPrisma(root)) return prismaMigrate(ctx)
  needDrizzleConfig(project.database)
  const folder = migrationsFolder(project)
  if (!existsSync(join(folder, 'meta', '_journal.json')))
    throw new CliError(
      'NO_MIGRATIONS',
      `no migrations in ${relative(root, folder)}: run 'tmn db generate' first.`,
    )
  const result = await inspectApp<{ total: number; applied: number; pending: number }>(
    root,
    folder,
    'migrate',
    undefined,
    { TEMENOS_DATABASE_DIR: project.database },
  )
  ctx.print(
    success(
      result.applied > 0
        ? `Applied ${result.applied} migration${result.applied === 1 ? '' : 's'} (${result.total} in total).`
        : 'The database is up to date.',
    ),
  )
  return { total: result.total, applied: result.applied }
}

async function seed(ctx: CommandContext) {
  const { root, srcDir } = ctx.project()
  if (usesPrisma(root))
    throw new CliError(
      'NOT_SUPPORTED',
      "'tmn db seed' runs defineSeed() seeds from @temenosjs/drizzle. With Prisma, write a script that uses your client and run it with 'bun run'.",
    )
  const file =
    typeof ctx.flags.file === 'string'
      ? join(root, ctx.flags.file)
      : join(srcDir, 'database', 'seed.ts')
  if (!existsSync(file))
    throw new CliError(
      'NO_SEED',
      `${relative(root, file)} does not exist. Create it and export seeds made with defineSeed() from '@temenosjs/drizzle'.`,
    )
  const result = await inspectApp<{ ran: string[] }>(root, file, 'seed')
  ctx.print(
    result.ran.length
      ? success(
          `Ran ${result.ran.length} seed${result.ran.length === 1 ? '' : 's'}: ${result.ran.join(', ')}.`,
        )
      : `No seeds exported from ${relative(root, file)}.`,
  )
  return { ran: result.ran }
}

async function studio(ctx: CommandContext) {
  const { root, database } = ctx.project()
  if (!usesPrisma(root)) needDrizzleConfig(database)
  if (ctx.json)
    throw new CliError(
      'USAGE',
      "'tmn db studio' runs until stopped, so it has no --json answer.",
      2,
    )
  const dialect = readDialect(database) ?? 'postgres'
  const [drivers, install] = STUDIO_DRIVERS[dialect]
  if (!usesPrisma(root) && !drivers.some((name) => hasPackage(root, name)))
    throw new CliError(
      'MISSING_DRIVER',
      `Drizzle Studio needs a ${DIALECT_LABELS[dialect]} driver package in this project (it cannot use Bun's built-in client). Run 'bun add -d ${install}' and try again.`,
    )
  const result = await runKit(ctx, ['studio'], true)
  if (result.exitCode !== 0)
    throw new CliError(
      'COMMAND_FAILED',
      `${usesPrisma(root) ? 'prisma' : 'drizzle-kit'} studio exited with code ${result.exitCode}.`,
    )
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
    // checked before anything runs, whichever migration tool the project uses
    migrationName(ctx)
    const other = otherDatabase(ctx.project().root)
    if (other) throw new CliError('NOT_SUPPORTED', other.migrations)
    if (sub === 'generate') return generate(ctx)
    if (sub === 'migrate') return migrate(ctx)
    if (sub === 'seed') return seed(ctx)
    return studio(ctx)
  },
}
