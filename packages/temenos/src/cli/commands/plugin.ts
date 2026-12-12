import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { skillProblems } from '../ai-kit'
import { CliError } from '../errors'
import { camel, pascal, title } from '../gen/names'
import { inspectApp } from '../inspect/worker'
import type { Command, CommandContext } from '../runner'
import { readTemplate, templatesRoot } from '../templates'

const NAME = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/
const RANGE = '^0'

async function git(cmd: string[], cwd: string): Promise<boolean> {
  try {
    const child = Bun.spawn(cmd, { cwd, stdout: 'ignore', stderr: 'ignore' })
    return (await child.exited) === 0
  } catch {
    return false
  }
}

/** `tmn new plugin <name>`: a publishable plugin package in `temenos-plugin-<name>/`. */
export async function newPlugin(ctx: CommandContext, name: string | undefined) {
  if (!name) throw new CliError('USAGE', "name the plugin: 'tmn new plugin razorpay'.", 2)
  if (!NAME.test(name))
    throw new CliError(
      'USAGE',
      `'${name}' is not a usable plugin name: lower-case letters, digits and '-', starting with a letter (for example 'razorpay' or 'pg-boss').`,
      2,
    )
  const dir = resolve(ctx.cwd, `temenos-plugin-${name}`)
  if (existsSync(dir) && (await readdir(dir)).length > 0)
    throw new CliError('DIRECTORY_NOT_EMPTY', `${dir} already exists and is not empty.`)
  const values = {
    name,
    camel: camel(name),
    Pascal: pascal(name),
    title: title(name),
    range: RANGE,
  }
  const files = (await readTemplate(join(templatesRoot(), 'plugin'), values)).map((f) => ({
    ...f,
    // the template files of the module are called plugin.*; the real ones carry the plugin's name
    path: f.path
      .replace(/^src\/plugin\./, `src/${name}.`)
      .replace(/^skills\/plugin\//, `skills/${name}/`),
  }))
  for (const file of files) {
    const target = join(dir, file.path)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, file.content)
  }
  const where = relative(ctx.cwd, dir)
  let repository = false
  if (
    ctx.flags['no-git'] !== true &&
    !(await git(['git', 'rev-parse', '--is-inside-work-tree'], dir))
  )
    repository = await git(['git', 'init', '-q'], dir)
  let installed = false
  if (ctx.flags.install === true) {
    ctx.log('bun install ...')
    installed = await git(['bun', 'install'], dir)
    if (!installed)
      ctx.log('bun install failed: the plugin is created, run it again from the folder.')
  }
  const nextSteps = [
    `cd ${where}`,
    ...(installed ? [] : ['bun install']),
    'bun test',
    'bunx tmn plugin check',
  ]
  ctx.print(`Created the ${name} plugin in ${where} (${files.length} files).`)
  ctx.print(`\nNext:\n${nextSteps.map((s) => `  ${s}`).join('\n')}`)
  return { name, dir, files: files.map((f) => f.path), git: repository, installed, nextSteps }
}

// ------------------------------------------------------------ tmn plugin check

type Status = 'ok' | 'warn' | 'error' | 'skipped'
interface Check {
  id: string
  status: Status
  message: string
}

interface Declared {
  export: string
  name: string
  temenos: string | null
  provides: string[]
  env: { name: string; secret: boolean }[]
  options: string[]
  commands: { name: string; summary: string }[]
  events: string[]
}

const verdict = (id: string, problems: string[], ok: string, level: Status = 'error'): Check =>
  problems.length
    ? { id, status: level, message: problems.join('\n') }
    : { id, status: 'ok', message: ok }

function packageChecks(pkg: Record<string, unknown>): Check[] {
  const problems: string[] = []
  const keywords = (pkg.keywords as string[] | undefined) ?? []
  if (!keywords.includes('temenos-plugin'))
    problems.push("keywords must include 'temenos-plugin' so the plugin can be found")
  const peers = (pkg.peerDependencies as Record<string, string> | undefined) ?? {}
  for (const need of ['temenos', 'elysia'])
    if (!peers[need])
      problems.push(
        `peerDependencies must list '${need}': the app brings it, the plugin must not install a second copy`,
      )
  const deps = { ...(pkg.dependencies as object | undefined) } as Record<string, string>
  for (const name of ['temenos', 'elysia'])
    if (deps[name]) problems.push(`'${name}' is in dependencies: move it to peerDependencies`)
  const exported = ((pkg.exports as Record<string, Record<string, string>> | undefined) ?? {})['.']
  if (!(exported?.import && exported.types))
    problems.push("exports['.'] needs 'import' and 'types' (the built files in dist/)")
  if (pkg.type !== 'module') problems.push("'type' must be 'module'")
  if (!((pkg.files as string[] | undefined) ?? []).includes('dist'))
    problems.push("'files' must include 'dist'")
  return [
    verdict(
      'package-json',
      problems,
      'keywords, peer dependencies, exports and files are in place',
    ),
  ]
}

/** The `skills/` folder, when the plugin ships one: each skill valid, and the folder published. */
async function skillChecks(dir: string, pkg: Record<string, unknown>): Promise<Check> {
  const base = join(dir, 'skills')
  if (!existsSync(base))
    return {
      id: 'skills',
      status: 'ok',
      message: 'none shipped (optional: skills/<name>/SKILL.md)',
    }
  const problems: string[] = []
  if (!((pkg.files as string[] | undefined) ?? []).includes('skills'))
    problems.push("'files' must include 'skills', or npm leaves the skills out of the package")
  const folders = (await readdir(base, { withFileTypes: true })).filter((e) => e.isDirectory())
  for (const entry of folders)
    for (const problem of skillProblems(
      entry.name,
      await readFile(join(base, entry.name, 'SKILL.md'), 'utf8').catch(() => undefined),
    ))
      problems.push(`skills/${entry.name}: ${problem}`)
  if (folders.length === 0) problems.push('skills/ has no skill folders in it')
  return verdict(
    'skills',
    problems,
    `${folders.map((f) => f.name).join(', ')}: valid and published`,
  )
}

/** `tmn plugin check [dir]`: is this folder a well-formed Temenos plugin package? */
async function checkPlugin(ctx: CommandContext) {
  const dir = resolve(ctx.cwd, ctx.args[1] ?? '.')
  const packageFile = join(dir, 'package.json')
  if (!existsSync(packageFile))
    throw new CliError(
      'NO_PACKAGE',
      `no package.json in ${dir}. Run this inside a plugin folder (see 'tmn new plugin').`,
    )
  const pkg = JSON.parse(await readFile(packageFile, 'utf8')) as Record<string, unknown>
  const checks: Check[] = [...packageChecks(pkg), await skillChecks(dir, pkg)]

  const entry = join(dir, 'src', 'index.ts')
  let declared: Declared[] = []
  if (!existsSync(entry)) {
    checks.push({
      id: 'definition',
      status: 'error',
      message: 'src/index.ts does not exist: the plugin is exported from there',
    })
  } else {
    try {
      declared = (await inspectApp<{ plugins: Declared[] }>(dir, entry, 'plugin')).plugins
      if (declared.length === 0)
        checks.push({
          id: 'definition',
          status: 'error',
          message: 'src/index.ts exports no definePlugin(...) result',
        })
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      checks.push({
        id: 'definition',
        status: 'error',
        message: `src/index.ts did not load: ${text}${/Cannot find|not found/i.test(text) ? ' (run bun install?)' : ''}`,
      })
    }
  }

  const peer = (pkg.peerDependencies as Record<string, string> | undefined)?.temenos
  const problems: string[] = []
  const warnings: string[] = []
  for (const plugin of declared) {
    if (plugin.temenos === null)
      problems.push(
        `${plugin.name}: declare the Temenos versions it works with, temenos: '${RANGE}', so a mismatch is caught at startup`,
      )
    else if (peer && plugin.temenos !== peer)
      warnings.push(
        `${plugin.name}: definePlugin says temenos '${plugin.temenos}' but peerDependencies says '${peer}'`,
      )
    for (const e of plugin.env)
      if (/(KEY|SECRET|TOKEN|PASSWORD)/.test(e.name) && !e.secret)
        warnings.push(
          `${plugin.name}: ${e.name} looks like a secret: mark it t.String({ secret: true }) so it is never logged`,
        )
    const seen = new Set<string>()
    for (const c of plugin.commands) {
      if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(c.name))
        problems.push(`${plugin.name}: command '${c.name}' must be lower-case words joined by '-'`)
      if (seen.has(c.name)) problems.push(`${plugin.name}: command '${c.name}' is defined twice`)
      seen.add(c.name)
      if (!c.summary)
        warnings.push(
          `${plugin.name}: command '${c.name}' has no summary for 'tmn ${plugin.name} --help'`,
        )
    }
  }
  if (declared.length > 0) {
    checks.push(
      verdict(
        'definition',
        problems,
        `${declared.map((p) => p.name).join(', ')}: name, temenos range and commands are valid`,
      ),
    )
    if (warnings.length)
      checks.push({ id: 'definition-advice', status: 'warn', message: warnings.join('\n') })
    const name = declared[0]?.name as string
    const packageName = String(pkg.name ?? '')
    checks.push(
      packageName.endsWith(name)
        ? {
            id: 'package-name',
            status: 'ok',
            message: `${packageName} carries the plugin name '${name}'`,
          }
        : {
            id: 'package-name',
            status: 'warn',
            message: `the package is '${packageName}' but the plugin is '${name}': name them alike (temenos-plugin-${name}) so users find it`,
          },
    )
    const files = [
      `${name}.schema.ts`,
      `${name}.service.ts`,
      `${name}.routes.ts`,
      `${name}.test.ts`,
    ]
    const missing = files.filter((f) => !existsSync(join(dir, 'src', f)))
    checks.push(
      verdict(
        'plugin-files',
        missing.map(
          (f) =>
            `src/${f} is missing (a plugin has the same four files as a module, plus src/index.ts)`,
        ),
        'schema, service, routes and test files are in place',
      ),
    )
  }
  const mark = { ok: 'ok   ', warn: 'warn ', error: 'FAIL ', skipped: 'skip ' } as const
  for (const c of checks) {
    const [first, ...rest] = c.message.split('\n')
    ctx.print(`${mark[c.status]} ${c.id}: ${first}`)
    for (const line of rest) ctx.print(`       ${line}`)
  }
  const failed = checks.filter((c) => c.status === 'error')
  if (failed.length)
    throw new CliError(
      'PLUGIN_CHECK_FAILED',
      `${failed.length} check${failed.length === 1 ? '' : 's'} failed: ${failed.map((c) => c.id).join(', ')}.`,
      1,
      { checks },
    )
  return { plugin: basename(dir), checks }
}

export const pluginCommand: Command = {
  name: 'plugin',
  summary: 'Plugin authoring: check that a folder is a well-formed Temenos plugin',
  usage: 'plugin check [dir]',
  async run(ctx) {
    if (ctx.args[0] === 'check') return checkPlugin(ctx)
    throw new CliError(
      'USAGE',
      "use 'tmn plugin check [dir]'. To create a plugin: 'tmn new plugin <name>'.",
      2,
    )
  },
}
