import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { SQL } from 'bun'
import { addCommand, removeCommand } from '../../src/cli/commands/add'
import { aiCommand } from '../../src/cli/commands/ai'
import { clientCommand } from '../../src/cli/commands/client'
import { contractsCommand } from '../../src/cli/commands/contracts'
import { dbCommand } from '../../src/cli/commands/db'
import { dlqCommand } from '../../src/cli/commands/dlq'
import { ejectCommand } from '../../src/cli/commands/eject'
import { extractCommand } from '../../src/cli/commands/extract'
import { genCommand } from '../../src/cli/commands/gen'
import {
  doctorCommand,
  graphCommand,
  openapiCommand,
  routesCommand,
} from '../../src/cli/commands/inspect'
import { newCommand } from '../../src/cli/commands/new'
import { pluginCommand } from '../../src/cli/commands/plugin'
import { replayCommand } from '../../src/cli/commands/replay'
import { buildCommand, devCommand, startCommand, testCommand } from '../../src/cli/commands/run'
import { sagasCommand } from '../../src/cli/commands/sagas'
import { upgradeCommand } from '../../src/cli/commands/upgrade'
import { loadProjectConfig } from '../../src/cli/config'
import { discoverPluginCommands } from '../../src/cli/plugin-commands'
import { runCli } from '../../src/cli/runner'
import { toolCommands } from '../../src/cli/tools'

export const REPO = join(import.meta.dir, '../../../..')
export const GENERATED = join(import.meta.dir, '../.generated')

/** A fresh folder inside the generated-apps folder, so a project's `temenos/cli` import resolves. */
export async function tempDir(label: string) {
  await mkdir(GENERATED, { recursive: true })
  return mkdtemp(join(GENERATED, `${label}-`))
}

/** Runs the command line in process with the commands that exist so far. */
export async function tmn(
  argv: string[],
  options: { tty?: boolean; input?: string[]; cwd: string },
) {
  const out: string[] = []
  const err: string[] = []
  const stdin = new PassThrough()
  for (const line of options.input ?? []) stdin.write(`${line}\n`)
  stdin.end()
  const code = await runCli(argv, {
    commands: [
      newCommand,
      genCommand,
      addCommand,
      removeCommand,
      devCommand,
      buildCommand,
      startCommand,
      testCommand,
      routesCommand,
      doctorCommand,
      graphCommand,
      openapiCommand,
      clientCommand,
      dbCommand,
      dlqCommand,
      sagasCommand,
      replayCommand,
      extractCommand,
      contractsCommand,
      ejectCommand,
      pluginCommand,
      upgradeCommand,
      aiCommand,
    ],
    discover: discoverPluginCommands,
    tools: (cwd) =>
      toolCommands(
        cwd,
        [
          'new',
          'gen',
          'add',
          'remove',
          'dev',
          'build',
          'start',
          'test',
          'routes',
          'doctor',
          'graph',
          'openapi',
          'client',
          'db',
          'eject',
          'plugin',
          'upgrade',
          'ai',
          'mcp',
        ],
        loadProjectConfig,
      ),
    version: '0.0.0',
    cwd: options.cwd,
    tty: options.tty ?? false,
    stdin,
    stdout: (s) => void out.push(s),
    stderr: (s) => void err.push(s),
  })
  return { code, out: out.join(''), err: err.join('') }
}

export const read = (dir: string, path: string) => readFile(join(dir, path), 'utf8')

const PATHS = {
  temenos: 'packages/temenos/src/index.ts',
  'temenos/cli': 'packages/temenos/src/cli/index.ts',
  'temenos/testing': 'packages/temenos/src/testing/index.ts',
  'temenos/testing/contracts': 'packages/temenos/src/testing/contracts/index.ts',
  'temenos/schemas': 'packages/temenos/src/schemas/index.ts',
  'temenos/frontend': 'packages/temenos/src/frontend/index.ts',
  'temenos/crypto': 'packages/temenos/src/crypto/index.ts',
  'temenos/time': 'packages/temenos/src/time/index.ts',
  'temenos/services': 'packages/temenos/src/services/index.ts',
  'temenos/workspace': 'packages/temenos/src/workspace/index.ts',
  '@temenosjs/drizzle': 'plugins/drizzle/src/index.ts',
  '@temenosjs/drizzle/columns': 'plugins/drizzle/src/columns/index.ts',
  '@temenosjs/drizzle/mysql': 'plugins/drizzle/src/mysql/index.ts',
  '@temenosjs/drizzle/mysql/columns': 'plugins/drizzle/src/mysql/columns/index.ts',
  '@temenosjs/drizzle/sqlite': 'plugins/drizzle/src/sqlite/index.ts',
  '@temenosjs/drizzle/sqlite/columns': 'plugins/drizzle/src/sqlite/columns/index.ts',
  '@temenosjs/kysely': 'plugins/kysely/src/index.ts',
  '@temenosjs/mongodb': 'plugins/mongodb/src/index.ts',
  '@temenosjs/mongoose': 'plugins/mongoose/src/index.ts',
  '@temenosjs/typeorm': 'plugins/typeorm/src/index.ts',
  '@temenosjs/mikro-orm': 'plugins/mikro-orm/src/index.ts',
  '@temenosjs/sequelize': 'plugins/sequelize/src/index.ts',
  '@temenosjs/dynamodb': 'plugins/dynamodb/src/index.ts',
  '@temenosjs/prisma': 'plugins/prisma/src/index.ts',
  '@temenosjs/api-keys': 'plugins/api-keys/src/index.ts',
  '@temenosjs/opentelemetry': 'plugins/opentelemetry/src/index.ts',
  '@temenosjs/server-timing': 'plugins/server-timing/src/index.ts',
  '@temenosjs/jobs-dashboard': 'plugins/jobs-dashboard/src/index.ts',
  '@temenosjs/webhooks': 'plugins/webhooks/src/index.ts',
  '@temenosjs/webhooks/drizzle': 'plugins/webhooks/src/drizzle/index.ts',
  '@temenosjs/webhooks/drizzle/mysql': 'plugins/webhooks/src/drizzle/mysql.ts',
  '@temenosjs/webhooks/drizzle/sqlite': 'plugins/webhooks/src/drizzle/sqlite.ts',
  '@temenosjs/posthog': 'plugins/posthog/src/index.ts',
  '@temenosjs/launchdarkly': 'plugins/launchdarkly/src/index.ts',
  '@temenosjs/meilisearch': 'plugins/meilisearch/src/index.ts',
  '@temenosjs/typesense': 'plugins/typesense/src/index.ts',
  '@temenosjs/stripe': 'plugins/stripe/src/index.ts',
  '@temenosjs/paypal': 'plugins/paypal/src/index.ts',
  '@temenosjs/paddle': 'plugins/paddle/src/index.ts',
  '@temenosjs/mollie': 'plugins/mollie/src/index.ts',
  '@temenosjs/cashfree': 'plugins/cashfree/src/index.ts',
  '@temenosjs/paystack': 'plugins/paystack/src/index.ts',
  '@temenosjs/razorpay': 'plugins/razorpay/src/index.ts',
  '@temenosjs/oauth': 'plugins/oauth/src/index.ts',
  '@temenosjs/better-auth': 'plugins/better-auth/src/index.ts',
  '@temenosjs/better-auth/prisma': 'plugins/better-auth/src/prisma.ts',
  '@temenosjs/jwt': 'plugins/jwt/src/index.ts',
  '@temenosjs/pg-boss': 'plugins/pg-boss/src/index.ts',
  '@temenosjs/bullmq': 'plugins/bullmq/src/index.ts',
  '@temenosjs/sqs': 'plugins/sqs/src/index.ts',
  '@temenosjs/cloudflare-kv': 'plugins/cloudflare-kv/src/index.ts',
  '@temenosjs/memcached': 'plugins/memcached/src/index.ts',
  '@temenosjs/rabbitmq': 'plugins/rabbitmq/src/index.ts',
  '@temenosjs/redis': 'plugins/redis/src/index.ts',
  '@temenosjs/resend': 'plugins/resend/src/index.ts',
  '@temenosjs/brevo': 'plugins/brevo/src/index.ts',
  '@temenosjs/mailgun': 'plugins/mailgun/src/index.ts',
  '@temenosjs/postmark': 'plugins/postmark/src/index.ts',
  '@temenosjs/sendgrid': 'plugins/sendgrid/src/index.ts',
  '@temenosjs/ses': 'plugins/ses/src/index.ts',
  '@temenosjs/msg91': 'plugins/msg91/src/index.ts',
  '@temenosjs/smtp': 'plugins/smtp/src/index.ts',
  '@temenosjs/twilio': 'plugins/twilio/src/index.ts',
  '@temenosjs/web-push': 'plugins/web-push/src/index.ts',
  '@temenosjs/fcm': 'plugins/fcm/src/index.ts',
  '@temenosjs/s3': 'plugins/s3/src/index.ts',
  '@temenosjs/gcs': 'plugins/gcs/src/index.ts',
  '@temenosjs/azure-blob': 'plugins/azure-blob/src/index.ts',
  '@temenosjs/sentry': 'plugins/sentry/src/index.ts',
  '@temenosjs/devtools': 'plugins/devtools/src/index.ts',
  '@temenosjs/broker-postgres': 'plugins/broker-postgres/src/index.ts',
  '@temenosjs/nats': 'plugins/nats/src/index.ts',
  '@temenosjs/gateway': 'plugins/gateway/src/index.ts',
}

/** Points a generated app at this repository's sources instead of the npm packages (not published yet). */
export async function linkToRepo(dir: string) {
  const config = JSON.parse(await read(dir, 'tsconfig.json'))
  config.compilerOptions.paths = Object.fromEntries(
    Object.entries(PATHS).map(([k, v]) => [k, [join(REPO, v)]]),
  )
  await writeFile(join(dir, 'tsconfig.json'), JSON.stringify(config, null, 2))
}

/** `tmn new` into the generated-apps folder, linked to the repository. */
export async function scaffold(name: string, flags: string[]) {
  await mkdir(GENERATED, { recursive: true })
  const r = await tmn(['new', name, '--no-git', '--json', ...flags], { cwd: GENERATED })
  if (r.code !== 0) throw new Error(`tmn new failed: ${r.out}${r.err}`)
  const dir = join(GENERATED, name)
  await linkToRepo(dir)
  return dir
}

export async function exec(cmd: string[], cwd: string, env: Record<string, string> = {}) {
  const child = Bun.spawn(cmd, {
    cwd,
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, ...env },
  })
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  return { code, text: `${out}\n${err}` }
}

export const typecheck = (dir: string) =>
  exec(['bun', '--bun', join(REPO, 'node_modules/typescript/bin/tsc'), '--noEmit', '-p', '.'], dir)

export const DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'
export const databaseReachable = await new SQL(DATABASE_URL)`select 1`.then(
  () => true,
  () => false,
)

/** A free port: ask the system for one and give it back. */
export function freePort(): number {
  const server = Bun.serve({ port: 0, fetch: () => new Response('') })
  const port = server.port as number
  server.stop(true)
  return port
}

/** Polls a URL until it answers (any status), or gives up. */
export async function waitForServer(url: string, ms = 20_000): Promise<Response> {
  const end = Date.now() + ms
  for (;;) {
    try {
      return await fetch(url)
    } catch (error) {
      if (Date.now() > end) throw error
      await Bun.sleep(100)
    }
  }
}
