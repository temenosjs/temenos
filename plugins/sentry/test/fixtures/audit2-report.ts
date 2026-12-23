// Run by audit2-telemetry-sentry.test.ts in a process of its own (Sentry is set up once per process):
// an app with the plugin's own Sentry setup, a stand-in for Sentry and one for another company's API.
import { gunzipSync } from 'node:zlib'
import { createApp, routes } from 'temenos'
import { sentry } from '../../src'

const events: unknown[] = []
const outgoing: Record<string, string>[] = []
const collector = Bun.serve({
  port: 0,
  fetch: async (request) => {
    const url = new URL(request.url)
    if (url.pathname.startsWith('/api/')) {
      let bytes = new Uint8Array(await request.arrayBuffer())
      if (request.headers.get('content-encoding') === 'gzip') bytes = gunzipSync(bytes)
      for (const line of new TextDecoder().decode(bytes).split('\n')) {
        try {
          const item = JSON.parse(line)
          if (item?.exception) events.push(item)
        } catch {
          // not JSON: an envelope header of another kind
        }
      }
      return Response.json({})
    }
    outgoing.push(Object.fromEntries(request.headers))
    return new Response('ok')
  },
})

const app = createApp({ logger: { level: 'silent' } })
  .use(sentry({ dsn: `http://public@127.0.0.1:${collector.port}/7` }))
  .use(
    routes('/loans', { public: true })
      .get('/first', async () => {
        console.log('first member: private-note-71')
        await fetch(`http://localhost:${collector.port}/partner/reset/private-path-71?token=abc`)
        return 'ok'
      })
      .get('/second', () => {
        throw new Error('second member failed')
      }),
  )

await app.handle(new Request('http://localhost/loans/first'))
await app.handle(new Request('http://localhost/loans/first'))
const failed = await app.handle(new Request('http://localhost/loans/second'))
const Sentry = await import('@sentry/bun')
await Sentry.flush(3000)
await Bun.sleep(200)
process.stdout.write(`\nRESULT ${JSON.stringify({ status: failed.status, events, outgoing })}\n`)
await collector.stop(true)
process.exit(0)
