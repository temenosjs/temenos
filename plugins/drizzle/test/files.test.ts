import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SQL } from 'bun'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sql'
import { createApp, database, storage, transaction } from 'temenos'
import { testApp } from 'temenos/testing'
import { drizzle, filesTable } from '../src'
import { filesStore } from '../src/files'

const URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:54329/temenos_test'
const client = new SQL(URL)
const reachable = await client`select 1`.then(
  () => true,
  () => false,
)
if (!reachable) console.warn('files tests skipped: run `docker compose up -d postgres`')

const db = database(drizzleClient({ client }))
const files = filesTable('fl_files')
const store = filesStore(db, files)
const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  ),
  (c) => c.charCodeAt(0),
)
const blob = () => new Blob([PNG as unknown as ArrayBuffer], { type: 'image/png' })
const rows = () => client`select * from fl_files order by created_at`

let dir: string
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'temenos-fl-'))
  process.env.STORAGE_DIR = dir
})
afterAll(async () => {
  delete process.env.STORAGE_DIR
  await rm(dir, { recursive: true, force: true })
  if (reachable) await client`drop table if exists fl_files`
  await client.close()
})

describe.skipIf(!reachable)('the Postgres files table', () => {
  beforeEach(async () => {
    await client`drop table if exists fl_files`
    await client`create table fl_files (
      key text primary key, size bigint not null, content_type text not null,
      private boolean not null default true, pii boolean not null default false,
      owner_type text, owner_id text, created_at timestamptz not null default now(),
      confirmed_at timestamptz)`
  })

  it('records, confirms, lists pending by age, and removes', async () => {
    await store.record({
      key: 'a',
      size: 5,
      contentType: 'image/png',
      private: true,
      pii: false,
      owner: { type: 'member', id: '42' },
    })
    await store.record({
      key: 'a',
      size: 5,
      contentType: 'image/png',
      private: true,
      pii: false,
      owner: null,
    }) // twice is fine
    await store.record({
      key: 'b',
      size: 6,
      contentType: 'application/pdf',
      private: false,
      pii: true,
      owner: null,
    })
    expect((await rows()).map((r: { key: string }) => r.key)).toEqual(['a', 'b'])
    expect(await store.pending({ olderThan: new Date(Date.now() + 1000), limit: 10 })).toEqual([
      'a',
      'b',
    ])
    expect(await store.pending({ olderThan: new Date(Date.now() - 60_000), limit: 10 })).toEqual([])
    await store.confirm(['a'])
    await store.confirm([])
    expect(await store.pending({ olderThan: new Date(Date.now() + 1000), limit: 10 })).toEqual([
      'b',
    ])
    const [a] = await rows()
    expect(a).toMatchObject({ owner_type: 'member', owner_id: '42', size: '5', private: true })
    await store.remove('b')
    expect(await rows()).toHaveLength(1)
  })

  const appWith = (body: () => Promise<unknown>) =>
    createApp({ logger: { level: 'silent' } })
      .use(drizzle(db, { files }))
      .post('/run', async ({ set }) => {
        try {
          await body()
          return 'ok'
        } catch (error) {
          set.status = 500
          return (error as Error).message
        }
      })
  const run = (app: { handle: (r: Request) => Promise<Response> }) =>
    app.handle(new Request('http://localhost/run', { method: 'POST' }))
  it('storage.put in a committed transaction is kept; in a rolled-back one it stays pending', async () => {
    const app = appWith(async () => {
      await transaction(async () => {
        await storage.put(blob(), { owner: { type: 'member', id: '1' } })
      })
      await transaction(async () => {
        await storage.put(blob(), { owner: { type: 'member', id: '2' } })
        throw new Error('rollback')
      }).catch(() => {})
    })
    expect((await run(app)).status).toBe(201)
    const all = (await rows()) as { owner_id: string; confirmed_at: Date | null }[]
    expect(all).toHaveLength(2) // the rolled-back file's row survived the rollback
    expect(all.find((r) => r.owner_id === '1')?.confirmed_at).not.toBeNull()
    expect(all.find((r) => r.owner_id === '2')?.confirmed_at).toBeNull()
  })

  it('the hourly cleanup deletes unclaimed files older than a day, and only those', async () => {
    const keys: string[] = []
    const app = appWith(async () => {
      for (const _ of [0, 1, 2]) keys.push((await storage.put(blob())).key)
      await storage.keep(keys[2] as string)
    })
    const t = testApp(app)
    await run(app)
    // age one pending row past a day; the other pending one is fresh, the third was kept
    await client`update fl_files set created_at = now() - interval '25 hours' where key = ${keys[0] as string}`
    await t.queue.run('files-cleanup')
    const left = (await rows()) as { key: string }[]
    expect(left.map((r) => r.key).sort()).toEqual([keys[1] as string, keys[2] as string].sort())
    expect(t.storage.files.has(keys[0] as string)).toBe(false)
    expect(t.storage.files.has(keys[1] as string)).toBe(true)
    await t.stop()
  })

  it('in rollback test mode nothing is left behind', async () => {
    const app = appWith(async () => {
      await storage.put(blob())
    })
    const t = testApp(app, { database: 'rollback' })
    try {
      await t.ready()
      await t.request('/run', { method: 'POST' })
      // the test body shares the test transaction, so it sees the row; other connections do not
      expect(await db.select().from(files)).toHaveLength(1)
      expect(await rows()).toHaveLength(0)
    } finally {
      await t.stop()
    }
    expect(await rows()).toHaveLength(0)
  })
})
