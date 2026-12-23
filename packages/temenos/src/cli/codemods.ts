import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { CliError } from './errors'

/** A place in a file where a newer API could replace the project's own code, or needs a look. */
export interface Hint {
  /** 1-based. */
  line: number
  message: string
}

/**
 * A change a release makes to the code of projects that use it (a renamed function, a moved import),
 * or a pointer to a new API that does what the project's code does by hand (ADR-145).
 * Shipped as `codemods/<id>.ts` in the `temenos` package: a default export of this shape, with
 * `transform`, `hints` or both. It must be safe to run on a project that is already up to date
 * (return `undefined` or the same text).
 */
export interface Codemod {
  /** The file name without `.ts`: lower-case words joined by `-`. Recorded in `temenos.lock.json`. */
  id: string
  /** The release that needs it (`'0.4.0'`): codemods run in this order. */
  since: string
  /** One line for the preview. */
  summary: string
  /** The new text of a `.ts` file, or `undefined` when it has nothing to change. */
  transform?(file: string, source: string): string | undefined
  /**
   * The places in a `.ts` file to point out, without changing it: code a newer API replaces, or code
   * whose behaviour the release changed. `tmn upgrade` lists them while the codemod is pending.
   */
  hints?(file: string, source: string): Hint[] | undefined
}

export const LOCK_FILE = 'temenos.lock.json'

/** The folder of codemods that ships in this package. */
export function codemodsRoot(): string {
  let dir = import.meta.dir
  for (;;) {
    if (existsSync(join(dir, 'package.json'))) return join(dir, 'codemods')
    const parent = dirname(dir)
    if (parent === dir) throw new CliError('INTERNAL', 'the package.json of temenos was not found')
    dir = parent
  }
}

/**
 * Reads every codemod of a folder, in the order they run. An unreadable or malformed one is an error.
 * A file whose name starts with `_` is shared code for the codemods, not a codemod.
 */
export async function loadCodemods(folder: string): Promise<Codemod[]> {
  if (!existsSync(folder)) return []
  const found: Codemod[] = []
  for (const name of (await readdir(folder))
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts') && !f.startsWith('_'))
    .sort()) {
    const id = name.slice(0, -3)
    const where = `codemod '${id}'`
    let loaded: { default?: Partial<Codemod> }
    try {
      loaded = (await import(pathToFileURL(join(folder, name)).href)) as typeof loaded
    } catch (error) {
      throw new CliError(
        'CODEMOD_INVALID',
        `${where} does not load: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    const c = loaded.default
    if (
      !c ||
      c.id !== id ||
      typeof c.since !== 'string' ||
      !/^\d+\.\d+\.\d+/.test(c.since) ||
      !c.summary ||
      (c.transform !== undefined && typeof c.transform !== 'function') ||
      (c.hints !== undefined && typeof c.hints !== 'function') ||
      (c.transform === undefined && c.hints === undefined)
    )
      throw new CliError(
        'CODEMOD_INVALID',
        `${where} must export default { id: '${id}', since: '<version>', summary, transform(file, source) and/or hints(file, source) }.`,
      )
    found.push(c as Codemod)
  }
  return found.sort((a, b) => Bun.semver.order(a.since, b.since) || a.id.localeCompare(b.id))
}

export interface Lock {
  exists: boolean
  /** The ids of the codemods already applied (none when there is no lock file). */
  codemods: string[]
  /** The skills a plugin installed into `.agents/skills`: skill name -> the package that owns it. */
  skills: Record<string, string>
}

/** Reads the lock file of a project. */
/** A skill's folder name: one plain segment, never a path. */
const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/

export async function readLock(root: string): Promise<Lock> {
  const file = join(root, LOCK_FILE)
  if (!existsSync(file)) return { exists: false, codemods: [], skills: {} }
  try {
    const lock = JSON.parse(await readFile(file, 'utf8')) as {
      codemods?: unknown
      skills?: unknown
    }
    const skills = lock.skills ?? {}
    const skillsOk =
      typeof skills === 'object' &&
      skills !== null &&
      !Array.isArray(skills) &&
      Object.values(skills).every((v) => typeof v === 'string') &&
      // a skill's name is a folder under the skills folder: `tmn remove` deletes it, so it is never a path
      Object.keys(skills).every((name) => SKILL_NAME.test(name))
    if (
      Array.isArray(lock.codemods) &&
      lock.codemods.every((c) => typeof c === 'string') &&
      skillsOk
    )
      return {
        exists: true,
        codemods: lock.codemods as string[],
        skills: skills as Record<string, string>,
      }
  } catch {
    // reported below
  }
  throw new CliError(
    'LOCK_INVALID',
    `${LOCK_FILE} is not valid: it must be { "codemods": ["id", ...] } (and may have "skills": { "name": "package" }, where a name is a plain folder name).`,
  )
}

export const lockText = (ids: readonly string[], skills: Record<string, string> = {}): string => {
  const names = Object.keys(skills).sort()
  return `${JSON.stringify(
    {
      codemods: [...new Set(ids)].sort(),
      ...(names.length ? { skills: Object.fromEntries(names.map((n) => [n, skills[n]])) } : {}),
    },
    null,
    2,
  )}\n`
}

/** The `.ts` files of a project the codemods may change (not dependencies, builds or generated output). */
export async function projectFiles(root: string): Promise<string[]> {
  const skip = new Set(['node_modules', 'dist', '.git', 'templates', 'coverage', '.generated'])
  const out: string[] = []
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') && entry.isDirectory()) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (!skip.has(entry.name)) await walk(path)
      } else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(path)
    }
  }
  await walk(root)
  return out.sort().map((f) => relative(root, f).split(sep).join('/'))
}
