// What an app logs and counts for the queries a database plugin reports (ADR-191).
import { createApp, definePlugin, type LogRecord, routes } from '../../src'

/**
 * Runs `work` in one request of an app with `plugin`: how many queries were counted, and the
 * `slow query` and N+1 lines. Queries over 100 ms are slow, 5 of the same are too many.
 */
export async function watchQueries(plugin: unknown, work: () => Promise<unknown>) {
  const records: LogRecord[] = []
  const app = createApp({
    logger: { level: 'info', queries: { slowMs: 100, repeated: 5 } },
    security: { rateLimit: false },
    ops: { metrics: true },
  })
    .use(definePlugin({ name: 'lines', setup: ({ onLog }) => onLog((r) => records.push(r)) })())
    .use(plugin as never)
    .use(
      routes('/work', { public: true }).get('/', async () => {
        await work()
        return 'done'
      }),
    )
  const get = (path: string) => app.handle(new Request(`http://localhost${path}`))
  const stdout = process.stdout.write
  process.stdout.write = (() => true) as typeof stdout
  try {
    const res = await get('/work')
    if (res.status !== 200) throw new Error(`the work failed: ${await res.text()}`)
    await Bun.sleep(20)
    const metrics = await (await get('/metrics')).text()
    const lines = records as unknown as {
      msg: string
      query: string
      times?: number
      requestId?: string
    }[]
    return {
      count: Number(/^temenos_db_query_duration_seconds_count (\d+)$/m.exec(metrics)?.[1] ?? 0),
      slow: lines.filter((l) => l.msg === 'slow query'),
      repeated: lines.filter((l) => /N\+1/.test(l.msg)),
    }
  } finally {
    process.stdout.write = stdout
  }
}

/** `work` for 0 to n - 1, one after another. */
export async function times(n: number, work: (i: number) => PromiseLike<unknown> | unknown) {
  for (let i = 0; i < n; i++) await work(i)
}
