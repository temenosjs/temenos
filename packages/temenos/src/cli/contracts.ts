// The system's contracts package (MICROSERVICES §12, ADR-113): what it exports, how it changed
// since the recorded snapshot, and which services publish and consume each contract.
import { existsSync } from 'node:fs'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { CliError } from './errors'
import { inspectApp } from './inspect/worker'
import type { FoundWorkspace } from './workspace'

/** One exported event or command, as `tmn contracts` sees it. */
export interface ContractEntry {
  /** The name it is exported under. */
  readonly export: string
  readonly kind: 'event' | 'command'
  readonly name: string
  /** `null` for an event without a version (it never leaves its app). */
  readonly version: number | null
  readonly owner: string | null
  readonly orderKey: string | null
  /** The earlier version this one also publishes (`alsoAs`). */
  readonly alsoAs: number | null
  /** The JSON Schema of the data. */
  readonly schema: Record<string, unknown>
}

/** The file that records the contracts as last accepted (commit it). */
export const SNAPSHOT_FILE = 'contracts.json'

export interface Snapshot {
  /** By `<kind> <name> v<version>`. */
  readonly contracts: Record<string, Omit<ContractEntry, 'export' | 'alsoAs'>>
}

export interface Change {
  readonly contract: string
  readonly message: string
}

export interface Comparison {
  readonly breaking: Change[]
  readonly compatible: Change[]
}

export const contractKey = (c: Pick<ContractEntry, 'kind' | 'name' | 'version'>) =>
  `${c.kind} ${c.name} v${c.version}`

/** The contracts package's folder and entry file. */
export async function contractsPackage(
  found: FoundWorkspace,
): Promise<{ dir: string; entry: string }> {
  const dir = join(found.root, 'packages', 'contracts')
  const manifest = JSON.parse(
    await readFile(join(dir, 'package.json'), 'utf8').catch(() => {
      throw new CliError(
        'NO_CONTRACTS',
        `there is no contracts package at ${relative(found.root, dir) || '.'}: 'tmn new system' makes one (packages/contracts).`,
      )
    }),
  ) as { exports?: unknown; main?: string }
  const exported = manifest.exports as Record<string, unknown> | string | undefined
  const dot = typeof exported === 'string' ? exported : exported?.['.']
  const entry = resolve(dir, typeof dot === 'string' ? dot : (manifest.main ?? 'src/index.ts'))
  if (!existsSync(entry))
    throw new CliError('NO_CONTRACTS', `the contracts package's entry ${entry} does not exist.`)
  return { dir, entry }
}

/** Loads the contracts package in the CLI's worker and lists what it exports. */
export async function loadContracts(found: FoundWorkspace): Promise<ContractEntry[]> {
  const { entry } = await contractsPackage(found)
  const answer = await inspectApp<{ contracts: ContractEntry[] }>(found.root, entry, 'contracts')
  return answer.contracts
}

/** Problems in the package itself: duplicates, unversioned events, a broken `alsoAs`. */
export function lint(contracts: readonly ContractEntry[]): {
  errors: string[]
  warnings: string[]
} {
  const errors: string[] = []
  const warnings: string[] = []
  const seen = new Map<string, ContractEntry>()
  for (const c of contracts) {
    if (c.version === null) {
      warnings.push(
        `${c.export} (${c.name}) has no version, so it never leaves its app: add { version: 1 } to share it`,
      )
      continue
    }
    const topic = `${c.name} v${c.version}`
    const other = seen.get(topic)
    if (other && other !== c)
      errors.push(
        `${c.export} and ${other.export} are both ${topic}: one name and version is one contract`,
      )
    seen.set(topic, c)
  }
  for (const c of contracts) {
    if (c.alsoAs === null) continue
    if (!contracts.some((o) => o.name === c.name && o.version === c.alsoAs && o.kind === c.kind))
      errors.push(
        `${c.export} also publishes ${c.name} v${c.alsoAs}, which the package does not export: export it`,
      )
  }
  return { errors, warnings }
}

export function snapshotOf(contracts: readonly ContractEntry[]): Snapshot {
  const entries = contracts
    .filter((c) => c.version !== null)
    .map((c) => {
      const { export: _export, alsoAs: _alsoAs, ...rest } = c
      return [contractKey(c), rest] as const
    })
    .sort(([a], [b]) => a.localeCompare(b))
  return { contracts: Object.fromEntries(entries) }
}

export async function readSnapshot(dir: string): Promise<Snapshot | undefined> {
  const file = join(dir, SNAPSHOT_FILE)
  if (!existsSync(file)) return undefined
  return JSON.parse(await readFile(file, 'utf8')) as Snapshot
}

export async function writeSnapshot(dir: string, snapshot: Snapshot): Promise<string> {
  const file = join(dir, SNAPSHOT_FILE)
  await writeFile(file, `${JSON.stringify(snapshot, null, 2)}\n`)
  return file
}

type Schema = Record<string, unknown>

/** Keywords that only describe a value; changing them breaks nobody. */
const NOTES = new Set(['description', 'title', 'examples', 'default', '$id', 'format'])

const strip = (schema: unknown): unknown => {
  if (Array.isArray(schema)) return schema.map(strip)
  if (!schema || typeof schema !== 'object') return schema
  return Object.fromEntries(
    Object.entries(schema as Schema)
      .filter(([k]) => !NOTES.has(k))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => [k, strip(v)]),
  )
}

const typeText = (schema: Schema): string => {
  if (Array.isArray(schema.anyOf))
    return (schema.anyOf as Schema[])
      .map((s) => ('const' in s ? JSON.stringify(s.const) : typeText(s)))
      .join(' | ')
  if ('const' in schema) return JSON.stringify(schema.const)
  if (schema.type === 'array') return `${typeText((schema.items as Schema) ?? {})}[]`
  return String(schema.type ?? 'unknown')
}

/**
 * The changes from `before` to `after` that break a consumer: a field removed or renamed, a type
 * changed, a field that became required (or a required one added), one that is no longer required.
 * Adding an optional field is compatible.
 */
export function compareSchemas(before: Schema, after: Schema, path = ''): Comparison {
  const breaking: Change[] = []
  const compatible: Change[] = []
  const at = (field: string) => (path ? `${path}.${field}` : field)
  const isObject = (s: Schema) => s.type === 'object' && typeof s.properties === 'object'
  if (isObject(before) && isObject(after)) {
    const a = before.properties as Record<string, Schema>
    const b = after.properties as Record<string, Schema>
    const reqA = new Set((before.required as string[] | undefined) ?? [])
    const reqB = new Set((after.required as string[] | undefined) ?? [])
    for (const field of Object.keys(a)) {
      if (!(field in b)) {
        breaking.push({ contract: '', message: `field ${at(field)} was removed (or renamed)` })
        continue
      }
      if (reqA.has(field) && !reqB.has(field))
        breaking.push({
          contract: '',
          message: `field ${at(field)} is no longer required: consumers rely on it`,
        })
      if (!reqA.has(field) && reqB.has(field))
        breaking.push({ contract: '', message: `field ${at(field)} became required` })
      const inner = compareSchemas(a[field] as Schema, b[field] as Schema, at(field))
      breaking.push(...inner.breaking)
      compatible.push(...inner.compatible)
    }
    for (const field of Object.keys(b)) {
      if (field in a) continue
      if (reqB.has(field))
        breaking.push({ contract: '', message: `required field ${at(field)} was added` })
      else compatible.push({ contract: '', message: `optional field ${at(field)} was added` })
    }
    return { breaking, compatible }
  }
  if (before.type === 'array' && after.type === 'array') {
    const inner = compareSchemas(
      (before.items as Schema) ?? {},
      (after.items as Schema) ?? {},
      `${path}[]`,
    )
    return inner
  }
  if (JSON.stringify(strip(before)) !== JSON.stringify(strip(after)))
    breaking.push({
      contract: '',
      message: `${path ? `field ${path}` : 'the data'} changed type: ${typeText(before)} → ${typeText(after)}`,
    })
  return { breaking, compatible }
}

/** What changed between the recorded snapshot and the package now. */
export function compare(before: Snapshot, now: Snapshot): Comparison {
  const breaking: Change[] = []
  const compatible: Change[] = []
  for (const [key, old] of Object.entries(before.contracts)) {
    const current = now.contracts[key]
    if (!current) {
      breaking.push({
        contract: key,
        message: 'was removed: services still on it stop receiving it',
      })
      continue
    }
    if (old.owner !== current.owner)
      breaking.push({
        contract: key,
        message: `changed owner from ${old.owner} to ${current.owner}`,
      })
    if (old.orderKey !== current.orderKey)
      compatible.push({
        contract: key,
        message: current.orderKey
          ? `is now ordered by ${current.orderKey}`
          : 'is no longer ordered',
      })
    const schema = compareSchemas(old.schema, current.schema)
    for (const change of schema.breaking) breaking.push({ contract: key, message: change.message })
    for (const change of schema.compatible)
      compatible.push({ contract: key, message: change.message })
  }
  for (const key of Object.keys(now.contracts))
    if (!(key in before.contracts)) compatible.push({ contract: key, message: 'was added' })
  return { breaking, compatible }
}

/** Which services publish and consume each contract (`tmn contracts graph`, `tmn doctor --system`). */
export interface Usage {
  /** By contract key: the services that `emit`/`send` it, and that `on`/`handle` it. */
  readonly publishers: Map<string, Set<string>>
  readonly consumers: Map<string, Set<string>>
  /** By contract key: `service: file:line` of each `handle`. */
  readonly handlers: Map<string, string[]>
}

async function sourceFiles(dir: string): Promise<string[]> {
  if (!existsSync(dir)) return []
  const found: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) found.push(...(await sourceFiles(path)))
    else if (/\.[cm]?tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')) found.push(path)
  }
  return found
}

const IMPORTS = /import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g
const USE = /\b(emit|send|on|handle|from)\s*\(\s*([A-Za-z_$][\w$]*)\b/g
/** A saga step that waits for (or fails on) a contract: `waitFor: X` or `waitFor: { event: X`. */
const WAIT = /\b(?:waitFor|failOn)\s*:\s*(?:\{\s*event\s*:\s*)?([A-Za-z_$][\w$]*)\b/g

/**
 * Reads each service's source for the contracts it imports from `@<system>/contracts` and the
 * `emit`, `send`, `on` and `handle` calls that use them. Files outside `test/` only.
 */
export async function contractUsage(
  found: FoundWorkspace,
  contracts: readonly ContractEntry[],
): Promise<Usage> {
  const usage: Usage = { publishers: new Map(), consumers: new Map(), handlers: new Map() }
  const byExport = new Map(contracts.map((c) => [c.export, c]))
  const add = (map: Map<string, Set<string>>, key: string, service: string) => {
    const set = map.get(key) ?? new Set()
    set.add(service)
    map.set(key, set)
  }
  const pkg = `@${found.workspace.name}/contracts`
  for (const [service, entry] of Object.entries(found.workspace.services)) {
    const dir = resolve(found.root, entry.path)
    for (const file of await sourceFiles(join(dir, 'src'))) {
      const source = await readFile(file, 'utf8')
      const local = new Map<string, ContractEntry>()
      for (const match of source.matchAll(IMPORTS)) {
        if (match[2] !== pkg && !match[2]?.startsWith(`${pkg}/`)) continue
        for (const part of (match[1] ?? '').split(',')) {
          const [name, alias] = part
            .replace(/^\s*type\s+/, '')
            .split(/\s+as\s+/)
            .map((s) => s.trim())
          const contract = name ? byExport.get(name) : undefined
          if (contract) local.set(alias || (name as string), contract)
        }
      }
      if (local.size === 0) continue
      for (const match of source.matchAll(WAIT)) {
        const contract = local.get(match[1] ?? '')
        if (contract) add(usage.consumers, contractKey(contract), service)
      }
      for (const match of source.matchAll(USE)) {
        const contract = local.get(match[2] ?? '')
        if (!contract) continue
        const key = contractKey(contract)
        const verb = match[1]
        if (verb === 'emit' || verb === 'send') {
          add(usage.publishers, key, service)
          // an emit with alsoAs publishes the earlier version too
          if (contract.alsoAs !== null)
            add(usage.publishers, contractKey({ ...contract, version: contract.alsoAs }), service)
        } else {
          // on, handle, and a read model's .from
          add(usage.consumers, key, service)
          if (verb === 'handle') {
            const line = source.slice(0, match.index).split('\n').length
            const where = `${service}: ${relative(found.root, file).split(sep).join('/')}:${line}`
            usage.handlers.set(key, [...(usage.handlers.get(key) ?? []), where])
          }
        }
      }
    }
  }
  return usage
}

/** The `commands` check of `tmn doctor --system`: one handler per command, in its owner. */
export function commandProblems(
  found: FoundWorkspace,
  contracts: readonly ContractEntry[],
  usage: Usage,
): { errors: string[]; warnings: string[] } {
  const errors: string[] = []
  const warnings: string[] = []
  for (const c of contracts) {
    if (c.kind !== 'command') continue
    const key = contractKey(c)
    if (c.owner && !(c.owner in found.workspace.services)) {
      errors.push(`${key}: its owner '${c.owner}' is not a service of the workspace`)
      continue
    }
    const handlers = usage.handlers.get(key) ?? []
    const services = [...(usage.consumers.get(key) ?? [])]
    if (handlers.length === 0) {
      if (usage.publishers.get(key)?.size)
        errors.push(
          `${key}: sent by ${[...(usage.publishers.get(key) ?? [])].join(', ')} but no service handles it; handle it in ${c.owner}`,
        )
      else warnings.push(`${key}: no service handles it yet (its owner is ${c.owner})`)
      continue
    }
    if (handlers.length > 1)
      errors.push(
        `${key}: handled ${handlers.length} times, a command has exactly one handler:\n  ${handlers.join('\n  ')}`,
      )
    for (const service of services)
      if (service !== c.owner)
        errors.push(`${key}: handled in ${service}, but its owner is ${c.owner}`)
  }
  return { errors, warnings }
}
