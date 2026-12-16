import { describe, expect, it } from 'bun:test'
import { PassThrough } from 'node:stream'
import { createPrompter } from '../src/cli/prompts'
import { CliError, type Command, runCli } from '../src/cli/runner'
import {
  checkLines,
  colorDiff,
  configureUi,
  out,
  spawnStep,
  table,
  visibleLength,
  wantsColor,
} from '../src/cli/ui'

// biome-ignore lint/suspicious/noControlCharactersInRegex: escape codes are what is stripped
const strip = (text: string) => text.replace(/\x1b\[[\d;]*m/g, '')
const ESC = '\x1b['

const hello: Command = {
  name: 'hello',
  summary: 'Say hello',
  usage: 'hello [name] [--shout]',
  flags: {
    shout: { type: 'boolean', short: 's', description: 'upper case' },
    to: { type: 'string', description: 'who to greet' },
  },
  run(ctx) {
    ctx.print('hello')
  },
}
const fail: Command = {
  name: 'fail',
  summary: 'Always fails',
  run() {
    throw new CliError('NOPE', "it did not work. Run 'tmn doctor'.")
  },
}

async function run(argv: string[], color?: { stdout: boolean; stderr: boolean }) {
  const o: string[] = []
  const e: string[] = []
  const code = await runCli(argv, {
    commands: [hello, fail],
    version: '9.9.9',
    cwd: process.cwd(),
    tty: false,
    examples: { hello: [['hello Ann', 'greets Ann']] },
    ...(color ? { color } : {}),
    stdout: (s) => void o.push(s),
    stderr: (s) => void e.push(s),
  })
  configureUi({ stdout: false, stderr: false, live: false })
  return { code, out: o.join(''), err: e.join('') }
}

describe('wantsColor', () => {
  it('follows the terminal, NO_COLOR, FORCE_COLOR and TERM=dumb', () => {
    expect(wantsColor(true, {})).toBe(true)
    expect(wantsColor(false, {})).toBe(false)
    expect(wantsColor(undefined, {})).toBe(false)
    expect(wantsColor(true, { NO_COLOR: '1' })).toBe(false)
    expect(wantsColor(true, { NO_COLOR: '' })).toBe(true)
    expect(wantsColor(false, { FORCE_COLOR: '1' })).toBe(true)
    expect(wantsColor(true, { FORCE_COLOR: '0' })).toBe(false)
    expect(wantsColor(true, { TERM: 'dumb' })).toBe(false)
    expect(wantsColor(true, { NO_COLOR: '1', FORCE_COLOR: '1' })).toBe(false)
  })
})

describe('tmn output with and without colour', () => {
  it('has no escape codes without colour', async () => {
    for (const argv of [['--help'], ['hello', '--help'], ['fail'], ['nope']]) {
      const r = await run(argv)
      expect(r.out + r.err).not.toContain(ESC)
    }
  })

  it('command help with colour reads the same words as without', async () => {
    const plain = await run(['hello', '--help'])
    const styled = await run(['hello', '--help'], { stdout: true, stderr: true })
    expect(styled.out).toContain(ESC)
    expect(strip(styled.out)).toBe(plain.out)
  })

  it('the command list is grouped, and with colour only adds a title line', async () => {
    const plain = await run(['--help'])
    expect(plain.out.startsWith('Usage: tmn <command>')).toBe(true)
    expect(plain.out).toContain('Commands:\n  hello')
    const styled = await run(['--help'], { stdout: true, stderr: true })
    const [title, ...rest] = strip(styled.out).split('\n')
    expect(title).toContain('tmn 9.9.9')
    expect(rest.slice(1).join('\n')).toBe(plain.out)
  })

  it('--json never gets colour', async () => {
    const r = await run(['fail', '--json'], { stdout: true, stderr: true })
    expect(r.out).not.toContain(ESC)
    expect(JSON.parse(r.out)).toMatchObject({ ok: false, error: { code: 'NOPE' } })
  })

  it('lines flag descriptions up in one column', async () => {
    const { out: text } = await run(['hello', '--help'])
    const lines = text.split('\n').filter((l) => l.startsWith('  -'))
    const columns = lines.map((l) => l.indexOf(l.includes('upper') ? 'upper' : 'who'))
    expect(new Set(columns).size).toBe(1)
  })

  it('errors: plain "error: … (CODE)", or a red mark with the code dimmed', async () => {
    expect((await run(['fail'])).err).toBe("error: it did not work. Run 'tmn doctor'. (NOPE)\n")
    const styled = await run(['fail'], { stdout: true, stderr: true })
    expect(strip(styled.err)).toBe("✗ error it did not work. Run 'tmn doctor'.  NOPE\n")
  })

  it('suggests the closest command for a typo', async () => {
    const r = await run(['helo'])
    expect(r.code).toBe(2)
    expect(r.err).toContain("Did you mean 'tmn hello'?")
    expect((await run(['fial'])).err).toContain("Did you mean 'tmn fail'?")
    expect((await run(['zzzzzz'])).err).not.toContain('Did you mean')
  })
})

describe('ui helpers', () => {
  it('pads tables by what shows on screen, not by escape codes', () => {
    configureUi({ stdout: true })
    const text = table(
      [
        ['METHOD', 'PATH'],
        ['GET', '/books'],
        ['DELETE', '/books/:id'],
      ],
      (cell, column) => (column === 0 ? out.green(cell) : cell),
    )
    configureUi({ stdout: false })
    const rows = strip(text).split('\n')
    expect(rows.map((r) => r.indexOf('/'))).toEqual([-1, 8, 8])
    expect(visibleLength(text.split('\n')[1] ?? '')).toBe('GET     /books'.length)
  })

  it('check lines: the old words without colour, marks and a count with it', () => {
    const checks = [
      { id: 'routes', status: 'ok' as const, message: 'fine' },
      { id: 'app', status: 'error' as const, message: 'did not load\nmissing JWT_SECRET' },
    ]
    expect(checkLines(checks)).toEqual([
      'ok    routes: fine',
      'FAIL  app: did not load',
      '       missing JWT_SECRET',
    ])
    configureUi({ stdout: true })
    const styled = checkLines(checks).map(strip)
    configureUi({ stdout: false })
    expect(styled).toEqual([
      '✓ routes · fine',
      '✗ app · did not load',
      '    missing JWT_SECRET',
      '',
      '1 passed · 1 failed',
    ])
  })

  it('colours a diff only with colour', () => {
    const diff = '--- a\n+++ b\n@@ -1 +1 @@\n-old\n+new'
    expect(colorDiff(diff)).toBe(diff)
    configureUi({ stdout: true })
    const styled = colorDiff(diff)
    configureUi({ stdout: false })
    expect(styled).toContain(`${ESC}32m+new`)
    expect(strip(styled)).toBe(diff)
  })

  it('spawnStep without a live terminal writes "label ..." and returns the exit', async () => {
    const written: string[] = []
    configureUi({ live: false, write: (t) => void written.push(t) })
    expect(await spawnStep('true', ['true'], process.cwd(), { quiet: true })).toBe(true)
    expect(await spawnStep('false', ['false'], process.cwd(), { quiet: true })).toBe(false)
    expect(written).toEqual(['true ...\n', 'false ...\n'])
  })

  it('spawnStep on a live terminal shows a result line and the output of a failure', async () => {
    const written: string[] = []
    configureUi({ live: true, stderr: false, write: (t) => void written.push(t) })
    const ok = await spawnStep(
      'failing step',
      ['sh', '-c', 'echo broken >&2; exit 3'],
      process.cwd(),
    )
    configureUi({ live: false })
    expect(ok).toBe(false)
    const text = written.join('')
    expect(text).toContain('✗ failing step')
    expect(text).toContain('broken')
  })
})

/** A stream that looks like a terminal in raw mode to the prompter. */
function fakeTerminal() {
  const input = new PassThrough() as PassThrough & {
    isTTY: boolean
    raw: boolean
    setRawMode(on: boolean): void
  }
  input.isTTY = true
  input.raw = false
  input.setRawMode = (on) => {
    input.raw = on
  }
  return input
}

describe('prompts with keys', () => {
  it('picks with the arrow keys and Enter, and collapses to the answer', async () => {
    const input = fakeTerminal()
    const written: string[] = []
    const ask = createPrompter(input, (t) => void written.push(t), { keys: true })
    const answer = ask.select(
      'Database?',
      [{ value: 'postgres' }, { value: 'mysql' }, { value: 'sqlite' }],
      'postgres',
    )
    await Bun.sleep(5)
    expect(input.raw).toBe(true)
    input.write('\x1b[B') // down
    input.write('\x1b[B') // down
    input.write('\r')
    expect(await answer).toBe('sqlite')
    expect(input.raw).toBe(false)
    expect(strip(written.join(''))).toContain('✓ Database? · sqlite')
  })

  it('a number moves to that choice; y/n answer a confirm; Ctrl+C cancels', async () => {
    const input = fakeTerminal()
    const ask = createPrompter(input, () => {}, { keys: true })
    const pick = ask.select('Pick?', [{ value: 'a' }, { value: 'b' }], 'a')
    await Bun.sleep(5)
    input.write('2')
    input.write('\r')
    expect(await pick).toBe('b')
    const yes = ask.confirm('\nApply?', false)
    await Bun.sleep(5)
    input.write('y')
    expect(await yes).toBe(true)
    const enter = ask.confirm('Apply?', true)
    await Bun.sleep(5)
    input.write('\r')
    expect(await enter).toBe(true)
    const cancelled = ask.confirm('Apply?', true)
    await Bun.sleep(5)
    input.write('\x03')
    await expect(cancelled).rejects.toMatchObject({ code: 'CANCELLED' })
  })

  it('reads lines when the input is not a terminal, even with keys asked for', async () => {
    const input = new PassThrough()
    const ask = createPrompter(input, () => {}, { keys: true })
    input.end('2\n')
    expect(await ask.select('Pick?', [{ value: 'a' }, { value: 'b' }], 'a')).toBe('b')
    ask.close()
  })
})
