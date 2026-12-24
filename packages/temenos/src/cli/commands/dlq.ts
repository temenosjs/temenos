import type { DeadLetter } from '../../plugins/contracts'
import { CliError } from '../errors'
import { inspectApp } from '../inspect/worker'
import type { Command, CommandContext } from '../runner'
import { plainLine, stored, success } from '../ui'

const SUBCOMMANDS = ['list', 'show', 'retry', 'discard'] as const
type Action = (typeof SUBCOMMANDS)[number]

const ask = (
  ctx: CommandContext,
  request: { action: Action; id?: string; group?: string; limit?: number },
) => {
  const project = ctx.project()
  return inspectApp<Record<string, unknown>>(
    project.root,
    project.app,
    'dlq',
    JSON.stringify(request),
  )
}

const line = (l: DeadLetter) =>
  [
    cell(l.id, 8),
    cell(l.group, 16),
    cell(l.message.topic, 32),
    `${plainLine(String(l.attempts)).padStart(2)}x `,
    `${plainLine(String(l.failedAt))} `,
    plainLine(String(l.reason).split('\n')[0]?.slice(0, 80) ?? ''),
  ].join(' ')

/** A stored value as one cell of a table. */
const cell = (value: unknown, width: number) => plainLine(String(value)).padEnd(width)

/** `tmn dlq`: the messages a service gave up on, from the app's broker plugin (ADR-111). */
export const dlqCommand: Command = {
  name: 'dlq',
  summary: 'Dead letters: messages a service gave up on; show, retry or discard them',
  usage: 'dlq list [--group <service>] [--limit <n>] | show <id> | retry <id> | discard <id> --yes',
  flags: {
    group: { type: 'string', description: 'only the dead letters of this service' },
    limit: { type: 'string', description: 'list: at most this many, newest first (default 50)' },
  },
  async run(ctx) {
    const [sub, id] = ctx.args
    if (!sub || !(SUBCOMMANDS as readonly string[]).includes(sub))
      throw new CliError(
        'USAGE',
        `use one of: ${SUBCOMMANDS.map((s) => `tmn dlq ${s}`).join(', ')}.`,
        2,
      )
    const action = sub as Action
    const group = typeof ctx.flags.group === 'string' ? ctx.flags.group : undefined
    if (action === 'list') {
      const limit = ctx.flags.limit === undefined ? 50 : Number(ctx.flags.limit)
      if (!Number.isInteger(limit) || limit < 1)
        throw new CliError('USAGE', '--limit must be a whole number from 1.', 2)
      const answer = (await ask(ctx, { action, limit, ...(group && { group }) })) as {
        letters: DeadLetter[]
        total: number
      }
      if (answer.letters.length === 0) ctx.print(success('no dead letters'))
      else {
        ctx.print(
          `${'id'.padEnd(8)} ${'service'.padEnd(16)} ${'topic'.padEnd(32)} tries  failed at                 reason`,
        )
        for (const letter of answer.letters) ctx.print(line(letter))
        if (answer.total > answer.letters.length)
          ctx.print(`... ${answer.total - answer.letters.length} more (--limit)`)
      }
      return { letters: answer.letters, total: answer.total }
    }
    if (!id) throw new CliError('USAGE', `say which dead letter: tmn dlq ${action} <id>.`, 2)
    if (action === 'discard' && !ctx.yes)
      throw new CliError(
        'CONFIRM',
        `discarding deletes the message for good. Run 'tmn dlq show ${id}' first, then 'tmn dlq discard ${id} --yes'.`,
        1,
      )
    const answer = (await ask(ctx, { action, id, ...(group && { group }) })) as {
      letter: DeadLetter
      done?: boolean
    }
    const { letter } = answer
    if (action === 'show') {
      ctx.print(stored`id        ${letter.id}`)
      ctx.print(stored`service   ${letter.group}`)
      ctx.print(stored`topic     ${letter.message.topic}`)
      ctx.print(
        stored`message   ${letter.message.id} from ${letter.message.source} at ${letter.message.occurredAt}`,
      )
      ctx.print(stored`request   ${letter.message.requestId ?? '-'}`)
      ctx.print(stored`tries     ${letter.attempts}, gave up at ${letter.failedAt}`)
      ctx.print(stored`reason    ${letter.reason}`)
      ctx.print(`payload   ${JSON.stringify(letter.message.payload, null, 2)}`)
      return { letter }
    }
    if (!answer.done) throw new CliError('NOT_FOUND', `dead letter '${id}' is gone already.`)
    ctx.print(
      success(
        action === 'retry'
          ? stored`${id} delivered again to ${letter.group}`
          : stored`${id} discarded`,
      ),
    )
    return { id, group: letter.group, action }
  },
}
