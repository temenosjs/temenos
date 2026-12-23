import { afterAll, describe, expect, it } from 'bun:test'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { runCli } from '../../../packages/temenos/src/cli/runner'
import { envCommand } from '../src/env-command'
import type { Surroundings } from '../src/guard'
import { app, laptop, SECRET } from './helpers'

// `bun test` sets NODE_ENV=test, which makes Bun (and so describeEnv) skip .env.local; devtools is for development
const nodeEnv = process.env.NODE_ENV ?? 'test'
process.env.NODE_ENV = 'development'
// every test file runs in one process, so the next one must not inherit this
afterAll(() => {
  process.env.NODE_ENV = nodeEnv
})

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON
type Json = any

async function tmn(dir: string, args: string[], surroundings: Surroundings = laptop) {
  const out: string[] = []
  const err: string[] = []
  const code = await runCli(args, {
    commands: [envCommand(surroundings)],
    version: '0.0.0',
    cwd: dir,
    tty: false,
    stdout: (s) => void out.push(s),
    stderr: (s) => void err.push(s),
  })
  return { code, out: out.join(''), err: err.join('') }
}
const json = async (dir: string, ...args: string[]) =>
  JSON.parse((await tmn(dir, [...args, '--json'])).out) as Json

describe('tmn env', () => {
  it('shows a table with secrets masked, and --json without secret values', async () => {
    const dir = await app({ '.env.local': 'FINE_PER_DAY=8\n' })
    const text = await tmn(dir, ['env'])
    expect(text.code).toBe(0)
    expect(text.out).toContain('FINE_PER_DAY')
    expect(text.out).toMatch(/FINES_SECRET\s+app\s+string\s+•••••• \(set\)\s+\.env/)
    expect(text.out).not.toContain(SECRET)
    const r = await json(dir, 'env')
    expect(r.ok).toBe(true)
    const v = Object.fromEntries(r.data.variables.map((x: Json) => [x.name, x]))
    expect(v.FINE_PER_DAY).toMatchObject({ value: '8', source: '.env.local', type: 'number' })
    expect('value' in v.FINES_SECRET).toBe(false)
    expect(v.FINES_SECRET).toMatchObject({ secret: true, set: true, valid: true })
    expect(JSON.stringify(r)).not.toContain(SECRET)
  }, 30_000)

  it('sets values after checking them against the schema, only in .env.local (0600)', async () => {
    const dir = await app()
    const r = await json(dir, 'env', 'set', 'FINE_PER_DAY=12', 'LOAN_MODE=relaxed')
    expect(r.ok).toBe(true)
    expect(await readFile(join(dir, '.env.local'), 'utf8')).toBe(
      "FINE_PER_DAY='12'\nLOAN_MODE='relaxed'\n",
    )
    expect((await stat(join(dir, '.env.local'))).mode & 0o777).toBe(0o600)
    expect(await readFile(join(dir, '.env'), 'utf8')).toBe(`FINES_SECRET=${SECRET}\n`)

    const bad = await json(dir, 'env', 'set', 'FINE_PER_DAY=-3')
    expect(bad.error.code).toBe('INVALID_VALUE')
    expect(bad.error.message).toContain('FINE_PER_DAY')
    const enumBad = await json(dir, 'env', 'set', 'LOAN_MODE=chaos')
    expect(enumBad.error.code).toBe('INVALID_VALUE')
    const unknown = await json(dir, 'env', 'set', 'SHELF_COUNT=3')
    expect(unknown.error.code).toBe('UNKNOWN_VARIABLE')
    expect(await readFile(join(dir, '.env.local'), 'utf8')).toBe(
      "FINE_PER_DAY='12'\nLOAN_MODE='relaxed'\n",
    )

    const secret = await tmn(dir, ['env', 'set', 'FINES_SECRET=short'])
    expect(secret.code).toBe(1)
    expect(secret.err).toContain('FINES_SECRET is invalid (value hidden)')
    expect(secret.err + secret.out).not.toContain('short')
    const newSecret = 'another-signing-secret-for-fines-0001'
    const ok = await tmn(dir, ['env', 'set', `FINES_SECRET=${newSecret}`])
    expect(ok.code).toBe(0)
    expect(ok.out).toContain('FINES_SECRET set in .env.local (secret, value hidden)')
    expect(ok.out + ok.err).not.toContain(newSecret)

    expect((await json(dir, 'env', 'unset', 'LOAN_MODE')).ok).toBe(true)
    expect(await readFile(join(dir, '.env.local'), 'utf8')).not.toContain('LOAN_MODE')
  }, 60_000)

  it('refuses in production, CI and containers', async () => {
    const dir = await app()
    for (const s of [
      { ...laptop, env: { NODE_ENV: 'production' } },
      { ...laptop, env: { CI: 'true' } },
      { ...laptop, exists: (p: string) => p === '/.dockerenv' },
    ] as Surroundings[]) {
      const r = JSON.parse((await tmn(dir, ['env', '--json'], s)).out)
      expect(r.error.code).toBe('REFUSED')
    }
  })

  it('refuses to write when .env.local is not gitignored', async () => {
    const dir = await app({ '.gitignore': 'node_modules\n' })
    const r = await json(dir, 'env', 'set', 'FINE_PER_DAY=1')
    expect(r.error.code).toBe('NOT_IGNORED')
  }, 30_000)
})

describe('passwords inside URL values', () => {
  it('are hidden by tmn env, in the table and in --json', async () => {
    const { maskUrlPassword, publicView } = await import('../src/env-command')
    expect(maskUrlPassword('postgres://library:s3cret@localhost:5432/loans')).toBe(
      'postgres://library:••••••@localhost:5432/loans',
    )
    expect(maskUrlPassword('redis://:s3cret@cache:6379/0')).toBe('redis://:••••••@cache:6379/0')
    expect(maskUrlPassword('https://mail.example/send?token=abc123&x=1')).toBe(
      'https://mail.example/send?token=••••••&x=1',
    )
    expect(maskUrlPassword('http://localhost:3000')).toBe('http://localhost:3000')
    // a password with an @ in it, and a list of addresses
    expect(maskUrlPassword('amqp://desk:p@ss@broker:5672')).toBe('amqp://desk:••••••@broker:5672')
    expect(maskUrlPassword('redis://:one@a:6379,redis://:two@b:6379')).toBe(
      'redis://:••••••@a:6379,redis://:••••••@b:6379',
    )
    expect(maskUrlPassword('http://localhost:3000/members/a@b')).toBe(
      'http://localhost:3000/members/a@b',
    )
    expect(maskUrlPassword('info')).toBe('info')
    const variable = {
      name: 'DATABASE_URL',
      owner: 'app',
      type: 'string',
      required: true,
      secret: false,
      set: true,
      value: 'postgres://library:s3cret@localhost:5432/loans',
      source: '.env',
      valid: true,
    } as unknown as Parameters<typeof publicView>[0]
    expect(JSON.stringify(publicView(variable, { maskUrls: true }))).not.toContain('s3cret')
    // the env editor page edits the values, so it is given them
    expect(publicView(variable).value).toContain('s3cret')
  })
})
