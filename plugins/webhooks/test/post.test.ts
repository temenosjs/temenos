// One delivery over a real socket: what is sent, what counts as failure, and where it may connect.
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type PostOptions, post } from '../src/post'
import { newSecret } from '../src/sign'

const requests: { path: string; headers: Headers; body: string }[] = []
let internalHits = 0
let server: ReturnType<typeof Bun.serve>
let internal: ReturnType<typeof Bun.serve>
beforeAll(() => {
  internal = Bun.serve({
    port: 0,
    fetch: () => {
      internalHits++
      return new Response('secret')
    },
  })
  server = Bun.serve({
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname
      requests.push({ path, headers: request.headers, body: await request.text() })
      if (path === '/redirect') return Response.redirect(`http://localhost:${internal.port}/`, 307)
      if (path === '/slow') await Bun.sleep(1000)
      if (path === '/large') return new Response('x'.repeat(5_000_000), { status: 500 })
      if (path === '/endless')
        return new Response(
          new ReadableStream({
            async pull(controller) {
              controller.enqueue(new Uint8Array(512).fill(97))
              await Bun.sleep(1)
            },
          }),
        )
      if (path === '/busy')
        return new Response('later', { status: 429, headers: { 'retry-after': '120' } })
      if (path === '/nul') return new Response('a\u0000b', { status: 400 })
      return new Response('thanks')
    },
  })
})
afterAll(() => {
  server.stop(true)
  internal.stop(true)
})

const send = (path: string, more: Partial<PostOptions> = {}) =>
  post({
    url: `http://localhost:${server.port}${path}`,
    id: 'msg_1',
    body: '{"type":"loan.created"}',
    secrets: [newSecret()],
    timeoutMs: 300,
    allowInternal: true,
    userAgent: 'Test/1',
    ...more,
  })

describe('post', () => {
  it('sends the body with the Standard Webhooks headers', async () => {
    const result = await send('/ok?key=1')
    expect(result).toMatchObject({ status: 200, error: null, response: 'thanks' })
    const got = requests.at(-1)
    expect(got?.body).toBe('{"type":"loan.created"}')
    expect(got?.headers.get('host')).toBe(`localhost:${server.port}`)
    expect(got?.headers.get('content-type')).toBe('application/json')
    expect(got?.headers.get('user-agent')).toBe('Test/1')
    expect(got?.headers.get('webhook-id')).toBe('msg_1')
    expect(got?.headers.get('webhook-signature')).toMatch(/^v1,[A-Za-z0-9+/]{43}=$/)
  })

  it('does not follow a redirect', async () => {
    const result = await send('/redirect')
    expect(result.status).toBe(307)
    expect(result.error).toContain('redirects are not followed')
    expect(internalHits).toBe(0)
  })

  it('gives up on an endpoint that is too slow', async () => {
    expect(await send('/slow')).toMatchObject({ status: null, error: 'no answer in time' })
  })

  it('gives up on a name server that does not answer', async () => {
    const result = await send('/ok', {
      url: 'https://hooks.example.com/',
      resolve: () => new Promise(() => {}),
    })
    expect(result.error).toBe('no answer in time')
  })

  it('keeps 1 KB of the answer and reads no more', async () => {
    expect((await send('/large')).response).toHaveLength(1024)
    expect((await send('/endless')).response).toHaveLength(1024)
  })

  it('reads Retry-After, and drops characters a database refuses', async () => {
    expect((await send('/busy')).retryAfterMs).toBe(120_000)
    expect((await send('/nul')).response).toBe('ab')
  })

  it('says so when nobody listens', async () => {
    expect((await send('/', { url: 'http://localhost:1/' })).error).toBe('could not connect')
  })

  it('does not connect to an internal address', async () => {
    const before = requests.length
    const url = `https://hooks.example.com:${server.port}/`
    const result = await send('/', {
      url,
      allowInternal: false,
      resolve: async () => [{ address: '127.0.0.1', family: 4 }],
    })
    expect(result.error).toContain('does not resolve to a public internet address')
    expect(requests.length).toBe(before)
  })
})

describe('over TLS', () => {
  // the address comes from the check, the name goes in the handshake: what stops DNS rebinding
  it('connects to the checked address and still verifies the certificate for the name', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'webhooks-tls-'))
    const made = Bun.spawnSync(
      [
        'openssl',
        'req',
        '-x509',
        '-newkey',
        'ec',
        '-pkeyopt',
        'ec_paramgen_curve:prime256v1',
        '-nodes',
        '-days',
        '2',
        '-subj',
        '/CN=hooks.example.test',
        '-addext',
        'subjectAltName=DNS:hooks.example.test',
        '-keyout',
        'key.pem',
        '-out',
        'cert.pem',
      ],
      { cwd: dir },
    )
    expect(made.exitCode).toBe(0)
    const tls = Bun.serve({
      port: 0,
      tls: {
        key: readFileSync(join(dir, 'key.pem')),
        cert: readFileSync(join(dir, 'cert.pem')),
      },
      fetch: (request) => new Response(request.headers.get('host')),
    })
    const port = tls.port
    // a child process, because the certificate is trusted through an environment variable
    const script = `
      import { post } from ${JSON.stringify(join(import.meta.dir, '../src/post.ts'))}
      const send = (host) => post({ url: 'https://' + host + ':${tls.port}/', id: 'm', body: '{}',
        secrets: ['whsec_YWJj'], timeoutMs: 3000, allowInternal: true, userAgent: 't',
        resolve: async () => [{ address: '127.0.0.1', family: 4 }] })
      console.log(JSON.stringify([await send('hooks.example.test'), await send('other.example.test')]))
    `
    const env: Record<string, string | undefined> = {
      ...process.env,
      NODE_EXTRA_CA_CERTS: join(dir, 'cert.pem'),
    }
    for (const name of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']) delete env[name]
    const child = Bun.spawn(['bun', '-e', script], { env, stdout: 'pipe', stderr: 'pipe' })
    const out = await new Response(child.stdout).text()
    tls.stop(true)
    const [good, wrong] = JSON.parse(out)
    expect(good).toMatchObject({ status: 200, response: `hooks.example.test:${port}` })
    expect(wrong).toMatchObject({ status: null, error: 'the TLS certificate was not accepted' })
  })
})
