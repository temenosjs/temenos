import { describe, expect, it } from 'bun:test'
import { createApp, Database, definePlugin, routes, transaction } from '../src'

/** A fake database that records begin, commit and rollback. */
function fakeDatabase() {
  const log: string[] = []
  let next = 0
  const plugin = definePlugin({
    name: 'fake-db',
    provides: Database,
    setup: ({ provide }) =>
      provide(Database, {
        client: {},
        async transaction(fn) {
          const id = ++next
          log.push(`begin ${id}`)
          try {
            const result = await fn({ id })
            log.push(`commit ${id}`)
            return result
          } catch (error) {
            log.push(`rollback ${id}`)
            throw error
          }
        },
        ping: async () => {},
      }),
  })
  return { log, plugin: plugin() }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('a request that timed out', () => {
  it('rolls back the transaction it had open instead of committing it', async () => {
    const db = fakeDatabase()
    const done: unknown[] = []
    const app = createApp()
      .use(db.plugin)
      .use(
        routes('/x', { public: true }).get(
          '/slow',
          async () => {
            try {
              await transaction(async () => {
                await sleep(120) // outlives the 30 ms deadline
                return 1
              })
              done.push('finished')
            } catch (error) {
              done.push(error)
            }
            return 'late'
          },
          { timeout: '30ms' },
        ),
      )
    const res = await app.handle(new Request('http://localhost/x/slow'))
    expect(res.status).toBe(408)
    await sleep(200)
    expect(db.log).toEqual(['begin 1', 'rollback 1'])
    expect(done[0]).toMatchObject({ code: 'REQUEST_TIMEOUT' })
  })

  it('refuses to open a new transaction', async () => {
    const db = fakeDatabase()
    let error: unknown
    const app = createApp()
      .use(db.plugin)
      .use(
        routes('/x', { public: true }).get(
          '/slow',
          async () => {
            await sleep(120)
            try {
              await transaction(async () => 1)
            } catch (e) {
              error = e
            }
            return 'late'
          },
          { timeout: '30ms' },
        ),
      )
    const res = await app.handle(new Request('http://localhost/x/slow'))
    expect(res.status).toBe(408)
    await sleep(200)
    expect(db.log).toEqual([])
    expect(error).toMatchObject({ code: 'REQUEST_TIMEOUT' })
  })

  it('leaves a request that finishes in time alone', async () => {
    const db = fakeDatabase()
    const app = createApp()
      .use(db.plugin)
      .use(
        routes('/x', { public: true }).get('/fast', async () => transaction(async () => 'ok'), {
          timeout: '500ms',
        }),
      )
    const res = await app.handle(new Request('http://localhost/x/fast'))
    expect(res.status).toBe(200)
    expect(db.log).toEqual(['begin 1', 'commit 1'])
  })
})
