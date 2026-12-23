import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

/** The folder of the `temenos` package this file belongs to. */
function ownPackage(): string {
  let dir = import.meta.dir
  while (!existsSync(join(dir, 'package.json'))) dir = dirname(dir)
  return realpathSync(dir)
}

/**
 * The command file of the `temenos` installed in the project around `cwd` (or `--cwd`), when that is
 * another copy than `own`: a globally installed `tmn` runs the version the app uses, as `bunx temenos` does.
 * `undefined` means this copy does the work: outside a project, before `bun install`, and for `tmn new`,
 * which makes a new app and has nothing to do with the project it is typed in.
 */
export function projectCli(
  argv: readonly string[],
  cwd: string,
  own: string = ownPackage(),
): string | undefined {
  const { values, positionals } = parseArgs({
    args: [...argv],
    options: { cwd: { type: 'string' } },
    strict: false,
    allowPositionals: true,
  })
  if (positionals[0] === 'new') return undefined
  let dir = resolve(cwd, typeof values.cwd === 'string' ? values.cwd : '.')
  while (true) {
    const found = join(dir, 'node_modules', 'temenos')
    if (existsSync(join(found, 'package.json'))) {
      const root = realpathSync(found)
      if (root === own) return undefined
      const { bin } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
        bin?: { tmn?: string }
      }
      const file = bin?.tmn && join(root, bin.tmn)
      return file && existsSync(file) ? pathToFileURL(file).href : undefined
    }
    const up = dirname(dir)
    if (up === dir) return undefined
    dir = up
  }
}
