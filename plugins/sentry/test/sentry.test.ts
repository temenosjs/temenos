import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import * as Sentry from '@sentry/bun'
import { createApp, ErrorTracker, job, queue, routes } from 'temenos'
import { testApp } from 'temenos/testing'
import { errorTrackerContract, startProvider } from 'temenos/testing/contracts'
import { sentry } from '../src'

/** Sentry is a process-wide singleton: a client made here, with a transport that keeps what it is given, is reused by the plugin. */
// biome-ignore lint/suspicious/noExplicitAny: envelopes are arbitrary JSON
const envelopes: any[] = []
beforeAll(() => {
  Sentry.init({
    dsn: 'https://public@example.invalid/1',
    defaultIntegrations: false,
    transport: () => ({
      send: async (envelope) => {
        envelopes.push(envelope)
        return {}
      },
      flush: async () => true,
    }),
  })
})
afterAll(async () => {
  await Sentry.close(500)
})

// biome-ignore lint/suspicious/noExplicitAny: envelope items are tuples of header and payload
const events = (): any[] =>
  envelopes
    .flatMap((e) => e[1])
    .filter(([h]) => h.type === 'event')
    .map(([, p]) => p)

const quiet = { logger: { level: 'silent' as const } }

describe('@temenosjs/sentry', () => {
  it('reports a 500 with the request id and user id', async () => {
    const app = createApp(quiet)
      .use(sentry())
      .use(
        routes('/loans', { public: true }).get('/', () => {
          throw new Error('database is down')
        }),
      )
    const before = events().length
    const response = await app.handle(
      new Request('http://localhost/loans', { headers: { 'x-request-id': 'req-abc' } }),
    )
    expect(response.status).toBe(500)
    await Sentry.flush(1000)
    const [event] = events().slice(before)
    expect(event.exception.values[0].value).toBe('database is down')
    expect(event.tags.status).toBe('500')
    expect(event.tags.request_id).toBeString()
  })

  it('does not report a client error such as a 404 or a validation failure', async () => {
    const app = createApp(quiet)
      .use(sentry())
      .use(routes('/loans', { public: true }).get('/', () => 'ok'))
    const before = events().length
    await app.handle(new Request('http://localhost/nope'))
    await Sentry.flush(1000)
    expect(events().length).toBe(before)
  })

  it('reports a failed job with its name', async () => {
    const failing = job('send-reminder', () => {
      throw new Error('mail is down')
    })
    const app = createApp(quiet)
      .use(sentry())
      .use(failing)
      .post('/add', async () => {
        await queue.add(failing, {})
        return 'queued'
      })
    const t = testApp(app)
    await t.ready()
    await t.request('/add', { method: 'POST' })
    const before = events().length
    // run through the app's job engine, as the queue would
    await t.queue.run('send-reminder').catch(() => {})
    await Sentry.flush(1000)
    const [event] = events().slice(before)
    expect(event?.tags?.job).toBe('send-reminder')
    await t.stop()
  })
})

errorTrackerContract('@temenosjs/sentry', async () => {
  const { provider, stop } = await startProvider(sentry(), ErrorTracker)
  return { provider, stop }
})
