import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineProjectConfig } from '../src/cli'
import { loadProjectConfig } from '../src/cli/config'
import { CliError, type Command, runCli } from '../src/cli/runner'

let root: string
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'temenos-cli-'))
})
afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

/** A project folder with an optional `temenos.config.ts`. */
async function project(name: string, config?: string, sub?: string) {
  const dir = join(root, name)
  await mkdir(join(dir, sub ?? ''), { recursive: true })
  if (config !== undefined) await writeFile(join(dir, 'temenos.config.ts'), config)
  return sub ? join(dir, sub) : dir
}

describe('temenos/cli exports', () => {
  it('are exactly what plugin and project authors may use', async () => {
    const cli = await import('../src/cli')
    expect(Object.keys(cli).sort()).toEqual([
      'CliError',
      'defineCommand',
      'defineProjectConfig',
      'defineTool',
      'describeEnv',
    ])
    const command = { name: 'x', summary: 's', run: () => 1 }
    expect(cli.defineCommand(command)).toBe(command)
    expect(new cli.CliError('CODE', 'message')).toMatchObject({
      code: 'CODE',
      name: 'CliError',
      exitCode: 1,
    })
  })
})

describe('defineProjectConfig()', () => {
  it('returns what it is given, typed', () => {
    const config = defineProjectConfig({ app: './src/main.ts', validation: 'zod' })
    expect(config).toEqual({ app: './src/main.ts', validation: 'zod' })
  })
})

describe('loadProjectConfig()', () => {
  it('finds the file in the folder and fills the defaults', async () => {
    const dir = await project('plain', 'export default {}')
    const loaded = await loadProjectConfig(dir)
    expect(loaded).toEqual({
      root: dir,
      file: join(dir, 'temenos.config.ts'),
      app: join(dir, 'src/app.ts'),
      entry: join(dir, 'src/main.ts'),
      srcDir: join(dir, 'src'),
      validation: 'typebox',
      database: dir,
      tools: [],
      clients: [],
    })
  })

  it('finds it from a folder below, and resolves paths against the config folder', async () => {
    const dir = await project(
      'nested',
      "export default { app: './server/app.ts', srcDir: './server', validation: 'zod' }",
      'src/modules',
    )
    const top = join(root, 'nested')
    const loaded = await loadProjectConfig(dir)
    expect(loaded).toMatchObject({
      root: top,
      app: join(top, 'server/app.ts'),
      srcDir: join(top, 'server'),
      validation: 'zod',
    })
  })

  it('has no project when there is no file (root is the folder asked)', async () => {
    const dir = await project('empty')
    const loaded = await loadProjectConfig(dir)
    expect(loaded.file).toBeUndefined()
    expect(loaded.root).toBe(dir)
    expect(loaded.validation).toBe('typebox')
  })

  it.each([
    ['an unknown key', "export default { vlaidation: 'zod' }", /unknown setting 'vlaidation'/],
    [
      'a wrong validation',
      "export default { validation: 'yup' }",
      /validation.*'typebox' or 'zod'/,
    ],
    ['a non-string app', 'export default { app: 3 }', /app.*string/],
    ['no default export', 'export const x = 1', /export default/],
    ['a list', 'export default []', /object/],
  ])('rejects %s and names the file', async (name, source, message) => {
    const dir = await project(`bad-${name.replace(/\W/g, '')}`, source)
    const error = await loadProjectConfig(dir).catch((e) => e)
    expect(error).toBeInstanceOf(CliError)
    expect(error.code).toBe('CONFIG_INVALID')
    expect(error.message).toContain('temenos.config.ts')
    expect(error.message).toMatch(message)
  })

  it('reports a config that cannot be loaded', async () => {
    const dir = await project('broken', 'export default {')
    const error = await loadProjectConfig(dir).catch((e) => e)
    expect(error).toMatchObject({ code: 'CONFIG_INVALID' })
  })
})

describe('runCli()', () => {
  const hello: Command = {
    name: 'hello',
    summary: 'Say hello',
    usage: 'hello [name] [--shout]',
    flags: { shout: { type: 'boolean', description: 'Upper case' } },
    async run(ctx) {
      const name = ctx.args[0] ?? 'world'
      const text = ctx.flags.shout ? name.toUpperCase() : name
      ctx.print(`hello ${text}`)
      return { greeting: text }
    },
  }
  const fail: Command = {
    name: 'fail',
    summary: 'Always fails',
    async run() {
      throw new CliError('NOPE', 'it did not work')
    },
  }
  const crash: Command = {
    name: 'crash',
    summary: 'Throws a plain error',
    async run() {
      throw new Error('boom')
    },
  }
  const ask: Command = {
    name: 'ask',
    summary: 'Needs the project',
    async run(ctx) {
      return { interactive: ctx.interactive, yes: ctx.yes, root: ctx.project().root }
    },
  }
  const commands = [hello, fail, crash, ask]

  async function run(argv: string[], cwd?: string, extra: { tty?: boolean } = {}) {
    const out: string[] = []
    const err: string[] = []
    const code = await runCli(argv, {
      commands,
      version: '9.9.9',
      cwd: cwd ?? root,
      tty: extra.tty ?? false,
      stdout: (s) => void out.push(s),
      stderr: (s) => void err.push(s),
    })
    return { code, out: out.join(''), err: err.join('') }
  }

  it('runs a command and prints its text on stdout', async () => {
    const r = await run(['hello', 'Ann'])
    expect(r).toEqual({ code: 0, out: 'hello Ann\n', err: '' })
  })

  it('passes flags, and the flag may come before or after the arguments', async () => {
    expect((await run(['hello', '--shout', 'ann'])).out).toBe('hello ANN\n')
    expect((await run(['hello', 'ann', '--shout'])).out).toBe('hello ANN\n')
  })

  it('--json prints one object with the returned data and nothing else on stdout', async () => {
    const r = await run(['hello', 'ann', '--json'])
    expect(r.code).toBe(0)
    expect(JSON.parse(r.out)).toEqual({ ok: true, data: { greeting: 'ann' } })
    expect(r.out.trim().split('\n')).toHaveLength(1)
  })

  it('a CliError is exit 1, text on stderr; with --json it is an error object on stdout', async () => {
    const human = await run(['fail'])
    expect(human).toEqual({ code: 1, out: '', err: 'error: it did not work (NOPE)\n' })
    const json = await run(['fail', '--json'])
    expect(json.code).toBe(1)
    expect(JSON.parse(json.out)).toEqual({
      ok: false,
      error: { code: 'NOPE', message: 'it did not work' },
    })
    expect(json.err).toBe('')
  })

  it('an unexpected error is INTERNAL, without a stack in --json', async () => {
    const r = await run(['crash', '--json'])
    expect(r.code).toBe(1)
    expect(JSON.parse(r.out)).toEqual({ ok: false, error: { code: 'INTERNAL', message: 'boom' } })
  })

  it('an unknown command is a usage error (exit 2) that lists the commands', async () => {
    const r = await run(['nope'])
    expect(r.code).toBe(2)
    expect(r.err).toContain("unknown command 'nope'")
    expect(r.err).toContain('hello')
    const json = await run(['nope', '--json'])
    expect(JSON.parse(json.out)).toMatchObject({ ok: false, error: { code: 'USAGE' } })
  })

  it('an unknown flag is a usage error naming the flag', async () => {
    const r = await run(['hello', '--loud', '--json'])
    expect(r.code).toBe(2)
    expect(JSON.parse(r.out).error.message).toContain('--loud')
  })

  it('--help and no arguments print the commands; `<command> --help` prints its usage', async () => {
    const top = await run(['--help'])
    expect(top.code).toBe(0)
    expect(top.out).toContain('hello')
    expect(top.out).toContain('Say hello')
    expect(top.out).toContain('--json')
    expect((await run([])).out).toBe(top.out)
    const one = await run(['hello', '--help'])
    expect(one.out).toContain('hello [name] [--shout]')
    expect(one.out).toContain('--shout')
  })

  it('--version prints the version', async () => {
    expect(await run(['--version'])).toEqual({ code: 0, out: '9.9.9\n', err: '' })
    expect(JSON.parse((await run(['--version', '--json'])).out)).toEqual({
      ok: true,
      data: { version: '9.9.9' },
    })
  })

  it('--cwd moves the project lookup; a command that needs a project says so when none is found', async () => {
    const dir = await project('with-config', 'export default {}')
    const found = await run(['ask', '--json', '--cwd', dir])
    expect(JSON.parse(found.out).data.root).toBe(dir)
    const none = await run(['ask', '--json'], await project('without-config'))
    expect(none.code).toBe(1)
    expect(JSON.parse(none.out).error.code).toBe('NO_PROJECT')
    expect(JSON.parse(none.out).error.message).toContain('temenos.config.ts')
  })

  it('a broken config is reported as CONFIG_INVALID, even for commands that need no project', async () => {
    const dir = await project('broken-run', 'export default { nope: 1 }')
    const r = await run(['hello', '--json', '--cwd', dir])
    expect(JSON.parse(r.out).error.code).toBe('CONFIG_INVALID')
  })

  it('interactive only on a terminal, without --json and without --yes', async () => {
    const dir = await project('tty', 'export default {}')
    const data = async (argv: string[], tty: boolean) =>
      JSON.parse((await run([...argv, '--cwd', dir, '--json'], undefined, { tty })).out).data
    // --json turns prompts off, so this is false whatever the terminal says
    expect((await data(['ask'], true)).interactive).toBe(false)
    const human = await run(['ask', '--cwd', dir], undefined, { tty: true })
    expect(human.code).toBe(0)
    expect((await data(['ask', '--yes'], true)).yes).toBe(true)
    expect((await data(['ask', '-y'], true)).yes).toBe(true)
  })

  it('exports the interactive flag to commands', async () => {
    const dir = await project('tty2', 'export default {}')
    const seen: boolean[] = []
    const probe: Command = {
      name: 'probe',
      summary: 'x',
      async run(ctx) {
        seen.push(ctx.interactive)
      },
    }
    const go = (argv: string[], tty: boolean) =>
      runCli(argv, {
        commands: [probe],
        version: '1',
        cwd: dir,
        tty,
        stdout: () => {},
        stderr: () => {},
      })
    await go(['probe'], true)
    await go(['probe'], false)
    await go(['probe', '--yes'], true)
    await go(['probe', '--json'], true)
    expect(seen).toEqual([true, false, false, false])
  })
})

describe('the tmn executable', () => {
  it('runs from a real process: --version, --help and a usage error exit code', async () => {
    const bin = join(import.meta.dir, '../src/cli/bin.ts')
    const run = (...args: string[]) =>
      Bun.spawn(['bun', bin, ...args], { stdout: 'pipe', stderr: 'pipe', cwd: root })
    const version = run('--version', '--json')
    expect(JSON.parse(await new Response(version.stdout).text()).data.version).toMatch(/^\d+\.\d+/)
    expect(await version.exited).toBe(0)
    const help = run('--help')
    expect(await new Response(help.stdout).text()).toContain('Usage: tmn')
    expect(await help.exited).toBe(0)
    const bad = run('nothing-like-this')
    expect(await bad.exited).toBe(2)
  })
})
