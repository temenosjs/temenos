import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, relative, resolve } from 'node:path'
import { natsAuthorization, natsPasswordVariable, publishedTopics } from '../broker-permissions'
import {
  type Change,
  type Comparison,
  compare,
  contractKey,
  contractsPackage,
  contractUsage,
  lint,
  loadContracts,
  readSnapshot,
  SNAPSHOT_FILE,
  snapshotOf,
  writeSnapshot,
} from '../contracts'
import { CliError } from '../errors'
import type { Command, CommandContext } from '../runner'
import { note, success } from '../ui'
import { requireWorkspace } from '../workspace'

const SUBCOMMANDS = ['check', 'update', 'graph', 'permissions'] as const

const changeLine = (c: Change) => `  ${c.contract}: ${c.message}`

async function load(ctx: CommandContext) {
  const found = await requireWorkspace(ctx.cwd)
  const { dir } = await contractsPackage(found)
  const contracts = await loadContracts(found)
  const problems = lint(contracts)
  for (const warning of problems.warnings) ctx.log(`warning: ${warning}`)
  if (problems.errors.length)
    throw new CliError(
      'CONTRACTS_INVALID',
      `the contracts package has problems:\n  ${problems.errors.join('\n  ')}`,
      1,
      { problems: problems.errors },
    )
  return { found, dir, contracts }
}

/** `tmn contracts check`: fails when the package breaks a consumer of the recorded contracts. */
async function check(ctx: CommandContext) {
  const { found, dir, contracts } = await load(ctx)
  const recorded = await readSnapshot(dir)
  const file = relative(found.root, `${dir}/${SNAPSHOT_FILE}`)
  if (!recorded)
    throw new CliError(
      'CONTRACTS_NO_SNAPSHOT',
      `${file} does not exist yet: run 'tmn contracts update' and commit it. 'check' compares the contracts with it.`,
    )
  const changes: Comparison = compare(recorded, snapshotOf(contracts))
  if (changes.breaking.length)
    throw new CliError(
      'CONTRACTS_BREAKING',
      `${changes.breaking.length} breaking change${changes.breaking.length === 1 ? '' : 's'} to the contracts:\n${changes.breaking.map(changeLine).join('\n')}\nPublish a new version alongside the old one instead (event(…, { version: 2, alsoAs: { event: V1, map } })). To accept the break on purpose: 'tmn contracts update --accept-breaking'.`,
      1,
      { ...changes },
    )
  const count = Object.keys(snapshotOf(contracts).contracts).length
  ctx.print(success(`${count} contract${count === 1 ? '' : 's'}, no breaking change`))
  if (changes.compatible.length) {
    ctx.print(note(`compatible changes not recorded in ${file} yet ('tmn contracts update'):`))
    for (const c of changes.compatible) ctx.print(changeLine(c))
  }
  return { contracts: count, ...changes }
}

/** `tmn contracts update [--accept-breaking]`: records the contracts as they are now. */
async function update(ctx: CommandContext) {
  const { found, dir, contracts } = await load(ctx)
  const now = snapshotOf(contracts)
  const recorded = await readSnapshot(dir)
  const changes: Comparison = recorded ? compare(recorded, now) : { breaking: [], compatible: [] }
  if (changes.breaking.length && ctx.flags['accept-breaking'] !== true)
    throw new CliError(
      'CONTRACTS_BREAKING',
      `not recorded: ${changes.breaking.length} breaking change${changes.breaking.length === 1 ? '' : 's'}:\n${changes.breaking.map(changeLine).join('\n')}\nIf every service has moved off what breaks, run 'tmn contracts update --accept-breaking'.`,
      1,
      { ...changes },
    )
  const file = await writeSnapshot(dir, now)
  ctx.print(
    success(
      `recorded ${Object.keys(now.contracts).length} contracts in ${relative(found.root, file)}`,
    ),
  )
  return { file, ...changes }
}

/** `tmn contracts graph`: who publishes and who consumes each contract. */
async function graph(ctx: CommandContext) {
  const { found, contracts } = await load(ctx)
  const usage = await contractUsage(found, contracts)
  const rows = contracts
    .filter((c) => c.version !== null)
    .map((c) => {
      const key = contractKey(c)
      return {
        kind: c.kind,
        name: c.name,
        version: c.version,
        owner: c.owner,
        publishers: [...(usage.publishers.get(key) ?? [])].sort(),
        consumers: [...(usage.consumers.get(key) ?? [])].sort(),
      }
    })
    .sort((a, b) => `${a.name} ${a.version}`.localeCompare(`${b.name} ${b.version}`))
  if (rows.length === 0)
    ctx.print('the contracts package exports no versioned event or command yet')
  for (const row of rows) {
    const label = `${row.kind} ${row.name} v${row.version}${row.owner ? ` (owner ${row.owner})` : ''}`
    const from = row.publishers.join(', ') || 'nobody'
    const to = row.consumers.join(', ') || 'nobody'
    ctx.print(`${label}\n  ${from} → ${to}`)
  }
  return { contracts: rows }
}

/** `tmn contracts permissions`: broker users that may publish only what each service emits. */
async function permissions(ctx: CommandContext) {
  const { found, contracts } = await load(ctx)
  const usage = await contractUsage(found, contracts)
  const services = Object.keys(found.workspace.services).sort()
  const topics = publishedTopics(services, contracts, usage)
  const config = natsAuthorization(topics)
  const out = typeof ctx.flags.out === 'string' ? ctx.flags.out : undefined
  if (out) {
    const path = resolve(found.root, out)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, config)
    ctx.print(success(`wrote ${relative(found.root, path)}: one NATS user per service`))
  } else ctx.print(config.trimEnd())
  return {
    services: Object.fromEntries(
      [...topics].map(([service, list]) => [
        service,
        { publishes: list, passwordVariable: natsPasswordVariable(service) },
      ]),
    ),
    ...(out ? { file: out } : { config }),
  }
}

/** `tmn contracts`: the system's shared events and commands (MICROSERVICES §12, ADR-113). */
export const contractsCommand: Command = {
  name: 'contracts',
  summary: "Check the system's shared events and commands for breaking changes; show who uses them",
  usage: 'contracts check | update [--accept-breaking] | graph | permissions [--out <file>]',
  flags: {
    'accept-breaking': {
      type: 'boolean',
      description: 'update: record the contracts even though they break a consumer',
    },
    out: {
      type: 'string',
      description: 'permissions: write the NATS authorization file here instead of printing it',
    },
  },
  async run(ctx) {
    const [sub] = ctx.args
    if (sub === 'check') return check(ctx)
    if (sub === 'update') return update(ctx)
    if (sub === 'graph') return graph(ctx)
    if (sub === 'permissions') return permissions(ctx)
    throw new CliError(
      'USAGE',
      `use one of: ${SUBCOMMANDS.map((s) => `tmn contracts ${s}`).join(', ')}.`,
      2,
    )
  },
}
