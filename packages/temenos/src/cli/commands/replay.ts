import { toMilliseconds } from '../../duration'
import { CliError } from '../errors'
import { inspectApp } from '../inspect/worker'
import type { Command } from '../runner'
import { success } from '../ui'

interface Listed {
  name: string
  resets: boolean
  topics: string[]
}
interface Result {
  readModel: string
  reset: boolean
  applied: number
  skipped: number
  topics: string[]
}

/** `--since`: an ISO time, or how long ago (`2h`, `7d`). */
function sinceOf(value: string): Date {
  if (/^\d+(ms|s|m|h|d)$/.test(value)) {
    return new Date(Date.now() - toMilliseconds(value as `${number}d`, '--since'))
  }
  const date = new Date(value)
  if (Number.isNaN(date.getTime()))
    throw new CliError(
      'USAGE',
      '--since takes an ISO time (2026-12-01T00:00:00Z) or an age (2h, 7d).',
      2,
    )
  return date
}

/** `tmn replay`: rebuilds a read model from the messages the broker keeps (MICROSERVICES §9). */
export const replayCommand: Command = {
  name: 'replay',
  summary: 'Rebuild a read model from the messages the broker keeps',
  usage: 'replay [<read-model>] [--since <time|7d>] [--keep] --yes',
  flags: {
    since: {
      type: 'string',
      description: 'only messages published since then: an ISO time or an age (2h, 7d)',
    },
    keep: {
      type: 'boolean',
      description: 'do not empty the read model first; apply the messages over it',
    },
  },
  async run(ctx) {
    const [name] = ctx.args
    const project = ctx.project()
    if (!name) {
      const answer = await inspectApp<{ readModels: Listed[] }>(
        project.root,
        project.app,
        'replay',
        '{}',
      )
      if (answer.readModels.length === 0) ctx.print(success('this app has no read models'))
      for (const m of answer.readModels)
        ctx.print(
          `${m.name.padEnd(24)} ${m.resets ? 'resets ' : 'upserts'}  ${m.topics.join(', ')}`,
        )
      return { readModels: answer.readModels }
    }
    const keep = ctx.flags.keep === true
    const since = typeof ctx.flags.since === 'string' ? sinceOf(ctx.flags.since) : undefined
    if (!keep && !ctx.yes)
      throw new CliError(
        'CONFIRM',
        `replay empties '${name}' (its reset) and fills it again from the broker. Run 'tmn replay ${name} --yes', or add --keep to apply the messages over what is there.`,
        1,
      )
    const { result } = await inspectApp<{ result: Result }>(
      project.root,
      project.app,
      'replay',
      JSON.stringify({
        name,
        ...(since ? { since: since.toISOString() } : {}),
        ...(keep ? { keep } : {}),
      }),
    )
    ctx.print(
      success(
        `${result.readModel}: ${result.applied} message${result.applied === 1 ? '' : 's'} applied${result.reset ? ' after a reset' : ''}${result.skipped ? `, ${result.skipped} skipped (did not match the event)` : ''}`,
      ),
    )
    return result
  },
}
