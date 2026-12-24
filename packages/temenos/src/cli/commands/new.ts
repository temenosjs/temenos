import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { TEMENOS_VERSION } from '../../version'
import { claudeCopies, linkClaudeSkills, newKitFiles, writeAt } from '../ai-kit'
import { codemodsRoot, LOCK_FILE, loadCodemods, lockText } from '../codemods'
import { CliError } from '../errors'
import type { Choice } from '../prompts'
import { PACKAGE_RANGE } from '../range'
import type { Command, CommandContext } from '../runner'
import { readTemplate, type TemplateFile, templatesRoot } from '../templates'
import { out, spawnStep, steps, success } from '../ui'
import { addPluginToNewApp } from './add'
import { newPlugin } from './plugin'

/** What `tmn new` asks, in this order, with the values each question accepts. */
const QUESTIONS = {
  database: { ask: 'Database?', values: ['postgres', 'mysql', 'sqlite', 'none'] },
  auth: { ask: 'Authentication?', values: ['better-auth', 'jwt', 'oauth', 'api-keys', 'none'] },
  queue: { ask: 'Background jobs?', values: ['pg-boss', 'bullmq', 'none'] },
  cache: { ask: 'Cache?', values: ['redis', 'memcached', 'none'] },
  mail: {
    ask: 'Email?',
    values: ['resend', 'sendgrid', 'ses', 'postmark', 'mailgun', 'brevo', 'smtp', 'none'],
  },
  validation: { ask: 'Schema library?', values: ['typebox', 'zod'] },
} as const

type Key = keyof typeof QUESTIONS
export type NewAnswers = Record<Key, string> & { docs: 'yes' | 'no' }

/** Choices that cannot work without a database. */
const NEEDS_DATABASE: Readonly<Record<string, readonly string[]>> = {
  auth: ['better-auth', 'api-keys'],
  queue: ['pg-boss'],
}

/** Choices that work on Postgres only (they use its locks and `SKIP LOCKED`). */
const NEEDS_POSTGRES: Readonly<Record<string, readonly string[]>> = {
  queue: ['pg-boss'],
}

/** Why `value` of `key` cannot be used with `database`, or `undefined` when it can. */
function unavailable(key: string, value: string, database: string): string | undefined {
  if (database === 'none' && NEEDS_DATABASE[key]?.includes(value)) return 'needs a database'
  if (database !== 'none' && database !== 'postgres' && NEEDS_POSTGRES[key]?.includes(value))
    return 'works on Postgres only'
  return undefined
}

const LABELS: Readonly<Record<string, string>> = {
  postgres: 'postgres (Drizzle)',
  mysql: 'mysql or mariadb (Drizzle)',
  sqlite: 'sqlite (Drizzle: bun:sqlite, libsql)',
  'better-auth': 'better-auth (needs a database)',
  jwt: 'jwt (bearer tokens)',
  oauth: 'oauth (sign in with Google and GitHub)',
  'api-keys': 'api-keys (for scripts and services, needs a database)',
  'pg-boss': 'pg-boss (on your Postgres, Postgres only)',
  bullmq: 'bullmq (on Redis)',
  redis: 'redis (shared cache and rate limits)',
  memcached: 'memcached (shared cache and rate limits)',
  resend: 'resend',
  sendgrid: 'sendgrid (Twilio)',
  ses: 'ses (Amazon)',
  postmark: 'postmark',
  mailgun: 'mailgun',
  brevo: 'brevo',
  smtp: 'smtp (any mail server)',
  none: 'none',
}

const NAME = /^[a-z][a-z0-9-]*$/
const PACKAGE_VERSION = PACKAGE_RANGE

function choicesFor(key: Key, database: string): Choice[] {
  return QUESTIONS[key].values
    .filter((value) => !unavailable(key, value, database))
    .map((value) => ({ value, label: LABELS[value] ?? value }))
}

function defaultFor(key: Key, database: string): string {
  const defaults: Record<Key, string> = {
    database: 'postgres',
    auth: 'better-auth',
    queue: 'pg-boss',
    cache: 'none',
    mail: 'none',
    validation: 'typebox',
  }
  const value = defaults[key]
  return unavailable(key, value, database) ? 'none' : value
}

export async function resolveAnswers(ctx: CommandContext): Promise<NewAnswers> {
  const answers: Partial<Record<Key, string>> = {}
  for (const key of Object.keys(QUESTIONS) as Key[]) {
    const given = ctx.flags[key]
    const database = answers.database ?? 'postgres'
    if (typeof given === 'string') {
      if (!(QUESTIONS[key].values as readonly string[]).includes(given))
        throw new CliError(
          'USAGE',
          `--${key} must be one of ${QUESTIONS[key].values.join(', ')}, not '${given}'.`,
          2,
        )
      const reason = unavailable(key, given, database)
      if (reason === 'needs a database')
        throw new CliError('USAGE', `--${key} ${given} needs a database: drop --database none.`, 2)
      if (reason)
        throw new CliError(
          'USAGE',
          `--${key} ${given} ${reason}, and the database is ${database}. Use --${key} bullmq or none, or --database postgres.`,
          2,
        )
      answers[key] = given
    } else if (ctx.interactive) {
      answers[key] = await ctx.ask.select(
        QUESTIONS[key].ask,
        choicesFor(key, database),
        defaultFor(key, database),
      )
    } else {
      answers[key] = defaultFor(key, database)
    }
  }
  if (ctx.flags.docs === true && ctx.flags['no-docs'] === true)
    throw new CliError('USAGE', 'use either --docs or --no-docs, not both.', 2)
  let docs: boolean
  if (ctx.flags.docs === true) docs = true
  else if (ctx.flags['no-docs'] === true) docs = false
  else if (ctx.interactive) docs = await ctx.ask.confirm('Serve the API reference at /docs?', true)
  else docs = true
  return { ...(answers as Record<Key, string>), docs: docs ? 'yes' : 'no' }
}

/** A new app that is one service of a system (`tmn gen service`). */
export interface AsService {
  /** The system's name, the scope of the service's package: `@library-system/catalog`. */
  system: string
  /** Its port in development, from the workspace. */
  port: number
  /** The system's broker (`temenos.workspace.ts`): the service gets its plugin. */
  broker?: 'postgres' | 'nats' | 'none'
}

/** The `package.json` of a new app: only what the chosen options need. */
export function packageJson(name: string, a: NewAnswers, service?: AsService): string {
  const dependencies: Record<string, string> = {
    temenos: PACKAGE_VERSION,
    elysia: '^1.4',
    '@sinclair/typebox': '^0.34',
  }
  // service() calls the other services through Eden, at run time
  if (service) dependencies['@elysiajs/eden'] = '^1.4'
  // the events and commands the services share
  if (service) dependencies[`@${service.system}/contracts`] = 'workspace:*'
  if (a.database !== 'none') {
    dependencies['@temenosjs/drizzle'] = PACKAGE_VERSION
    dependencies['drizzle-orm'] = '^0.45'
  }
  if (a.database === 'mysql') dependencies.mysql2 = '^3'
  if (a.auth === 'better-auth') {
    dependencies['@temenosjs/better-auth'] = PACKAGE_VERSION
    dependencies['better-auth'] = '^1.7'
  }
  if (a.auth === 'jwt') dependencies['@temenosjs/jwt'] = PACKAGE_VERSION
  if (a.queue !== 'none') dependencies[`@temenosjs/${a.queue}`] = PACKAGE_VERSION
  if (a.cache === 'redis') dependencies['@temenosjs/redis'] = PACKAGE_VERSION
  if (a.mail === 'resend') dependencies['@temenosjs/resend'] = PACKAGE_VERSION
  if (a.validation === 'zod') dependencies.zod = '^4'
  const sorted = Object.fromEntries(
    Object.entries(dependencies).sort(([x], [y]) => x.localeCompare(y)),
  )
  const devDependencies: Record<string, string> =
    a.database !== 'none' ? { 'drizzle-kit': '^0.31' } : {}
  return `${JSON.stringify(
    {
      name: service ? `@${service.system}/${name}` : name,
      private: true,
      type: 'module',
      // other services import this one's `App` type straight from its source (ADR-097)
      ...(service && { exports: { '.': './src/app.ts' } }),
      scripts: {
        // through tmn, so dev runs with NODE_ENV=development and the project's tools, and start
        // runs the built bundle with NODE_ENV=production
        dev: 'tmn dev',
        build: 'tmn build',
        start: 'tmn start',
        test: 'bun test',
        typecheck: 'tsc --noEmit',
      },
      dependencies: sorted,
      // temenos/testing (the generated test, and every test you write) needs Eden, an optional peer of temenos
      devDependencies: {
        ...(!service && { '@elysiajs/eden': '^1.4' }),
        '@types/bun': '^1.4',
        typescript: '^7',
        ...devDependencies,
      },
    },
    null,
    2,
  )}\n`
}

/** Choices the app template has no branch for: they are added with `tmn add` after the files are written. */
export function addedAfter(a: NewAnswers): string[] {
  return [
    ...(a.auth === 'oauth' || a.auth === 'api-keys' ? [a.auth] : []),
    ...(a.cache === 'memcached' ? ['memcached'] : []),
    ...(a.mail !== 'resend' && a.mail !== 'none' ? [a.mail] : []),
  ]
}

/** Starts the database that the new app's `.env.example` points at, for people who have none running. */
function databaseStep(name: string, database: string): string[] {
  const dbname = name.replaceAll('-', '_')
  const own = '   # or set DATABASE_URL to your own'
  if (database === 'postgres')
    return [
      `docker run -d --name ${name}-db -p 5432:5432 -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=${dbname} postgres:17${own}`,
    ]
  if (database === 'mysql')
    return [
      `docker run -d --name ${name}-db -p 3306:3306 -e MYSQL_ROOT_PASSWORD=password -e MYSQL_DATABASE=${dbname} mysql:8.4${own}`,
    ]
  return []
}

/** Every file of a new app (not yet written). */
export async function generateFiles(
  name: string,
  a: NewAnswers,
  options: { ai?: boolean; service?: AsService } = {},
): Promise<TemplateFile[]> {
  const values = {
    ...a,
    name,
    service: options.service ? 'yes' : 'no',
    port: String(options.service?.port ?? 3000),
    broker: options.service ? (options.service.broker ?? 'postgres') : 'none',
    title: name,
    dbname: name.replaceAll('-', '_'),
    sql: a.database === 'none' ? 'no' : 'yes',
    redis: a.queue === 'bullmq' || a.cache === 'redis' ? 'yes' : 'no',
  }
  const root = join(templatesRoot(), 'new')
  const folders = [
    'base',
    ...(a.database !== 'none' ? ['database'] : []),
    ...(a.auth === 'better-auth' ? ['auth-better-auth'] : []),
    ...(a.auth === 'jwt' ? ['auth-jwt'] : []),
  ]
  const files: TemplateFile[] = [
    { path: 'package.json', content: packageJson(name, a, options.service) },
  ]
  for (const folder of folders)
    files.push(...(await readTemplate(join(root, folder), values, a.database)))
  files.push({ path: 'src/modules/.gitkeep', content: '' })
  // a new app is written for this release: every codemod shipped with it is already done
  files.push({
    path: LOCK_FILE,
    content: lockText((await loadCodemods(codemodsRoot())).map((c) => c.id)),
  })
  if (a.database !== 'none') files.push({ path: 'src/database/migrations/.gitkeep', content: '' })
  // bun test loads .env.test over .env: the tests never touch the development database
  const dbname = values.dbname
  // (a service only: tmn dev --all creates and migrates that database; an app is left as it was)
  if (options.service && (a.database === 'postgres' || a.database === 'mysql'))
    files.push({
      path: '.env.test',
      content: `# Bun loads this over .env when it runs the tests: a database of their own.\nDATABASE_URL=${
        a.database === 'postgres'
          ? `postgres://postgres:postgres@localhost:5432/${dbname}_test`
          : `mysql://root:password@localhost:3306/${dbname}_test`
      }\n`,
    })
  if (options.ai !== false)
    files.push(
      ...(await newKitFiles({
        appName: name,
        temenosVersion: TEMENOS_VERSION,
        database: a.database,
        auth: a.auth,
        queue: a.queue,
        cache: a.cache,
        mail: a.mail,
        validation: a.validation,
      })),
    )
  return files.sort((x, y) => x.path.localeCompare(y.path))
}

async function run(cmd: string[], cwd: string, quiet: boolean): Promise<boolean> {
  try {
    const child = Bun.spawn(cmd, { cwd, stdout: 'ignore', stderr: quiet ? 'ignore' : 'inherit' })
    return (await child.exited) === 0
  } catch {
    return false
  }
}

export const newCommand: Command = {
  name: 'new',
  summary: 'Create a new app',
  usage:
    'new <folder> [--database postgres|mysql|sqlite|none] [--auth better-auth|jwt|oauth|api-keys|none] [--queue pg-boss|bullmq|none]\n' +
    '        [--cache redis|memcached|none] [--mail resend|sendgrid|ses|postmark|mailgun|brevo|smtp|none]\n' +
    '        [--validation typebox|zod] [--no-docs] [--install] [--no-git] [--no-ai] [--yes] [--json]\n' +
    '  new plugin <name> [--install] [--no-git]\n' +
    '  new system <folder> [--broker postgres|nats] [--db-port <port>] [--install] [--no-git]',
  flags: {
    database: { type: 'string', description: 'postgres (default), mysql, sqlite or none' },
    broker: {
      type: 'string',
      description: 'new system: postgres (default) or nats, the broker its services share',
    },
    'db-port': {
      type: 'string',
      description:
        "new system: the development Postgres's port (default 5432, or the next free one)",
    },
    auth: {
      type: 'string',
      description: 'better-auth (default), jwt, oauth, api-keys or none',
    },
    queue: { type: 'string', description: 'pg-boss (default), bullmq or none' },
    cache: { type: 'string', description: 'redis, memcached or none (default)' },
    mail: {
      type: 'string',
      description: 'resend, sendgrid, ses, postmark, mailgun, brevo, smtp or none (default)',
    },
    validation: { type: 'string', description: 'typebox (default) or zod' },
    docs: { type: 'boolean', description: 'serve the API reference at /docs (default)' },
    'no-docs': { type: 'boolean', description: 'do not serve the API reference' },
    install: { type: 'boolean', description: 'run bun install afterwards' },
    'no-git': { type: 'boolean', description: 'do not run git init' },
    'no-ai': { type: 'boolean', description: 'do not install the AI kit (AGENTS.md and skills)' },
  },
  async run(ctx) {
    if (ctx.args[0] === 'plugin') return newPlugin(ctx, ctx.args[1])
    if (ctx.args[0] === 'system') {
      const { newSystem } = await import('./system')
      return newSystem(ctx, ctx.args[1])
    }
    const folder = ctx.args[0]
    if (!folder)
      throw new CliError(
        'USAGE',
        "tell me where: 'tmn new <folder>', for example 'tmn new library-api'.",
        2,
      )
    const dir = resolve(ctx.cwd, folder)
    const name = basename(dir)
    if (!NAME.test(name))
      throw new CliError(
        'USAGE',
        `'${name}' is not a usable app name: start with a letter and use lower-case letters, digits and '-' (for example 'library-api').`,
        2,
      )
    if (existsSync(dir) && (await readdir(dir)).length > 0)
      throw new CliError(
        'DIRECTORY_NOT_EMPTY',
        `${dir} already exists and is not empty. Choose another folder.`,
      )

    const answers = await resolveAnswers(ctx)
    const ai = ctx.flags['no-ai'] !== true
    const files = await generateFiles(name, answers, { ai })
    for (const file of files) {
      const target = join(dir, file.path)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, file.content)
    }
    // oauth, api-keys, memcached and every mail provider but resend are wired by the same code as `tmn add`
    for (const plugin of addedAfter(answers)) {
      try {
        await addPluginToNewApp(dir, plugin, answers.validation as 'typebox' | 'zod')
      } catch (error) {
        throw new CliError(
          'ADD_FAILED',
          `the app was created in ${dir}, but adding ${plugin} failed: run 'tmn add ${plugin}' there. ${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }
    // where links are not allowed `.claude/skills` is a folder of copies
    if (ai && (await linkClaudeSkills(dir)) === 'copy')
      for (const f of await claudeCopies()) await writeAt(dir, f.path, f.content)

    const where = relative(ctx.cwd, dir) || '.'
    let git = false
    if (ctx.flags['no-git'] !== true) {
      const inside = await run(['git', 'rev-parse', '--is-inside-work-tree'], dir, true)
      git = !inside && (await run(['git', 'init', '-q'], dir, true))
      if (!inside && !git)
        ctx.log('git init did not work; the app is created without a repository.')
    }
    let installed = false
    if (ctx.flags.install === true) {
      installed = await spawnStep('bun install', ['bun', 'install'], dir)
      if (!installed)
        ctx.log('bun install failed: the app is created, run it again from the folder.')
    }

    const toFill = /^[A-Z0-9_]+=$/m.test(await readFile(join(dir, '.env.example'), 'utf8'))
    const nextSteps = [
      ...(where === '.' ? [] : [`cd ${where}`]),
      ...(installed ? [] : ['bun install']),
      `cp .env.example .env${toFill ? '   # then fill in the values' : ''}`,
      ...databaseStep(name, answers.database),
      // sign-up and login answer 500 until the tables they keep people in exist
      ...(answers.auth === 'better-auth' || answers.auth === 'api-keys'
        ? ['bun run tmn db generate && bun run tmn db migrate   # the login tables']
        : []),
      'bun run dev',
    ]
    ctx.print(success(`Created ${name} in ${where} (${files.length} files).`))
    ctx.print(
      `\nMore providers (storage, search, payments, tracing, other databases and queues...):\n  ${out.cyan('tmn add <plugin>')}${out.dim(", see 'tmn add --help'")}`,
    )
    ctx.print(`\n${steps('Next:', nextSteps)}`)
    return {
      name,
      dir,
      answers,
      files: files.map((f) => f.path),
      git,
      installed,
      nextSteps,
    }
  },
}
