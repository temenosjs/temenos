import { afterAll, describe, expect, it } from 'bun:test'
import { existsSync, readdirSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { commands as builtIn } from '../src/cli/commands'
import * as contracts from '../src/testing/contracts'
import { GENERATED, tmn } from './helpers/scaffold'

// The AI kit is read by agents that believe it. Every command, flag, package, import path and helper it
// names must exist in this release, or an agent builds on a thing that is not there.

const AI = join(import.meta.dir, '../ai')
const REPO = join(import.meta.dir, '../../..')
const SKILLS = [
  'temenos-new-app',
  'temenos-feature',
  'temenos-plugin',
  'temenos-upgrade',
  'temenos-debug',
  'temenos-microservices',
]

const skillPath = (name: string) => join(AI, 'skills', name, 'SKILL.md')
const files = async () =>
  [
    ['AGENTS.app.md', await readFile(join(AI, 'AGENTS.app.md'), 'utf8')],
    ...(await Promise.all(
      SKILLS.map(
        async (n) => [`skills/${n}/SKILL.md`, await readFile(skillPath(n), 'utf8')] as const,
      ),
    )),
  ] as [string, string][]

const pkg = JSON.parse(await readFile(join(import.meta.dir, '../package.json'), 'utf8'))
const GLOBAL_FLAGS = ['json', 'yes', 'cwd', 'help', 'version']
// the official development tools add top-level commands too (ADR-094); a path in a variable, so
// this package's type-check does not follow it into the tool's own sources
const DEVTOOLS = '../../../plugins/devtools/src/index'
const devtools = (
  (await import(DEVTOOLS)) as { default: (o: object) => { commands?: typeof builtIn } }
).default
const REACT_EMAIL = '../../../plugins/react-email/src/index'
const reactEmail = (
  (await import(REACT_EMAIL)) as { default: (o: object) => { commands?: typeof builtIn } }
).default
// `tmn better-auth admin`: a command of an app plugin, under the plugin's name
const BETTER_AUTH = '../../../plugins/better-auth/src/dashboard/command'
const { adminCommand } = (await import(BETTER_AUTH)) as {
  adminCommand: (auth: unknown) => (typeof builtIn)[number]
}
const commands = [
  ...builtIn,
  ...(devtools({}).commands ?? []),
  ...(reactEmail({}).commands ?? []),
  { ...adminCommand({}), name: 'better-auth' },
]
const flagsOf = (name: string) => Object.keys(commands.find((c) => c.name === name)?.flags ?? {})
const allFlags = new Set([...GLOBAL_FLAGS, ...commands.flatMap((c) => Object.keys(c.flags ?? {}))])

/** Every `tmn <command> ...` in the text, cut at the end of its code span, line, `&&`, `;` or `|`. */
function tmnCalls(text: string) {
  const calls: { command: string; flags: string[]; line: string }[] = []
  for (const m of text.matchAll(/(?:\btmn|bunx temenos@latest) ([a-z][a-z-]*)([^`\n]*)/g)) {
    const rest = (m[2] ?? '').split(/&&|;|\||#|·| \(/)[0] ?? ''
    calls.push({
      command: m[1] as string,
      flags: [...rest.matchAll(/--([a-z][a-z-]*)/g)].map((f) => f[1] as string),
      line: m[0],
    })
  }
  return calls
}

describe('the AI kit', () => {
  it('has the five skills, each named like its folder with a description', async () => {
    expect(readdirSync(join(AI, 'skills')).sort()).toEqual([...SKILLS].sort())
    for (const name of SKILLS) {
      const text = await readFile(skillPath(name), 'utf8')
      const front = /^---\nname: (.+)\ndescription: (.+)\n---\n/.exec(text)
      expect(front?.[1], name).toBe(name)
      expect(front?.[2]?.length ?? 0, name).toBeGreaterThan(60)
    }
  })

  it('AGENTS.app.md points at every skill, and every skill file it names exists', async () => {
    const agents = await readFile(join(AI, 'AGENTS.app.md'), 'utf8')
    for (const name of SKILLS) expect(agents).toContain(`.agents/skills/${name}/SKILL.md`)
    for (const m of agents.matchAll(/\.agents\/skills\/([a-z-]+)\/SKILL\.md/g))
      expect(existsSync(skillPath(m[1] as string)), m[0]).toBe(true)
  })

  it('uses only placeholders that tmn new can fill', async () => {
    const agents = await readFile(join(AI, 'AGENTS.app.md'), 'utf8')
    const names = new Set([...agents.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1] as string))
    const known = [
      'appName',
      'temenosVersion',
      'database',
      'auth',
      'queue',
      'cache',
      'mail',
      'validation',
    ]
    for (const n of names) expect(known, `{{${n}}}`).toContain(n)
    for (const n of ['appName', 'temenosVersion']) expect(names.has(n)).toBe(true)
  })

  it('names only tmn commands and flags that exist', async () => {
    const seen = new Set<string>()
    for (const [file, text] of await files()) {
      for (const call of tmnCalls(text)) {
        seen.add(call.command)
        const known = commands.some((c) => c.name === call.command)
        expect(known, `${file}: '${call.line}' is not a tmn command`).toBe(true)
        for (const flag of call.flags)
          expect(
            [...GLOBAL_FLAGS, ...flagsOf(call.command)],
            `${file}: '${call.line}' — no --${flag} on tmn ${call.command}`,
          ).toContain(flag)
      }
      // a flag named on its own in code (`--database`) must belong to some command
      for (const m of text.matchAll(/`--([a-z][a-z-]*)`/g))
        expect([...allFlags], `${file}: --${m[1]}`).toContain(m[1] as string)
    }
    // the kit must actually cover the main commands, or this test is looking at nothing
    for (const c of ['new', 'gen', 'add', 'db', 'doctor', 'routes', 'test', 'upgrade'])
      expect(seen.has(c), c).toBe(true)
  })

  it('names only @temenosjs packages, temenos subpaths and contract suites that exist', async () => {
    const plugins = readdirSync(join(REPO, 'plugins'))
    const subpaths = Object.keys(pkg.exports).map((k) => k.replace(/^\./, 'temenos'))
    const suites = Object.keys(contracts)
    for (const [file, text] of await files()) {
      for (const m of text.matchAll(/@temenosjs\/([a-z0-9-]+)/g))
        expect(plugins, `${file}: @temenosjs/${m[1]}`).toContain(m[1] as string)
      for (const m of text.matchAll(/['`](temenos\/[a-z][a-z/]*)['`]/g))
        expect(subpaths, `${file}: ${m[1]}`).toContain(m[1] as string)
      for (const m of text.matchAll(/\b([a-z]\w*Contract)\(/g))
        expect(suites, `${file}: ${m[1]}()`).toContain(m[1] as string)
      expect(text, file).not.toContain('runContractSuite')
    }
  })

  it('has no placeholder text, and none of the words the project forbids', async () => {
    for (const [file, text] of await files()) {
      expect(text, file).not.toMatch(/TODO|TBD|FIXME|lorem/i)
      expect(text, file).not.toMatch(
        /booking|driving school|\bstudents?\b|instructor|\blessons?\b|\bslots?\b/i,
      )
      expect(text, file).not.toMatch(
        /nestjs|nest\.js|expressjs|express\.js|fastify|\bhono\b|laravel|ruby on rails|django|spring boot/i,
      )
    }
  })

  it('the tmn new line in temenos-new-app really creates the app it describes', async () => {
    const skill = await readFile(skillPath('temenos-new-app'), 'utf8')
    const line = /bunx temenos@latest new <app-name>([\s\S]*?)\n```/.exec(skill)?.[1] ?? ''
    const argv = line.replace(/\\\n/g, ' ').split(/\s+/).filter(Boolean)
    expect(argv).toContain('--database')
    const r = await tmn(['new', 'kit-app', ...argv.filter((a) => a !== '--install'), '--no-git'], {
      cwd: GENERATED,
    })
    expect(r.code, r.out + r.err).toBe(0)
    const data = JSON.parse(r.out).data
    expect(data.answers).toMatchObject({
      database: 'postgres',
      auth: 'better-auth',
      queue: 'pg-boss',
      mail: 'resend',
      validation: 'typebox',
    })
  })

  it('keeps the evaluation (prompt and acceptance tests) out of the published package', () => {
    expect(pkg.files).toContain('ai')
    expect(pkg.files).toContain('!ai/eval')
    expect(existsSync(join(AI, 'eval/PROMPT.md'))).toBe(true)
    expect(existsSync(join(AI, 'eval/acceptance.template.ts'))).toBe(true)
  })
})

afterAll(async () => {
  await rm(GENERATED, { recursive: true, force: true })
})
