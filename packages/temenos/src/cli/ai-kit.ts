import { existsSync } from 'node:fs'
import { lstat, mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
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
  const pick = (options: readonly string[]) => options.find((o) => has(`@temenos/${o}`)) ?? 'none'
  return {
    appName: pkg.name ?? basename(root),
    temenosVersion,
    database: has('@temenos/drizzle') ? 'postgres' : 'none',
    auth: pick(['better-auth', 'jwt']),
    queue: pick(['pg-boss', 'bullmq']),
    cache: has('@temenos/redis') ? 'redis' : 'none',
    mail: has('@temenos/resend') ? 'resend' : 'none',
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
