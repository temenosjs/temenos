import { afterEach, describe, expect, it } from 'bun:test'
import { createApp, currentTenant, definePlugin, job, Queue, queue, tenantFromHeader } from '../src'
import { JobTenantError, openJob, readJobTenant, withJobTenant } from '../src/jobs/engine'
import type { JobRun, QueueProvider } from '../src/plugins/contracts'
import { signJobTenant, verifyJobTenant } from '../src/services/token'

const quiet = { logger: { level: 'silent' as const } }
const SECRET = 'a-system-secret-of-32-characters!!'
const OTHER_SECRET = 'another-system-secret-32-characters'

afterEach(() => {
  delete process.env.SERVICE_SECRET
  delete process.env.SERVICE_SECRET_PREVIOUS
  delete process.env.JOBS_UNSIGNED_TENANT_UNTIL
})

type Seen = { payload: unknown; tenant: string | null }

/** A queue provider that keeps what it is asked to store and lets the test run a job's handler. */
function recordingQueue() {
  const stored: unknown[] = []
  const handlers = new Map<string, (payload: unknown, run?: JobRun) => unknown>()
  const impl: QueueProvider = {
    async add(_job, data) {
      stored.push(data)
    },
    async process(name, handler) {
      handlers.set(name, handler)
    },
    async cancel() {},
  }
  const plugin = definePlugin({
    name: 'fake-queue',
    provides: Queue,
    setup: ({ provide }) => provide(Queue, impl),
  })
  return { stored, handlers, plugin: plugin() }
}

/** An app whose public route hands its whole body to `queue.add`, as an import route might. */
function importApp(seen: Seen[], failures: unknown[], q?: ReturnType<typeof recordingQueue>) {
  const importNotes = job(
    'import-notes',
    async (payload: unknown) => {
      seen.push({ payload, tenant: currentTenant() })
    },
    {
      retry: { attempts: 1, backoff: 'fixed', delay: '10ms' },
      onFailure: (payload) => {
        failures.push(payload)
      },
    },
  )
  const base = createApp({ ...quiet, tenant: tenantFromHeader('x-tenant') })
  return (q ? base.use(q.plugin) : base).use(importNotes).post('/import', async ({ body }) => {
    await queue.add(importNotes, body as never)
    return 'queued'
  })
}

const post = (app: { handle: (r: Request) => Promise<Response> }, body: unknown, tenant?: string) =>
  app.handle(
    new Request('http://localhost/import', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(tenant ? { 'x-tenant': tenant } : {}) },
      body: JSON.stringify(body),
    }),
  )

const RESERVED = { $temenosTenant: 'zed', $temenosSig: 'v1.AAAA', $temenosPayload: { note: 'x' } }

describe('a payload cannot speak for the framework', () => {
  it('from memory: a request with no tenant adds a job with no tenant, whatever the payload holds', async () => {
    const seen: Seen[] = []
    const app = importApp(seen, [])
    await post(app, { note: 'n1', ...RESERVED })
    await post(app, { note: 'n2', ...RESERVED }, 'acme')
    await post(app, { $temenosTenant: 'zed', $temenosPayload: ['n3'] })
    await Bun.sleep(40)
    expect(seen).toContainEqual({ payload: { note: 'n1' }, tenant: null })
    expect(seen).toContainEqual({ payload: { note: 'n2' }, tenant: 'acme' })
    expect(seen).toContainEqual({ payload: {}, tenant: null })
    expect(seen).toHaveLength(3)
  })

  it('with a queue: the stored data holds only the tenant of the caller', async () => {
    const q = recordingQueue()
    const seen: Seen[] = []
    const app = importApp(seen, [], q)
    await post(app, { note: 'n1', ...RESERVED })
    await post(app, { note: 'n2', ...RESERVED }, 'acme')
    expect(q.stored).toEqual([{ note: 'n1' }, { note: 'n2', $temenosTenant: 'acme' }])
    const handler = q.handlers.get('import-notes') as (p: unknown) => Promise<void>
    for (const data of q.stored) await handler(data)
    expect(seen).toEqual([
      { payload: { note: 'n1' }, tenant: null },
      { payload: { note: 'n2' }, tenant: 'acme' },
    ])
  })

  it('withJobTenant leaves other payloads as they are', () => {
    expect(withJobTenant({ note: 'a', nested: { $temenosTenant: 'kept' } }, null)).toEqual({
      note: 'a',
      nested: { $temenosTenant: 'kept' },
    })
    expect(withJobTenant(['a'], null)).toEqual(['a'])
    expect(withJobTenant(null, 'acme')).toEqual({ $temenosTenant: 'acme', $temenosPayload: null })
  })
})

describe('a stored tenant is checked before the job runs in it', () => {
  it.each(["z'ed", '', 'a b', '../x', 'x'.repeat(65), 7, null, { id: 'acme' }])(
    'a stored tenant of %j does not run the job',
    async (tenant) => {
      const q = recordingQueue()
      const seen: Seen[] = []
      const failures: unknown[] = []
      const app = importApp(seen, failures, q)
      await post(app, { note: 'bind' })
      const handler = q.handlers.get('import-notes') as (p: unknown, run?: JobRun) => Promise<void>
      await expect(handler({ note: 'n', $temenosTenant: tenant }, { attempt: 1 })).rejects.toThrow(
        JobTenantError,
      )
      expect(seen).toEqual([])
      expect(failures).toEqual([])
    },
  )
})

describe('with SERVICE_SECRET the tenant of a job is signed', () => {
  const setup = async () => {
    const q = recordingQueue()
    const seen: Seen[] = []
    const failures: unknown[] = []
    const app = importApp(seen, failures, q)
    process.env.SERVICE_SECRET = SECRET
    await post(app, { note: 'n1', count: 2 }, 'acme')
    await post(app, ['n2'], 'acme')
    await post(app, { note: 'n3' })
    const handler = q.handlers.get('import-notes') as (p: unknown, run?: JobRun) => Promise<void>
    return { q, seen, failures, handler }
  }

  it('signed jobs run in their tenant; a job with no tenant needs no signature', async () => {
    const { q, seen, handler } = await setup()
    const [first, second, third] = q.stored as Record<string, unknown>[]
    expect(first).toMatchObject({ note: 'n1', $temenosTenant: 'acme' })
    expect(first?.$temenosSig).toMatch(/^v1\.[\w-]{43}$/)
    expect(second?.$temenosSig).toBeString()
    expect(third).toEqual({ note: 'n3' })
    for (const data of q.stored) await handler(data)
    expect(seen).toEqual([
      { payload: { note: 'n1', count: 2 }, tenant: 'acme' },
      { payload: ['n2'], tenant: 'acme' },
      { payload: { note: 'n3' }, tenant: null },
    ])
  })

  it('the signature holds when the store reorders the keys of the data', async () => {
    const { q, seen, handler } = await setup()
    const first = q.stored[0] as Record<string, unknown>
    await handler(Object.fromEntries(Object.entries(first).reverse()))
    expect(seen).toEqual([{ payload: { note: 'n1', count: 2 }, tenant: 'acme' }])
  })

  it('a changed tenant, a changed payload, a missing or foreign signature: the job is refused', async () => {
    const { q, seen, failures, handler } = await setup()
    const first = q.stored[0] as Record<string, unknown>
    const { $temenosSig: _sig, ...unsigned } = first
    process.env.SERVICE_SECRET = OTHER_SECRET
    const foreign = withJobTenant({ note: 'n1', count: 2 }, 'acme', 'import-notes')
    process.env.SERVICE_SECRET = SECRET
    const refused = [
      { ...first, $temenosTenant: 'zed' },
      { ...first, note: 'changed' },
      { ...first, extra: true },
      unsigned,
      { ...first, $temenosSig: 'v1.' },
      { ...first, $temenosSig: 7 },
      foreign,
      { note: 'planted', $temenosTenant: 'zed' },
      // a signature made for another job name
      withJobTenant({ note: 'n1', count: 2 }, 'acme', 'another-job'),
    ]
    for (const data of refused) {
      await expect(handler(data, { attempt: 1 })).rejects.toThrow(JobTenantError)
      // the queue gave up without running it: still neither the handler nor onFailure
      await handler(data, { attempt: 1, gaveUp: new Error('stalled') })
    }
    expect(seen).toEqual([])
    expect(failures).toEqual([])
  })

  it('a secret being rotated out is still accepted', async () => {
    const { q, seen, handler } = await setup()
    process.env.SERVICE_SECRET = OTHER_SECRET
    process.env.SERVICE_SECRET_PREVIOUS = SECRET
    await handler(q.stored[0])
    expect(seen).toHaveLength(1)
  })

  it('JOBS_UNSIGNED_TENANT_UNTIL lets jobs of an older version through until that time', async () => {
    const { seen, handler } = await setup()
    const old = { note: 'old', $temenosTenant: 'acme' }
    await expect(handler(old)).rejects.toThrow('JOBS_UNSIGNED_TENANT_UNTIL')

    process.env.JOBS_UNSIGNED_TENANT_UNTIL = new Date(Date.now() + 3_600_000).toISOString()
    await handler(old)
    expect(seen).toEqual([{ payload: { note: 'old' }, tenant: 'acme' }])
    // a wrong signature is never let through, and neither is a tenant that is no valid id
    await expect(handler({ ...old, $temenosSig: 'v1.AAAA' })).rejects.toThrow(JobTenantError)
    await expect(handler({ note: 'old', $temenosTenant: "z'ed" })).rejects.toThrow(JobTenantError)

    process.env.JOBS_UNSIGNED_TENANT_UNTIL = new Date(Date.now() - 1000).toISOString()
    await expect(handler(old)).rejects.toThrow(JobTenantError)
    process.env.JOBS_UNSIGNED_TENANT_UNTIL = new Date(Date.now() + 40 * 86_400_000).toISOString()
    await expect(handler(old)).rejects.toThrow('at most 31 days')
    process.env.JOBS_UNSIGNED_TENANT_UNTIL = 'yes'
    await expect(handler(old)).rejects.toThrow('is not a date')
    expect(seen).toHaveLength(1)
  })

  it('from memory: signed and checked the same way', async () => {
    process.env.SERVICE_SECRET = SECRET
    const seen: Seen[] = []
    const app = importApp(seen, [])
    await post(app, { note: 'n1', ...RESERVED }, 'acme')
    await post(app, { note: 'n2', ...RESERVED })
    await Bun.sleep(40)
    expect(seen).toContainEqual({ payload: { note: 'n1' }, tenant: 'acme' })
    expect(seen).toContainEqual({ payload: { note: 'n2' }, tenant: null })
  })
})

describe('signJobTenant / openJob', () => {
  const secret = Buffer.from(SECRET)
  it('binds the job name, the tenant and the payload', () => {
    const signature = signJobTenant(
      'send-reminder',
      'acme',
      { loanId: 'l1', n: [1, { a: 1, b: 2 }] },
      secret,
    )
    const ok = (job: string, tenant: string, payload: unknown) =>
      verifyJobTenant(job, tenant, payload, signature, [secret])
    expect(ok('send-reminder', 'acme', { n: [1, { b: 2, a: 1 }], loanId: 'l1' })).toBe(true)
    expect(ok('send-reminder', 'zed', { loanId: 'l1', n: [1, { a: 1, b: 2 }] })).toBe(false)
    expect(ok('send-fine', 'acme', { loanId: 'l1', n: [1, { a: 1, b: 2 }] })).toBe(false)
    expect(ok('send-reminder', 'acme', { loanId: 'l2', n: [1, { a: 1, b: 2 }] })).toBe(false)
    expect(ok('send-reminder', 'acme', { loanId: 'l1', n: [{ a: 1, b: 2 }, 1] })).toBe(false)
    // the name and the tenant cannot be shifted into each other
    expect(
      verifyJobTenant('a', 'b-c', null, signJobTenant('a-b', 'c', null, secret), [secret]),
    ).toBe(false)
  })

  it('readJobTenant shows the stored tenant and hides the signature from the payload', () => {
    expect(readJobTenant({ note: 'a', $temenosTenant: 'acme', $temenosSig: 'v1.x' })).toEqual({
      payload: { note: 'a' },
      tenantId: 'acme',
      signature: 'v1.x',
    })
    expect(readJobTenant({ note: 'a' })).toEqual({ payload: { note: 'a' }, tenantId: null })
  })

  it('without a secret a valid stored tenant is used as stored', () => {
    const registry = { logger: { warn() {} } } as never
    expect(openJob(registry, 'send-reminder', { loanId: 'l1', $temenosTenant: 'acme' })).toEqual({
      payload: { loanId: 'l1' },
      tenantId: 'acme',
    })
  })
})
