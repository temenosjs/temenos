import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { parseSync } from 'oxc-parser'
import { defineWorkspace, type Workspace } from '../workspace'
import { findWorkspaceFile, readWorkspace, WORKSPACE_FILE } from '../workspace/load'
import { CliError } from './errors'

interface Node {
  type: string
  start: number
  end: number
  [key: string]: unknown
}

/** A workspace as the CLI sees it: the file, its root folder and its contents. */
export interface FoundWorkspace {
  readonly file: string
  readonly root: string
  readonly workspace: Workspace
}

function servicesObject(file: string, source: string): { root: Node; services: Node } {
  const result = parseSync(file, source, { lang: 'ts' })
  if (result.errors.length > 0)
    throw new CliError(
      'INVALID_WORKSPACE',
      `${file} does not parse: ${result.errors[0]?.message ?? 'syntax error'}`,
    )
  const body = (result.program as unknown as { body: Node[] }).body
  const exported = body.find((s) => s.type === 'ExportDefaultDeclaration')
  let value = exported?.declaration as Node | undefined
  if (value?.type === 'CallExpression') value = (value.arguments as Node[])[0]
  const services =
    value?.type === 'ObjectExpression'
      ? ((value.properties as Node[]).find((p) => keyOf(p) === 'services')?.value as
          | Node
          | undefined)
      : undefined
  if (!value || services?.type !== 'ObjectExpression')
    throw new CliError(
      'INVALID_WORKSPACE',
      `${file}: expected export default defineWorkspace({ name, services: { ... } }).`,
    )
  return { root: value, services }
}

const keyOf = (property: Node): string | undefined => {
  const key = property.key as Node | undefined
  if (!key) return undefined
  if (key.type === 'Identifier') return key.name as string
  if (key.type === 'Literal' && typeof key.value === 'string') return key.value
  return undefined
}

const literal = (node: Node | undefined): unknown =>
  node?.type === 'Literal' ? node.value : undefined

/**
 * Reads `temenos.workspace.ts` without running it, so `tmn` works in a system that is not installed
 * yet. A file whose values are not plain literals is run instead (Bun loads TypeScript).
 */
export function parseWorkspace(file: string, source: string): Workspace {
  const { root, services } = servicesObject(file, source)
  const options: Record<string, unknown> = {}
  const listed: Record<string, unknown> = {}
  for (const property of root.properties as Node[]) {
    const key = keyOf(property)
    if (key === 'services') continue
    if (key) options[key] = literal(property.value as Node)
  }
  for (const property of services.properties as Node[]) {
    const name = keyOf(property)
    const value = property.value as Node
    if (!name || value.type !== 'ObjectExpression') return readWorkspace(file)
    const entry: Record<string, unknown> = {}
    for (const inner of value.properties as Node[]) {
      const key = keyOf(inner)
      if (key) entry[key] = literal(inner.value as Node)
    }
    if (entry.path === undefined || entry.port === undefined) return readWorkspace(file)
    listed[name] = entry
  }
  if (typeof options.name !== 'string') return readWorkspace(file)
  try {
    return defineWorkspace({ ...options, services: listed } as never)
  } catch (error) {
    throw new CliError(
      'INVALID_WORKSPACE',
      `${file}: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

/** The workspace `cwd` is in, or a `NO_WORKSPACE` error that says how to make one. */
export async function requireWorkspace(cwd: string): Promise<FoundWorkspace> {
  const file = findWorkspaceFile(cwd)
  if (!file || !existsSync(file))
    throw new CliError(
      'NO_WORKSPACE',
      `no ${WORKSPACE_FILE} here or in a folder above. Create a system with 'tmn new system <folder>'.`,
    )
  return {
    file,
    root: dirname(file),
    workspace: parseWorkspace(file, await readFile(file, 'utf8')),
  }
}

/** Adds `name: { path, port }` to the services of the workspace file's source. */
export function addWorkspaceService(
  file: string,
  source: string,
  name: string,
  service: { path: string; port: number },
): string {
  const { services } = servicesObject(file, source)
  const entry = `${/^[a-z][a-z0-9]*$/.test(name) ? name : `'${name}'`}: { path: '${service.path}', port: ${service.port} },`
  const properties = services.properties as Node[]
  const last = properties.at(-1)
  const lineStart = source.lastIndexOf('\n', services.start) + 1
  const indent = /^\s*/.exec(source.slice(lineStart))?.[0] ?? ''
  if (!last) {
    return `${source.slice(0, services.start)}{\n${indent}  ${entry}\n${indent}}${source.slice(services.end)}`
  }
  const after = source.slice(last.end).match(/^\s*,/)
  const at = last.end + (after ? after[0].length : 0)
  return `${source.slice(0, last.end)}${after ? '' : ','}${source.slice(last.end, at)}\n${indent}  ${entry}${source.slice(at)}`
}
