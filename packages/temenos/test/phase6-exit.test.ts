import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { SQL } from 'bun'
import {
  DATABASE_URL,
  databaseReachable,
  exec,
  freePort,
  GENERATED,
  read,
  scaffold,
  tmn,
  typecheck,
  waitForServer,
} from './helpers/scaffold'

// Phase 6 exit: a new app is grown with the CLI alone — gen module, gen resource, add plugin,
// migrate, test, build a binary, run it — and no file is edited by hand.

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON
type Json = any
const dbName = `tmn_exit_${Date.now().toString(36)}`
const dbUrl = DATABASE_URL.replace(/\/[^/]+$/, `/${dbName}`)

// the repo's .env.test (loaded by bun test) points DATABASE_URL elsewhere; the app's own .env decides
const outerUrl = process.env.DATABASE_URL
beforeAll(() => {
  delete process.env.DATABASE_URL
})

afterAll(async () => {
  if (outerUrl !== undefined) process.env.DATABASE_URL = outerUrl
  await rm(GENERATED, { recursive: true, force: true })
  if (!databaseReachable) return
  const sql = new SQL(DATABASE_URL)
  await sql.unsafe(`drop database if exists "${dbName}" with (force)`)
  await sql.close()
})

describe.skipIf(!databaseReachable)('Phase 6 exit: an app grown through the CLI only', () => {
  it('new → gen module → add jwt → gen resource → db generate → db migrate → test → build --binary → run', async () => {
    const step = async (...args: string[]) => {
      const r = await tmn([...args, '--json'], { cwd: dir })
      const body = JSON.parse(r.out) as Json
      expect(body, `tmn ${args.join(' ')}: ${r.out}${r.err}`).toMatchObject({ ok: true })
      return body.data as Json
    }
    const admin = new SQL(DATABASE_URL)
    await admin.unsafe(`create database "${dbName}"`)
    await admin.close()

    // new (non-interactive); the .env is the only file written by us, and it only points at the database
    const dir = await scaffold('exit-demo', ['--yes', '--auth', 'none', '--queue', 'none'])
    await writeFile(join(dir, '.env'), `DATABASE_URL=${dbUrl}\nJWT_SECRET=${'s'.repeat(40)}\n`)

    await step('gen', 'module', 'loans')
    await step('add', 'jwt', '--yes', '--no-install')
    expect(await read(dir, 'src/app.ts')).toContain('jwt(')
    // with auth in the app, a generated resource is private (without it, it would be public)
    await step('gen', 'resource', 'books')

    await step('db', 'generate', '--name', 'init')
    const migrated = await step('db', 'migrate')
    expect(migrated.applied).toBeGreaterThan(0)

    const checked = await typecheck(dir)
    expect(checked.text.trim()).toBe('')
    const tests = await exec(['bun', 'test'], dir, { DATABASE_URL: dbUrl })
    expect(tests.code, tests.text).toBe(0)
    expect(tests.text).toMatch(/\d+ pass/)

    const doctor = await step('doctor')
    expect(doctor.checks.filter((c: Json) => c.status === 'fail')).toEqual([])

    const built = await step('build', '--binary')
    const binary = join(dir, built.output)
    expect(existsSync(binary)).toBe(true)

    const port = freePort()
    const child = Bun.spawn([binary], {
      cwd: GENERATED,
      stdout: 'pipe',
      stderr: 'pipe',
      env: {
        PATH: '/usr/bin:/bin',
        PORT: String(port),
        NODE_ENV: 'production',
        DATABASE_URL: dbUrl,
        JWT_SECRET: 's'.repeat(40),
      },
    })
    try {
      const base = `http://localhost:${port}`
      expect((await waitForServer(`${base}/health`, 30_000)).status).toBe(200)
      expect((await fetch(`${base}/ready`)).status).toBe(200)
      expect((await fetch(`${base}/books`)).status).toBe(401) // the generated resource is private
    } catch (error) {
      child.kill('SIGKILL')
      throw new Error(
        `binary did not serve: ${error}\n${await new Response(child.stderr).text()}${await new Response(child.stdout).text()}`,
      )
    }
    child.kill('SIGTERM')
    expect(await child.exited).toBe(0)
  }, 300_000)
})
