// Test helper, not shown in the docs: makes a throwaway database, generates the client and creates the
// tables, as `tmn db migrate` and `prisma generate` do in an app. `db` is typed loosely because the
// generated client does not exist before the first run.
import { join } from 'node:path'
import type { PrismaClientLike } from '@temenosjs/prisma'
import { SQL } from 'bun'
import { database } from 'temenos'

const SERVER =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'
const DATABASE = 'temenos_docs_better_auth_prisma'
const URL_ = SERVER.replace(/\/[^/?]+(\?|$)/, `/${DATABASE}$1`)
const here = join(import.meta.dir, '../..')

async function prisma(...args: string[]) {
  const child = Bun.spawn(
    [
      'bun',
      '--bun',
      join(here, '../../node_modules/prisma7/build/index.js'),
      ...args,
      '--config',
      'prisma.config.ts',
    ],
    {
      cwd: here,
      env: { ...process.env, DOCS_PRISMA_URL: URL_ },
      stdout: 'pipe',
      stderr: 'pipe',
    },
  )
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  if (code !== 0) throw new Error(`prisma ${args.join(' ')} failed:\n${out}\n${err}`)
}

async function prepare(): Promise<boolean> {
  const admin = new SQL(SERVER, { max: 1 })
  try {
    await admin.unsafe(`drop database if exists ${DATABASE} with (force)`)
    await admin.unsafe(`create database ${DATABASE}`)
  } catch {
    return false
  } finally {
    await admin.close().catch(() => {})
  }
  await prisma('generate')
  await prisma('db', 'push')
  return true
}

export const reachable = await prepare()

interface Client extends PrismaClientLike {
  user: { count(): Promise<number> }
  $disconnect(): Promise<void>
}

async function connect(): Promise<Client> {
  const { PrismaClient } = (await import(join(import.meta.dir, 'generated/client.ts'))) as {
    PrismaClient: new (options: { adapter: unknown }) => Client
  }
  const { PrismaPg } = await import('@prisma/adapter-pg')
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: URL_ }) })
}

export const db = reachable ? database(await connect()) : (undefined as unknown as Client)
