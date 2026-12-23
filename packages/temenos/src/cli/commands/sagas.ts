import type { SagaRecord, SagaStatus } from '../../plugins/contracts'
import { CliError } from '../errors'
import { inspectApp } from '../inspect/worker'
import type { Command, CommandContext } from '../runner'
import { plain, success } from '../ui'

const SUBCOMMANDS = ['list', 'show', 'retry'] as const
type Action = (typeof SUBCOMMANDS)[number]
const STATUSES: readonly SagaStatus[] = [
  'running',
  'waiting',
  'compensating',
  'done',
  'compensated',
  'failed',
]

const ask = (
  ctx: CommandContext,
  request: { action: Action; id?: string; name?: string; status?: SagaStatus[]; limit?: number },
) => {
  const project = ctx.project()
  return inspectApp<Record<string, unknown>>(
    project.root,
    project.app,
    'sagas',
    JSON.stringify(request),
  )
}

const stepOf = (s: SagaRecord) => s.log.at(-1)?.step || '-'

const line = (s: SagaRecord) =>
  `${s.id.padEnd(36)} ${s.name.padEnd(20)} ${s.status.padEnd(12)} ${stepOf(s).padEnd(16)} ${String(s.updatedAt)}  ${plain((s.error ?? '').split('\n')[0]?.slice(0, 60) ?? '')}`

/** `tmn sagas`: the app's saga runs, from its saga table (ADR-114). */
export const sagasCommand: Command = {
  name: 'sagas',
  summary: 'Saga runs: list them, show one step by step, retry one that stopped',
  usage:
    'sagas list [--name <saga>] [--status <status,...>] [--limit <n>] | show <id> | retry <id>',
  flags: {
    name: { type: 'string', description: 'list: only the runs of this saga' },
    status: {
      type: 'string',
      description: `list: only these statuses, comma-separated (${STATUSES.join(', ')})`,
    },
    limit: { type: 'string', description: 'list: at most this many, newest first (default 50)' },
  },
  async run(ctx) {
    const [sub, id] = ctx.args
    if (!sub || !(SUBCOMMANDS as readonly string[]).includes(sub))
      throw new CliError(
        'USAGE',
        `use one of: ${SUBCOMMANDS.map((s) => `tmn sagas ${s}`).join(', ')}.`,
        2,
      )
    const action = sub as Action
    if (action === 'list') {
      const limit = ctx.flags.limit === undefined ? 50 : Number(ctx.flags.limit)
      if (!Number.isInteger(limit) || limit < 1)
        throw new CliError('USAGE', '--limit must be a whole number from 1.', 2)
      const status =
        typeof ctx.flags.status === 'string'
          ? ctx.flags.status.split(',').map((s) => s.trim())
          : undefined
      const unknown = status?.filter((s) => !(STATUSES as readonly string[]).includes(s))
      if (unknown?.length)
        throw new CliError(
          'USAGE',
          `unknown status ${unknown.join(', ')}: use ${STATUSES.join(', ')}.`,
          2,
        )
      const name = typeof ctx.flags.name === 'string' ? ctx.flags.name : undefined
      const answer = (await ask(ctx, {
        action,
        limit,
        ...(name && { name }),
        ...(status && { status: status as SagaStatus[] }),
      })) as { sagas: SagaRecord[] }
      if (answer.sagas.length === 0) ctx.print(success('no saga runs'))
      else {
        ctx.print(
          `${'id'.padEnd(36)} ${'saga'.padEnd(20)} ${'status'.padEnd(12)} ${'last step'.padEnd(16)} updated                   error`,
        )
        for (const saga of answer.sagas) ctx.print(line(saga))
      }
      return { sagas: answer.sagas }
    }
    if (!id) throw new CliError('USAGE', `say which saga run: tmn sagas ${action} <id>.`, 2)
    const answer = (await ask(ctx, { action, id })) as { saga: SagaRecord; retried?: boolean }
    const { saga } = answer
    if (action === 'show') {
      ctx.print(`id        ${saga.id}`)
      ctx.print(`saga      ${saga.name}`)
      ctx.print(`status    ${saga.status}${saga.error ? ` (${plain(saga.error)})` : ''}`)
      ctx.print(`started   ${String(saga.createdAt)} by request ${saga.requestId ?? '-'}`)
      if (saga.deadline) ctx.print(`deadline  ${String(saga.deadline)}`)
      ctx.print(`input     ${JSON.stringify(saga.input)}`)
      ctx.print('steps')
      for (const entry of saga.log)
        ctx.print(
          `  ${entry.at}  ${(entry.step || '(saga)').padEnd(16)} ${entry.outcome.padEnd(9)} ${plain(entry.error ?? '')}`,
        )
      ctx.print(`results   ${JSON.stringify(saga.results, null, 2)}`)
      return { saga }
    }
    ctx.print(success(`${id} picked up again: it carries on undoing from ${stepOf(saga)}`))
    return { id, retried: true }
  },
}
