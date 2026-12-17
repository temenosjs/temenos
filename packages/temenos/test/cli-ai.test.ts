import { afterAll, describe, expect, it } from 'bun:test'
import { existsSync, lstatSync, readdirSync, readlinkSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { GENERATED, read, scaffold, tmn } from './helpers/scaffold'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON
type Json = any
let counter = 0

afterAll(async () => {
  await rm(GENERATED, { recursive: true, force: true })
})

const SKILLS = [
  'temenos-debug',
  'temenos-feature',
  'temenos-microservices',
  'temenos-new-app',
  'temenos-plugin',
  'temenos-upgrade',
]
const app = (flags: string[] = []) =>
  scaffold(`ai-${++counter}`, ['--database', 'none', '--auth', 'none', '--queue', 'none', ...flags])
const run = async (dir: string, ...args: string[]) =>
  JSON.parse((await tmn([...args, '--json'], { cwd: dir })).out) as Json
const skillsIn = (dir: string, where: string) => readdirSync(join(dir, where)).sort()

describe('tmn new installs the kit', () => {
  it('writes AGENTS.md filled in, CLAUDE.md, the five skills and the .claude/skills link', async () => {
    const dir = await app()
    const agents = await read(dir, 'AGENTS.md')
    expect(agents.startsWith(`# ai-${counter}\n`)).toBe(true)
    expect(agents).toContain('<!-- temenos:begin')
    expect(agents).toContain('<!-- temenos:end -->')
    expect(agents).toContain('database none')
    expect(agents).not.toContain('{{')
    expect(await read(dir, 'CLAUDE.md')).toBe('@AGENTS.md\n')
    expect(skillsIn(dir, '.agents/skills')).toEqual(SKILLS)
    expect(lstatSync(join(dir, '.claude/skills')).isSymbolicLink()).toBe(true)
    expect(readlinkSync(join(dir, '.claude/skills'))).toBe('../.agents/skills')
    expect(existsSync(join(dir, '.claude/skills/temenos-new-app/SKILL.md'))).toBe(true)
  })

  it('--no-ai writes none of it', async () => {
    const dir = await app(['--no-ai'])
    for (const p of ['AGENTS.md', 'CLAUDE.md', '.agents', '.claude'])
      expect(existsSync(join(dir, p))).toBe(false)
  })

  it('names the stack the answers chose', async () => {
    const dir = await scaffold(`ai-${++counter}`, [
      '--auth',
      'jwt',
      '--queue',
      'bullmq',
      '--mail',
      'resend',
    ])
    const agents = await read(dir, 'AGENTS.md')
    expect(agents).toContain(
      'database postgres · auth jwt · queue bullmq · cache none · mail resend · validation typebox',
    )
  })

  it('lists the kit files in the --json answer', async () => {
    const r = JSON.parse(
      (await tmn(['new', `ai-${++counter}`, '--no-git', '--json', '--yes'], { cwd: GENERATED }))
        .out,
    )
    expect(r.data.files).toContain('AGENTS.md')
    expect(r.data.files).toContain('.agents/skills/temenos-debug/SKILL.md')
  })
})

describe('tmn ai install / update', () => {
  it('on a project without the kit, creates it with no question', async () => {
    const dir = await app(['--no-ai'])
    const r = await run(dir, 'ai', 'install')
    expect(r.ok).toBe(true)
    expect(r.data.applied).toBe(true)
    expect(r.data.created).toContain('AGENTS.md')
    expect(r.data.updated).toEqual([])
    expect(skillsIn(dir, '.agents/skills')).toEqual(SKILLS)
    expect(lstatSync(join(dir, '.claude/skills')).isSymbolicLink()).toBe(true)
  })

  it('does nothing the second time, and update is the same operation', async () => {
    const dir = await app()
    for (const sub of ['install', 'update']) {
      const r = await run(dir, 'ai', sub)
      expect(r.data).toMatchObject({ created: [], updated: [], applied: true })
      expect(r.data.unchanged.length).toBeGreaterThan(6)
    }
  })

  it('shows what an update would change and applies nothing without --yes', async () => {
    const dir = await app()
    const skill = join(dir, '.agents/skills/temenos-debug/SKILL.md')
    await writeFile(skill, 'old text\n')
    const before = await read(dir, '.agents/skills/temenos-debug/SKILL.md')
    const preview = await run(dir, 'ai', 'update')
    expect(preview.data.applied).toBe(false)
    expect(preview.data.updated).toEqual(['.agents/skills/temenos-debug/SKILL.md'])
    expect(await read(dir, '.agents/skills/temenos-debug/SKILL.md')).toBe(before)
    const human = await tmn(['ai', 'update'], { cwd: dir })
    expect(human.out).toContain('-old text')
    expect(human.out).toContain('Nothing was changed')
    const done = await run(dir, 'ai', 'update', '--yes')
    expect(done.data.applied).toBe(true)
    expect(await read(dir, '.agents/skills/temenos-debug/SKILL.md')).toContain(
      'name: temenos-debug',
    )
  })

  it("refreshes only the managed block of AGENTS.md and keeps the user's own notes", async () => {
    const dir = await app()
    const agents = await read(dir, 'AGENTS.md')
    const stale = agents.replace('database none', 'database postgres')
    await writeFile(
      join(dir, 'AGENTS.md'),
      `${stale.replace(/^# .*\n/, '# My library API\n\nTeam rule: no friday deploys.\n')}\n## Mine\nKeep me.\n`,
    )
    const r = await run(dir, 'ai', 'update', '--yes')
    expect(r.data.updated).toEqual(['AGENTS.md'])
    const now = await read(dir, 'AGENTS.md')
    expect(now).toContain('# My library API')
    expect(now).toContain('Team rule: no friday deploys.')
    expect(now).toContain('## Mine\nKeep me.')
    expect(now).toContain('database none')
    expect(now.match(/temenos:begin/g)).toHaveLength(1)
  })

  it('adds the block to an AGENTS.md that has none, instead of replacing the file', async () => {
    const dir = await app(['--no-ai'])
    await writeFile(join(dir, 'AGENTS.md'), '# Rules\n\nUse tabs.\n')
    expect((await run(dir, 'ai', 'install')).data.applied).toBe(false) // an existing file changes: needs a yes
    await run(dir, 'ai', 'install', '--yes')
    const text = await read(dir, 'AGENTS.md')
    expect(text.startsWith('# Rules\n\nUse tabs.\n')).toBe(true)
    expect(text).toContain('<!-- temenos:begin')
  })

  it('adds @AGENTS.md to a CLAUDE.md that lacks it, and leaves one that has it', async () => {
    const dir = await app(['--no-ai'])
    await writeFile(join(dir, 'CLAUDE.md'), 'Be brief.\n')
    await run(dir, 'ai', 'install', '--yes')
    expect(await read(dir, 'CLAUDE.md')).toBe('Be brief.\n\n@AGENTS.md\n')
    expect((await run(dir, 'ai', 'update')).data.updated).toEqual([])
  })

  it('copies the skills into a .claude/skills that is a real folder, keeping the skills already there', async () => {
    const dir = await app(['--no-ai'])
    await mkdir(join(dir, '.claude/skills/mine'), { recursive: true })
    await writeFile(join(dir, '.claude/skills/mine/SKILL.md'), 'mine\n')
    const r = await run(dir, 'ai', 'install')
    expect(r.data.claude).toBe('copy')
    expect(lstatSync(join(dir, '.claude/skills')).isSymbolicLink()).toBe(false)
    expect(skillsIn(dir, '.claude/skills')).toEqual(['mine', ...SKILLS].sort())
    expect(await read(dir, '.claude/skills/temenos-plugin/SKILL.md')).toBe(
      await read(dir, '.agents/skills/temenos-plugin/SKILL.md'),
    )
  })

  it('learns the stack from the project, and needs a project', async () => {
    const dir = await scaffold(`ai-${++counter}`, ['--auth', 'jwt', '--no-ai'])
    await run(dir, 'ai', 'install')
    expect(await read(dir, 'AGENTS.md')).toContain('auth jwt')
    const outside = await tmn(['ai', 'install', '--json'], { cwd: GENERATED })
    expect(JSON.parse(outside.out).error.code).toBe('NO_PROJECT')
  })

  it('wants a subcommand it knows', async () => {
    const dir = await app()
    const none = await tmn(['ai', '--json'], { cwd: dir })
    expect(none.code).toBe(2)
    expect(JSON.parse(none.out).error.code).toBe('USAGE')
    expect((await run(dir, 'ai', 'remove')).error.code).toBe('USAGE')
  })
})
