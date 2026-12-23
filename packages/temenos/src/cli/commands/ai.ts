import { TEMENOS_VERSION } from '../../version'
import {
  agentsBlock,
  applyBlock,
  applyClaude,
  claudeCopies,
  claudeState,
  detectValues,
  assertInProject,
  discoverPluginSkills,
  linkClaudeSkills,
  mirrorOf,
  readIfExists,
  saveSkillOwners,
  skillOnDisk,
  skillFiles,
  writeAt,
} from '../ai-kit'
import { readLock } from '../codemods'
import { unifiedDiff } from '../diff'
import { CliError } from '../errors'
import type { Command } from '../runner'
import { colorDiff, out, success } from '../ui'

interface Planned {
  path: string
  before: string | undefined
  after: string
}

/** `tmn ai install|update`: put the AI kit of this version into the project, or bring it up to date. */
async function sync(ctx: Parameters<Command['run']>[0]) {
  const sub = ctx.args[0]
  if (sub !== 'install' && sub !== 'update')
    throw new CliError('USAGE', 'say what to do: tmn ai install, or tmn ai update.', 2)
  const project = ctx.project()
  const root = project.root
  const values = await detectValues(root, project.validation, TEMENOS_VERSION)

  const wanted: { path: string; after: string }[] = [
    {
      path: 'AGENTS.md',
      after: applyBlock(
        await readIfExists(`${root}/AGENTS.md`),
        await agentsBlock(values),
        values.appName,
      ),
    },
    { path: 'CLAUDE.md', after: applyClaude(await readIfExists(`${root}/CLAUDE.md`)) },
    ...(await skillFiles()).map((f) => ({ path: f.path, after: f.content })),
  ]
  // a .claude/skills that is a real folder (or cannot be a link) gets copies, so it is part of the plan
  const claude = await claudeState(root)
  if (claude === 'copy')
    wanted.push(...(await claudeCopies()).map((f) => ({ path: f.path, after: f.content })))

  // the skills plugins ship (the lock file says which skills on disk came from a plugin)
  const lock = await readLock(root)
  const found = await discoverPluginSkills(root, lock.skills)
  // a skill is instructions the project's AI agent will follow: one from a package outside
  // `@temenosjs/` (or one that only carries such a name) is installed or changed only with a yes
  // (ADR-198). The lock file is part of the repository and approves nothing: a skill of an outside
  // package is asked about whenever installing it would create a file (a change to a file that
  // exists is shown and asked about below, like every change).
  const outside: typeof found.skills = []
  for (const s of found.skills)
    if (!s.official && !(await skillOnDisk(root, s))) outside.push(s)
  if (outside.length > 0 && !ctx.yes) {
    const packages = [...new Set(outside.map((s) => s.package))].join(', ')
    const agreed =
      ctx.interactive &&
      (await ctx.ask.confirm(
        `Install ${outside.length} skill(s) from ${packages}? Your AI agent will follow what they say.`,
        false,
      ))
    if (!agreed) {
      found.skills = found.skills.filter((s) => !outside.includes(s))
      for (const s of outside)
        found.skipped.push({
          skill: s.name,
          package: s.package,
          reason: 'not an official package: read the skill, then run tmn ai update --yes',
        })
    }
  }
  const pluginFiles = found.skills.flatMap((s) => s.files)
  wanted.push(...pluginFiles.map((f) => ({ path: f.path, after: f.content })))
  if (claude === 'copy')
    wanted.push(...mirrorOf(pluginFiles).map((f) => ({ path: f.path, after: f.content })))
  const owners = Object.fromEntries(found.skills.map((s) => [s.name, s.package]))
  const skills = found.skills.map((s) => s.name)
  for (const s of found.skipped) ctx.log(`skipped skill ${s.skill} of ${s.package}: ${s.reason}`)

  // checked for every file before the first one is written
  for (const w of wanted) assertInProject(root, w.path)
  const plan: Planned[] = []
  for (const w of wanted) plan.push({ ...w, before: await readIfExists(`${root}/${w.path}`) })
  const created = plan.filter((p) => p.before === undefined).map((p) => p.path)
  const updated = plan
    .filter((p) => p.before !== undefined && p.before !== p.after)
    .map((p) => p.path)
  const unchanged = plan.filter((p) => p.before === p.after).map((p) => p.path)

  for (const p of plan.filter((p) => updated.includes(p.path)))
    ctx.print(colorDiff(unifiedDiff(p.path, p.before as string, p.after)))
  if (created.length)
    ctx.print(`${out.bold('New files:')}\n${created.map((c) => `  ${out.green(c)}`).join('\n')}`)

  // new files are safe to write; a change to a file that exists is shown first and needs a yes
  let apply = updated.length === 0 || ctx.yes
  if (!apply && ctx.interactive)
    apply = await ctx.ask.confirm(`\nChange ${updated.length} existing file(s)?`, false)
  const base = { kit: TEMENOS_VERSION, created, updated, unchanged, skills, skipped: found.skipped }
  if (!apply) {
    ctx.print(
      `\n${out.yellow('Nothing was changed.')} Run it again with ${out.cyan('--yes')} to apply.`,
    )
    return { ...base, claude, applied: false }
  }
  for (const p of plan) if (p.before !== p.after) await writeAt(root, p.path, p.after)
  const linked = await linkClaudeSkills(root)
  if (JSON.stringify({ ...lock.skills, ...owners }) !== JSON.stringify(lock.skills))
    await saveSkillOwners(root, { ...lock.skills, ...owners })
  ctx.print(
    success(
      created.length + updated.length === 0
        ? 'The AI kit is up to date.'
        : `AI kit ${sub === 'install' ? 'installed' : 'updated'}: ${created.length} created, ${updated.length} changed.`,
    ),
  )
  return { ...base, claude: linked === 'linked' ? claude : linked, applied: true }
}

export const aiCommand: Command = {
  name: 'ai',
  summary: 'Install or update the AI kit (AGENTS.md and skills)',
  usage: 'ai install|update [--yes] [--json]',
  run: sync,
}
