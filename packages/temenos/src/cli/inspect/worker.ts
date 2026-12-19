import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { launchEnv } from '../dotenv'
import { CliError } from '../errors'
import { systemDefaults } from '../workspace'

const MARK = '\u0001tmn'

function findWorker(): string {
  let dir = import.meta.dir
  for (;;) {
    for (const candidate of [
      join(dir, 'inspect-worker.ts'),
      join(dir, 'cli', 'inspect-worker.js'),
      join(dir, 'inspect-worker.js'),
    ]) {
      if (existsSync(candidate)) return candidate
    }
    const parent = dirname(dir)
    if (parent === dir)
      throw new CliError('INTERNAL', 'the inspect worker of temenos was not found')
    dir = parent
  }
}

/**
 * Loads the project's app (or, for `migrate`, `migrations` and `seed`, the database work) in a separate Bun process started in the project folder (so `.env` is
 * read like `tmn start` does, and the app's own output cannot mix into ours) and returns what the
 * worker found.
 */
export async function inspectApp<T extends Record<string, unknown>>(
  root: string,
  appFile: string,
  mode:
    | 'routes'
    | 'openapi'
    | 'ready'
    | 'migrations'
    | 'migrate'
    | 'seed'
    | 'table'
    | 'commands'
    | 'run'
    | 'plugin'
    | 'env'
    | 'dlq'
    | 'sagas'
    | 'replay'
    | 'contracts',
  extra?: string,
  /** More variables for the app; they win over the environment and the dotenv files. */
  env: Record<string, string> = {},
): Promise<T> {
  const base = await launchEnv(root)
  // a service of a system also gets the system's settings, as under tmn dev --all
  const system = await systemDefaults(root)
  // the answer comes back in a file: a pipe lost the end of a large one when the worker exited
  const answerFile = join(tmpdir(), `tmn-answer-${process.pid}-${randomUUID()}.json`)
  const child = Bun.spawn(
    [process.execPath, findWorker(), mode, appFile, ...(extra ? [extra] : [])],
    {
      cwd: root,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      env: {
        ...base,
        ...system,
        ...env,
        LOG_LEVEL: process.env.LOG_LEVEL ?? 'silent',
        TMN_ANSWER_FILE: answerFile,
      },
    },
  )
  const timer = setTimeout(() => child.kill(), 60_000)
  const [out, err] = await Promise.all([
    new Response(child.stdout as ReadableStream).text(),
    new Response(child.stderr as ReadableStream).text(),
  ])
  await child.exited
  clearTimeout(timer)
  let text: string | undefined
  if (existsSync(answerFile)) {
    text = readFileSync(answerFile, 'utf8')
    rmSync(answerFile, { force: true })
  } else {
    // a worker started without TMN_ANSWER_FILE answers on stdout
    text = out
      .split('\n')
      .findLast((l) => l.startsWith(MARK))
      ?.slice(MARK.length)
  }
  if (text === undefined)
    throw new CliError(
      'APP_FAILED',
      `the app did not load: ${(err || out).trim().slice(-800) || `exit code ${child.exitCode}`}`,
    )
  const answer = JSON.parse(text) as { error?: string; message?: string } & T
  if (answer.error) throw new CliError(answer.error, answer.message ?? answer.error, 1, answer)
  return answer
}
