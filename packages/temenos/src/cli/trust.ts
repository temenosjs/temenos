import { existsSync, lstatSync, readFileSync, readlinkSync, realpathSync, statSync } from 'node:fs'
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

/**
 * Which folders `tmn` takes code from (`node_modules/temenos`, `temenos.config.ts`, tools, skills).
 *
 * `tmn` runs what it finds in a project, so a project folder must belong to the person who runs it:
 *
 * - a folder that every user of the machine may write to (a shared scratch folder) is never used;
 * - a folder owned by another user is not used, except one owned by root (system folders), and except
 *   when `tmn` itself runs as root: root in a container works on folders mounted from the host, whose
 *   owner is the host's user, and root is not protected from other users by this rule anyway.
 *
 * `TMN_TRUST_DIR` names folders (separated like `PATH`) that are used whatever their owner or mode:
 * for a mounted folder whose owner or mode the container cannot change.
 * On Windows there is no owner or mode to read and every folder passes.
 */
export function untrustedReason(path: string): string | undefined {
  const uid = process.getuid?.()
  if (uid === undefined) return undefined
  let real: string
  let info: ReturnType<typeof statSync>
  try {
    real = realpathSync(path)
    info = statSync(real)
  } catch {
    return undefined
  }
  if (inTrustedDirs(real)) return undefined
  if ((Number(info.mode) & 0o002) !== 0) return 'every user of this machine may write to it'
  if (uid !== 0 && Number(info.uid) !== uid && Number(info.uid) !== 0)
    return 'it belongs to another user'
  return undefined
}

/**
 * Bun reads `.env` files of the folder a command starts in before the command runs. A folder must
 * not be able to declare itself trusted that way, so `TMN_TRUST_DIR` written in one of them does not
 * count: it is for the shell or the container's environment.
 */
let localFile: boolean | undefined
function setByLocalFile(): boolean {
  if (localFile !== undefined) return localFile
  localFile = false
  for (const name of [
    '.env',
    '.env.local',
    '.env.development',
    '.env.development.local',
    '.env.production',
    '.env.production.local',
    '.env.test',
    '.env.test.local',
  ]) {
    try {
      if (
        /^\s*(?:export\s+)?TMN_TRUST_DIR\s*=/m.test(readFileSync(join(process.cwd(), name), 'utf8'))
      ) {
        localFile = true
        break
      }
    } catch {
      // no such file
    }
  }
  return localFile
}

function inTrustedDirs(real: string): boolean {
  const listed = process.env.TMN_TRUST_DIR
  if (!listed || setByLocalFile()) return false
  for (const entry of listed.split(delimiter)) {
    if (!entry || !isAbsolute(entry)) continue
    let dir: string
    try {
      dir = realpathSync(entry)
    } catch {
      continue
    }
    if (isInside(dir, real)) return true
  }
  return false
}

/** True when `path` is `dir` or below it (both as given: resolve links first when that matters). */
export function isInside(dir: string, path: string): boolean {
  const rel = relative(dir, path)
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
}

/**
 * `path` with links resolved. For a path that does not exist yet its nearest existing parent is
 * resolved, and a link that points at nothing is followed to where it points: what a write to `path`
 * would really create.
 */
export function realPathOf(path: string): string {
  let current = resolve(path)
  const rest: string[] = []
  for (let hops = 0; hops < 64; hops++) {
    try {
      return join(realpathSync(current), ...rest)
    } catch {
      let link: string | undefined
      try {
        if (lstatSync(current).isSymbolicLink()) link = readlinkSync(current)
      } catch {
        // it does not exist: go on with the parent
      }
      if (link !== undefined) {
        current = resolve(dirname(current), link)
        continue
      }
      const parent = dirname(current)
      if (parent === current) break
      rest.unshift(current.slice(parent.length).replace(/^[\\/]/, ''))
      current = parent
    }
  }
  return resolve(path)
}

/** True when a write to (or a delete of) `path` stays in the project at `root`, links resolved. */
export function staysInside(root: string, path: string): boolean {
  return isInside(realPathOf(root), realPathOf(resolve(root, path)))
}

const warned = new Set<string>()

/** One line on stderr, once per folder, that says why a folder is not used and what to do. */
export function warnUntrusted(what: string, path: string, reason: string): void {
  const key = `${what}\0${path}`
  if (warned.has(key)) return
  warned.add(key)
  process.stderr.write(`${untrustedText(what, path, reason)}\n`)
}

export function untrustedText(what: string, path: string, reason: string): string {
  return `tmn: not using ${what} in ${path}: ${reason}. Give the folder to your user and take the write right from others (chown, chmod o-w), or set TMN_TRUST_DIR=${path} when you trust it.`
}

interface Manifest {
  name?: unknown
  bin?: unknown
  workspaces?: unknown
  dependencies?: Record<string, unknown>
  devDependencies?: Record<string, unknown>
}

/** The `package.json` of `dir`, or `undefined` when there is none or it does not parse. */
export function readManifest(dir: string): Manifest | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Manifest)
      : undefined
  } catch {
    return undefined
  }
}

const has = (record: unknown, key: string): boolean =>
  record !== null && typeof record === 'object' && Object.hasOwn(record, key)

/** True when the `package.json` of `dir` lists `temenos` as a dependency: `dir` is a project root. */
export function listsTemenos(dir: string): boolean {
  const pkg = readManifest(dir)
  return has(pkg?.dependencies, 'temenos') || has(pkg?.devDependencies, 'temenos')
}

/** True when `dir` is the root of a workspace: its `package.json` has `workspaces`, or it holds a system. */
export function isWorkspaceRoot(dir: string): boolean {
  return (
    existsSync(join(dir, 'temenos.workspace.ts')) || readManifest(dir)?.workspaces !== undefined
  )
}

/**
 * The folders whose `node_modules` belong to the project at `root`: `root` itself and, when it is a
 * package of a workspace, the folders up to the workspace root (packages are installed there). A
 * workspace root that fails the owner rule is not one.
 */
export function installRoots(root: string): string[] {
  const roots = [resolve(root)]
  let dir = dirname(resolve(root))
  const between: string[] = []
  for (;;) {
    between.push(dir)
    if (isWorkspaceRoot(dir)) {
      if (untrustedReason(dir) === undefined) roots.push(...between)
      break
    }
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return roots
}

/**
 * The folder of the package `name` installed for the project at `root`: in the `node_modules` of the
 * project or of its workspace, never of a folder above them.
 */
export function installedPackage(root: string, name: string): string | undefined {
  for (const dir of installRoots(root)) {
    const candidate = join(dir, 'node_modules', name)
    if (existsSync(join(candidate, 'package.json'))) return candidate
  }
  return undefined
}

/** True when `file` (a resolved module) is inside the project at `root` or its workspace. */
export function belongsToProject(root: string, file: string): boolean {
  const outer = installRoots(root).at(-1) as string
  return isInside(realPathOf(outer), realPathOf(file))
}
