import type { EnvVariableInfo } from 'temenos/cli'
import {
  CliError,
  type Command,
  type CommandContext,
  defineCommand,
  describeEnv,
} from 'temenos/cli'
import { editEnv } from './edit'
import { DevtoolsError } from './env-file'
import { refusal, type Surroundings } from './guard'

const MASK = '••••••'

/**
 * A value with the password of a URL hidden (`postgres://user:••••••@host/db`): `DATABASE_URL`,
 * `REDIS_URL` and the like are not marked secret as a whole, but the password in them is one.
 */
export function maskUrlPassword(value: string): string {
  return value
    .replace(/^([a-z][a-z0-9+.-]*:\/\/[^/?#@:]*):[^@/?#]+@/i, `$1:${MASK}@`)
    .replace(/([?&](?:password|pass|pwd|secret|token|api_?key)=)[^&#]+/gi, `$1${MASK}`)
}

/**
 * What `--json` and the dashboard show of a variable: never a secret's value. With `maskUrls` (the
 * command line) the password inside a URL value is hidden too; the env editor page, which is for
 * editing the values, shows them.
 */
export function publicView(v: EnvVariableInfo, options: { maskUrls?: boolean } = {}) {
  return {
    name: v.name,
    owner: v.owner,
    type: v.type,
    values: v.values,
    default: v.default,
    required: v.required,
    secret: v.secret,
    set: v.set,
    ...(v.secret
      ? {}
      : {
          value:
            options.maskUrls && v.value !== undefined ? maskUrlPassword(v.value) : v.value,
        }),
    source: v.source,
    valid: v.valid,
    problem: v.problem,
    schema: v.schema,
  }
}

function shown(v: EnvVariableInfo): string {
  if (v.secret) return v.set ? `${MASK} (set)` : '(unset)'
  if (v.value !== undefined) {
    const value = maskUrlPassword(v.value)
    return value.length > 40 ? `${value.slice(0, 39)}…` : value
  }
  if (v.default !== undefined) return `(default ${JSON.stringify(v.default)})`
  return '(unset)'
}

function table(variables: readonly EnvVariableInfo[]): string[] {
  const rows = variables.map((v) => [
    v.name,
    v.owner,
    v.type,
    shown(v),
    v.source,
    v.valid ? 'ok' : `invalid: ${v.problem ?? ''}`,
  ])
  const head = ['NAME', 'OWNER', 'TYPE', 'VALUE', 'SOURCE', 'STATUS']
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] as string).length)))
  const line = (cells: string[]) =>
    cells.map((c, i) => (i === cells.length - 1 ? c : c.padEnd(widths[i] as number))).join('  ')
  return [line(head), ...rows.map(line)]
}

/** Reads one value from stdin: without echo at a terminal (for secrets), else the whole input. */
async function readValue(name: string, ctx: CommandContext): Promise<string> {
  const stdin = process.stdin
  if (stdin.isTTY) {
    process.stderr.write(`Value for ${name} (not shown): `)
    stdin.setRawMode(true)
    stdin.resume()
    return new Promise((resolve, reject) => {
      let value = ''
      const done = (error?: Error) => {
        stdin.setRawMode(false)
        stdin.pause()
        stdin.off('data', onData)
        process.stderr.write('\n')
        if (error) reject(error)
        else resolve(value)
      }
      const onData = (chunk: Buffer) => {
        for (const char of chunk.toString('utf8')) {
          if (char === '\r' || char === '\n') return done()
          if (char === '\u0003') return done(new CliError('CANCELLED', 'cancelled.'))
          if (char === '\u007f') value = value.slice(0, -1)
          else value += char
        }
      }
      stdin.on('data', onData)
    })
  }
  if (ctx.json) throw new CliError('USAGE', `give the value as ${name}=VALUE with --json.`, 2)
  const text = await new Response(Bun.stdin.stream()).text()
  return text.replace(/\r?\n$/, '')
}

function fail(error: unknown): never {
  if (error instanceof DevtoolsError) throw new CliError(error.code, error.message)
  throw error
}

/** `tmn env`: the environment table, `set`, `unset`. */
export function envCommand(surroundings?: Surroundings): Command {
  return defineCommand({
    name: 'env',
    summary:
      'Show the app and plugin environment (secrets masked); set or unset values in .env.local',
    usage: 'env [set KEY=VALUE ... | set KEY | unset KEY ...] [--json]',
    async run(ctx) {
      const refused = refusal(surroundings)
      if (refused) throw new CliError('REFUSED', refused)
      const root = ctx.project().root
      const [action, ...rest] = ctx.args
      if (action === undefined) {
        const env = await describeEnv(root)
        if (!env.loaded) ctx.log(`The app did not load completely: ${env.error ?? 'unknown error'}`)
        for (const row of table(env.variables)) ctx.print(row)
        const invalid = env.variables.filter((v) => !v.valid).length
        ctx.print(
          `\n${env.variables.length} variables, ${invalid} invalid. Files: ${env.files.map((f) => f.slice(root.length + 1)).join(', ') || '(none)'}.`,
        )
        return {
          variables: env.variables.map((v) => publicView(v, { maskUrls: true })),
          files: env.files,
          loaded: env.loaded,
          error: env.error,
        }
      }
      if (action !== 'set' && action !== 'unset')
        throw new CliError(
          'USAGE',
          `unknown action '${action}'. Use: tmn env, tmn env set KEY=VALUE, tmn env unset KEY.`,
          2,
        )
      if (rest.length === 0)
        throw new CliError(
          'USAGE',
          `say which variable: tmn env ${action} ${action === 'set' ? 'KEY=VALUE' : 'KEY'}.`,
          2,
        )
      const updates: Record<string, string | undefined> = {}
      for (const arg of rest) {
        if (action === 'unset') {
          updates[arg] = undefined
          continue
        }
        const at = arg.indexOf('=')
        if (at === 0) throw new CliError('USAGE', `'${arg.split('=')[0]}=' has no name.`, 2)
        if (at < 0) {
          if (rest.length > 1)
            throw new CliError('USAGE', 'read one value from stdin at a time: tmn env set KEY.', 2)
          updates[arg] = await readValue(arg, ctx)
        } else updates[arg.slice(0, at)] = arg.slice(at + 1)
      }
      const result = await editEnv(root, updates).catch(fail)
      for (const c of result.changed)
        ctx.print(
          `${c.name} ${c.action === 'set' ? 'set' : 'removed'} in .env.local${c.secret ? ' (secret, value hidden)' : ''}.`,
        )
      for (const w of result.warnings) ctx.log(`warning: ${w}`)
      ctx.print('A running `tmn dev` restarts the app.')
      return result
    },
  })
}
