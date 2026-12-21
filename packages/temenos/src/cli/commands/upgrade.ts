import { existsSync, readFileSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { TEMENOS_VERSION } from '../../version'
import {
  type Codemod,
  codemodsRoot,
  LOCK_FILE,
  loadCodemods,
  lockText,
  projectFiles,
  readLock,
} from '../codemods'
import { unifiedDiff } from '../diff'
import { CliError } from '../errors'
import type { Command, CommandContext } from '../runner'
import { colorDiff, out, steps as stepList, success } from '../ui'

interface Package {
  name: string
  range: string
  /** The installed version, or `undefined` when it is not installed here. */
  installed: string | undefined
}

function installedVersion(root: string, name: string): string | undefined {
  try {
    const file = createRequire(join(root, 'package.json')).resolve(`${name}/package.json`)
    return (JSON.parse(readFileSync(file, 'utf8')) as { version?: string }).version
  } catch {
    return undefined
  }
}

async function temenosPackages(root: string): Promise<Package[]> {
  const file = join(root, 'package.json')
  if (!existsSync(file)) return []
  const pkg = JSON.parse(await readFile(file, 'utf8')) as Record<
    string,
    Record<string, string> | undefined
  >
  const all = { ...pkg.dependencies, ...pkg.devDependencies }
  return Object.entries(all)
    .filter(([name]) => name === 'temenos' || name.startsWith('@temenosjs/'))
    .sort(([a], [b]) => (a === 'temenos' ? -1 : b === 'temenos' ? 1 : a.localeCompare(b)))
    .map(([name, range]) => ({
      name,
      range,
      installed:
        name === 'temenos'
          ? (installedVersion(root, name) ?? TEMENOS_VERSION)
          : installedVersion(root, name),
    }))
}

interface Change {
  file: string
  codemods: string[]
  diff: string
}

/** Runs every pending codemod over every file, in memory; nothing is written. */
async function plan(
  root: string,
  pending: readonly Codemod[],
): Promise<{ changes: Change[]; after: Map<string, string> }> {
  const changes: Change[] = []
  const after = new Map<string, string>()
  for (const file of await projectFiles(root)) {
    const before = await readFile(join(root, file), 'utf8')
    let current = before
    const by: string[] = []
    for (const codemod of pending) {
      if (!codemod.transform) continue
      let next: string | undefined
      try {
        next = codemod.transform(file, current)
      } catch (error) {
        throw new CliError(
          'CODEMOD_FAILED',
          `codemod '${codemod.id}' failed on ${file}: ${error instanceof Error ? error.message : String(error)}. Nothing was changed.`,
        )
      }
      if (typeof next === 'string' && next !== current) {
        current = next
        by.push(codemod.id)
      }
    }
    if (current !== before) {
      changes.push({ file, codemods: by, diff: unifiedDiff(file, before, current) })
      after.set(file, current)
    }
  }
  return { changes, after }
}

interface FoundHint {
  file: string
  line: number
  codemod: string
  since: string
  message: string
}

/**
 * The places the pending codemods point out (ADR-145): code a newer API replaces, or whose behaviour
 * a release changed. Read on the files as they are now; nothing is written.
 */
async function findHints(root: string, pending: readonly Codemod[]): Promise<FoundHint[]> {
  const hinting = pending.filter((c) => c.hints)
  if (hinting.length === 0) return []
  const found: FoundHint[] = []
  for (const file of await projectFiles(root)) {
    const source = await readFile(join(root, file), 'utf8')
    for (const codemod of hinting) {
      let hints: ReturnType<NonNullable<Codemod['hints']>>
      try {
        hints = codemod.hints?.(file, source)
      } catch (error) {
        throw new CliError(
          'CODEMOD_FAILED',
          `codemod '${codemod.id}' failed on ${file}: ${error instanceof Error ? error.message : String(error)}. Nothing was changed.`,
        )
      }
      for (const h of hints ?? [])
        found.push({
          file,
          line: h.line,
          codemod: codemod.id,
          since: codemod.since,
          message: h.message,
        })
    }
  }
  return found
}

function printHints(ctx: CommandContext, hints: readonly FoundHint[]) {
  if (hints.length === 0) return
  ctx.print(
    `\n${out.bold('Worth a look')} ${out.dim('(new APIs and changed behaviour; nothing is changed for these)')}:`,
  )
  for (const h of hints)
    ctx.print(`  ${out.cyan(`${h.file}:${h.line}`)} ${h.message} ${out.dim(`(${h.since})`)}`)
}

async function runCodemods(ctx: CommandContext, pending: readonly Codemod[], lock: string[]) {
  const { root } = ctx.project()
  if (pending.length === 0) {
    ctx.print('No codemods are pending: the code needs no changes for this release.')
    return { pending: [], changes: [], applied: false }
  }
  const { changes, after } = await plan(root, pending)
  const hints = await findHints(root, pending)
  for (const c of pending)
    ctx.print(`${out.bold(`codemod ${c.id}`)} ${out.dim(`(since ${c.since})`)}: ${c.summary}`)
  for (const change of changes) ctx.print(`\n${colorDiff(change.diff.trimEnd())}`)
  ctx.print(
    changes.length
      ? `\n${changes.length} file${changes.length === 1 ? '' : 's'} would change.`
      : '\nNo file needs changing.',
  )
  printHints(ctx, hints)
  const summary = { pending: pending.map((c) => c.id), changes, hints }
  let apply = ctx.yes
  if (!apply && ctx.interactive) apply = await ctx.ask.confirm('\nApply these changes?', false)
  if (!apply) {
    ctx.print(
      `${out.yellow('Nothing was changed.')} Run it again with ${out.cyan('--yes')} to apply.`,
    )
    return { ...summary, applied: false }
  }
  for (const [file, text] of after) await writeFile(join(root, file), text)
  // a codemod that changed nothing is recorded too: it is done for this project
  await writeFile(
    join(root, LOCK_FILE),
    lockText([...lock, ...pending.map((c) => c.id)], (await readLock(root)).skills),
  )
  ctx.print(
    success(
      `Applied ${pending.length} codemod${pending.length === 1 ? '' : 's'}. Now run 'tmn doctor' and your tests.`,
    ),
  )
  return { ...summary, applied: true }
}

export const upgradeCommand: Command = {
  name: 'upgrade',
  summary: 'Show what an upgrade needs, and apply the codemods a release ships',
  usage: 'upgrade [--codemods] [--yes] [--from <folder>]',
  flags: {
    codemods: { type: 'boolean', description: 'apply the pending codemods (shows the diff first)' },
    from: {
      type: 'string',
      description:
        'read codemods from this folder instead of the installed temenos (to try a codemod)',
    },
  },
  async run(ctx) {
    const { root } = ctx.project()
    const folder =
      typeof ctx.flags.from === 'string' ? resolve(ctx.cwd, ctx.flags.from) : codemodsRoot()
    const all = await loadCodemods(folder)
    const lock = await readLock(root)
    const pending = all.filter((c) => !lock.codemods.includes(c.id))
    if (ctx.flags.codemods === true) return runCodemods(ctx, pending, lock.codemods)

    const packages = await temenosPackages(root)
    for (const p of packages)
      ctx.print(
        `${out.bold(p.name)} ${p.installed ?? out.yellow('(not installed)')}  ${out.dim(`(package.json: ${p.range})`)}`,
      )
    if (packages.length === 0) ctx.print('package.json lists no temenos packages.')
    ctx.print(
      pending.length
        ? `\n${pending.length} codemod${pending.length === 1 ? '' : 's'} pending: ${pending.map((c) => c.id).join(', ')}`
        : '\nNo codemods are pending.',
    )
    const hints = await findHints(root, pending)
    printHints(ctx, hints)
    const names = packages.map((p) => p.name).join(' ')
    const steps = [
      ...(names ? [`bun update ${names}`] : []),
      ...(pending.length ? ['tmn upgrade --codemods'] : []),
      'tmn doctor',
      'bun test',
    ]
    ctx.print(`\n${stepList('To upgrade:', steps)}`)
    return {
      packages,
      pending: pending.map((c) => ({ id: c.id, since: c.since, summary: c.summary })),
      hints,
      lock: lock.exists ? LOCK_FILE : null,
      steps,
    }
  },
}
