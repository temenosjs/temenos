import { expect, it } from 'bun:test'
import { join } from 'node:path'

it('a report holds nothing of other requests, and outgoing calls carry no Sentry headers', async () => {
  // a process of its own: the plugin sets Sentry up itself only when nothing has yet
  const run = Bun.spawn(['bun', join(import.meta.dir, 'fixtures/audit2-report.ts')], {
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, NODE_ENV: 'production', SENTRY_DSN: '' },
  })
  const output = await new Response(run.stdout).text()
  await run.exited
  const line = output.split('\n').find((l) => l.startsWith('RESULT '))
  expect(line).toBeDefined()
  const result = JSON.parse((line as string).slice('RESULT '.length)) as {
    status: number
    // biome-ignore lint/suspicious/noExplicitAny: a Sentry event is arbitrary JSON
    events: any[]
    outgoing: Record<string, string>[]
  }
  expect(result.status).toBe(500)
  expect(result.events).toHaveLength(1)
  const [event] = result.events
  expect(event.exception.values[0].value).toBe('second member failed')
  // what another request logged and called is not in this request's report
  expect(event.breadcrumbs ?? []).toEqual([])
  const breadcrumbs = JSON.stringify(event.breadcrumbs ?? [])
  expect(breadcrumbs).not.toContain('private-note-71')
  expect(breadcrumbs).not.toContain('private-path-71')
  // no request data: headers, cookies, query string, body, client address
  expect(event.request).toBeUndefined()
  // calls to other hosts carry nothing of Sentry's
  expect(result.outgoing).toHaveLength(2)
  for (const headers of result.outgoing) {
    expect(headers['sentry-trace']).toBeUndefined()
    expect(headers.baggage).toBeUndefined()
  }
}, 120_000)
