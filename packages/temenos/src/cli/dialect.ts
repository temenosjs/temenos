import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

/** The SQL databases an app can be created on (the `database` answer of `tmn new`). */
export const DIALECTS = ['postgres', 'mysql', 'sqlite'] as const
export type Dialect = (typeof DIALECTS)[number]

/** `drizzle-kit`'s dialect names, as `drizzle.config.ts` spells them. */
const KIT_NAMES: Readonly<Record<string, Dialect>> = {
  postgresql: 'postgres',
  mysql: 'mysql',
  sqlite: 'sqlite',
  turso: 'sqlite',
}

/** The dialect a project's `drizzle.config.ts` names, or `undefined` when it has none (or none we know). */
export function readDialect(root: string): Dialect | undefined {
  const file = join(root, 'drizzle.config.ts')
  if (!existsSync(file)) return undefined
  const name = /\bdialect:\s*['"](\w+)['"]/.exec(readFileSync(file, 'utf8'))?.[1]
  return name ? KIT_NAMES[name] : undefined
}

/**
 * The migrations folder: the `out` of `drizzle.config.ts` in `database` (the folder holding it),
 * else `<srcDir>/database/migrations`, where `tmn new` puts them.
 */
export function migrationsFolder(project: { database: string; srcDir: string }): string {
  const file = join(project.database, 'drizzle.config.ts')
  if (existsSync(file)) {
    const out = /\bout:\s*['"]([^'"]+)['"]/.exec(readFileSync(file, 'utf8'))?.[1]
    if (out) return resolve(project.database, out)
  }
  return join(project.srcDir, 'database', 'migrations')
}

/** What each dialect's database plugin is, for messages. */
export const DIALECT_LABELS: Readonly<Record<Dialect, string>> = {
  postgres: 'Postgres',
  mysql: 'MySQL / MariaDB',
  sqlite: 'SQLite',
}

/** `true` when the project uses Prisma (its `prisma.config.ts` is where the database is described). */
export function usesPrisma(root: string): boolean {
  return existsSync(join(root, 'prisma.config.ts'))
}

/** `true` when the project uses MongoDB (the plugin is in its `package.json`). */
export function usesMongo(root: string): boolean {
  try {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
    }
    return '@temenosjs/mongodb' in (pkg.dependencies ?? {})
  } catch {
    return false
  }
}

/** `true` when the project uses Kysely (the plugin is in its `package.json`); Kysely has no config file. */
export function usesKysely(root: string): boolean {
  try {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
    }
    return '@temenosjs/kysely' in (pkg.dependencies ?? {})
  } catch {
    return false
  }
}
