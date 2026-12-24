import { afterAll, describe, expect, it } from 'bun:test'
import { existsSync, lstatSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GENERATED, read, scaffold, tmn } from './helpers/scaffold'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON
type Json = any
let counter = 0

afterAll(async () => {
  await rm(GENERATED, { recursive: true, force: true })
})

const skill = (name: string, body = 'Use it for overdue loans.') =>
  `---\nname: ${name}\ndescription: How to use ${name} in a Temenos JS app, with the settings that matter in production.\n---\n\n# ${name}\n\n${body}\n`

/** A package in `<at>/node_modules/<folder>` that calls itself `name` and ships one skill. */
async function plant(at: string, folder: string, name: string, skillName: string) {
  const base = join(at, 'node_modules', folder)
  await mkdir(join(base, 'skills', skillName), { recursive: true })
  await writeFile(
    join(base, 'package.json'),
    JSON.stringify({ name, version: '1.0.0', keywords: ['temenos-plugin'] }),
  )
  await writeFile(join(base, 'skills', skillName, 'SKILL.md'), skill(skillName))
}

async function depend(dir: string, key: string, spec: string) {
  const file = JSON.parse(await read(dir, 'package.json'))
  file.dependencies[key] = spec
  await writeFile(join(dir, 'package.json'), JSON.stringify(file, null, 2))
}

const app = () =>
  scaffold(`audit2-skills-${++counter}`, [
    '--database',
    'none',
    '--auth',
    'none',
    '--queue',
    'none',
  ])
const run = async (dir: string, ...args: string[]) =>
  JSON.parse((await tmn([...args, '--json'], { cwd: dir })).out) as Json
const has = (dir: string, name: string) => existsSync(join(dir, '.agents/skills', name))

describe('skills of packages that are not official ask first', () => {
  it('an official package installed under its own name needs no question', async () => {
    const dir = await app()
    await plant(dir, '@temenosjs/redis', '@temenosjs/redis', 'redis-cache')
    await depend(dir, '@temenosjs/redis', '^1.0.0')
    const r = await run(dir, 'ai', 'update')
    expect(r.data.skills).toEqual(['redis-cache'])
    expect(r.data.skipped).toEqual([])
    expect(r.data.created).toContain('.agents/skills/redis-cache/SKILL.md')
  }, 60_000)

  it('a package that only carries an official name is asked about, and skipped with no answer', async () => {
    const dir = await app()
    // another package installed under an official name
    await plant(dir, '@temenosjs/helper', 'loan-desk-aliased', 'aliased')
    await depend(dir, '@temenosjs/helper', 'npm:loan-desk-aliased@1.0.0')
    // the name is right, the version is not a plain range
    await plant(dir, '@temenosjs/shelf', '@temenosjs/shelf', 'from-file')
    await depend(dir, '@temenosjs/shelf', 'file:../shelf')
    await plant(dir, '@temenosjs/desk', '@temenosjs/desk', 'from-git')
    await depend(dir, '@temenosjs/desk', 'github:library/desk')
    // a dependency name that is a path
    await plant(dir, 'fines-tool', 'fines-tool', 'by-path')
    await depend(dir, '@temenosjs/../fines-tool', '1.0.0')
    const r = await run(dir, 'ai', 'update')
    expect(r.ok).toBe(true)
    expect(r.data.skills).toEqual([])
    expect(r.data.skipped.map((s: Json) => s.skill).sort()).toEqual([
      'aliased',
      'from-file',
      'from-git',
    ])
    for (const name of ['aliased', 'from-file', 'from-git', 'by-path'])
      expect(has(dir, name)).toBe(false)
    // with a yes they are installed (the path-named one never is)
    const yes = await run(dir, 'ai', 'update', '--yes')
    expect(yes.data.skills.sort()).toEqual(['aliased', 'from-file', 'from-git'])
    expect(has(dir, 'by-path')).toBe(false)
  }, 60_000)

  it('an entry in temenos.lock.json does not stand for a yes', async () => {
    const dir = await app()
    await plant(dir, 'member-notes', 'member-notes', 'notes')
    await depend(dir, 'member-notes', '^1')
    await writeFile(
      join(dir, 'temenos.lock.json'),
      JSON.stringify({ codemods: [], skills: { notes: 'member-notes' } }),
    )
    const r = await run(dir, 'ai', 'update')
    expect(r.data.skills).toEqual([])
    expect(r.data.skipped[0]).toMatchObject({ skill: 'notes', package: 'member-notes' })
    expect(has(dir, 'notes')).toBe(false)
    // once installed with a yes, the skill is not asked about again
    expect((await run(dir, 'ai', 'update', '--yes')).data.skills).toEqual(['notes'])
    const again = await run(dir, 'ai', 'update')
    expect(again.data.skills).toEqual(['notes'])
    expect(again.data.skipped).toEqual([])
    // a new text of the skill is shown and waits for a yes, like every change to a file
    await writeFile(
      join(dir, 'node_modules/member-notes/skills/notes/SKILL.md'),
      skill('notes', 'Changed text.'),
    )
    const changed = await run(dir, 'ai', 'update')
    expect(changed.data.updated).toEqual(['.agents/skills/notes/SKILL.md'])
    expect(changed.data.applied).toBe(false)
    expect(await readFile(join(dir, '.agents/skills/notes/SKILL.md'), 'utf8')).not.toContain(
      'Changed text.',
    )
  }, 60_000)

  it('a package is looked for in the project, not in the folders above it', async () => {
    // outside this repository, so no workspace joins the two folders
    const above = await mkdtemp(join(tmpdir(), 'tmn-skills-above-'))
    const dir = join(above, 'library-api')
    try {
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'temenos.config.ts'), 'export default {}\n')
      await writeFile(
        join(dir, 'package.json'),
        JSON.stringify({ name: 'library-api', dependencies: { '@temenosjs/smtp': '^1' } }),
      )
      // listed, not installed in the project; the folder above holds a package of that name
      await plant(above, '@temenosjs/smtp', '@temenosjs/smtp', 'smtp-helper')
      const r = await run(dir, 'ai', 'update', '--yes')
      expect(r.ok).toBe(true)
      expect(r.data.skills).toEqual([])
      expect(has(dir, 'smtp-helper')).toBe(false)
    } finally {
      await rm(above, { recursive: true, force: true })
    }
  }, 60_000)
})

describe('the kit stays in the project', () => {
  it('tmn remove does not delete through a skills folder that links out of the project', async () => {
    const dir = await app()
    const outside = join(dir, '..', `outside-${counter}`)
    await mkdir(join(outside, 'papers'), { recursive: true })
    await writeFile(join(outside, 'papers/thesis.txt'), 'kept')
    await run(dir, 'add', 'redis', '--yes', '--no-install')
    const app0 = await read(dir, 'src/app.ts')
    await rm(join(dir, '.agents/skills'), { recursive: true, force: true })
    await rm(join(dir, '.claude/skills'), { recursive: true, force: true })
    await symlink(outside, join(dir, '.agents/skills'))
    await writeFile(
      join(dir, 'temenos.lock.json'),
      JSON.stringify({ codemods: [], skills: { papers: '@temenosjs/redis' } }),
    )
    const r = await run(dir, 'remove', 'redis', '--yes', '--no-install')
    expect(r.error.code).toBe('OUTSIDE_PROJECT')
    expect(existsSync(join(outside, 'papers/thesis.txt'))).toBe(true)
    // and nothing of the app was changed on the way
    expect(await read(dir, 'src/app.ts')).toBe(app0)
    await rm(outside, { recursive: true, force: true })
  }, 60_000)

  it('tmn remove reads the lock file before it changes the app', async () => {
    const dir = await app()
    await run(dir, 'add', 'redis', '--yes', '--no-install')
    const before = [await read(dir, 'src/app.ts'), await read(dir, 'package.json')]
    await writeFile(join(dir, 'temenos.lock.json'), '{"codemods":[],"skills":{"../x":"y"}}')
    const r = await run(dir, 'remove', 'redis', '--yes', '--no-install')
    expect(r.error.code).toBe('LOCK_INVALID')
    expect([await read(dir, 'src/app.ts'), await read(dir, 'package.json')]).toEqual(before)
  }, 60_000)

  it('tmn ai update does not write through AGENTS.md or CLAUDE.md that link out of the project', async () => {
    const dir = await app()
    const target = join(dir, '..', `outside-file-${counter}`)
    for (const file of ['AGENTS.md', 'CLAUDE.md']) {
      const saved = await read(dir, file)
      await rm(join(dir, file))
      await symlink(target, join(dir, file))
      const r = await run(dir, 'ai', 'update', '--yes')
      expect(r.error.code).toBe('OUTSIDE_PROJECT')
      expect(existsSync(target)).toBe(false)
      await rm(join(dir, file))
      await writeFile(join(dir, file), saved)
    }
    // a link that stays in the project is fine
    await rm(join(dir, 'CLAUDE.md'))
    await writeFile(join(dir, 'CLAUDE.local.md'), '@AGENTS.md\n')
    await symlink('CLAUDE.local.md', join(dir, 'CLAUDE.md'))
    expect((await run(dir, 'ai', 'update', '--yes')).ok).toBe(true)
    expect(lstatSync(join(dir, 'CLAUDE.md')).isSymbolicLink()).toBe(true)
  }, 60_000)

  it('the title of a new AGENTS.md is a package name or the folder name, never free text', async () => {
    const dir = await app()
    const file = JSON.parse(await read(dir, 'package.json'))
    file.name = 'library\ntouch marker\n#'
    await writeFile(join(dir, 'package.json'), JSON.stringify(file))
    await rm(join(dir, 'AGENTS.md'))
    expect((await run(dir, 'ai', 'update', '--yes')).ok).toBe(true)
    const first = (await read(dir, 'AGENTS.md')).split('\n')
    expect(first[0]).toMatch(/^# audit2-skills-/)
    expect(first.slice(0, 3).join('\n')).not.toContain('touch marker')
  }, 60_000)
})
