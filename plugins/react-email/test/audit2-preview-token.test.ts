import { afterEach, describe, expect, it } from 'bun:test'
import { join } from 'node:path'
import { type PreviewServer, startPreview } from '../src/server'
import { app } from './helpers'

let server: PreviewServer | undefined
afterEach(() => server?.stop())

describe('the mail preview needs the address tmn dev printed', () => {
  it('answers 404 to every path without the token of this start', async () => {
    const dir = await app()
    server = await startPreview({ root: dir, watch: [join(dir, 'src')], port: 0, log: () => {} })
    const origin = `http://127.0.0.1:${server.port}`
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]{43}\/$/)
    for (const path of ['/', '/api/templates', '/api/events', '/frame/x', '/wrong-token/'])
      expect((await fetch(`${origin}${path}`)).status).toBe(404)
    const render = await fetch(`${origin}/api/render`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin },
      body: JSON.stringify({ name: 'due-soon' }),
    })
    expect(render.status).toBe(404)
    expect((await fetch(`${server.url}api/templates`)).status).toBe(200)
  }, 30_000)
})
