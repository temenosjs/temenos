import { afterAll, afterEach, describe, expect, it } from 'bun:test'
import { readFile } from 'node:fs/promises'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { type Dashboard, startDashboard } from '../src/dashboard'
import { app, SECRET } from './helpers'

const nodeEnv = process.env.NODE_ENV ?? 'test'
process.env.NODE_ENV = 'development'
// every test file runs in one process, so the next one must not inherit this
afterAll(() => {
  process.env.NODE_ENV = nodeEnv
})

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON
type Json = any

let running: Dashboard | undefined
const logs: string[] = []
afterEach(() => running?.stop())

async function start(dir: string) {
  running = await startDashboard({ root: dir, port: 0, log: (l) => void logs.push(l) })
  return running
}
const post = (d: Dashboard, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${d.url}api/env`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: `http://127.0.0.1:${d.port}`,
      ...headers,
    },
    body: JSON.stringify(body),
  })

describe('dashboard', () => {
  it('listens on 127.0.0.1 only, with a random token in the URL', async () => {
    const dir = await app()
    const d = await start(dir)
    expect(d.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]{43}\/$/)
    const other = await start(dir)
    expect(other.url).not.toBe(d.url.replace(String(d.port), String(other.port)))
    other.stop()
    const external = Object.values(networkInterfaces())
      .flat()
      .find((i) => i && i.family === 'IPv4' && !i.internal)
    if (external) {
      const reached = await fetch(
        `http://${external.address}:${d.port}${new URL(d.url).pathname}`,
        {
          signal: AbortSignal.timeout(2000),
        },
      ).then(
        () => true,
        () => false,
      )
      expect(reached).toBe(false)
    }
  }, 30_000)

  it('answers 404 without the right token and 403 for another Host', async () => {
    const dir = await app()
    const d = await start(dir)
    const base = `http://127.0.0.1:${d.port}`
    expect((await fetch(`${base}/`)).status).toBe(404)
    expect((await fetch(`${base}/wrong-token/api/env`)).status).toBe(404)
    expect(
      (await fetch(`${base}${new URL(d.url).pathname}x`.replace(/x$/, 'api/nothing'))).status,
    ).toBe(404)
    const rebinding = await fetch(`${d.url}api/env`, {
      headers: { host: `evil.example:${d.port}` },
    })
    expect(rebinding.status).toBe(403)
    expect((await fetch(d.url.replace('127.0.0.1', 'localhost'))).status).toBe(200)
  }, 30_000)

  it('serves the page with a strict CSP and security headers, and never a secret', async () => {
    const dir = await app()
    const d = await start(dir)
    const pageResponse = await fetch(d.url)
    expect(pageResponse.status).toBe(200)
    const csp = pageResponse.headers.get('content-security-policy') ?? ''
    expect(csp).toContain("default-src 'none'")
    expect(csp).toContain("frame-ancestors 'none'")
    expect(csp).toMatch(/script-src 'nonce-[^']+'/)
    expect(pageResponse.headers.get('cache-control')).toBe('no-store')
    expect(pageResponse.headers.get('referrer-policy')).toBe('no-referrer')
    expect(pageResponse.headers.get('x-frame-options')).toBe('DENY')
    const env: Json = await (await fetch(`${d.url}api/env`)).json()
    const secret = env.variables.find((v: Json) => v.name === 'FINES_SECRET')
    expect(secret).toMatchObject({ secret: true, set: true })
    expect('value' in secret).toBe(false)
    expect(JSON.stringify(env)).not.toContain(SECRET)
  }, 30_000)

  it('refuses a change without its own Origin or without JSON', async () => {
    const dir = await app()
    const d = await start(dir)
    expect(
      (await post(d, { values: { FINE_PER_DAY: '3' } }, { origin: 'https://evil.example' })).status,
    ).toBe(403)
    const noOrigin = await fetch(`${d.url}api/env`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ values: { FINE_PER_DAY: '3' } }),
    })
    expect(noOrigin.status).toBe(403)
    const form = await fetch(`${d.url}api/env`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        origin: `http://127.0.0.1:${d.port}`,
      },
      body: 'values=FINE_PER_DAY',
    })
    expect(form.status).toBe(415)
    expect(await Bun.file(join(dir, '.env.local')).exists()).toBe(false)
  }, 30_000)

  it('validates and writes a change to .env.local; never logs a value', async () => {
    const dir = await app()
    const d = await start(dir)
    logs.length = 0
    const ok = await post(d, { values: { FINE_PER_DAY: '11' } })
    expect(ok.status).toBe(200)
    expect(((await ok.json()) as Json).ok).toBe(true)
    expect(await readFile(join(dir, '.env.local'), 'utf8')).toBe("FINE_PER_DAY='11'\n")
    const bad: Json = await (await post(d, { values: { FINE_PER_DAY: 'many' } })).json()
    expect(bad).toMatchObject({ ok: false, code: 'INVALID_VALUE' })
    expect(bad.problems.FINE_PER_DAY).toContain('FINE_PER_DAY')
    const unknown: Json = await (await post(d, { values: { SHELVES: '1' } })).json()
    expect(unknown.code).toBe('UNKNOWN_VARIABLE')
    const newSecret = 'dashboard-secret-for-fines-000000001'
    expect((await post(d, { values: { FINES_SECRET: newSecret } })).status).toBe(200)
    expect((await post(d, { values: { FINE_PER_DAY: null } })).status).toBe(200)
    expect(await readFile(join(dir, '.env.local'), 'utf8')).toBe(`FINES_SECRET='${newSecret}'\n`)
    const logged = logs.join('\n')
    expect(logged).not.toContain(newSecret)
    expect(logged).not.toContain('11')
    expect(logged).not.toContain(new URL(d.url).pathname.split('/')[1] as string)
    expect(logged).toContain('FINES_SECRET set in .env.local')
  }, 60_000)

  it('saves several variables at once, or none of them', async () => {
    const dir = await app()
    const d = await start(dir)
    const some: Json = await (
      await post(d, { values: { FINE_PER_DAY: '3', LOAN_MODE: 'never', FINES_SECRET: 'short' } })
    ).json()
    expect(Object.keys(some.problems).sort()).toEqual(['FINES_SECRET', 'LOAN_MODE'])
    expect(JSON.stringify(some)).not.toContain('short')
    expect(await Bun.file(join(dir, '.env.local')).exists()).toBe(false)
    expect((await post(d, { values: { FINE_PER_DAY: '3', LOAN_MODE: 'relaxed' } })).status).toBe(
      200,
    )
    expect(await readFile(join(dir, '.env.local'), 'utf8')).toBe(
      "FINE_PER_DAY='3'\nLOAN_MODE='relaxed'\n",
    )
    for (const body of [null, {}, { values: {} }, { values: { FINE_PER_DAY: 3 } }, { values: 'x' }])
      expect((await post(d, body)).status).toBe(400)
  }, 60_000)

  it('serves the files of the page behind the token, and nothing else', async () => {
    const dir = await app()
    const d = await start(dir)
    const prefix = new URL(d.url).pathname.slice(0, -1)
    const html = await (await fetch(d.url)).text()
    for (const [name, type] of [
      ['app.js', 'text/javascript'],
      ['style.css', 'text/css'],
    ] as const) {
      expect(html).toContain(`"${prefix}/assets/${name}"`)
      const file = await fetch(`${d.url}assets/${name}`)
      expect(file.headers.get('content-type')).toContain(type)
      expect((await fetch(`http://127.0.0.1:${d.port}/assets/${name}`)).status).toBe(404)
    }
    const css = await (await fetch(`${d.url}assets/style.css`)).text()
    const fonts = [...css.matchAll(/url\("?([^")]+\.woff2[^")]*)/g)].map((m) => m[1] as string)
    expect(fonts).toHaveLength(2)
    for (const file of fonts)
      expect((await (await fetch(`${d.url}assets/${file}`)).text()).slice(0, 4)).toBe('wOF2')
    for (const name of ['page.ts', 'constructor', '..%2Fpage.ts'])
      expect((await fetch(`${d.url}assets/${name}`)).status).toBe(404)
  }, 30_000)

  it('has the page built from the source in tools/env-editor', () => {
    const build = join(import.meta.dir, '../../../tools/env-editor/build.ts')
    const { exitCode, stderr } = Bun.spawnSync(['bun', build, '--check'], { stderr: 'pipe' })
    expect(stderr.toString()).toBe('')
    expect(exitCode).toBe(0)
  })
})
