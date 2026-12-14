import { randomBytes, timingSafeEqual } from 'node:crypto'
import { describeEnv } from 'temenos/cli'
import { editEnv } from './edit'
import { publicView } from './env-command'
import { DevtoolsError } from './env-file'
import { page } from './page'

export interface DashboardOptions {
  /** The project folder. */
  root: string
  /** The port to try first; the next free one is used when it is taken. 0 picks any. */
  port: number
  /** Lines for the developer (no values, no token). */
  log(text: string): void
}

export interface Dashboard {
  /** The full address, with the token: print it once, for the developer only. */
  readonly url: string
  readonly port: number
  stop(): void
}

/** The only interface it listens on: loopback IPv4, never `localhost` (which may mean more). */
export const HOST = '127.0.0.1'
const MAX_BODY = 64 * 1024

const SECURITY_HEADERS = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
}

const sameBytes = (a: string, b: string) => {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...SECURITY_HEADERS, 'content-type': 'application/json; charset=utf-8' },
  })
}

const bare = (status: number) => new Response(null, { status, headers: SECURITY_HEADERS })

/**
 * The env editor dashboard: one page and a small JSON API on 127.0.0.1, under a random token in the
 * path. Requests with another `Host` are refused (DNS rebinding); changes need the dashboard's own
 * `Origin` and a JSON body (so a form on another site cannot send one). Secrets never leave the
 * server, and values are never logged.
 */
export async function startDashboard(options: DashboardOptions): Promise<Dashboard> {
  const token = randomBytes(32).toString('base64url')
  let port = options.port

  const handler = async (request: Request): Promise<Response> => {
    const url = new URL(request.url)
    const host = request.headers.get('host') ?? ''
    if (host !== `${HOST}:${port}` && host !== `localhost:${port}`) return bare(403)
    const [, first, ...rest] = url.pathname.split('/')
    if (!first || !sameBytes(first, token)) return bare(404)
    const path = `/${rest.join('/')}`
    const logLine = (status: number) => options.log(`${request.method} /<token>${path} ${status}`)

    if (path === '/' && request.method === 'GET') {
      const nonce = randomBytes(16).toString('base64')
      return new Response(page(nonce), {
        headers: {
          ...SECURITY_HEADERS,
          'content-type': 'text/html; charset=utf-8',
          'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
        },
      })
    }
    if (path === '/api/env' && request.method === 'GET') {
      const env = await describeEnv(options.root)
      return json(200, {
        variables: env.variables.map(publicView),
        loaded: env.loaded,
        error: env.error,
      })
    }
    if (path === '/api/env' && request.method === 'POST') {
      const origin = request.headers.get('origin')
      if (origin !== `http://${HOST}:${port}` && origin !== `http://localhost:${port}`) {
        logLine(403)
        return json(403, { ok: false, message: 'refused: wrong origin.' })
      }
      if (!(request.headers.get('content-type') ?? '').startsWith('application/json')) {
        logLine(415)
        return json(415, { ok: false, message: 'send JSON.' })
      }
      const text = await request.text()
      if (text.length > MAX_BODY) return json(413, { ok: false, message: 'too large.' })
      let body: { name?: unknown; value?: unknown; unset?: unknown }
      try {
        body = JSON.parse(text) as typeof body
      } catch {
        return json(400, { ok: false, message: 'not JSON.' })
      }
      if (typeof body.name !== 'string' || (body.unset !== true && typeof body.value !== 'string'))
        return json(400, { ok: false, message: 'send { name, value } or { name, unset: true }.' })
      try {
        const result = await editEnv(options.root, {
          [body.name]: body.unset === true ? undefined : (body.value as string),
        })
        const change = result.changed[0]
        options.log(
          `${body.name} ${change?.action === 'unset' ? 'removed from' : 'set in'} .env.local`,
        )
        logLine(200)
        return json(200, {
          ok: true,
          message: `${body.name} ${change?.action === 'unset' ? 'removed from' : 'saved to'} .env.local. The app is restarting.`,
          warnings: result.warnings,
        })
      } catch (error) {
        if (error instanceof DevtoolsError) {
          logLine(422)
          return json(422, { ok: false, code: error.code, message: error.message })
        }
        logLine(500)
        options.log(`change failed: ${error instanceof Error ? error.message : String(error)}`)
        return json(500, { ok: false, message: 'the change failed; see the terminal.' })
      }
    }
    return bare(404)
  }

  const serve = (at: number) =>
    Bun.serve({ hostname: HOST, port: at, fetch: handler, development: false })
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
    stop: () => void server.stop(true),
  }
}
