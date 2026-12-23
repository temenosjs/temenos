/** Runs the command line tool of Prisma 8 for the tests of the Prisma plugin, Better Auth and the docs. */
import { dirname, join } from 'node:path'
import { SQL } from 'bun'

const SERVER =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'

/** The address of a database next to the test one. */
export const urlOf = (database: string) => SERVER.replace(/\/[^/?]+(\?|$)/, `/${database}$1`)

/** `prisma <args>` in `folder`, which has a `prisma.config.ts` that reads `PRISMA8_TEST_URL`. */
export async function prisma8(folder: string, args: string[], env: Record<string, string> = {}) {
  const bin = join(dirname(Bun.resolveSync('prisma/package.json', folder)), 'dist/prisma.js')
  const child = Bun.spawn(['bun', '--bun', bin, ...args], {
    cwd: folder,
    env: { ...process.env, DO_NOT_TRACK: '1', ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  if (code !== 0) throw new Error(`prisma ${args.join(' ')} failed:\n${out}\n${err}`)
}

/** An empty database with the tables of the contract in `folder`, made by Prisma; false without Postgres. */
export async function prisma8Database(database: string, folder: string): Promise<boolean> {
  const admin = new SQL(SERVER, { max: 1 })
  try {
    await admin.unsafe(`drop database if exists ${database} with (force)`)
    await admin.unsafe(`create database ${database}`)
  } catch {
    return false
  } finally {
    await admin.close().catch(() => {})
  }
  await prisma8(folder, ['db', 'update'], { PRISMA8_TEST_URL: urlOf(database) })
  return true
}
