import { afterAll, describe, expect, it } from 'bun:test'
import { existsSync, lstatSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { GENERATED, read, scaffold, tmn } from './helpers/scaffold'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON
type Json = any
let counter = 0

afterAll(async () => {
  await rm(GENERATED, { recursive: true, force: true })
})

const skill = (name: string, body = 'Use the cache for catalog reads.') =>
  `---\nname: ${name}\ndescription: How to use ${name} in a Temenos app, with the settings that matter in production.\n---\n\n# ${name}\n\n${body}\n`

/** A plugin package "installed" in the app's node_modules, with these skills (folder name -> SKILL.md text). */
async function install(
  dir: string,
  pkg: string,
  skills: Record<string, string>,
  options: { keyword?: boolean; dependency?: boolean } = {},
) {
  const base = join(dir, 'node_modules', pkg)
  await mkdir(base, { recursive: true })
  await writeFile(
    join(base, 'package.json'),
    JSON.stringify({
      name: pkg,
      version: '1.0.0',
      keywords: options.keyword ? ['temenos-plugin'] : [],
    }),
  )
  for (const [name, text] of Object.entries(skills)) {
    await mkdir(join(base, 'skills', name), { recursive: true })
    await writeFile(join(base, 'skills', name, 'SKILL.md'), text)
  }
  if (options.dependency !== false) {
    const file = JSON.parse(await read(dir, 'package.json'))
    file.dependencies[pkg] = '^1'
    await writeFile(join(dir, 'package.json'), JSON.stringify(file, null, 2))
  }
}

const app = (flags: string[] = []) =>
  scaffold(`skills-${++counter}`, [
    '--database',
    'none',
    '--auth',
    'none',
    '--queue',
    'none',
    ...flags,
  ])
const run = async (dir: string, ...args: string[]) =>
  JSON.parse((await tmn([...args, '--json'], { cwd: dir })).out) as Json
const lock = async (dir: string) => JSON.parse(await read(dir, 'temenos.lock.json'))

describe('tmn add installs the skills a plugin ships', () => {
  it('copies every file of the skill, shows it through .claude/skills, and records who owns it', async () => {
    const dir = await app()
    await install(dir, '@temenosjs/redis', { 'redis-cache': skill('redis-cache') })
    await mkdir(join(dir, 'node_modules/@temenosjs/redis/skills/redis-cache/references'), {
      recursive: true,
    })
    await writeFile(
      join(dir, 'node_modules/@temenosjs/redis/skills/redis-cache/references/keys.md'),
      'Keys.\n',
    )
    const r = await run(dir, 'add', 'redis', '--yes', '--no-install')
    expect(r.ok).toBe(true)
    expect(r.data.skills).toEqual(['redis-cache'])
    expect(await read(dir, '.agents/skills/redis-cache/SKILL.md')).toContain('name: redis-cache')
    expect(await read(dir, '.agents/skills/redis-cache/references/keys.md')).toBe('Keys.\n')
    expect(existsSync(join(dir, '.claude/skills/redis-cache/SKILL.md'))).toBe(true) // through the link
    expect((await lock(dir)).skills).toEqual({ 'redis-cache': '@temenosjs/redis' })
    expect((await lock(dir)).codemods).toBeDefined()
  })

  it('a preview installs nothing', async () => {
    const dir = await app()
    await install(dir, '@temenosjs/redis', { 'redis-cache': skill('redis-cache') })
    const r = await run(dir, 'add', 'redis', '--no-install')
    expect(r.data.applied).toBe(false)
    expect(existsSync(join(dir, '.agents/skills/redis-cache'))).toBe(false)
  })

  it('says so when the package is not installed yet, and `tmn ai update` then picks the skill up', async () => {
    const dir = await app()
    const r = await run(dir, 'add', 'redis', '--yes', '--no-install')
    expect(r.data.skills).toEqual([])
    await install(dir, '@temenosjs/redis', { 'redis-cache': skill('redis-cache') })
    // `tmn add redis` changed the stack AGENTS.md names, so this update also changes that file: it needs a yes
    const u = await run(dir, 'ai', 'update', '--yes')
    expect(u.data.created).toContain('.agents/skills/redis-cache/SKILL.md')
    expect(u.data.skills).toEqual(['redis-cache'])
    expect(await read(dir, '.agents/skills/redis-cache/SKILL.md')).toContain('redis-cache')
  })

  it('skips the skills when the project has no AI kit, because it chose none', async () => {
    const dir = await app(['--no-ai'])
    await install(dir, '@temenosjs/redis', { 'redis-cache': skill('redis-cache') })
    const r = await run(dir, 'add', 'redis', '--yes', '--no-install')
    expect(r.data.skills).toEqual([])
    expect(existsSync(join(dir, '.agents'))).toBe(false)
  })

  it('copies into a .claude/skills that is a real folder', async () => {
    const dir = await app(['--no-ai'])
    await mkdir(join(dir, '.claude/skills/mine'), { recursive: true })
    await run(dir, 'ai', 'install')
    await install(dir, '@temenosjs/redis', { 'redis-cache': skill('redis-cache') })
    await run(dir, 'add', 'redis', '--yes', '--no-install')
    expect(lstatSync(join(dir, '.claude/skills')).isSymbolicLink()).toBe(false)
    expect(await read(dir, '.claude/skills/redis-cache/SKILL.md')).toBe(
      await read(dir, '.agents/skills/redis-cache/SKILL.md'),
    )
  })
})

describe('tmn remove takes them away again', () => {
  it('deletes the skills the plugin installed and nothing else', async () => {
    const dir = await app()
    await install(dir, '@temenosjs/redis', { 'redis-cache': skill('redis-cache') })
    await run(dir, 'add', 'redis', '--yes', '--no-install')
    await mkdir(join(dir, '.agents/skills/mine'), { recursive: true })
    await writeFile(join(dir, '.agents/skills/mine/SKILL.md'), 'mine\n')
    const r = await run(dir, 'remove', 'redis', '--yes', '--no-install')
    expect(r.data.removedSkills).toEqual(['redis-cache'])
    expect(existsSync(join(dir, '.agents/skills/redis-cache'))).toBe(false)
    expect(existsSync(join(dir, '.agents/skills/mine/SKILL.md'))).toBe(true)
    expect(existsSync(join(dir, '.agents/skills/temenos-debug/SKILL.md'))).toBe(true)
    expect((await lock(dir)).skills ?? {}).toEqual({})
  })
})

describe('tmn ai update and the plugins in the project', () => {
  it('takes skills from @temenosjs packages and from packages with the temenos-plugin keyword, and from no other', async () => {
    const dir = await app()
    await install(dir, 'temenos-plugin-ledger', { ledger: skill('ledger') }, { keyword: true })
    await install(dir, 'left-pad', { 'left-pad': skill('left-pad') })
    await install(dir, '@temenosjs/stray', { stray: skill('stray') }, { dependency: false })
    const r = await run(dir, 'ai', 'update', '--yes')
    expect(r.data.skills).toEqual(['ledger'])
    expect((await lock(dir)).skills).toEqual({ ledger: 'temenos-plugin-ledger' })
    expect(existsSync(join(dir, '.agents/skills/left-pad'))).toBe(false)
    expect(existsSync(join(dir, '.agents/skills/stray'))).toBe(false)
  })

  it('a skill from a package outside @temenosjs is installed the first time only with a yes (ADR-198)', async () => {
    const dir = await app()
    await install(dir, 'temenos-plugin-ledger', { ledger: skill('ledger') }, { keyword: true })
    const r = await run(dir, 'ai', 'update')
    expect(r.data.skills).toEqual([])
    expect(r.data.skipped).toEqual([
      {
        skill: 'ledger',
        package: 'temenos-plugin-ledger',
        reason: expect.stringContaining('tmn ai update --yes'),
      },
    ])
    expect(existsSync(join(dir, '.agents/skills/ledger'))).toBe(false)
    expect((await lock(dir)).skills ?? {}).toEqual({})
  })

  it('ai install on a new project includes them', async () => {
    const dir = await app(['--no-ai'])
    await install(dir, 'temenos-plugin-ledger', { ledger: skill('ledger') }, { keyword: true })
    const r = await run(dir, 'ai', 'install', '--yes')
    expect(r.data.skills).toEqual(['ledger'])
  })

  it('shows a changed skill and applies it only with --yes', async () => {
    const dir = await app()
    await install(
      dir,
      'temenos-plugin-ledger',
      { ledger: skill('ledger', 'v1') },
      { keyword: true },
    )
    await run(dir, 'ai', 'update', '--yes')
    await install(
      dir,
      'temenos-plugin-ledger',
      { ledger: skill('ledger', 'v2') },
      { keyword: true, dependency: false },
    )
    const preview = await run(dir, 'ai', 'update')
    expect(preview.data.updated).toEqual(['.agents/skills/ledger/SKILL.md'])
    expect(preview.data.applied).toBe(false)
    await run(dir, 'ai', 'update', '--yes')
    expect(await read(dir, '.agents/skills/ledger/SKILL.md')).toContain('v2')
  })

  it('skips, with the reason, a skill that is invalid or whose name is taken', async () => {
    const dir = await app()
    await mkdir(join(dir, '.agents/skills/ledger'), { recursive: true })
    await writeFile(join(dir, '.agents/skills/ledger/SKILL.md'), 'the user wrote this\n')
    await install(
      dir,
      'temenos-plugin-ledger',
      {
        ledger: skill('ledger'), // the user already has a skill by this name
        'temenos-debug': skill('temenos-debug'), // a kit skill
        wrong: skill('other-name'), // the name differs from the folder
        bare: 'no front matter\n',
        fine: skill('fine'),
      },
      { keyword: true },
    )
    const r = await run(dir, 'ai', 'update', '--yes')
    expect(r.data.skills).toEqual(['fine'])
    const why = Object.fromEntries(r.data.skipped.map((s: Json) => [s.skill, s.reason]))
    expect(why.ledger).toMatch(/already exists.*not installed by a plugin/)
    expect(why['temenos-debug']).toMatch(/kit/)
    expect(why.wrong).toMatch(/name.*other-name.*wrong/)
    expect(why.bare).toMatch(/front matter/)
    expect(await read(dir, '.agents/skills/ledger/SKILL.md')).toBe('the user wrote this\n')
    expect(await read(dir, '.agents/skills/temenos-debug/SKILL.md')).toContain(
      'name: temenos-debug',
    )
  })

  it('two plugins with the same skill name: the first keeps it', async () => {
    const dir = await app()
    await install(dir, 'temenos-plugin-a', { shared: skill('shared', 'from a') }, { keyword: true })
    await install(dir, 'temenos-plugin-b', { shared: skill('shared', 'from b') }, { keyword: true })
    const r = await run(dir, 'ai', 'update', '--yes')
    expect(r.data.skills).toEqual(['shared'])
    expect(r.data.skipped[0].reason).toContain('temenos-plugin-a')
    expect(await read(dir, '.agents/skills/shared/SKILL.md')).toContain('from a')
  })
})

describe('tmn plugin check and a new plugin', () => {
  const check = async (dir: string) => run(dir, 'plugin', 'check')
  const checkOf = (r: Json, id: string) =>
    (r.data?.checks ?? r.error.details.checks).find((c: Json) => c.id === id)

  it('a new plugin ships a skill that its own check accepts', async () => {
    const r = await tmn(['new', 'plugin', 'ledger', '--no-git', '--json'], { cwd: GENERATED })
    expect(JSON.parse(r.out).ok).toBe(true)
    const dir = join(GENERATED, 'temenos-plugin-ledger')
    expect(await read(dir, 'skills/ledger/SKILL.md')).toContain('name: ledger')
    expect(JSON.parse(await read(dir, 'package.json')).files).toContain('skills')
    expect(checkOf(await check(dir), 'skills')).toMatchObject({ status: 'ok' })
  })

  it('refuses skills that are not published, are not named like their folder, or have no description', async () => {
    const r = await tmn(['new', 'plugin', 'badge', '--no-git', '--json'], { cwd: GENERATED })
    expect(JSON.parse(r.out).ok).toBe(true)
    const dir = join(GENERATED, 'temenos-plugin-badge')
    const pkg = JSON.parse(await read(dir, 'package.json'))
    pkg.files = ['dist']
    await writeFile(join(dir, 'package.json'), JSON.stringify(pkg))
    await writeFile(
      join(dir, 'skills/badge/SKILL.md'),
      '---\nname: other\ndescription: short\n---\n',
    )
    await mkdir(join(dir, 'skills/empty'), { recursive: true })
    const result = await check(dir)
    const c = checkOf(result, 'skills')
    expect(c.status).toBe('error')
    expect(c.message).toMatch(/'files' must include 'skills'/)
    expect(c.message).toMatch(/skills\/badge.*name.*other/)
    expect(c.message).toMatch(/skills\/badge.*description/)
    expect(c.message).toMatch(/skills\/empty.*SKILL\.md/)
  })

  it('a plugin with no skills folder is fine', async () => {
    const r = await tmn(['new', 'plugin', 'plain', '--no-git', '--json'], { cwd: GENERATED })
    expect(JSON.parse(r.out).ok).toBe(true)
    const dir = join(GENERATED, 'temenos-plugin-plain')
    await rm(join(dir, 'skills'), { recursive: true })
    expect(checkOf(await check(dir), 'skills')).toMatchObject({
      status: 'ok',
      message: expect.stringMatching(/none/),
    })
  })
})
