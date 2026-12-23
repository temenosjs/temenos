import { TemenosConfigError } from '../errors/config-error'
import { assertServiceName, isServiceName } from '../services/names'

/** One service of a workspace. */
export interface WorkspaceService {
  /** The service's folder, relative to the workspace root: `'services/catalog'`. */
  path: string
  /** The port it listens on in development. Every service has its own. */
  port: number
}

/** What `temenos.workspace.ts` describes: the services of one system and what they share. */
export interface WorkspaceOptions {
  /** The system's name, lowercase words joined by `-`: `'library-system'`. */
  name: string
  /** Every service, by name. The name is how other services call it: `service('catalog')`. */
  services: Record<string, WorkspaceService>
  /** The message broker the services share. Default `'postgres'`. */
  broker?: 'postgres' | 'nats'
  /** Where services keep their data. `'per-service'` (the only choice): each owns its database. */
  database?: 'per-service'
}

/** A workspace with its defaults applied. */
export interface Workspace<Services extends string = string> {
  readonly name: string
  readonly services: Readonly<Record<Services, Readonly<WorkspaceService>>>
  readonly broker: 'postgres' | 'nats'
  readonly database: 'per-service'
}

const fail = (message: string): never => {
  throw new TemenosConfigError(`defineWorkspace(): ${message}`)
}

/**
 * Describes a system of several Temenos JS services that live in one repository. Export it as the
 * default of `temenos.workspace.ts` at the repository root; `tmn dev --all`, `tmn doctor --system`
 * and `service()` (for addresses in development) read it.
 *
 * @example
 * import { defineWorkspace } from 'temenos/workspace'
 *
 * export default defineWorkspace({
 *   name: 'library-system',
 *   services: {
 *     catalog: { path: 'services/catalog', port: 3001 },
 *     loans: { path: 'services/loans', port: 3002 },
 *   },
 * })
 */
export function defineWorkspace<const Options extends WorkspaceOptions>(
  options: Options,
): Workspace<keyof Options['services'] & string> {
  if (typeof options !== 'object' || options === null) fail('pass an object.')
  if (!isServiceName(options.name)) {
    fail(
      `name '${String(options.name)}' must be lowercase letters and digits, words joined by '-', such as 'library-system'.`,
    )
  }
  const services = options.services
  if (typeof services !== 'object' || services === null || Array.isArray(services)) {
    fail(
      "services must be an object: services: { catalog: { path: 'services/catalog', port: 3001 } }.",
    )
  }
  const ports = new Map<number, string>()
  const paths = new Map<string, string>()
  const resolved: Record<string, WorkspaceService> = {}
  for (const [name, service] of Object.entries(services)) {
    assertServiceName(name, 'defineWorkspace({ services })')
    if (typeof service !== 'object' || service === null)
      fail(`services.${name} must be { path, port }.`)
    const { path, port } = service
    if (
      typeof path !== 'string' ||
      path === '' ||
      path.startsWith('/') ||
      /^[a-z]:/i.test(path) ||
      path.split(/[\\/]/).includes('..') ||
      // it is written into build scripts and compose files: nothing a shell or YAML would read
      !/^[A-Za-z0-9._\\/@-]+$/.test(path)
    ) {
      fail(
        `services.${name}.path must be a folder inside the workspace (letters, digits, '.', '_', '-', '@' and '/'), such as 'services/${name}', got '${String(path)}'.`,
      )
    }
    const folder = path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      fail(`services.${name}.port must be a whole number from 1 to 65535, got ${String(port)}.`)
    }
    const samePort = ports.get(port)
    if (samePort) fail(`services ${samePort} and ${name} both use port ${port}. Give each its own.`)
    const samePath = paths.get(folder)
    if (samePath)
      fail(`services ${samePath} and ${name} both live in '${folder}'. Give each its own folder.`)
    ports.set(port, name)
    paths.set(folder, name)
    resolved[name] = Object.freeze({ path: folder, port })
  }
  const broker = options.broker ?? 'postgres'
  if (broker !== 'postgres' && broker !== 'nats') {
    fail(`broker must be 'postgres' or 'nats', got '${String(broker)}'.`)
  }
  const database = options.database ?? 'per-service'
  if (database !== 'per-service') fail(`database must be 'per-service', got '${String(database)}'.`)
  return Object.freeze({
    name: options.name,
    services: Object.freeze(resolved),
    broker,
    database,
  }) as Workspace<keyof Options['services'] & string>
}
