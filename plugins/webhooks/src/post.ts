import { isIP } from 'node:net'
import {
  AddressNotAllowed,
  checkUrl,
  hostOf,
  NO_PUBLIC_ADDRESS,
  type Resolve,
  resolveTarget,
} from './address'
import { signatureOf } from './sign'
import type { WebhookAttempt } from './store'

/** How much of an endpoint's answer is read and kept in the log. */
const RESPONSE_LIMIT = 1024

export interface PostOptions {
  url: string
  id: string
  body: string
  secrets: readonly string[]
  timeoutMs: number
  allowInternal: boolean
  userAgent: string
  resolve?: Resolve | undefined
}

export interface PostResult extends WebhookAttempt {
  /** The endpoint asked to be called again after this long (`Retry-After`). */
  retryAfterMs: number | undefined
}

/** The start of the answer as text; the rest is never read, however long it is. */
async function startOf(response: Response): Promise<string | null> {
  const reader = response.body?.getReader()
  if (!reader) return null
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (size < RESPONSE_LIMIT) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
      size += value.byteLength
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  // control characters (NUL above all, which Postgres refuses in text) are dropped
  const text = new TextDecoder()
    .decode(Buffer.concat(chunks).subarray(0, RESPONSE_LIMIT))
    // biome-ignore lint/suspicious/noControlCharactersInRegex: they are what is removed
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
  return text || null
}

/** Why a request failed, in words that are fit to show to the endpoint's owner. */
function reasonOf(error: unknown): string {
  if (error instanceof AddressNotAllowed) return `the URL is not allowed: ${error.message}`
  const { name, code, message } = error as { name?: string; code?: unknown; message?: string }
  const text = `${String(code ?? '')} ${message ?? ''}`
  if (name === 'TimeoutError' || name === 'AbortError') return 'no answer in time'
  if (/ENOTFOUND|EAI_AGAIN|ENODATA|does not resolve/i.test(text))
    return `the URL is not allowed: ${NO_PUBLIC_ADDRESS}`
  if (/CERT|SELF_SIGNED|ALTNAME|ISSUER|TLS|SSL|UNABLE_TO_VERIFY/i.test(text))
    return 'the TLS certificate was not accepted'
  if (/REFUSED|ConnectionRefused|Unable to connect|FailedToOpenSocket/i.test(text))
    return 'could not connect'
  return 'the connection failed'
}

function retryAfterMs(response: Response): number | undefined {
  const value = response.headers.get('retry-after')
  if (!value) return undefined
  const seconds = Number(value)
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now()
  return Number.isFinite(ms) && ms > 0 ? ms : undefined
}

/** Rejects after `ms`, for the DNS lookup, which cannot be aborted. */
function withTimeout<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

/** Signs and sends one delivery once. Never throws: a failure is a result. */
export async function post(options: PostOptions): Promise<PostResult> {
  const started = performance.now()
  const now = new Date()
  const result = (
    status: number | null,
    error: string | null,
    response: string | null = null,
    retryAfter?: number,
  ): PostResult => ({
    at: now.toISOString(),
    durationMs: Math.round(performance.now() - started),
    status,
    error,
    response,
    retryAfterMs: retryAfter,
  })
  const signal = AbortSignal.timeout(options.timeoutMs)
  try {
    const url = checkUrl(options.url, options.allowInternal)
    const address = await withTimeout(
      resolveTarget(url, options.allowInternal, options.resolve),
      signal,
    )
    // connect to the address that was checked; the name goes in the Host header and the TLS handshake
    const target = new URL(url)
    target.hostname = isIP(address) === 6 ? `[${address}]` : address
    target.hash = ''
    const timestamp = Math.floor(now.getTime() / 1000)
    const response = await fetch(target, {
      method: 'POST',
      headers: {
        host: url.host,
        'content-type': 'application/json',
        'user-agent': options.userAgent,
        'webhook-id': options.id,
        'webhook-timestamp': String(timestamp),
        'webhook-signature': signatureOf(options.secrets, {
          id: options.id,
          timestamp,
          body: options.body,
        }),
      },
      body: options.body,
      // a redirect could point anywhere, inside the network too
      redirect: 'manual',
      // connections are not reused: one opened for another name on the same address is not this one's
      keepalive: false,
      signal,
      ...(url.protocol === 'https:' && !isIP(hostOf(url)) && { tls: { serverName: hostOf(url) } }),
    } as RequestInit)
    const text = await startOf(response).catch(() => null)
    if (response.status >= 200 && response.status < 300) return result(response.status, null, text)
    const redirect = response.status >= 300 && response.status < 400
    return result(
      response.status,
      redirect
        ? `the endpoint answered ${response.status}: redirects are not followed`
        : `the endpoint answered ${response.status}`,
      text,
      retryAfterMs(response),
    )
  } catch (error) {
    return result(null, reasonOf(error))
  }
}
