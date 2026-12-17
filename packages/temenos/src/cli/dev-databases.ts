import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { SQL } from 'bun'
import { readDotenvFiles } from './dotenv'
import { inspectApp } from './inspect/worker'

/** Hosts whose databases `tmn dev --all` may create: this machine only. */
const LOCAL = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

/** What `prepareDatabases` did for one service. */
export interface PreparedService {
  readonly service: string
  /** Databases it created (`orders`, `orders_test`, `broker`). */
  readonly created: string[]
  /** Migrations applied to the development database. */
  readonly applied: number
  /** Something a person has to do (a schema without migrations, a database that cannot be reached). */
  readonly notes: string[]
}

/** The Postgres database a local URL names, or `undefined` for another database or a remote server. */
export function localPostgres(
  url: string | undefined,
): { server: string; name: string } | undefined {
  if (!url) return undefined
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return undefined
  }
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') return undefined
  if (!LOCAL.has(parsed.hostname)) return undefined
  const name = decodeURIComponent(parsed.pathname.slice(1))
  if (!/^[A-Za-z_][A-Za-z0-9_-]{0,62}$/.test(name)) return undefined
  parsed.pathname = '/postgres'
  return { server: parsed.href, name }
}

/**
 * Creates `name` on a local Postgres server when it is missing. `true` when it was created; throws
 * when the server cannot be reached.
 */
export async function ensurePostgresDatabase(server: string, name: string): Promise<boolean> {
  const sql = new SQL({ url: server, max: 1, connectionTimeout: 3 })
  try {
    const found = await sql`select 1 from pg_database where datname = ${name}`
    if (found.length > 0) return false
    // a name cannot be a parameter; it was checked to be a plain identifier
    await sql.unsafe(`create database "${name}"`)
    return true
  } catch (error) {
    // two services sharing the broker's database race to create it
    if (/already exists/.test(String((error as Error)?.message))) return false
    throw error
  } finally {
    await sql.close()
  }
}

/**
 * Gets a service ready to run in development: creates its local Postgres databases (development,
 * `.env.test`'s and the broker's) when missing, then applies its migrations. Never touches a
 * database on another host, and never writes a migration (`tmn db generate` is a person's step).
 */
export async function prepareDatabases(
  service: string,
  dir: string,
  shared: Record<string, string>,
  /** The shell's variables, which win over the files (`tmn`'s own environment by default). */
  shell: Record<string, string | undefined> = process.env,
): Promise<PreparedService> {
  const env: Record<string, string> = {}
  for (const { values } of (await readDotenvFiles(dir, 'development')).reverse())
    Object.assign(env, values)
  for (const [key, value] of Object.entries(shared)) env[key] = value
  for (const [key, value] of Object.entries(shell)) if (value && key in env) env[key] = value
  const test: Record<string, string> = {}
  for (const { values } of (await readDotenvFiles(dir, 'test')).reverse())
    Object.assign(test, values)

  const created: string[] = []
  const notes: string[] = []
  const targets = [env.DATABASE_URL, test.DATABASE_URL, env.BROKER_DATABASE_URL]
    .map(localPostgres)
    .filter((t) => t !== undefined)
  let reachable = true
  for (const target of targets) {
    try {
      if (await ensurePostgresDatabase(target.server, target.name)) created.push(target.name)
    } catch (error) {
      reachable = false
      notes.push(
        `could not reach Postgres to create '${target.name}' (${error instanceof Error ? error.message : String(error)}). Is it running? 'docker compose up -d' starts the system's.`,
      )
      break
    }
  }

  let applied = 0
  const folder = join(dir, 'src', 'database', 'migrations')
  const drizzle = existsSync(join(dir, 'drizzle.config.ts'))
  if (drizzle && reachable) {
    if (existsSync(join(folder, 'meta', '_journal.json'))) {
      try {
        const result = await inspectApp<{ applied: number }>(dir, folder, 'migrate', undefined, {
          ...shared,
          NODE_ENV: 'development',
        })
        applied = result.applied
        // the tests' database too (.env.test), so bun test finds the tables
        if (localPostgres(test.DATABASE_URL))
          await inspectApp(dir, folder, 'migrate', undefined, { ...shared, NODE_ENV: 'test' })
      } catch (error) {
        notes.push(
          `migrations not applied: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
    } else {
      notes.push(
        `no migrations yet: run 'tmn db generate' and 'tmn db migrate' in ${service}'s folder (its tables, the outbox and inbox included, do not exist until then).`,
      )
    }
  }
  return { service, created, applied, notes }
}
