import { afterAll, describe, expect, it } from 'bun:test'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { GENERATED, scaffold, tmn } from './helpers/scaffold'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON
type Json = any

afterAll(async () => {
  await rm(GENERATED, { recursive: true, force: true })
})

/** An app whose saga store holds a finished run and one whose undo gave up (seeded when it loads). */
const APP = `import { createApp, Database, definePlugin } from 'temenos'
import { memorySagaStore } from 'temenos/testing'

const store = memorySagaStore()
const run = (id, status, error, at) => ({
  id, name: 'borrow-book', status, step: status === 'done' ? 2 : 0, input: { memberId: 'm-1' },
  results: { 'check-member': { standing: 'good' } }, attempts: 0, error, deadline: null,
  wakeAt: null, leaseOwner: null, version: 4, requestId: 'req-7', actor: null, tenantId: null,
  received: null, createdAt: new Date(at), updatedAt: new Date(at),
  log: [{ step: 'check-member', outcome: 'done', at: '2026-12-16T10:00:00.000Z' },
        ...(error ? [{ step: 'reserve-copy', outcome: 'failed', at: '2026-12-16T10:00:01.000Z', error }] : [])],
})
await store.insert(undefined, run('run-1', 'done', null, '2026-12-16T10:00:00.000Z'))
await store.insert(undefined, run('run-2', 'failed', 'check-member undo: members service is down', '2026-12-16T11:00:00.000Z'))

const fakeDb = definePlugin({
  name: 'fake-db',
  provides: Database,
  setup: ({ provide }) =>
    provide(Database, { client: {}, transaction: (fn) => fn({}), ping: async () => {}, sagas: store }),
})

export const app = createApp({ service: { name: 'loans' } }).use(fakeDb())
`

describe('tmn sagas', () => {
  it('lists, shows and retries saga runs from the app saga table', async () => {
    const dir = await scaffold('sagas', ['--database', 'none', '--auth', 'none', '--queue', 'none'])
    await writeFile(join(dir, 'src/app.ts'), APP)
    const run = async (...args: string[]) =>
      JSON.parse((await tmn([...args, '--json'], { cwd: dir })).out) as Json

    const list = await run('sagas', 'list')
    expect(list.ok).toBe(true)
    expect(list.data.sagas.map((s: Json) => s.id)).toEqual(['run-2', 'run-1'])
    const failed = await run('sagas', 'list', '--status', 'failed')
    expect(failed.data.sagas.map((s: Json) => s.id)).toEqual(['run-2'])
    expect((await run('sagas', 'list', '--status', 'stuck')).error.code).toBe('USAGE')

    const plain = await tmn(['sagas', 'show', 'run-2'], { cwd: dir })
    expect(plain.out).toContain('status    failed (check-member undo: members service is down)')
    expect(plain.out).toContain('reserve-copy')

    expect((await run('sagas', 'retry', 'run-1')).error.code).toBe('NOT_FAILED')
    expect((await run('sagas', 'retry', 'run-2')).data).toMatchObject({ retried: true })
    expect((await run('sagas', 'show', 'nope')).error.code).toBe('NOT_FOUND')
    expect((await run('sagas', 'oops')).error.code).toBe('USAGE')
  })

  it('says how to keep sagas when the app has no saga table', async () => {
    const dir = await scaffold('sagas-none', [
      '--database',
      'none',
      '--auth',
      'none',
      '--queue',
      'none',
    ])
    const result = JSON.parse((await tmn(['sagas', 'list', '--json'], { cwd: dir })).out) as Json
    expect(result.error.code).toBe('NO_SAGA_TABLE')
  })
})
