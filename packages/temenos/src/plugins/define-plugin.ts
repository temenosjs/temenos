import { Value } from '@sinclair/typebox/value'
import { type AnyElysia, Elysia, type t } from 'elysia'
import { TypeCompiler } from 'elysia/type-system'
import type { Command } from '../cli/runner'
import { failedToStart } from '../elysia/shutdown'
import type { Env } from '../env'
import { defineEnvOf, getEnvMeta } from '../env/define-env'
import { TemenosConfigError } from '../errors/config-error'
import { type Logger, type LoggerSettings, type LogSink, loggerSettingsOf } from '../logger/logger'
import { TEMENOS_VERSION } from '../version'
import type { Contract, ImplementationOf } from './contracts'
import { currentRegistry, provide, type Registry, registryOf } from './registry'

/** Where a plugin's commands are kept in the app's store, for the CLI (`<prefix><plugin name>`). */
export const COMMANDS_KEY = 'temenos:commands:'
/** Where a plugin's OpenAPI additions are kept in the app's store (`<prefix><plugin name>`). */
export const OPENAPI_KEY = 'temenos:openapi:'
/** The property of a plugin function that holds its definition, for `tmn plugin check`. */
export const PLUGIN_DEFINITION = Symbol.for('temenos.plugin')

type TProperties = Parameters<typeof t.Object>[0]
type TObjectSchema = ReturnType<typeof t.Object>

/** What `setup`, `onStart` and `onStop` receive. */
export interface PluginContext<Options, EnvValues> {
  /** The plugin's name. */
  readonly name: string
  /** The options after defaults and validation. */
  readonly options: Options
  /** The plugin's environment variables, validated at startup. */
  readonly env: EnvValues
  /** The app logger, with the plugin name added to every line. */
  readonly logger: Logger
  /** The app this plugin runs in. */
  readonly app: AnyElysia
  /** Registers the implementation of a contract listed in `provides` (call it in `setup`). */
  provide<C extends Contract>(contract: C, implementation: ImplementationOf<C>): void
  /**
   * Receives every line the app logs, as an object, after level checks and redaction: for a plugin
   * that ships logs somewhere (OpenTelemetry, a log service). Call it in `setup`; a later call
   * replaces the plugin's earlier sink. Keep it fast and synchronous (queue, then send in batches),
   * do not log from it, and do not throw: an error it throws is ignored.
   */
  onLog(sink: LogSink): void
}

/**
 * What a plugin adds to the app's OpenAPI document, for routes the app cannot describe itself (a
 * library that serves its own routes behind one catch-all handler). Plain OpenAPI objects.
 */
export interface OpenAPIAdditions {
  /** OpenAPI path items keyed by the full path clients call (`/api/auth/sign-in/email`). */
  paths?: Record<string, Record<string, unknown>>
  /** Component maps by section (`schemas`, `securitySchemes`, ...). */
  components?: Record<string, Record<string, unknown>>
  /** Tags the operations use, with their descriptions. */
  tags?: readonly { name: string; description?: string }[]
}

/** The fields of `definePlugin`. Every field except `name` is optional. */
export interface PluginDefinition<
  Schema extends TObjectSchema,
  EnvSchema extends TProperties,
  Routes extends AnyElysia,
> {
  /** Lower-case, dashes allowed (`'razorpay'`). Used as the prefix of tables, events and codes. */
  name: string
  /** The Temenos JS versions this plugin works with, as a semver range. Checked at startup. */
  temenos?: string
  /** Options as a TypeBox object schema; defaults are applied and unknown options are rejected. */
  options?: Schema
  /** Environment variables the plugin needs, validated like `defineEnv`. */
  env?: EnvSchema
  /** The contract(s) this plugin implements. Call `ctx.provide(...)` in `setup`. */
  provides?: Contract | readonly Contract[]
  /** Database tables the plugin owns (connected by the database plugin). */
  tables?: readonly unknown[]
  /** Events the plugin emits (connected by the event system). */
  events?: Record<string, unknown>
  /** The plugin's routes. Use the plugin's `prefix` option so users can move them. */
  routes?: (options: Schema['static']) => Routes
  /** Jobs and cron definitions, mounted with the plugin. */
  jobs?: readonly AnyElysia[]
  /**
   * Return `false` or throw when the plugin's dependency is down (used by `/ready`). It gets the
   * same context as `setup`, so it can reach what `setup` created.
   */
  health?: (ctx: PluginContext<Schema['static'], Env<EnvSchema>>) => unknown
  /** Runs once before the app serves, in `.use()` order. Register providers here. */
  setup?: (ctx: PluginContext<Schema['static'], Env<EnvSchema>>) => unknown
  /** Runs once after `setup`, in `.use()` order. Connect to services here. */
  onStart?: (ctx: PluginContext<Schema['static'], Env<EnvSchema>>) => unknown
  /** Runs when the app stops, in reverse start order. */
  onStop?: (ctx: PluginContext<Schema['static'], Env<EnvSchema>>) => unknown
  /**
   * CLI commands the plugin adds, made with `defineCommand` from `temenos/cli`. They run as
   * `tmn <plugin name> <command name>` in an app that uses the plugin.
   */
  commands?: readonly Command[]
  /**
   * Adds operations to the app's OpenAPI document (`/docs/json` and `tmn openapi`). Called once,
   * the first time the document is asked for, and only when the docs are on. Paths, components and
   * tags the app already documents win. Hide the plugin's own catch-all route with
   * `detail: { hide: true }`.
   */
  openapi?: (options: Schema['static']) => OpenAPIAdditions | Promise<OpenAPIAdditions>
}

/** What a plugin adds, for `tmn add` and tooling. */
export interface PluginMeta {
  readonly name: string
  readonly temenos: string | undefined
  readonly provides: readonly string[]
  readonly env: readonly { name: string; secret: boolean }[]
  readonly tables: readonly unknown[]
  readonly events: Readonly<Record<string, unknown>>
  readonly commands: readonly Command[]
}

let instanceId = 0

/** Each app's log sinks by plugin name: a plugin that runs `setup` again replaces its own. */
const logSinks = new WeakMap<LoggerSettings, Map<string, LogSink>>()

function assertName(name: string): void {
  if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(name)) {
    throw new TemenosConfigError(
      `definePlugin({ name: '${name}' }): the name must be lower-case letters, digits and dashes, starting with a letter, for example 'razorpay' or 'pg-boss'.`,
    )
  }
}

function assertVersion(name: string, range: string | undefined): void {
  if (range === undefined) return
  // a prerelease (1.0.0-next.1) is checked as its release (1.0.0)
  const installed = TEMENOS_VERSION.split('-')[0] as string
  if (!Bun.semver.satisfies(installed, range)) {
    throw new TemenosConfigError(
      `Plugin '${name}' needs temenos ${range} but ${TEMENOS_VERSION} is installed. Upgrade temenos, or install a version of the plugin that supports ${TEMENOS_VERSION}.`,
    )
  }
}

function resolveOptions(
  name: string,
  schema: TObjectSchema | undefined,
  input: unknown,
): Record<string, unknown> {
  const given = (input ?? {}) as Record<string, unknown>
  if (!schema) {
    if (Object.keys(given).length > 0) {
      throw new TemenosConfigError(
        `Plugin '${name}' takes no options, but got: ${Object.keys(given).join(', ')}.`,
      )
    }
    return {}
  }
  const known = Object.keys(schema.properties ?? {})
  const unknown = Object.keys(given).filter((key) => !known.includes(key))
  if (unknown.length > 0) {
    throw new TemenosConfigError(
      `Plugin '${name}': unknown option${unknown.length > 1 ? 's' : ''} ${unknown.map((k) => `'${k}'`).join(', ')}. Known options: ${known.join(', ') || '(none)'}.`,
    )
  }
  const resolved = Value.Default(schema, structuredClone(given)) as Record<string, unknown>
  const check = TypeCompiler.Compile(schema)
  if (!check.Check(resolved)) {
    const problems = [...check.Errors(resolved)].map((e) => {
      const path = e.path.replace(/^\//, '').replaceAll('/', '.')
      const missing = e.value === undefined
      return `${path || 'options'}: ${missing ? 'is required' : e.message}`
    })
    throw new TemenosConfigError(
      `Plugin '${name}': invalid options. ${[...new Set(problems)].join('; ')}.`,
    )
  }
  return resolved
}

const asList = <T>(value: T | readonly T[] | undefined): readonly T[] =>
  value === undefined ? [] : Array.isArray(value) ? (value as readonly T[]) : [value as T]

/**
 * Defines a plugin: an Elysia plugin plus Temenos JS metadata. Call the result in `app.use(...)`.
 * Plugins start in `.use()` order: `setup`, then `onStart`; `onStop` runs in reverse order. When a
 * test replaces every contract a plugin provides (`testApp`'s fakes, `overrides`), `setup` still
 * runs but `onStart`, `health` and `onStop` do not: the real service is never used.
 *
 * @example
 * import { definePlugin, Sms, t } from 'temenos'
 *
 * export const msg91 = definePlugin({
 *   name: 'msg91',
 *   temenos: '^1.0',
 *   options: t.Object({ sender: t.String({ default: 'LIBRARY' }) }),
 *   env: { MSG91_AUTH_KEY: t.String({ secret: true }) },
 *   provides: Sms,
 *   setup: ({ provide, options, env }) =>
 *     provide(Sms, { send: async ({ to, template }) => { ... } }),
 * })
 *
 * app.use(msg91({ sender: 'LIB' }))
 */
export function definePlugin<
  const Schema extends TObjectSchema = ReturnType<typeof t.Object<Record<never, never>>>,
  const EnvSchema extends TProperties = Record<never, never>,
  Routes extends AnyElysia = Elysia,
>(definition: PluginDefinition<Schema, EnvSchema, Routes>) {
  assertName(definition.name)
  const provides = asList(definition.provides)

  const factory = (
    options?: Partial<Schema['static']>,
  ): Routes & { readonly pluginMeta: PluginMeta } => {
    assertVersion(definition.name, definition.temenos)
    const resolved = resolveOptions(
      definition.name,
      definition.options,
      options,
    ) as Schema['static']
    const env = (
      definition.env ? defineEnvOf(definition.name, definition.env) : {}
    ) as Env<EnvSchema>
    const token = {}

    /** The start of this plugin in each app, and the app's generation it belongs to. */
    const starts = new WeakMap<Registry, { generation: number; started: Promise<void> }>()
    /** The generation of each app this plugin has finished starting in: its requests skip the promise. */
    const ready = new WeakMap<Registry, number>()
    const start = (registry: Registry): Promise<void> => {
      const current = starts.get(registry)
      // a stopped app starts again: its generation moved on when the shutdown finished
      if (current && current.generation === registry.generation) return current.started
      const generation = registry.generation
      const previous = registry.startQueue.catch(() => undefined)
      const started = previous
        .then(() => run(registry))
        .then(() => void ready.set(registry, generation))
      registry.startQueue = started
      starts.set(registry, { generation, started })
      return started
    }

    const run = async (registry: Registry) => {
      const existing = registry.pluginNames.get(definition.name)
      if (existing && existing !== token) {
        throw new TemenosConfigError(
          `Plugin '${definition.name}' is added twice. Use app.use(${definition.name}(...)) once.`,
        )
      }
      registry.pluginNames.set(definition.name, token)

      const provided = new Set<string>()
      const context: PluginContext<Schema['static'], Env<EnvSchema>> = {
        name: definition.name,
        options: resolved,
        env,
        logger: registry.logger.child({ plugin: definition.name }),
        app: registry.app,
        provide: (contract, implementation) => {
          if (!provides.some((p) => p.name === contract.name)) {
            throw new TemenosConfigError(
              `Plugin '${definition.name}' called provide(${contract.name}) but does not declare it. Add provides: ${contract.name} to definePlugin.`,
            )
          }
          provide(registry, definition.name, contract, implementation)
          provided.add(contract.name)
        },
        onLog: (sink) => {
          const settings = loggerSettingsOf(registry.app)
          if (!settings) return
          let sinks = logSinks.get(settings)
          if (!sinks) {
            sinks = new Map()
            logSinks.set(settings, sinks)
          }
          sinks.set(definition.name, sink)
          settings.sinks = [...sinks.values()]
        },
      }
      await definition.setup?.(context)
      const missing = provides.filter((p) => !provided.has(p.name))
      if (missing.length > 0) {
        throw new TemenosConfigError(
          `Plugin '${definition.name}' declares provides: ${missing.map((p) => p.name).join(', ')} but setup did not call provide(${missing[0]?.name}, implementation).`,
        )
      }
      // a test replaced everything this plugin provides (testApp's fakes, a memory broker): its
      // service is never used, so it is not connected, checked or stopped
      const replaced = provides.length > 0 && provides.every((p) => registry.overrides.has(p.name))
      if (replaced) return
      await definition.onStart?.(context)
      registry.started.push({
        name: definition.name,
        ...(definition.health && { health: () => definition.health?.(context) }),
        ...(definition.onStop && {
          onStop: definition.onStop as (ctx: never) => unknown,
          stopContext: context,
        }),
      })
    }

    let plugin: AnyElysia = new Elysia({
      name: `temenos-plugin:${definition.name}#${++instanceId}`,
    })
    if (definition.routes) plugin = plugin.use(definition.routes(resolved))
    for (const job of definition.jobs ?? []) plugin = plugin.use(job)

    // started by the first request (apps served through `handle`, tests) or by `listen`, whichever is first
    plugin = plugin
      // Not `async`: once started, a request passes without building a promise.
      .onRequest(() => {
        const registry = currentRegistry()
        if (!registry || ready.get(registry) === registry.generation) return
        return start(registry).then(() => undefined)
      })
      .onStart(async (app) => {
        const registry = registryOf(app)
        if (!registry) return
        // listen() does not wait for this hook, so a failure here would otherwise be an unhandled
        // rejection behind a server that answers 500 to everything
        await start(registry).catch((error) =>
          failedToStart(registry.app, registry, definition.name, error),
        )
      })

    // The API reference reads each plugin's additions from the app's store when the document is built
    if (definition.openapi) {
      const additions = definition.openapi
      plugin = plugin.state(`${OPENAPI_KEY}${definition.name}`, (() =>
        additions(resolved)) as never)
    }

    // The CLI reads the commands of the plugins an app uses from the app's store, without starting it.
    if (definition.commands?.length)
      plugin = plugin.state(`${COMMANDS_KEY}${definition.name}`, definition.commands as never)

    const meta: PluginMeta = {
      name: definition.name,
      temenos: definition.temenos,
      provides: provides.map((p) => p.name),
      env: definition.env ? getEnvMeta(env as object) : [],
      tables: definition.tables ?? [],
      events: definition.events ?? {},
      commands: definition.commands ?? [],
    }
    return Object.assign(plugin, { pluginMeta: meta }) as unknown as Routes & {
      readonly pluginMeta: PluginMeta
    }
  }
  // `tmn plugin check` reads the definition from the factory without calling it
  Object.defineProperty(factory, PLUGIN_DEFINITION, { value: definition })
  return factory
}
