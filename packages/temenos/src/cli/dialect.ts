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

/** Which Prisma that is: 8 has other commands and other files, and its config is written for it. */
export function prismaVersion(root: string): 7 | 8 | undefined {
  if (!usesPrisma(root)) return undefined
  const config = readFileSync(join(root, 'prisma.config.ts'), 'utf8')
  return /\bdefinePrismaConfig\b|@prisma\/orm-/.test(config) ? 8 : 7
}

/** What a database that is neither Drizzle's nor Prisma's cannot do through `tmn`, and what to do instead. */
export interface OtherDatabase {
  /** Its name in messages. */
  label: string
  /** The answer of every `tmn db` command. */
  migrations: string
  /** Set for the databases without migrations at all. */
  noMigrations?: true
  /** What `tmn doctor` says about it. */
  doctor?: string
}

const MONGO = {
  noMigrations: true,
  doctor:
    'MongoDB: transactions need a replica set (Atlas has one), there are no foreign keys, and the cron lock and outbox live in collections; the queue is bullmq (Redis) or in memory',
} as const

const OTHERS: Readonly<Record<string, OtherDatabase>> = {
  '@temenosjs/mongodb': {
    label: 'MongoDB',
    migrations:
      "MongoDB has no migration tool of its own and no schema to generate, so 'tmn db' has nothing to run here. Create indexes at startup or from your deploy step.",
    ...MONGO,
  },
  '@temenosjs/mongoose': {
    label: 'Mongoose',
    migrations:
      "MongoDB has no migration tool of its own, so 'tmn db' has nothing to run here. Mongoose makes the collections and indexes of your models when the app starts.",
    ...MONGO,
  },
  '@temenosjs/kysely': {
    label: 'Kysely',
    migrations:
      "Kysely has no migration tool of its own, so 'tmn db' has nothing to run here. Write migrations with Kysely's Migrator (or your own SQL) and run them from your deploy step.",
  },
  '@temenosjs/typeorm': {
    label: 'TypeORM',
    migrations:
      "TypeORM has a migration tool of its own, so 'tmn db' has nothing to run here. Use 'bun --bun typeorm migration:generate src/database/migrations/<Name> -d src/database/db.ts' and 'bun --bun typeorm migration:run -d src/database/db.ts'.",
  },
  '@temenosjs/mikro-orm': {
    label: 'MikroORM',
    migrations:
      "MikroORM has a migration tool of its own, so 'tmn db' has nothing to run here. Use 'bun --bun mikro-orm migration:create' and 'bun --bun mikro-orm migration:up'.",
  },
  '@temenosjs/sequelize': {
    label: 'Sequelize',
    migrations:
      "Sequelize's migrations are run by the app's own script, so 'tmn db' has nothing to run here. Use 'bun src/database/migrate.ts create --name <name>.ts' and 'bun src/database/migrate.ts up'.",
  },
  '@temenosjs/dynamodb': {
    label: 'DynamoDB',
    noMigrations: true,
    migrations:
      "DynamoDB has no migrations, so 'tmn db' has nothing to run here. 'bun src/database/tables.ts' makes the tables on DynamoDB Local; describe the same ones with your other AWS resources for production.",
    doctor:
      "DynamoDB: a transaction takes at most 100 writes and its reads do not see them, testApp({ database: 'rollback' }) does not work, and the queue is sqs, bullmq (Redis) or in memory",
  },
}

/** The database plugin in the project's `package.json` that `tmn` has no commands for, if it uses one. */
export function otherDatabase(root: string): OtherDatabase | undefined {
  try {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
    }
    const found = Object.keys(OTHERS).find((name) => name in (pkg.dependencies ?? {}))
    return found ? OTHERS[found] : undefined
  } catch {
    return undefined
  }
}
