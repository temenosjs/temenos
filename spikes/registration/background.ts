import { Elysia, type TSchema, t } from 'elysia'

// ---- per-app registry (no module-level mutable state shared between apps) -----------------
export type JobDef = { name: string; handler: (payload: any) => unknown }
export type ListenerDef = { event: string; handler: (payload: any) => unknown }
export type Registry = { jobs: Map<string, JobDef>; listeners: ListenerDef[] }

const registries = new WeakMap<object, Registry>()
export const registryOf = (app: object): Registry => {
  let r = registries.get(app)
  if (!r) {
    r = { jobs: new Map(), listeners: [] }
    registries.set(app, r)
  }
  return r
}

// ---- Option C: definitions are Elysia plugins, registered with .use() ----------------------
export type Job<P> = Elysia & {
  readonly kind: 'job'
  readonly jobName: string
  readonly _payload?: P
}

let definitionId = 0 // only makes plugin names unique; carries no per-app state

export function job<P>(name: string, handler: (payload: P) => unknown): Job<P> {
  // Unique plugin name per definition: Elysia dedupes by name and would silently drop a second,
  // different job with the same name. Our own check below reports it instead.
  const plugin = new Elysia({ name: `job:${name}#${++definitionId}` }).onStart((app) => {
    const reg = registryOf(app)
    const existing = reg.jobs.get(name)
    if (existing && existing.handler !== handler)
      throw new Error(`Job "${name}" is registered twice with different handlers`)
    reg.jobs.set(name, { name, handler })
  })
  return Object.assign(plugin, { kind: 'job' as const, jobName: name }) as unknown as Job<P>
}

export type EventDef<S extends TSchema> = { readonly name: string; readonly schema: S }
export const event = <S extends TSchema>(name: string, schema: S): EventDef<S> => ({ name, schema })

export function on<S extends TSchema>(ev: EventDef<S>, handler: (payload: S['static']) => unknown) {
  return new Elysia({ name: `on:${ev.name}#${++definitionId}` }).onStart((app) => {
    registryOf(app).listeners.push({ event: ev.name, handler })
  })
}

/** Stand-in for the queue provider: runs a registered job by name for a given app. */
export const runJob = <P>(app: object, j: Job<P>, payload: P) => {
  const def = registryOf(app).jobs.get(j.jobName)
  if (!def) throw new Error(`Job "${j.jobName}" is not registered. Add it with .use(${j.jobName})`)
  return def.handler(payload)
}

// ---- Option A: module option, for comparison ----------------------------------------------
export const routesWithOptions = (
  prefix: string,
  opts: { jobs?: Job<any>[]; listeners?: Elysia[] },
) => {
  let app = new Elysia({ prefix })
  for (const j of opts.jobs ?? []) app = app.use(j) as unknown as typeof app
  for (const l of opts.listeners ?? []) app = app.use(l) as unknown as typeof app
  return app
}
export { t }
