import { describe, expect, it } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspect } from 'node:util'
import { createApp } from '../src'
import { defineEnv, getEnvMeta } from '../src/env/define-env'
import { TemenosConfigError } from '../src/errors/config-error'
import { t } from '../src/schemas/t'

const schema = {
  DATABASE_URL: t.String(),
  PORT: t.Numeric({ default: 3000 }),
  CORS_ORIGINS: t.CommaList(t.String({ format: 'uri' })),
  BETTER_AUTH_SECRET: t.String({ minLength: 32, secret: true }),
}

const good = {
  DATABASE_URL: 'postgres://localhost/library',
  CORS_ORIGINS: 'https://a.example.com, https://b.example.com',
  BETTER_AUTH_SECRET: 'x'.repeat(32),
}

const message = (fn: () => unknown): string => {
  try {
    fn()
  } catch (e) {
    expect(e).toBeInstanceOf(TemenosConfigError)
    return (e as Error).message
  }
  throw new Error('expected defineEnv to throw')
}

describe('defineEnv values', () => {
  it('returns typed values: strings, numbers decoded from strings, lists split on commas', () => {
    const env = defineEnv(schema, { source: { ...good, PORT: '8080' } })
    expect(env.DATABASE_URL).toBe('postgres://localhost/library')
    expect(env.PORT).toBe(8080)
    expect(env.CORS_ORIGINS).toEqual(['https://a.example.com', 'https://b.example.com'])
    expect(env.BETTER_AUTH_SECRET).toHaveLength(32)
  })

  it('applies a schema default when the variable is not set, and not when it is', () => {
    expect(defineEnv(schema, { source: good }).PORT).toBe(3000)
    expect(defineEnv(schema, { source: { ...good, PORT: '1' } }).PORT).toBe(1)
  })

  it('treats an empty string like an unset variable', () => {
    expect(defineEnv(schema, { source: { ...good, PORT: '' } }).PORT).toBe(3000)
    expect(message(() => defineEnv(schema, { source: { ...good, DATABASE_URL: '' } }))).toContain(
      'DATABASE_URL is required',
    )
  })

  it('leaves an optional variable undefined when it is not set', () => {
    const env = defineEnv({ SENTRY_DSN: t.Optional(t.String()) }, { source: {} })
    expect(env.SENTRY_DSN).toBeUndefined()
  })

  it('ignores variables that are not declared', () => {
    const env = defineEnv(
      { A: t.String() },
      { source: { A: '1', PATH: '/usr/bin', HOME: '/root' } },
    )
    expect(Object.keys(env)).toEqual(['A'])
  })

  it('returns a frozen object', () => {
    const env = defineEnv({ A: t.String() }, { source: { A: '1' } })
    expect(Object.isFrozen(env)).toBe(true)
  })
})

describe('defineEnv errors', () => {
  it('reports every missing and invalid variable at once', () => {
    const text = message(() =>
      defineEnv(schema, { source: { PORT: 'abc', BETTER_AUTH_SECRET: 'short' } }),
    )
    expect(text).toContain('DATABASE_URL is required')
    expect(text).toContain('CORS_ORIGINS is required')
    expect(text).toContain('PORT is invalid')
    expect(text).toContain("got 'abc'")
    expect(text).toContain('BETTER_AUTH_SECRET is invalid')
  })

  it('reports a value outside a number range in one readable line', () => {
    const text = message(() =>
      defineEnv(
        { FINE_PER_DAY: t.Numeric({ default: 5, minimum: 0 }) },
        { source: { FINE_PER_DAY: '-2' } },
      ),
    )
    expect(text).toContain(
      "FINE_PER_DAY is invalid: Expected number to be greater or equal to 0 (got '-2')",
    )
    expect(text).not.toContain('{')
  })

  it('never prints the value of a secret', () => {
    const text = message(() =>
      defineEnv(schema, { source: { ...good, BETTER_AUTH_SECRET: 'tooshort-secret-value' } }),
    )
    expect(text).toContain('BETTER_AUTH_SECRET is invalid')
    expect(text).not.toContain('tooshort-secret-value')
    expect(text).toContain('hidden')
  })

  it('names the variable when a list item is invalid', () => {
    const text = message(() =>
      defineEnv(schema, { source: { ...good, CORS_ORIGINS: 'https://ok.example.com,not a url' } }),
    )
    expect(text).toContain('CORS_ORIGINS is invalid')
  })

  it('tells the developer where to fix it', () => {
    expect(message(() => defineEnv(schema, { source: {} }))).toContain('.env')
  })
})

describe('t.CommaList', () => {
  it('trims items, drops empty ones and decodes each item with its own schema', () => {
    const env = defineEnv({ IDS: t.CommaList(t.Numeric()) }, { source: { IDS: ' 1, 2 ,, 3 ,' } })
    expect(env.IDS).toEqual([1, 2, 3])
  })

  it('accepts a single item', () => {
    expect(defineEnv({ L: t.CommaList(t.String()) }, { source: { L: 'only' } }).L).toEqual(['only'])
  })
})

describe('secrets', () => {
  it('are readable directly but hidden from keys, JSON and inspect', () => {
    const env = defineEnv(schema, { source: good })
    expect(env.BETTER_AUTH_SECRET).toBe('x'.repeat(32))
    expect(Object.keys(env)).not.toContain('BETTER_AUTH_SECRET')
    expect(JSON.stringify(env)).not.toContain('xxxxxxxx')
    expect(inspect(env)).not.toContain('xxxxxxxx')
    expect({ ...env }).not.toHaveProperty('BETTER_AUTH_SECRET')
  })

  it('are listed in the env metadata for redaction and doctor', () => {
    const env = defineEnv(schema, { source: good })
    expect(getEnvMeta(env)).toEqual([
      { name: 'DATABASE_URL', secret: false },
      { name: 'PORT', secret: false },
      { name: 'CORS_ORIGINS', secret: false },
      { name: 'BETTER_AUTH_SECRET', secret: true },
    ])
  })
})

describe('startup behavior', () => {
  const run = async (env: Record<string, string>) => {
    const proc = Bun.spawn(['bun', 'test/fixtures/env-app/main.ts'], {
      cwd: `${import.meta.dir}/..`,
      env: { PATH: process.env.PATH ?? '', ...env },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [out, err] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ])
    return { code: await proc.exited, out, err }
  }

  it('prints every problem and exits non-zero when the real environment is invalid', async () => {
    const r = await run({ PORT: 'abc' })
    expect(r.code).toBe(1)
    expect(r.err).toContain('DATABASE_URL is required')
    expect(r.err).toContain('PORT is invalid')
    expect(r.out).not.toContain('started')
  })

  it('starts normally and uses the typed values when the environment is valid', async () => {
    const r = await run({
      DATABASE_URL: 'postgres://x',
      CORS_ORIGINS: 'https://a.example.com',
      BETTER_AUTH_SECRET: 'y'.repeat(32),
    })
    expect(r.code).toBe(0)
    expect(r.out).toContain('started on 3000 with 1 origins')
  })
})

describe('values from files: NAME_FILE (ADR-129)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'temenos-secrets-'))
  const file = (name: string, content: string) => {
    const path = join(dir, name)
    writeFileSync(path, content)
    return path
  }

  it('reads a variable from the file NAME_FILE points at, without the trailing newline', () => {
    const env = defineEnv(
      {
        AUTH_SECRET: t.String({ minLength: 8, secret: true }),
        PORT: t.Numeric({ default: 3000 }),
      },
      {
        source: {
          AUTH_SECRET_FILE: file('auth', 'from-a-file-123\n'),
          PORT_FILE: file('port', '8080'),
        },
      },
    )
    expect(env.AUTH_SECRET).toBe('from-a-file-123')
    expect(env.PORT).toBe(8080)
  })

  it('refuses both set, a missing file and an empty one', () => {
    const run = (source: Record<string, string>) => () =>
      defineEnv({ AUTH_SECRET: t.String() }, { source })
    expect(run({ AUTH_SECRET: 'x', AUTH_SECRET_FILE: file('a', 'y') })).toThrow(
      'AUTH_SECRET and AUTH_SECRET_FILE are both set',
    )
    expect(run({ AUTH_SECRET_FILE: join(dir, 'missing') })).toThrow('cannot be read (ENOENT)')
    expect(run({ AUTH_SECRET_FILE: file('empty', '\n') })).toThrow('which is empty')
  })

  it('never shows a value from a file in a problem', () => {
    let message = ''
    try {
      defineEnv({ PORT: t.Numeric() }, { source: { PORT_FILE: file('bad-port', 'hunter2') } })
    } catch (error) {
      message = (error as Error).message
    }
    expect(message).toContain('PORT is invalid (value hidden)')
    expect(message).not.toContain('hunter2')
  })

  it('createApp fills the framework secrets (SERVICE_SECRET_FILE, ...) from their files', () => {
    const saved = { ...process.env }
    try {
      delete process.env.SERVICE_SECRET
      process.env.SERVICE_SECRET_FILE = file('service', 'a-long-shared-secret-from-a-file\n')
      createApp({ logger: { level: 'silent' } })
      expect(String(process.env.SERVICE_SECRET)).toBe('a-long-shared-secret-from-a-file')
      process.env.SERVICE_SECRET_FILE = join(dir, 'nope')
      delete process.env.SERVICE_SECRET
      expect(() => createApp()).toThrow('SERVICE_SECRET_FILE points at')
    } finally {
      for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]
      Object.assign(process.env, saved)
    }
  })
})
