import { randomBytes, timingSafeEqual } from 'node:crypto'
import { type FSWatcher, watch } from 'node:fs'
import { page } from './page'
import { listTemplates, PreviewError, renderTemplate, templateFiles } from './run'

export interface PreviewOptions {
  /** The project folder. */
  root: string
  /** Folders whose changes refresh the page (the source folder). */
  watch: readonly string[]
  /** Template file patterns, relative to `root`. */
  files?: readonly string[]
  /** The port to try first; the next free one is used when it is taken. 0 picks any. */
  port: number
  log(text: string): void
}

export interface PreviewServer {
  /** The full address, with the token: print it once, for the developer only. */
  readonly url: string
  readonly port: number
  stop(): void
}

/** The only interface it listens on: loopback IPv4. */
export const HOST = '127.0.0.1'
const MAX_BODY = 256 * 1024
/** Rendered mails kept for the frame to load (the newest win). */
const KEEP = 20

const BASE_HEADERS = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'cross-origin-resource-policy': 'same-origin',
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      ...BASE_HEADERS,
      'x-frame-options': 'DENY',
      'content-type': 'application/json; charset=utf-8',
    },
  })

const sameBytes = (a: string, b: string) => {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

const bare = (status: number) => new Response(null, { status, headers: BASE_HEADERS })

/**
 * The mail preview: one page, a small JSON API and the rendered mails, on 127.0.0.1 only, under a
 * random token in the path (as the env editor): another user of the machine who finds the port gets
 * 404 for everything. Requests with another `Host` are refused (DNS rebinding) and a render needs the page's own `Origin` and a
 * JSON body. A rendered mail is served in a sandboxed frame with no scripts, from its own path, so
 * the mail's styles and images load as they would in a mail client while it can run nothing.
 */
export async function startPreview(options: PreviewOptions): Promise<PreviewServer> {
  let port = options.port
  const token = randomBytes(32).toString('base64url')
  const rendered = new Map<string, string>()
  const clients = new Set<ReadableStreamDefaultController<Uint8Array>>()
  const encoder = new TextEncoder()
  const files = () => templateFiles(options.root, options.files)

  const sameOrigin = (request: Request) => {
    const origin = request.headers.get('origin')
    return origin === `http://${HOST}:${port}` || origin === `http://localhost:${port}`
  }

  const handler = async (request: Request): Promise<Response> => {
    const host = request.headers.get('host') ?? ''
    if (host !== `${HOST}:${port}` && host !== `localhost:${port}`) return bare(403)
    const [, first, ...rest] = new URL(request.url).pathname.split('/')
    if (!first || !sameBytes(first, token)) return bare(404)
    const pathname = `/${rest.join('/')}`

    if (pathname === '/' && request.method === 'GET') {
      const nonce = randomBytes(16).toString('base64')
      return new Response(page(nonce), {
        headers: {
          ...BASE_HEADERS,
          'x-frame-options': 'DENY',
          'content-type': 'text/html; charset=utf-8',
          'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; frame-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
        },
      })
    }

    if (pathname === '/api/templates' && request.method === 'GET') {
      try {
        return json(200, await listTemplates(options.root, await files()))
      } catch (error) {
        return json(500, { ok: false, message: (error as Error).message })
      }
    }

    if (pathname === '/api/render' && request.method === 'POST') {
      if (!sameOrigin(request)) return json(403, { ok: false, message: 'refused: wrong origin.' })
      if (!(request.headers.get('content-type') ?? '').startsWith('application/json'))
        return json(415, { ok: false, message: 'send JSON.' })
      const text = await request.text()
      if (text.length > MAX_BODY) return json(413, { ok: false, message: 'too large.' })
      let body: { name?: unknown; props?: unknown }
      try {
        body = JSON.parse(text) as typeof body
      } catch {
        return json(400, { ok: false, message: 'not JSON.' })
      }
      if (typeof body.name !== 'string')
        return json(400, { ok: false, message: 'send { name, props }.' })
      try {
        const answer = await renderTemplate(options.root, await files(), body.name, body.props)
        if (!answer.ok) return json(422, answer)
        const id = randomBytes(12).toString('base64url')
        rendered.set(id, answer.html)
        for (const old of [...rendered.keys()].slice(0, Math.max(0, rendered.size - KEEP)))
          rendered.delete(old)
        return json(200, { ...answer, frame: `/${token}/frame/${id}` })
      } catch (error) {
        if (error instanceof PreviewError) return json(500, { ok: false, message: error.message })
        throw error
      }
    }

    const frame = /^\/frame\/([A-Za-z0-9_-]+)$/.exec(pathname)
    if (frame && request.method === 'GET') {
      const html = rendered.get(frame[1] as string)
      if (html === undefined) return bare(404)
      return new Response(html, {
        headers: {
          ...BASE_HEADERS,
          'content-type': 'text/html; charset=utf-8',
          // what a mail client allows: inline and linked styles, remote images and fonts; no scripts
          'content-security-policy':
            "sandbox; default-src 'none'; style-src 'unsafe-inline' https: http:; img-src https: http: data: cid:; font-src https: http: data:; frame-ancestors 'self'",
        },
      })
    }

    if (pathname === '/api/events' && request.method === 'GET') {
      let self: ReadableStreamDefaultController<Uint8Array> | undefined
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          self = controller
          clients.add(controller)
          controller.enqueue(encoder.encode(': connected\n\n'))
        },
        cancel() {
          if (self) clients.delete(self)
        },
      })
      return new Response(stream, {
        headers: {
          ...BASE_HEADERS,
          'content-type': 'text/event-stream',
          connection: 'keep-alive',
        },
      })
    }
    return bare(404)
  }

  // a change in the source folder tells open pages to list and render again
  let timer: ReturnType<typeof setTimeout> | undefined
  const watchers: FSWatcher[] = []
  for (const dir of options.watch) {
    try {
      watchers.push(
        watch(dir, { recursive: true }, () => {
          clearTimeout(timer)
          timer = setTimeout(() => {
            for (const client of clients) {
              try {
                client.enqueue(encoder.encode('event: change\ndata: {}\n\n'))
              } catch {
                clients.delete(client)
              }
            }
          }, 120)
        }),
      )
    } catch {
      options.log(`not watching ${dir}: it does not exist.`)
    }
  }

  const serve = (at: number) =>
    Bun.serve({ hostname: HOST, port: at, fetch: handler, development: false, idleTimeout: 0 })
  let server: ReturnType<typeof serve>
  try {
    server = serve(port)
  } catch {
    server = serve(0)
  }
  port = server.port as number
  return {
    url: `http://${HOST}:${port}/${token}/`,
    port,
    stop: () => {
      clearTimeout(timer)
      for (const w of watchers) w.close()
      for (const client of clients) {
        try {
          client.close()
        } catch {}
      }
      clients.clear()
      void server.stop(true)
    },
  }
}
