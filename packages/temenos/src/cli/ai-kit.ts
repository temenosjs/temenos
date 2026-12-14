import { existsSync } from 'node:fs'
import { lstat, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { LOCK_FILE, lockText, readLock } from './codemods'
import { readDialect } from './dialect'
import { CliError } from './errors'
import { renderTemplate, type TemplateFile } from './templates'

/** What the AGENTS.md of a project says about it. */
export interface KitValues {
  appName: string
  temenosVersion: string
  database: string
  auth: string
  queue: string
  cache: string
  mail: string
  validation: string
}

export const KIT_BEGIN =
  '<!-- temenos:begin (managed by `tmn ai update`; put your own notes outside this block) -->'
export const KIT_END = '<!-- temenos:end -->'

const SKILLS_DIR = '.agents/skills'
const CLAUDE_SKILLS = '.claude/skills'

/** The folder with the kit that ships in the package (`ai/`). */
export function kitRoot(): string {
  let dir = import.meta.dir
  for (;;) {
    if (existsSync(join(dir, 'package.json')) && existsSync(join(dir, 'ai/AGENTS.app.md')))
      return join(dir, 'ai')
    const parent = dirname(dir)
    if (parent === dir) throw new CliError('INTERNAL', 'the ai folder of temenos was not found')
    dir = parent
  }
}

/** The managed part of AGENTS.md: the template without its title line, with the stack filled in. */
export async function agentsBlock(values: KitValues): Promise<string> {
  const source = await readFile(join(kitRoot(), 'AGENTS.app.md'), 'utf8')
  const body = renderTemplate(source, values as unknown as Record<string, string>, 'AGENTS.app.md')
    .replace(/^# .*\n+/, '')
    .trimEnd()
  return `${KIT_BEGIN}\n${body}\n${KIT_END}`
}

/** AGENTS.md after the kit is applied: the block replaced, added at the end, or the whole new file. */
export function applyBlock(existing: string | undefined, block: string, title: string): string {
  if (existing === undefined) return `# ${title}\n\n${block}\n`
  const start = existing.indexOf('<!-- temenos:begin')
  const end = existing.indexOf(KIT_END)
  if (start >= 0 && end > start)
    return existing.slice(0, start) + block + existing.slice(end + KIT_END.length)
  return `${existing.trimEnd()}\n\n${block}\n`
}

/** CLAUDE.md after the kit is applied: it must pull in AGENTS.md. */
export function applyClaude(existing: string | undefined): string {
  if (existing === undefined) return '@AGENTS.md\n'
  if (/^@AGENTS\.md\s*$/m.test(existing)) return existing
  return `${existing.trimEnd()}\n\n@AGENTS.md\n`
}

/** The skills of the kit, as files of `.agents/skills`. */
export async function skillFiles(): Promise<TemplateFile[]> {
  const root = join(kitRoot(), 'skills')
  const files: TemplateFile[] = []
  for (const name of (await readdir(root)).sort())
    files.push({
      path: `${SKILLS_DIR}/${name}/SKILL.md`,
      content: await readFile(join(root, name, 'SKILL.md'), 'utf8'),
    })
  return files
}

/** Every file of the kit for a project that has none of it yet. */
export async function newKitFiles(values: KitValues): Promise<TemplateFile[]> {
  return [
    {
      path: 'AGENTS.md',
      content: applyBlock(undefined, await agentsBlock(values), values.appName),
    },
    { path: 'CLAUDE.md', content: applyClaude(undefined) },
    ...(await skillFiles()),
  ]
}

export type ClaudeLink = 'symlink' | 'copy' | 'linked'

/** What `.claude/skills` is now: already a link, a real folder to copy into, or free (to become a link). */
export async function claudeState(root: string): Promise<'linked' | 'copy' | 'symlink'> {
  const info = await lstat(join(root, CLAUDE_SKILLS)).catch(() => undefined)
  if (info?.isSymbolicLink()) return 'linked'
  return info ? 'copy' : 'symlink'
}

/**
 * Makes `.claude/skills` show the skills of `.agents/skills`: a relative symlink when the path is free.
 * Returns `'copy'` when it must be a real folder (one already is, or links are not allowed), in
 * which case the caller copies each skill into it.
 */
export async function linkClaudeSkills(root: string): Promise<ClaudeLink> {
  const state = await claudeState(root)
  if (state !== 'symlink') return state
  try {
    const target = join(root, CLAUDE_SKILLS)
    await mkdir(dirname(target), { recursive: true })
    await symlink('../.agents/skills', target, 'dir')
    return 'symlink'
  } catch {
    return 'copy'
  }
}

/** The copies of the skills for a `.claude/skills` that is a real folder. */
export async function claudeCopies(): Promise<TemplateFile[]> {
  return (await skillFiles()).map((f) => ({
    path: f.path.replace(SKILLS_DIR, CLAUDE_SKILLS),
    content: f.content,
  }))
}

/** The stack of an existing project, read from its `package.json` and `temenos.config.ts`. */
export async function detectValues(
  root: string,
  validation: string,
  temenosVersion: string,
): Promise<KitValues> {
  let pkg: { name?: string; dependencies?: Record<string, string> } = {}
  try {
    pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  } catch {
    // a project without a readable package.json still gets a kit
  }
  const has = (name: string) => name in (pkg.dependencies ?? {})
  const pick = (options: readonly string[]) => options.find((o) => has(`@temenosjs/${o}`)) ?? 'none'
  return {
    appName: pkg.name ?? basename(root),
    temenosVersion,
    database: has('@temenosjs/drizzle') ? (readDialect(root) ?? 'postgres') : 'none',
    auth: pick(['better-auth', 'jwt', 'oauth', 'api-keys']),
    queue: pick(['pg-boss', 'bullmq']),
    cache: has('@temenosjs/redis') ? 'redis' : has('@temenosjs/memcached') ? 'memcached' : 'none',
    mail: has('@temenosjs/resend') ? 'resend' : has('@temenosjs/smtp') ? 'smtp' : 'none',
    validation,
  }
}

export async function readIfExists(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8')
  } catch {
    return undefined
  }
}

export async function writeAt(root: string, path: string, content: string) {
  const file = join(root, path)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, content)
}

// ---------------------------------------------------------------------------------- skills from plugins

export interface PluginSkill {
  name: string
  /** The package that ships it. */
  package: string
  /** Every file of the skill folder, as a path under `.agents/skills`. */
  files: TemplateFile[]
}

export interface SkippedSkill {
  skill: string
  package: string
  reason: string
}

/** The `name` and `description` of a SKILL.md front matter, or `undefined` when it has none. */
export function parseSkill(text: string): { name: string; description: string } | undefined {
  const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1]
  if (head === undefined) return undefined
  const field = (key: string) =>
    new RegExp(`^${key}:\\s*(.+?)\\s*$`, 'm').exec(head)?.[1]?.replace(/^["']|["']$/g, '') ?? ''
  return { name: field('name'), description: field('description') }
}

/** The ways a skill folder of a plugin is wrong, as sentences; none when it is fine. */
export function skillProblems(folder: string, text: string | undefined): string[] {
  if (text === undefined) return ['it has no SKILL.md']
  const front = parseSkill(text)
  if (!front) return ['SKILL.md has no front matter (--- name: ... description: ... ---)']
  const problems: string[] = []
  if (!/^[a-z][a-z0-9-]*$/.test(folder))
    problems.push(`the folder name must be lower-case words joined by '-'`)
  if (front.name !== folder)
    problems.push(
      `the name in SKILL.md is '${front.name}' but the folder is '${folder}': they must match`,
    )
  if (front.description.length < 30)
    problems.push('the description must say in a sentence what the skill is for and when to use it')
  return problems
}

async function filesOf(dir: string, prefix: string): Promise<TemplateFile[]> {
  const out: TemplateFile[] = []
  for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const path = `${prefix}/${entry.name}`
    if (entry.isDirectory()) out.push(...(await filesOf(join(dir, entry.name), path)))
    else if (entry.isFile())
      out.push({ path, content: await readFile(join(dir, entry.name), 'utf8') })
  }
  return out
}

/** The folder of an installed package, looked for in `node_modules` here and in every folder above. */
function packageDir(root: string, name: string): string | undefined {
  let dir = root
  for (;;) {
    const candidate = join(dir, 'node_modules', name)
    if (existsSync(join(candidate, 'package.json'))) return candidate
    const parent = dirname(dir)
    if (parent === dir) return undefined
    dir = parent
  }
}

/** True when the project has the AI kit (its owner did not pass `--no-ai`). */
export const hasKit = (root: string) =>
  existsSync(join(root, SKILLS_DIR)) || existsSync(join(root, 'AGENTS.md'))

/**
 * The skills shipped by the plugins a project depends on: `@temenosjs/*` packages and packages with the
 * `temenos-plugin` keyword, each with `skills/<name>/SKILL.md`. A skill that is invalid, or whose name
 * belongs to the kit, to another plugin or to the user, is returned in `skipped` with the reason.
 * `owners` says which skills already on disk came from a plugin (the lock file's record).
 */
export async function discoverPluginSkills(
  root: string,
  owners: Readonly<Record<string, string>>,
  only?: string,
): Promise<{ skills: PluginSkill[]; skipped: SkippedSkill[] }> {
  let pkg: { dependencies?: object; devDependencies?: object } = {}
  try {
    pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  } catch {
    return { skills: [], skipped: [] }
  }
  const kit = new Set((await skillFiles()).map((f) => f.path.split('/')[2]))
  const skills: PluginSkill[] = []
  const skipped: SkippedSkill[] = []
  const taken = new Map<string, string>()
  for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).sort()) {
    if (only && dep !== only) continue
    const dir = packageDir(root, dep)
    if (!dir) continue
    const info = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as {
      keywords?: string[]
    }
    if (!dep.startsWith('@temenosjs/') && !info.keywords?.includes('temenos-plugin')) continue
    const base = join(dir, 'skills')
    if (!existsSync(base)) continue
    for (const entry of (await readdir(base, { withFileTypes: true })).filter((e) =>
      e.isDirectory(),
    )) {
      const name = entry.name
      const skip = (reason: string) => skipped.push({ skill: name, package: dep, reason })
      const text = await readIfExists(join(base, name, 'SKILL.md'))
      const problems = skillProblems(name, text)
      if (problems.length) skip(problems.join('; '))
      else if (kit.has(name)) skip("the name is one of the kit's own skills")
      else if (taken.has(name)) skip(`'${taken.get(name)}' ships a skill with this name already`)
      else if (existsSync(join(root, SKILLS_DIR, name)) && owners[name] !== dep)
        skip(`${SKILLS_DIR}/${name} already exists and was not installed by a plugin`)
      else {
        taken.set(name, dep)
        skills.push({
          name,
          package: dep,
          files: await filesOf(join(base, name), `${SKILLS_DIR}/${name}`),
        })
      }
    }
  }
  return { skills, skipped }
}

/** `.claude/skills` copies of files, for a project where it is a real folder. */
export const mirrorOf = (files: readonly TemplateFile[]): TemplateFile[] =>
  files.map((f) => ({ path: f.path.replace(SKILLS_DIR, CLAUDE_SKILLS), content: f.content }))

/** Records which package owns which skills in `temenos.lock.json`, keeping the codemods already there. */
export async function saveSkillOwners(root: string, skills: Record<string, string>) {
  const lock = await readLock(root)
  await writeFile(join(root, LOCK_FILE), lockText(lock.codemods, skills))
}

/**
 * Installs the skills of plugins into a project that has the kit (used by `tmn add`, after the package is
 * installed). Overwrites the skills the same package installed before; leaves everything else alone.
 */
export async function installPluginSkills(root: string, only: string) {
  if (!hasKit(root)) return { installed: [] as string[], skipped: [] as SkippedSkill[] }
  const lock = await readLock(root)
  const { skills, skipped } = await discoverPluginSkills(root, lock.skills, only)
  if (skills.length === 0) return { installed: [], skipped }
  const copy = (await claudeState(root)) === 'copy'
  for (const s of skills)
    for (const f of copy ? [...s.files, ...mirrorOf(s.files)] : s.files)
      await writeAt(root, f.path, f.content)
  await saveSkillOwners(root, {
    ...lock.skills,
    ...Object.fromEntries(skills.map((s) => [s.name, s.package])),
  })
  return { installed: skills.map((s) => s.name), skipped }
}

/** Deletes the skills a package installed (used by `tmn remove`). Returns their names. */
export async function removePluginSkills(root: string, pkg: string): Promise<string[]> {
  const lock = await readLock(root)
  const names = Object.entries(lock.skills)
    .filter(([, owner]) => owner === pkg)
    .map(([name]) => name)
    .sort()
  if (names.length === 0) return []
  for (const name of names) {
    await rm(join(root, SKILLS_DIR, name), { recursive: true, force: true })
    // a real .claude/skills folder holds copies; through a link there is nothing more to delete
    if ((await claudeState(root)) === 'copy')
      await rm(join(root, CLAUDE_SKILLS, name), { recursive: true, force: true })
  }
  const rest = Object.fromEntries(Object.entries(lock.skills).filter(([, owner]) => owner !== pkg))
  await saveSkillOwners(root, rest)
  return names
}
