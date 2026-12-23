import { afterEach, describe, expect, it } from 'bun:test'
import { appendFile } from 'node:fs/promises'
import { join } from 'node:path'
import { type PreviewServer, startPreview } from '../src/server'
import { app } from './helpers'

let server: PreviewServer | undefined
afterEach(() => server?.stop())

async function preview() {
  const dir = await app()
  server = await startPreview({ root: dir, watch: [join(dir, 'src')], port: 0, log: () => {} })
  const origin = `http://127.0.0.1:${server.port}`
  // every path is below the token of this start
  const base = server.url.replace(/\/$/, '')
  const get = (path: string, headers: Record<string, string> = {}) =>
    fetch(path.startsWith(`${new URL(base).pathname}/`) ? `${origin}${path}` : `${base}${path}`, {
      headers,
    })
  const render = (body: unknown, headers: Record<string, string> = { origin }) =>
    fetch(`${base}/api/render`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    })
  return { dir, origin, get, render }
}

describe('the preview in tmn dev', () => {
  it('serves its page on loopback with a strict CSP, and lists the templates', async () => {
    const { get } = await preview()
    const page = await get('/')
    expect(page.status).toBe(200)
    const csp = page.headers.get('content-security-policy') ?? ''
    expect(csp).toContain("default-src 'none'")
    expect(csp).toContain("frame-ancestors 'none'")
    expect(await page.text()).toContain('Mail templates')
    const list = (await (await get('/api/templates')).json()) as { templates: { name: string }[] }
    expect(list.templates.map((t) => t.name)).toEqual(['due-soon', 'fine-notice'])
  }, 30_000)

  it('refuses another Host (DNS rebinding) and a render from another origin', async () => {
    const { get, render } = await preview()
    expect((await get('/', { host: 'evil.example:80' })).status).toBe(403)
    expect((await render({ name: 'due-soon' }, { origin: 'https://evil.example' })).status).toBe(
      403,
    )
    expect((await render({ name: 'due-soon' }, {})).status).toBe(403)
  }, 30_000)

  it('renders a mail and serves it in a frame that can run no script', async () => {
    const { get, render } = await preview()
    const response = await render({ name: 'fine-notice', props: { amount: 5, member: 'Asha' } })
    expect(response.status).toBe(200)
    const answer = (await response.json()) as { subject: string; frame: string }
    expect(answer.subject).toBe('A fine on your account')
    const frame = await get(answer.frame)
    expect(await frame.text()).toBe('<p>Asha, you owe 5.</p>')
    const csp = frame.headers.get('content-security-policy') ?? ''
    expect(csp.startsWith('sandbox;')).toBe(true)
    expect(csp).not.toContain('script-src')
    expect((await get('/frame/unknown')).status).toBe(404)
  }, 30_000)

  it('answers 422 with the reason when the props do not fit', async () => {
    const { render } = await preview()
    const response = await render({ name: 'fine-notice', props: { amount: 'lots' } })
    expect(response.status).toBe(422)
    expect(((await response.json()) as { message: string }).message).toContain('member')
  }, 30_000)

  it('tells open pages when a source file changes', async () => {
    const { dir, get } = await preview()
    const events = await get('/api/events')
    const reader = (events.body as ReadableStream<Uint8Array>).getReader()
    await reader.read() // ": connected"
    await appendFile(join(dir, 'src/modules/fines/fines.mail.ts'), '\n// changed\n')
    const { value } = await reader.read()
    expect(new TextDecoder().decode(value)).toContain('event: change')
    await reader.cancel()
  }, 30_000)
})
