import { describe, expect, it } from 'bun:test'
import { runCli } from '../../../packages/temenos/src/cli/runner'
import { mailCommand } from '../src/command'
import reactEmail from '../src/index'
import { app } from './helpers'

async function tmn(dir: string, args: string[]) {
  const out: string[] = []
  const err: string[] = []
  const code = await runCli(args, {
    commands: [mailCommand()],
    version: '0.0.0',
    cwd: dir,
    tty: false,
    stdout: (s) => void out.push(s),
    stderr: (s) => void err.push(s),
  })
  return { code, out: out.join(''), err: err.join('') }
}

describe('tmn mail', () => {
  it('lists the templates', async () => {
    const dir = await app()
    const r = await tmn(dir, ['mail'])
    expect(r.code).toBe(0)
    expect(r.out).toContain('NAME         FILE')
    expect(r.out).toContain('due-soon     src/modules/loans/loans.mail.tsx (DueSoon)')
    expect(r.out).toContain('fine-notice  src/modules/fines/fines.mail.ts (FineNotice)')
  }, 30_000)

  it('renders one to HTML, plain text or JSON', async () => {
    const dir = await app()
    const html = await tmn(dir, [
      'mail',
      'render',
      'fine-notice',
      '--props',
      '{"amount":3,"member":"Ravi"}',
    ])
    expect(html.out.trim()).toBe('<p>Ravi, you owe 3.</p>')
    const text = await tmn(dir, ['mail', 'render', 'due-soon', '--text'])
    expect(text.out).toContain('Please return Dune by')
    const json = JSON.parse((await tmn(dir, ['mail', 'render', 'due-soon', '--json'])).out)
    expect(json.ok).toBe(true)
    expect(json.data.subject).toStartWith('"Dune" is due on')
  }, 30_000)

  it('fails with the reason for bad props, bad JSON and an unknown name', async () => {
    const dir = await app()
    const bad = await tmn(dir, ['mail', 'render', 'fine-notice', '--props', '{"amount":"x"}'])
    expect(bad.code).not.toBe(0)
    expect(bad.err).toContain('do not match its schema')
    const json = await tmn(dir, ['mail', 'render', 'fine-notice', '--props', '{nope'])
    expect(json.code).toBe(2)
    const unknown = await tmn(dir, ['mail', 'render', 'welcome'])
    expect(unknown.err).toContain("no template is named 'welcome'")
  }, 30_000)

  it('is a tmn tool: the default export makes it from the options', () => {
    const tool = reactEmail({ port: 4500 })
    expect(tool.name).toBe('react-email')
    expect(tool.commands?.map((c) => c.name)).toEqual(['mail'])
    expect(typeof tool.dev).toBe('function')
  })
})
