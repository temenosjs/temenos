import { describeEnv, type EnvVariableInfo } from 'temenos/cli'
import { DevtoolsError, ENV_LOCAL, writeEnvLocal } from './env-file'

/** What an edit changed. Never holds a value. */
export interface EditResult {
  readonly changed: readonly { name: string; secret: boolean; action: 'set' | 'unset' }[]
  readonly warnings: readonly string[]
}

/**
 * Checks updates against the app's own schemas (the same validation a start runs, through
 * `describeEnv`), then writes them to `.env.local`. Only declared variables can be edited. A string
 * sets the variable, `undefined` removes it from `.env.local`.
 */
export async function editEnv(
  root: string,
  updates: Readonly<Record<string, string | undefined>>,
): Promise<EditResult> {
  const names = Object.keys(updates)
  if (names.length === 0) throw new DevtoolsError('USAGE', 'nothing to change.')
  const current = await describeEnv(root)
  const declared = new Map<string, EnvVariableInfo>(current.variables.map((v) => [v.name, v]))
  const unknown = names.filter((n) => !declared.has(n))
  if (unknown.length)
    throw new DevtoolsError(
      'UNKNOWN_VARIABLE',
      `${unknown.join(', ')} ${unknown.length > 1 ? 'are' : 'is'} not declared by the app or its plugins. devtools only edits declared variables; add ${unknown.length > 1 ? 'them' : 'it'} to defineEnv first.`,
    )

  const sets: Record<string, string> = {}
  for (const [name, value] of Object.entries(updates)) if (value !== undefined) sets[name] = value
  if (Object.keys(sets).length) {
    const checked = await describeEnv(root, { values: sets })
    const problems = Object.fromEntries(
      checked.variables
        .filter((v) => Object.hasOwn(sets, v.name) && !v.valid)
        .map((v) => [v.name, v.problem ?? `${v.name} is invalid`]),
    )
    const texts = Object.values(problems)
    if (texts.length) throw new DevtoolsError('INVALID_VALUE', texts.join('; '), problems)
  }

  await writeEnvLocal(root, updates)

  const warnings: string[] = []
  for (const name of names) {
    const info = declared.get(name) as EnvVariableInfo
    if (info.source === 'environment')
      warnings.push(
        `${name} is also set in the shell environment, which wins over ${ENV_LOCAL}: unset it there for this change to apply.`,
      )
  }
  return {
    changed: names.map((name) => ({
      name,
      secret: declared.get(name)?.secret === true,
      action: updates[name] === undefined ? 'unset' : 'set',
    })),
    warnings,
  }
}
