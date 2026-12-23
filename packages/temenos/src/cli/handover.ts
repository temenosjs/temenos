import { existsSync, realpathSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import {
  isInside,
  isWorkspaceRoot,
  listsTemenos,
  readManifest,
  untrustedReason,
  untrustedText,
} from './trust'

/** The folder of the `temenos` package this file belongs to. */
function ownPackage(): string {
  let dir = import.meta.dir
  while (!existsSync(join(dir, 'package.json'))) dir = dirname(dir)
  return realpathSync(dir)
}

/** What `findProjectCli` decided: a file to run, or nothing, with the reason when a copy was refused. */
export interface Handover {
  /** The command file of the app's own copy, as a `file:` URL. */
  readonly file?: string
  /** Why a copy that was found is not run: the line for stderr. */
  readonly refused?: string
}

/**
 * The command file of the `temenos` installed in the project around `cwd` (or `--cwd`), when that is
 * another copy than `own`: a globally installed `tmn` runs the version the app uses, as `bunx temenos` does.
 *
 * A copy is the app's own only when all of this holds (ADR-200, tightened):
 * - it is `node_modules/temenos` of the project root (a folder whose `package.json` lists `temenos`),
 *   or of the workspace root above a package that lists it (workspaces install there);
 * - its own `package.json` is named `temenos` and its `bin.tmn` is a file inside the package, with
 *   links resolved (a workspace links the package itself to another folder, which is fine);
 * - the project folder and the package pass the owner rule of `untrustedReason`.
 *
 * Nothing is handed over for `tmn new` (a new app has nothing to do with the project it is typed in),
 * outside a project, before `bun install`, and with `TMN_NO_HANDOVER=1`.
 */
export function findProjectCli(
  argv: readonly string[],
  cwd: string,
  own: string = ownPackage(),
  env: Readonly<Record<string, string | undefined>> = process.env,
): Handover {
  if (env.TMN_NO_HANDOVER === '1') return {}
  const { values, positionals } = parseArgs({
    args: [...argv],
    options: { cwd: { type: 'string' } },
    strict: false,
    allowPositionals: true,
  })
  if (positionals[0] === 'new') return {}
  let dir = resolve(cwd, typeof values.cwd === 'string' ? values.cwd : '.')
  // the nearest folder whose package.json lists temenos: the project (or a package of a workspace)
  let project: string | undefined
  for (;;) {
    const lists = listsTemenos(dir)
    if (lists && !project) project = dir
    const found = join(dir, 'node_modules', 'temenos')
    const workspace = isWorkspaceRoot(dir)
    if (project && (lists || workspace) && existsSync(join(found, 'package.json')))
      return check(dir, project, found, own)
    // packages are never installed above the root of a workspace
    if (workspace) return {}
    const up = dirname(dir)
    if (up === dir) return {}
    dir = up
  }
}

function check(holder: string, project: string, found: string, own: string): Handover {
  let root: string
  try {
    root = realpathSync(found)
  } catch {
    return {}
  }
  if (root === own) return {}
  for (const folder of new Set([project, holder, root])) {
    const reason = untrustedReason(folder)
    if (reason)
      return { refused: untrustedText("the project's own temenos", folder, reason) }
  }
  const pkg = readManifest(root)
  const bin = pkg?.bin
  const tmn =
    bin !== null && typeof bin === 'object' ? (bin as Record<string, unknown>).tmn : undefined
  if (pkg?.name !== 'temenos' || typeof tmn !== 'string') return {}
  let file: string
  try {
    file = realpathSync(resolve(root, tmn))
  } catch {
    return {}
  }
  if (file === root || !isInside(root, file)) return {}
  return { file: pathToFileURL(file).href }
}

/** The file `findProjectCli` found, or `undefined` when this copy does the work. */
export function projectCli(
  argv: readonly string[],
  cwd: string,
  own?: string,
  env?: Readonly<Record<string, string | undefined>>,
): string | undefined {
  return findProjectCli(argv, cwd, own, env).file
}
