// A minimal orchestrated-saga runner over Postgres, to answer: can saga state be persisted so a
// saga resumes after a crash, compensates on failure and timeout, and never runs a step's side
// effect twice? Not the framework API: only the storage and control flow the API would sit on.
import postgres from 'postgres'

export const PG_URL =
  process.env.PG_URL ?? 'postgres://temenos:temenos@localhost:15429/spike_broker'
export const sql = postgres(PG_URL, { max: 10, onnotice: () => {} })

export interface Ctx {
  sagaId: string
  step: string
  /** unique per saga + step + phase: what a step passes as its idempotency key */
  key: string
}
export interface Step {
  name: string
  run: (input: Record<string, unknown>, ctx: Ctx) => Promise<unknown>
  undo?: (input: Record<string, unknown>, result: unknown, ctx: Ctx) => Promise<void>
  /** the saga waits here until `deliver(sagaId, event)` is called with this event name */
  waitFor?: string
}
export interface SagaDef {
  name: string
  steps: Step[]
  timeoutMs: number
}

type Row = {
  id: string
  name: string
  status: 'running' | 'waiting' | 'compensating' | 'done' | 'compensated'
  step: number
  input: Record<string, unknown>
  results: unknown[]
  error: string | null
}

export async function migrate() {
  await sql.unsafe(`
    drop table if exists sagas, saga_effects;
    create table sagas (
      id uuid primary key default gen_random_uuid(),
      name text not null,
      status text not null,          -- running | waiting | compensating | done | compensated
      step int not null default 0,   -- next step to run, or (compensating) last step to undo
      input jsonb not null,
      results jsonb not null default '[]',
      error text,
      deadline timestamptz not null,
      lease_until timestamptz,       -- who drives it now; expired lease = free to resume
      lease_owner text,
      updated_at timestamptz not null default now());
    create index sagas_resume on sagas (status, lease_until);
    -- what the steps do to the world, keyed so a retried step changes nothing twice
    create table saga_effects (key text primary key, saga_id uuid not null, what text not null,
      at timestamptz not null default clock_timestamp(), seq bigserial);
  `)
}

const LEASE_MS = 2000

export function runner(defs: SagaDef[], owner: string) {
  const byName = new Map(defs.map((d) => [d.name, d]))

  /** Takes the lease if it is free or expired (or already ours). */
  async function claim(id: string): Promise<Row | undefined> {
    const [row] = await sql<Row[]>`
      update sagas set lease_owner = ${owner}, lease_until = now() + ${`${LEASE_MS} milliseconds`}::interval
      where id = ${id} and status in ('running', 'compensating')
        and (lease_until is null or lease_until < now() or lease_owner = ${owner})
      returning id, name, status, step, input, results, error`
    return row
  }
  async function renew(id: string) {
    await sql`update sagas set lease_until = now() + ${`${LEASE_MS} milliseconds`}::interval where id = ${id} and lease_owner = ${owner}`
  }

  async function drive(id: string): Promise<void> {
    let row = await claim(id)
    if (!row) return
    const def = byName.get(row.name)
    if (!def) throw new Error(`unknown saga ${row.name}`)
    const heartbeat = setInterval(() => void renew(id), LEASE_MS / 3)
    try {
      while (row.status === 'running' && row.step < def.steps.length) {
        const step = def.steps[row.step] as Step
        const ctx = { sagaId: id, step: step.name, key: `${id}:${step.name}:run` }
        let result: unknown
        try {
          result = await step.run(row.input, ctx)
        } catch (error) {
          // the failed step did nothing (or its own transaction rolled back): undo the ones before it
          ;[row] = (await sql<Row[]>`
            update sagas set status = 'compensating', step = ${row.step - 1}, error = ${String(error)}, updated_at = now()
            where id = ${id} returning id, name, status, step, input, results, error`) as unknown as [
            Row,
          ]
          break
        }
        // result and the move to the next step are saved in one statement
        const results = [...row.results, result ?? null]
        const waiting = step.waitFor !== undefined
        ;[row] = (await sql<Row[]>`
          update sagas set results = ${sql.json(results as postgres.JSONValue)}, step = ${row.step + 1},
            status = ${waiting ? 'waiting' : 'running'}, updated_at = now(),
            lease_until = ${waiting ? null : sql`lease_until`}
          where id = ${id} and status = 'running' returning id, name, status, step, input, results, error`) as unknown as [
          Row,
        ]
        if (!row) return // timed out meanwhile; the sweeper owns it now
        if (waiting) return
      }
      if (row.status === 'running' && row.step >= def.steps.length) {
        await sql`update sagas set status = 'done', lease_until = null, updated_at = now() where id = ${id}`
        return
      }
      while (row.status === 'compensating') {
        if (row.step < 0) {
          await sql`update sagas set status = 'compensated', lease_until = null, updated_at = now() where id = ${id}`
          return
        }
        const step = def.steps[row.step] as Step
        const ctx = { sagaId: id, step: step.name, key: `${id}:${step.name}:undo` }
        // an undo is retried until it works: it must not fail for good (log + alert in the real thing)
        for (let attempt = 1; ; attempt++) {
          try {
            await step.undo?.(row.input, row.results[row.step], ctx)
            break
          } catch {
            await Bun.sleep(Math.min(1000, 50 * 2 ** attempt))
          }
        }
        ;[row] = (await sql<Row[]>`
          update sagas set step = ${row.step - 1}, updated_at = now()
          where id = ${id} returning id, name, status, step, input, results, error`) as unknown as [
          Row,
        ]
      }
    } finally {
      clearInterval(heartbeat)
    }
  }

  return {
    async start(name: string, input: Record<string, unknown>) {
      const def = byName.get(name)
      if (!def) throw new Error(`unknown saga ${name}`)
      const [row] = await sql<{ id: string }[]>`
        insert into sagas (name, status, input, deadline)
        values (${name}, 'running', ${sql.json(input as postgres.JSONValue)}, now() + ${`${def.timeoutMs} milliseconds`}::interval)
        returning id`
      const id = (row as { id: string }).id
      void drive(id)
      return id
    },
    /** An awaited event arrived (correlated by saga id in the envelope). */
    async deliver(sagaId: string, event: string, payload: unknown) {
      const [row] = await sql<
        Row[]
      >`select id, name, status, step, input, results, error from sagas where id = ${sagaId}`
      if (row?.status !== 'waiting') return // late or duplicate: ignore
      const def = byName.get(row.name)
      if (def?.steps[row.step - 1]?.waitFor !== event) return
      const results = [...row.results.slice(0, -1), payload]
      const [moved] =
        await sql`update sagas set status = 'running', results = ${sql.json(results as postgres.JSONValue)}
        where id = ${sagaId} and status = 'waiting' returning id`
      if (moved) await drive(sagaId)
    },
    /** On start and every few seconds: resume sagas whose driver died, time out the late ones. */
    async sweep() {
      const late = await sql<{ id: string }[]>`
        update sagas set status = 'compensating', step = step - 1, error = 'timeout', lease_until = null
        where status in ('running', 'waiting') and deadline < now() and (lease_until is null or lease_until < now())
        returning id`
      const orphaned = await sql<{ id: string }[]>`
        select id from sagas where status in ('running', 'compensating') and (lease_until is null or lease_until < now())`
      const ids = [...new Set([...late, ...orphaned].map((r) => r.id))]
      await Promise.all(ids.map((id) => drive(id)))
      return ids.length
    },
    drive,
  }
}

/** A side effect recorded once per key; a second call with the same key changes nothing. */
export async function effect(ctx: Ctx, what: string) {
  await sql`insert into saga_effects (key, saga_id, what) values (${ctx.key}, ${ctx.sagaId}, ${what}) on conflict (key) do nothing`
}
