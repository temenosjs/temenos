import { chmod, open, readFile, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'

/** The only file devtools writes. */
export const ENV_LOCAL = '.env.local'

/** A problem the user can fix; the message never contains a value. */
export class DevtoolsError extends Error {
  constructor(
    readonly code: string,
    message: string,
    /** What is wrong, by variable, when it is about their values. */
    readonly problems?: Readonly<Record<string, string>>,
  ) {
    super(message)
  }
}

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

/**
 * Quotes a value so Bun's dotenv parser reads back exactly the same string (checked against
 * Bun 1.4.4, and by a round-trip test through Bun itself): `$` is escaped as `\$` (Bun expands
 * `$NAME` inside every kind of quote); single quotes keep everything else literal; backticks when
 * the value has a `'`; double quotes only when it also has a backtick and no `\` or `"`.
 */
export function quote(value: string): string {
  if (/[\n\r\0]/.test(value))
    throw new DevtoolsError(
      'INVALID_VALUE',
      'a value cannot contain a line break or a NUL character.',
    )
  const escaped = value.replaceAll('$', '\\$')
  if (!value.includes("'")) return `'${escaped}'`
  if (!value.includes('`')) return `\`${escaped}\``
  if (!value.includes('"') && !value.includes('\\')) return `"${escaped}"`
  throw new DevtoolsError(
    'INVALID_VALUE',
    "a value cannot contain all of ', ` and \" (or ' and ` with a backslash): dotenv files cannot quote it. Set it in the shell instead.",
  )
}

/** The key a dotenv line sets (`KEY=...` or `export KEY=...`), if any. */
function keyOf(line: string): string | undefined {
  return /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line)?.[1]
}

/**
 * Applies updates to the text of a dotenv file: a string sets the key (replacing its line, or
 * appending one), `undefined` removes every line of the key. Comments and other lines stay.
 * Multi-line quoted values already in the file are not supported by this editor: their key is
 * refused rather than half-rewritten.
 */
export function applyUpdates(
  text: string,
  updates: Readonly<Record<string, string | undefined>>,
): string {
  const lines = text === '' ? [] : text.replace(/\n$/, '').split('\n')
  const out: string[] = []
  const done = new Set<string>()
  for (const line of lines) {
    const key = keyOf(line)
    if (key === undefined || !(key in updates)) {
      out.push(line)
      continue
    }
    const value = line.slice(line.indexOf('=') + 1).trim()
    const opener = value[0]
    if (
      (opener === '"' || opener === "'" || opener === '`') &&
      value.slice(1).indexOf(opener) === -1
    )
      throw new DevtoolsError(
        'CANNOT_EDIT',
        `${ENV_LOCAL} has a multi-line value for ${key}; edit that line by hand.`,
      )
    const update = updates[key]
    if (update === undefined || done.has(key)) continue
    out.push(`${key}=${quote(update)}`)
    done.add(key)
  }
  for (const [key, update] of Object.entries(updates))
    if (update !== undefined && !done.has(key)) out.push(`${key}=${quote(update)}`)
  return out.length ? `${out.join('\n')}\n` : ''
}

/** Is `.env.local` ignored by git (or, without git, named by `.gitignore`)? */
export async function isIgnored(root: string): Promise<boolean> {
  try {
    const child = Bun.spawn(['git', 'check-ignore', '-q', ENV_LOCAL], {
      cwd: root,
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'ignore',
    })
    const code = await child.exited
    if (code === 0) return true
    if (code === 1) return false
    // 128: not a repository; read .gitignore below
  } catch {
    // no git
  }
  const lines = (await readFile(join(root, '.gitignore'), 'utf8').catch(() => ''))
    .split('\n')
    .map((l) => l.trim())
  return ['.env.local', '/.env.local', '.env.*', '.env*', '*.local'].some((p) => lines.includes(p))
}

/**
 * Writes updates to `.env.local` in the project root, and only there: refused unless git ignores it;
 * written to a temporary file created with mode 0600 and renamed over, then set to 0600 again.
 */
export async function writeEnvLocal(
  root: string,
  updates: Readonly<Record<string, string | undefined>>,
): Promise<void> {
  for (const key of Object.keys(updates))
    if (!NAME.test(key))
      throw new DevtoolsError('INVALID_NAME', `'${key}' is not a valid variable name.`)
  if (!(await isIgnored(root)))
    throw new DevtoolsError(
      'NOT_IGNORED',
      `${ENV_LOCAL} is not ignored by git, so a secret written there could be committed. Add '${ENV_LOCAL}' to .gitignore (tmn add devtools does this), then try again.`,
    )
  const file = join(root, ENV_LOCAL)
  const current = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return ''
    throw error
  })
  const next = applyUpdates(current, updates)
  const temp = join(root, `.env.local.${process.pid}.${Date.now()}.tmp`)
  const handle = await open(temp, 'wx', 0o600)
  try {
    await handle.writeFile(next)
    await handle.sync()
  } catch (error) {
    await handle.close()
    await rm(temp, { force: true })
    throw error
  }
  await handle.close()
  await rename(temp, file)
  await chmod(file, 0o600)
}
