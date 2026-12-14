import { describe, expect, it } from 'bun:test'
import { mkdtemp, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyUpdates, DevtoolsError, quote, writeEnvLocal } from '../src/env-file'

/** Reads a dotenv text back with Bun's own parser. */
async function readBack(text: string): Promise<Record<string, string>> {
  const dir = await mkdtemp(join(tmpdir(), 'dotenv-'))
  await writeFile(join(dir, 'x.env'), text)
  const child = Bun.spawn(
    [
      process.execPath,
      `--env-file=${join(dir, 'x.env')}`,
      '-e',
      'process.stdout.write(JSON.stringify(process.env))',
    ],
    { cwd: dir, env: {}, stdout: 'pipe' },
  )
  return JSON.parse(await new Response(child.stdout).text())
}

const repo = async (gitignore?: string) => {
  const dir = await mkdtemp(join(tmpdir(), 'envlocal-'))
  Bun.spawnSync(['git', 'init', '-q'], { cwd: dir })
  if (gitignore !== undefined) await writeFile(join(dir, '.gitignore'), gitignore)
  return dir
}

describe('quote()', () => {
  const tricky = [
    'plain',
    '',
    'City Library',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a literal ${...} that Bun must not expand
    'has $HOME and ${PATH} and $',
    'back\\slash \\$ \\n \\\\',
    "it's",
    'double "quotes"',
    'hash # not a comment',
    '  spaces around  ',
    'both \' and "',
    "quote ' and `backtick` no slash",
    'tab\there',
    'ünïcødé ✓',
    '=equals=',
  ]
  it('round-trips every value through Bun exactly', async () => {
    const text = tricky.map((v, i) => `K${i}=${quote(v)}`).join('\n')
    const read = await readBack(text)
    tricky.forEach((value, i) => {
      expect({ i, value: read[`K${i}`] ?? '' }).toEqual({ i, value })
    })
  })

  it('refuses what a dotenv file cannot hold', () => {
    expect(() => quote('two\nlines')).toThrow(DevtoolsError)
    expect(() => quote('nul\0')).toThrow(DevtoolsError)
    expect(() => quote('all \' ` "')).toThrow(DevtoolsError)
  })
})

describe('applyUpdates()', () => {
  it('replaces, appends and removes keys, keeping comments and other lines', () => {
    const before = '# fines\nFINE_PER_DAY=5\nexport LOAN_MODE=strict\n\nOTHER=1\nFINE_PER_DAY=6\n'
    expect(applyUpdates(before, { FINE_PER_DAY: '7', LOAN_MODE: undefined, NEW: 'x' })).toBe(
      "# fines\nFINE_PER_DAY='7'\n\nOTHER=1\nNEW='x'\n",
    )
    expect(applyUpdates('', { A: 'b' })).toBe("A='b'\n")
    expect(applyUpdates("A='b'\n", { A: undefined })).toBe('')
  })

  it('refuses to rewrite a multi-line value', () => {
    expect(() => applyUpdates('A="one\ntwo"\n', { A: 'x' })).toThrow('multi-line')
  })
})

describe('writeEnvLocal()', () => {
  it('writes .env.local with mode 0600, atomically, leaving no temporary file', async () => {
    const dir = await repo('.env.local\n')
    await writeFile(join(dir, '.env.local'), '# mine\nKEEP=1\n', { mode: 0o644 })
    await writeEnvLocal(dir, { FINE_PER_DAY: '9' })
    expect(await readFile(join(dir, '.env.local'), 'utf8')).toBe(
      "# mine\nKEEP=1\nFINE_PER_DAY='9'\n",
    )
    expect((await stat(join(dir, '.env.local'))).mode & 0o777).toBe(0o600)
    expect((await readdir(dir)).filter((f) => f.endsWith('.tmp'))).toEqual([])
    const fresh = await repo('.env.*\n')
    await writeEnvLocal(fresh, { A: 'b' })
    expect((await stat(join(fresh, '.env.local'))).mode & 0o777).toBe(0o600)
  })

  it('refuses when git does not ignore .env.local, and bad names', async () => {
    const dir = await repo('node_modules\n')
    const error = await writeEnvLocal(dir, { A: 'b' }).catch((e) => e)
    expect(error).toBeInstanceOf(DevtoolsError)
    expect(error.code).toBe('NOT_IGNORED')
    expect(await Bun.file(join(dir, '.env.local')).exists()).toBe(false)
    const ok = await repo('.env.local\n')
    expect((await writeEnvLocal(ok, { 'BAD-NAME': 'x' }).catch((e) => e)).code).toBe('INVALID_NAME')
  })
})
