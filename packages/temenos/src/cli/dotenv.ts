import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

/**
 * The dotenv files Bun loads in `dir`, highest priority first (checked with Bun 1.4.4 and 1.5.0): `.env.local`
 * (not when `NODE_ENV` is `test`), `.env.<NODE_ENV>` (`development` when unset), `.env`. Only the
 * files that exist. The shell environment beats all of them.
 */
export function dotenvFiles(dir: string, nodeEnv: string | undefined): string[] {
  const mode = nodeEnv || 'development'
  const names = [...(mode === 'test' ? [] : ['.env.local']), `.env.${mode}`, '.env']
  return [...new Set(names)].map((name) => join(dir, name)).filter((file) => existsSync(file))
}

const PRINT = 'process.stdout.write(JSON.stringify(process.env))'

/**
 * Reads one dotenv file with Bun's own parser (`bun --env-file`), so quotes, escapes and comments
 * mean exactly what they mean to the app. Run with an empty environment: `$NAME` expansions of
 * shell variables come out empty, which only makes such a key look like it came from the shell.
 */
export async function readDotenv(file: string): Promise<Record<string, string>> {
  const child = Bun.spawn([process.execPath, `--env-file=${file}`, '-e', PRINT], {
    cwd: resolve(file, '..'),
    env: {},
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'ignore',
  })
  const out = await new Response(child.stdout as ReadableStream).text()
  await child.exited
  try {
    return JSON.parse(out) as Record<string, string>
  } catch {
    return {}
  }
}

/** The files of `dotenvFiles` with their values, highest priority first. */
export async function readDotenvFiles(
  dir: string,
  nodeEnv: string | undefined,
): Promise<{ file: string; values: Record<string, string> }[]> {
  const files = dotenvFiles(dir, nodeEnv)
  return Promise.all(files.map(async (file) => ({ file, values: await readDotenv(file) })))
}

// on globalThis: a tool imports `temenos/cli` as its own module copy, and must see the same answer
const LOADED = Symbol.for('temenos.dotenvLoaded')
const store = globalThis as { [LOADED]?: Map<string, Promise<Record<string, string>>> }

/** What the dotenv files of `dir` held the first time this process asked (what Bun loaded at startup). */
function loadedFrom(dir: string): Promise<Record<string, string>> {
  store[LOADED] ??= new Map()
  let loaded = store[LOADED].get(dir)
  if (!loaded) {
    loaded = (async () => {
      // lowest priority first, so the winning file's value is the one kept
      const merged: Record<string, string> = {}
      for (const { values } of (await readDotenvFiles(dir, process.env.NODE_ENV)).reverse())
        Object.assign(merged, values)
      return merged
    })()
    store[LOADED].set(dir, loaded)
  }
  return loaded
}

/**
 * The current environment without what Bun loaded into it from dotenv files.
 *
 * `tmn` is a Bun process, so its `process.env` already holds the project's `.env` values, and a
 * child given that environment sees them as shell variables, which beat the child's own dotenv
 * loading: after `.env.local` changes, a restarted app would keep the old value. A key is dropped
 * when its value equals the value the files gave it (the child reads the same files again).
 *
 * The files are read once per folder and process (shared by every copy of this module), at the
 * first call, which is what Bun loaded at startup: call it early in long-running commands.
 */
export async function launchEnv(root: string): Promise<Record<string, string>> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value
  for (const dir of new Set([resolve(process.cwd()), resolve(root)])) {
    const loaded = await loadedFrom(dir)
    for (const [key, value] of Object.entries(loaded)) if (env[key] === value) delete env[key]
  }
  return env
}

/** For tests: forget the dotenv files read by `launchEnv`. */
export function resetLaunchEnv(): void {
  delete store[LOADED]
}
