import { afterAll, describe, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PACKAGE_RANGE } from '../src/cli/range'
import { exec, GENERATED, linkToRepo, read, scaffold, tmn, typecheck } from './helpers/scaffold'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON
type Json = any
let counter = 0
const stamp = Date.now().toString(36)

afterAll(async () => {
  await rm(GENERATED, { recursive: true, force: true })
})

const run = async (dir: string, ...args: string[]) =>
  JSON.parse((await tmn([...args, '--json'], { cwd: dir })).out) as Json
const write = (dir: string, path: string, text: string) => writeFile(join(dir, path), text)

/** `tmn new plugin <name>` into the generated folder, linked to this repository's sources. */
async function plugin(name = `fines${++counter}${stamp}`) {
  const r = await run(GENERATED, 'new', 'plugin', name, '--no-git').catch(() => undefined)
  if (!r) throw new Error('tmn new plugin gave no JSON')
  const dir = join(GENERATED, `temenos-plugin-${name}`)
  if (existsSync(dir)) await linkToRepo(dir)
  return { name, dir, result: r }
}

describe('tmn new plugin', () => {
  it('writes a publishable package with the four files and src/index.ts', async () => {
    await scaffold(`plugin-seed-${stamp}`, [
      '--database',
      'none',
      '--auth',
      'none',
      '--queue',
      'none',
    ])
    const { name, dir, result } = await plugin()
    expect(result.ok).toBe(true)
    expect(result.data.files.sort()).toEqual(
      [
        '.gitignore',
        'README.md',
        'package.json',
        `skills/${name}/SKILL.md`,
        `src/${name}.routes.ts`,
        `src/${name}.schema.ts`,
        `src/${name}.service.ts`,
        `src/${name}.test.ts`,
        'src/index.ts',
        'tsconfig.build.json',
        'tsconfig.json',
      ].sort(),
    )
    const pkg = JSON.parse(await read(dir, 'package.json'))
    expect(pkg.name).toBe(`temenos-plugin-${name}`)
    expect(pkg.keywords).toContain('temenos-plugin')
    expect(pkg.peerDependencies).toEqual({ elysia: '^1.4', temenos: PACKAGE_RANGE })
    expect(pkg.dependencies).toBeUndefined()
    expect(pkg.devDependencies['@elysiajs/eden']).toMatch(/^\^1\./)
  })

  it('refuses a bad or taken name', async () => {
    expect((await run(GENERATED, 'new', 'plugin', 'Bad_Name')).error.code).toBe('USAGE')
    expect((await run(GENERATED, 'new', 'plugin')).error.code).toBe('USAGE')
    const { name } = await plugin()
    expect((await run(GENERATED, 'new', 'plugin', name)).error.code).toBe('DIRECTORY_NOT_EMPTY')
  })

  it('the new plugin passes its own tests, type-checks and passes tmn plugin check', async () => {
    const { dir } = await plugin()
    const tests = await exec(['bun', 'test'], dir)
    expect(tests.code).toBe(0)
    expect(tests.text).toContain('2 pass')
    expect((await typecheck(dir)).text.trim()).toBe('')
    const checked = await run(dir, 'plugin', 'check')
    expect(checked.ok).toBe(true)
    expect(checked.data.checks.map((c: Json) => c.status)).not.toContain('error')
    expect(checked.data.checks.map((c: Json) => c.id)).toEqual(
      expect.arrayContaining(['package-json', 'definition', 'package-name', 'plugin-files']),
    )
  }, 90_000)
})

describe('tmn plugin check', () => {
  it('says what is wrong with a package', async () => {
    const { name, dir } = await plugin()
    const pkg = JSON.parse(await read(dir, 'package.json'))
    pkg.keywords = ['elysia']
    pkg.dependencies = { temenos: '^0' }
    delete pkg.peerDependencies.temenos
    await write(dir, 'package.json', JSON.stringify(pkg))
    await rm(join(dir, `src/${name}.test.ts`))
    const r = await run(dir, 'plugin', 'check')
    expect(r.error.code).toBe('PLUGIN_CHECK_FAILED')
    const failed = r.error.details.checks.filter((c: Json) => c.status === 'error')
    expect(failed.map((c: Json) => c.id).sort()).toEqual(['package-json', 'plugin-files'])
    const message = failed.find((c: Json) => c.id === 'package-json').message
    expect(message).toContain("keywords must include 'temenos-plugin'")
    expect(message).toContain("peerDependencies must list 'temenos'")
    expect(message).toContain("'temenos' is in dependencies")
  }, 60_000)

  it('needs the temenos range, and warns about an unmarked secret and a command without a summary', async () => {
    const { name, dir } = await plugin()
    const index = await read(dir, 'src/index.ts')
    await write(
      dir,
      'src/index.ts',
      index
        .replace(/ {2}temenos: '[^']*',\n/, '')
        .replace('options:', 'env: { LEDGER_API_KEY: t.String({ minLength: 1 }) },\n  options:')
        .replace(`summary: 'Show whether the ${name} plugin is working'`, "summary: ''"),
    )
    const r = await run(dir, 'plugin', 'check')
    expect(r.error.code).toBe('PLUGIN_CHECK_FAILED')
    const checks = r.error.details.checks
    expect(checks.find((c: Json) => c.id === 'definition').message).toContain(
      'declare the Temenos JS versions',
    )
    const advice = checks.find((c: Json) => c.id === 'definition-advice').message
    expect(advice).toContain('LEDGER_API_KEY looks like a secret')
    expect(advice).toContain("command 'status' has no summary")
  }, 60_000)

  it('says when the entry does not load, and outside a package', async () => {
    const { dir } = await plugin()
    await write(dir, 'src/index.ts', "throw new Error('boom')\n")
    const r = await run(dir, 'plugin', 'check')
    expect(r.error.details.checks.find((c: Json) => c.id === 'definition').message).toContain(
      'boom',
    )
    expect((await run(join(GENERATED, 'nowhere'), 'plugin', 'check')).error.code).toBeDefined()
    expect((await run(dir, 'plugin')).error.code).toBe('USAGE')
  }, 60_000)
})

describe('commands a plugin adds', () => {
  const COMMANDS = `import { definePlugin, t } from 'temenos'
import { CliError, defineCommand } from 'temenos/cli'

export const fines = definePlugin({
  name: 'fines',
  temenos: '^1',
  options: t.Object({ perDay: t.Number({ default: 2 }) }),
  commands: [
    defineCommand({
      name: 'total',
      summary: 'Add up the fines of some days',
      usage: 'fines total <days> [--member <id>]',
      flags: { member: { type: 'string', description: 'only this member' } },
      run(ctx) {
        const days = Number(ctx.args[0])
        if (!Number.isFinite(days)) throw new CliError('BAD_DAYS', 'give the number of days')
        ctx.print('computing')
        ctx.log('note: rates are per day')
        return { days, member: ctx.flags.member ?? null, owed: days * 2 }
      },
    }),
    defineCommand({ name: 'boom', summary: 'Fails', run: () => { throw new Error('exploded') } }),
  ],
})
`

  async function app() {
    const dir = await scaffold(`plugin-app-${stamp}-${++counter}`, [
      '--database',
      'none',
      '--auth',
      'none',
      '--queue',
      'none',
    ])
    await write(dir, 'src/fines-plugin.ts', COMMANDS)
    const source = await read(dir, 'src/app.ts')
    await write(
      dir,
      'src/app.ts',
      `import { fines } from './fines-plugin'\n${source}`.replace(
        /(export const app = createApp\([\s\S]*?\))\n\n/,
        '$1.use(fines())\n\n',
      ),
    )
    return dir
  }

  it('run as tmn <plugin> <command>, with arguments, flags and the CLI answer shape', async () => {
    const dir = await app()
    const r = await run(dir, 'fines', 'total', '5', '--member', 'm-1')
    expect(r).toEqual({ ok: true, data: { days: 5, member: 'm-1', owed: 10 } })
    const human = await tmn(['fines', 'total', '3'], { cwd: dir })
    expect(human.code).toBe(0)
    expect(human.out).toContain('computing')
    expect(human.err).toContain('note: rates are per day')
  }, 60_000)

  it('keeps the error code a command throws with CliError, and reports any other failure', async () => {
    const dir = await app()
    expect((await run(dir, 'fines', 'total', 'many')).error).toMatchObject({
      code: 'BAD_DAYS',
      message: 'give the number of days',
    })
    expect((await run(dir, 'fines', 'boom')).error).toMatchObject({
      code: 'COMMAND_FAILED',
      message: 'exploded',
    })
    const wrong = await tmn(['fines', 'nothing', '--json'], { cwd: dir })
    expect(wrong.code).toBe(2)
    expect(JSON.parse(wrong.out).error.message).toContain('has no command')
  }, 60_000)

  it('have their own --help; tmn --help loads no project code and points to it', async () => {
    const dir = await app()
    const help = await tmn(['--help'], { cwd: dir })
    expect(help.out).not.toContain('fines')
    expect(help.out).toContain("'tmn <name> --help' inside the project")
    const one = await tmn(['fines', '--help'], { cwd: dir })
    expect(one.out).toContain('total')
    expect(one.out).toContain('usage: fines total <days> [--member <id>]')
    expect((await run(dir, 'nonsense')).error.code).toBe('USAGE')
  }, 60_000)

  it('do not stop tmn when the app does not load', async () => {
    const dir = await app()
    await write(dir, 'src/app.ts', "throw new Error('broken')\n")
    const help = await tmn(['--help'], { cwd: dir })
    expect(help.code).toBe(0)
    expect(help.out).not.toContain('fines')
    expect((await run(dir, 'graph')).ok).toBe(true)
  }, 60_000)
})
