// Run by `tmn` in the project folder (so `.env` is read), never imported: it loads the app and
// prints one line, `\u0001tmn<json>`, for the command that started it.
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseSync } from 'oxc-parser'
import { describeRoutes, specPathOf } from '../elysia/inspect'

const [mode, file] = process.argv.slice(2)
const MARK = '\u0001tmn'

function emit(data: unknown): never {
  process.stdout.write(`\n${MARK}${JSON.stringify(data)}\n`)
  process.exit(0)
}

/** A module of the project's own dependencies (not ours: the project decides the version). */
function fromProject<T>(specifier: string): Promise<T> {
  const resolved = createRequire(join(process.cwd(), 'package.json')).resolve(specifier)
  return import(pathToFileURL(resolved).href) as Promise<T>
}

/** The names `export const ...` declares in a file, in the order written. */
function exportOrder(path: string): string[] {
  const body = (
    parseSync(path, readFileSync(path, 'utf8'), { lang: 'ts' }).program as unknown as {
      body: { type: string; declaration?: { declarations?: { id: { name?: string } }[] } | null }[]
    }
  ).body
  const names: string[] = []
  for (const node of body) {
    if (node.type !== 'ExportNamedDeclaration') continue
    for (const d of node.declaration?.declarations ?? []) if (d.id.name) names.push(d.id.name)
  }
  return names
}

const failure = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** The migrations the folder holds, from drizzle-kit's journal (`meta/_journal.json`). */
function journalCount(folder: string): number {
  const journal = join(folder, 'meta', '_journal.json')
  if (!existsSync(journal)) return 0
  return (JSON.parse(readFileSync(journal, 'utf8')) as { entries: unknown[] }).entries.length
}

async function appliedCount(sql: { unsafe(q: string): Promise<unknown[]> }): Promise<number> {
  try {
    return (
      (
        (await sql.unsafe('select count(*)::int as n from drizzle.__drizzle_migrations')) as {
          n: number
        }[]
      )[0]?.n ?? 0
    )
  } catch {
    return 0 // the table does not exist yet: nothing is applied
  }
}

if (mode === 'migrations' || mode === 'migrate') {
  const url = process.env.DATABASE_URL
  if (!url) emit({ error: 'NO_DATABASE_URL', message: 'DATABASE_URL is not set (put it in .env).' })
  const { SQL } = await import('bun')
  const client = new SQL(url as string)
  try {
    const folder = file as string
    const total = journalCount(folder)
    const before = await appliedCount(client as never)
    if (mode === 'migrate') {
      const { drizzle } = await fromProject<{ drizzle(options: { client: unknown }): unknown }>(
        'drizzle-orm/bun-sql',
      )
      const { migrate } = await fromProject<{
        migrate(db: unknown, config: { migrationsFolder: string }): Promise<void>
      }>('drizzle-orm/bun-sql/migrator')
      await migrate(drizzle({ client }), { migrationsFolder: folder })
      const after = await appliedCount(client as never)
      emit({ total, applied: after - before, pending: Math.max(0, total - after) })
    }
    emit({ total, applied: before, pending: Math.max(0, total - before) })
  } catch (error) {
    emit({ error: 'DATABASE_FAILED', message: failure(error) })
  } finally {
    await client.close()
  }
}

if (mode === 'table') {
  try {
    const loaded = (await import(pathToFileURL(file as string).href)) as Record<string, unknown>
    const table = loaded[process.argv[4] as string]
    if (!table)
      emit({ error: 'NO_TABLE', message: `${file} does not export '${process.argv[4]}'.` })
    const orm = await fromProject<{
      getTableColumns(
        t: unknown,
      ): Record<string, { primary?: boolean; dataType?: string; name?: string }>
      getTableName(t: unknown): string
    }>('drizzle-orm')
    const columns = orm.getTableColumns(table)
    const key = Object.keys(columns).find((k) => columns[k]?.primary)
    emit({
      tableName: orm.getTableName(table),
      columns: Object.keys(columns),
      primaryKey: key ? { key, numeric: columns[key]?.dataType === 'number' } : null,
      version: 'version' in columns,
      softDelete: columns.deletedAt?.name === 'deleted_at',
    })
  } catch (error) {
    emit({ error: 'NO_TABLE', message: failure(error) })
  }
}

if (mode === 'seed') {
  try {
    const loaded = (await import(pathToFileURL(file as string).href)) as Record<string, unknown>
    // A module's exports come back in alphabetical order, but seeds depend on each other (a genre before
    // the books that use it), so run them in the order they are written in the file.
    const written = exportOrder(file as string)
    const names = [
      ...written.filter((n) => n in loaded),
      ...Object.keys(loaded).filter((n) => !written.includes(n)),
    ]
    const seeds = names
      .map((n) => loaded[n])
      .filter(
        (v): v is { name: string; run(): Promise<void> } =>
          typeof v === 'object' &&
          v !== null &&
          typeof (v as { run?: unknown }).run === 'function' &&
          typeof (v as { name?: unknown }).name === 'string',
      )
    const ran: string[] = []
    for (const seed of seeds) {
      try {
        await seed.run()
      } catch (error) {
        emit({
          error: 'SEED_FAILED',
          message: `seed '${seed.name}' failed: ${failure(error)}`,
          ran,
        })
      }
      ran.push(seed.name)
    }
    emit({ ran })
  } catch (error) {
    emit({ error: 'SEED_FAILED', message: failure(error) })
  }
}

let app: { handle(request: Request): Promise<Response> | Response } | undefined
try {
  const loaded = (await import(pathToFileURL(file as string).href)) as Record<string, unknown>
  app = (loaded.app ?? loaded.default) as typeof app
  if (!app || typeof app.handle !== 'function')
    emit({
      error: 'NO_APP',
      message: `${file} does not export \`app\` (an app made by createApp()).`,
    })
} catch (error) {
  emit({ error: 'APP_FAILED', message: error instanceof Error ? error.message : String(error) })
}

const target = app as NonNullable<typeof app>
if (mode === 'routes') {
  emit({ routes: describeRoutes(target as never) })
} else if (mode === 'openapi') {
  const path = specPathOf(target as never)
  if (!path) emit({ error: 'DOCS_DISABLED', message: 'The API reference is switched off.' })
  const response = await target.handle(new Request(`http://localhost${path}`))
  emit({ spec: await response.json() })
} else if (mode === 'ready') {
  const response = await target.handle(new Request('http://localhost/ready'))
  emit({ status: response.status, body: await response.text() })
}
emit({ error: 'USAGE', message: `unknown mode ${mode}` })
