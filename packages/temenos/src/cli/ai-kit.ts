import { existsSync } from 'node:fs'
import { lstat, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { LOCK_FILE, lockText, readLock } from './codemods'
import { readDialect } from './dialect'
import { CliError } from './errors'
import { renderTemplate, type TemplateFile } from './templates'
import { installedPackage, installRoots, isInside, realPathOf, staysInside } from './trust'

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
    if (!staysInside(root, CLAUDE_SKILLS)) return 'copy'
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
  let pkg: { name?: unknown; dependencies?: Record<string, string> } = {}
  try {
    pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) ?? {}
  } catch {
    // a project without a readable package.json still gets a kit
  }
  // the name becomes the title of AGENTS.md: a package name, never free text
  const named = typeof pkg.name === 'string' && PACKAGE_NAME.test(pkg.name) ? pkg.name : undefined
  const has = (name: string) => name in (pkg.dependencies ?? {})
  const pick = (options: readonly string[]) => options.find((o) => has(`@temenosjs/${o}`)) ?? 'none'
  return {
    appName: named ?? (basename(root).replace(/[^A-Za-z0-9._-]/g, '-') || 'app'),
    temenosVersion,
    database: has('@temenosjs/drizzle') ? (readDialect(root) ?? 'postgres') : 'none',
    auth: pick(['better-auth', 'jwt', 'oauth', 'api-keys']),
    queue: pick(['pg-boss', 'bullmq']),
    cache: has('@temenosjs/redis') ? 'redis' : has('@temenosjs/memcached') ? 'memcached' : 'none',
    mail: pick(['resend', 'sendgrid', 'ses', 'postmark', 'mailgun', 'brevo', 'smtp']),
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

/** A package name as npm allows it (with an optional scope). */
export const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/

/**
 * Refuses a file of the kit that would land outside the project: `path` itself or a folder on the
 * way is a link that leaves it. Links inside the project (`.claude/skills`) are fine.
 */
export function assertInProject(root: string, path: string): void {
  if (!staysInside(root, path))
    throw new CliError(
      'OUTSIDE_PROJECT',
      `${path} is a link (or is below one) that leaves the project: tmn does not write or delete there. Replace the link with a real file or folder.`,
    )
}

export async function writeAt(root: string, path: string, content: string) {
  assertInProject(root, path)
  const file = join(root, path)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, content)
}

// ---------------------------------------------------------------------------------- skills from plugins

export interface PluginSkill {
  name: string
  /** The package that ships it. */
  package: string
  /** True when the package is an official plugin (see `isOfficial`); skills of others ask first. */
  official: boolean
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

/** A version a registry resolves (a range, a tag), optionally of the workspace: not an alias, file, link, git or URL. */
const PLAIN_SPEC = /^(?:workspace:)?[A-Za-z0-9.^~<>=|*+ -]+$/
const OFFICIAL = /^@temenosjs\/[a-z0-9][a-z0-9-]*$/

/**
 * True when the dependency `dep` (written as `spec` in the project's `package.json`, installed in
 * `dir`) is an official plugin: the name is `@temenosjs/<name>`, the version is a plain range or a
 * workspace reference, the installed package calls itself by that very name, and it sits in the
 * project (or its workspace), links resolved.
 */
function isOfficial(root: string, dep: string, spec: unknown, dir: string, name: unknown): boolean {
  if (!OFFICIAL.test(dep) || typeof spec !== 'string' || !PLAIN_SPEC.test(spec)) return false
  if (name !== dep) return false
  const outer = installRoots(root).at(-1) as string
  return isInside(realPathOf(outer), realPathOf(dir))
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
  let pkg: { dependencies?: Record<string, unknown>; devDependencies?: Record<string, unknown> }
  try {
    pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) ?? {}
  } catch {
    return { skills: [], skipped: [] }
  }
  const specs: Record<string, unknown> = { ...pkg.dependencies, ...pkg.devDependencies }
  const kit = new Set((await skillFiles()).map((f) => f.path.split('/')[2]))
  const skills: PluginSkill[] = []
  const skipped: SkippedSkill[] = []
  const taken = new Map<string, string>()
  for (const dep of Object.keys(specs).sort()) {
    if (only && dep !== only) continue
    // a dependency is a package name, never a path; it is looked for in the project's own
    // node_modules (or its workspace's), not in the folders above
    if (!PACKAGE_NAME.test(dep)) continue
    const dir = installedPackage(root, dep)
    if (!dir) continue
    let info: { name?: unknown; keywords?: unknown }
    try {
      info = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) ?? {}
    } catch {
      continue
    }
    const official = isOfficial(root, dep, specs[dep], dir, info.name)
    const keyword = Array.isArray(info.keywords) && info.keywords.includes('temenos-plugin')
    if (!dep.startsWith('@temenosjs/') && !keyword) continue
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
          official,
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

/**
 * True when every file of the skill is in the project already: installing it creates nothing, and a
 * changed file is shown and asked about like any change to an existing file.
 */
export async function skillOnDisk(root: string, skill: PluginSkill): Promise<boolean> {
  for (const file of skill.files) {
    if (!staysInside(root, file.path)) return false
    if ((await readIfExists(join(root, file.path))) === undefined) return false
  }
  return true
}

/** Records which package owns which skills in `temenos.lock.json`, keeping the codemods already there. */
export async function saveSkillOwners(root: string, skills: Record<string, string>) {
  const lock = await readLock(root)
  assertInProject(root, LOCK_FILE)
  await writeFile(join(root, LOCK_FILE), lockText(lock.codemods, skills))
}

/**
 * Installs the skills of plugins into a project that has the kit (used by `tmn add`, after the package is
 * installed). Overwrites the skills the same package installed before; leaves everything else alone.
 */
export async function installPluginSkills(root: string, only: string) {
  if (!hasKit(root)) return { installed: [] as string[], skipped: [] as SkippedSkill[] }
  const lock = await readLock(root)
  const found = await discoverPluginSkills(root, lock.skills, only)
  const skipped = found.skipped
  // `tmn add` asks nothing: it installs the skills of the official package it has just added
  const skills = found.skills.filter((s) => s.official)
  for (const s of found.skills.filter((s) => !s.official))
    skipped.push({
      skill: s.name,
      package: s.package,
      reason: `what is installed as ${s.package} is not the official package: read the skill, then run tmn ai update`,
    })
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

/**
 * What `tmn add` and `tmn remove` check before they change any file: the lock file reads, and the
 * skills folder is in the project. A fault found later would leave half a change behind.
 */
export async function checkSkillsState(root: string): Promise<void> {
  await readLock(root)
  if (hasKit(root)) assertInProject(root, SKILLS_DIR)
}

/** Deletes the skills a package installed (used by `tmn remove`). Returns their names. */
export async function removePluginSkills(root: string, pkg: string): Promise<string[]> {
  const lock = await readLock(root)
  const names = Object.entries(lock.skills)
    .filter(([, owner]) => owner === pkg)
    .map(([name]) => name)
    .sort()
  if (names.length === 0) return []
  // a skills folder that is a link out of the project is not followed: nothing outside is deleted
  assertInProject(root, SKILLS_DIR)
  for (const name of names) {
    await rm(join(root, SKILLS_DIR, name), { recursive: true, force: true })
    // a real .claude/skills folder holds copies; through a link there is nothing more to delete
    if ((await claudeState(root)) === 'copy' && staysInside(root, CLAUDE_SKILLS))
      await rm(join(root, CLAUDE_SKILLS, name), { recursive: true, force: true })
  }
  const rest = Object.fromEntries(Object.entries(lock.skills).filter(([, owner]) => owner !== pkg))
  await saveSkillOwners(root, rest)
  return names
}
