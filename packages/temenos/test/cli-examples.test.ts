import { describe, expect, it } from 'bun:test'
import { parseArgs } from 'node:util'
import { commands } from '../src/cli/commands'
import { EXAMPLES } from '../src/cli/examples'
import { runCli } from '../src/cli/runner'

// the flags every command takes, as the runner reads them
const GLOBAL = {
  json: { type: 'boolean' },
  yes: { type: 'boolean', short: 'y' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
  cwd: { type: 'string' },
} as const

// what each command takes as its first argument, where it takes a word from a fixed list
const SUBCOMMANDS: Record<string, readonly string[]> = {
  gen: ['module', 'resource', 'job', 'event', 'error', 'guard', 'service', 'infra'],
  db: ['generate', 'migrate', 'seed', 'studio'],
  ai: ['install', 'update'],
  plugin: ['check'],
}

describe('the examples of the built-in commands', () => {
  it('every command has at least one, and no example names a command that does not exist', () => {
    const names = commands.map((c) => c.name)
    expect(Object.keys(EXAMPLES).sort()).toEqual([...names].sort())
    for (const name of names) expect(EXAMPLES[name]?.length).toBeGreaterThan(0)
  })

  it('every example parses with the flags its command declares', () => {
    for (const command of commands) {
      for (const [line, does] of EXAMPLES[command.name] ?? []) {
        expect(does.length).toBeGreaterThan(0)
        const words = line.match(/"[^"]*"|\S+/g) ?? []
        expect(words[0]).toBe(command.name)
        // throws on a flag the command does not take, or a string flag with no value
        const parsed = parseArgs({
          args: words.slice(1),
          options: { ...GLOBAL, ...(command.flags as Record<string, never>) },
          strict: true,
          allowPositionals: true,
        })
        const sub = SUBCOMMANDS[command.name]
        if (sub) expect([...sub]).toContain(String(parsed.positionals[0]))
      }
    }
  })

  it('`tmn <command> --help` prints them after the flags', async () => {
    let out = ''
    const code = await runCli(['gen', '--help'], {
      commands,
      examples: EXAMPLES,
      version: '9.9.9',
      cwd: process.cwd(),
      tty: false,
      stdout: (text) => {
        out += text
      },
      stderr: () => {},
    })
    expect(code).toBe(0)
    expect(out).toContain('Examples:\n  tmn gen resource books\n')
    expect(out.indexOf('Flags:')).toBeLessThan(out.indexOf('Examples:'))
  })
})
