// The production features the plain variants need, written by hand and shared by both: login with a
// JWT, a rate limit counted in Redis, security headers, a request id, a timeout, one JSON log line
// per request, Prometheus metrics, and errors as JSON. Written to be fast, not only correct: tokens
// that verified are remembered for 30 seconds and log lines are written together, as Temenos does.
// Not here, because the plain variants do without: CSRF, idempotency keys, tracing, graceful
// shutdown, a memory fallback for the rate limit, slow query warnings, hiding secrets in logs.
import { writeSync } from 'node:fs'
import { RedisClient } from 'bun'
import { jwtVerify } from 'jose'
import { JWT_SECRET, RATE_LIMIT, REDIS_URL } from './settings'

export const redis = new RedisClient(REDIS_URL)
export interface Member {
  id: string
  role: unknown
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

const key = await crypto.subtle.importKey(
  'raw',
  new TextEncoder().encode(JWT_SECRET),
  { name: 'HMAC', hash: 'SHA-256' },
  false,
  ['verify'],
)
const verified = new Map<string, { member: Member; until: number }>()
async function login(header: string | null): Promise<Member> {
  if (!header?.startsWith('Bearer ')) throw new HttpError(401, 'Unauthorized')
  const token = header.slice(7)
  const known = verified.get(token)
  if (known && Date.now() < known.until) return known.member
  try {
    const { payload } = await jwtVerify(token, key, { algorithms: ['HS256'] })
    const member = { id: String(payload.sub), role: payload.role }
    if (verified.size >= 10_000) verified.clear()
    const until = Math.min(Date.now() + 30_000, (payload.exp ?? 0) * 1000)
    verified.set(token, { member, until })
    return member
  } catch {
    throw new HttpError(401, 'Unauthorized')
  }
}

const INCREMENT = `local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
return n`
async function countRequest(ip: string, headers: Headers): Promise<void> {
  const window = Math.floor(Date.now() / 1000 / RATE_LIMIT.windowSeconds)
  const used = Number(
    await redis.send('EVAL', [
      INCREMENT,
      '1',
      `by-hand:${ip}:${window}`,
      String(RATE_LIMIT.windowSeconds),
    ]),
  )
  headers.set('ratelimit-limit', String(RATE_LIMIT.max))
  headers.set('ratelimit-remaining', String(Math.max(0, RATE_LIMIT.max - used)))
  if (used > RATE_LIMIT.max) throw new HttpError(429, 'Too many requests')
}

const SECURITY_HEADERS: Record<string, string> = {
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'referrer-policy': 'no-referrer',
  'strict-transport-security': 'max-age=15552000; includeSubDomains',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
}

let lines: string[] = []
function log(line: object): void {
  if (lines.length === 0) {
    setImmediate(() => {
      const text = lines.join('')
      lines = []
      writeSync(1, text)
    })
  }
  lines.push(`${JSON.stringify(line)}\n`)
}

const BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10]
const series = new Map<string, { buckets: number[]; sum: number; count: number }>()
function measure(method: string, route: string, status: number, seconds: number): void {
  const name = `method="${method}",route="${route}",status="${status}"`
  let entry = series.get(name)
  if (!entry) {
    entry = { buckets: BUCKETS.map(() => 0), sum: 0, count: 0 }
    series.set(name, entry)
  }
  for (let i = 0; i < BUCKETS.length; i++)
    if (seconds <= (BUCKETS[i] as number)) entry.buckets[i] = (entry.buckets[i] as number) + 1
  entry.sum += seconds
  entry.count++
}
export function metricsText(): string {
  const out = ['# TYPE http_request_duration_seconds histogram']
  for (const [name, { buckets, sum, count }] of series) {
    BUCKETS.forEach((le, i) => {
      out.push(`http_request_duration_seconds_bucket{${name},le="${le}"} ${buckets[i]}`)
    })
    out.push(`http_request_duration_seconds_bucket{${name},le="+Inf"} ${count}`)
    out.push(`http_request_duration_seconds_sum{${name}} ${sum}`)
    out.push(`http_request_duration_seconds_count{${name}} ${count}`)
  }
  return `${out.join('\n')}\n`
}

const TIMEOUT_MS = 30_000
function withTimeout<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new HttpError(503, 'Request timed out')), TIMEOUT_MS)
  })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}

/** Runs one request with everything above around `handler`, which returns the JSON to answer. */
export async function handle(
  request: Request,
  route: string,
  ip: string,
  handler: (member: Member) => Promise<unknown> | unknown,
  status = 200,
): Promise<Response> {
  const started = performance.now()
  const id = request.headers.get('x-request-id') ?? crypto.randomUUID()
  const headers = new Headers(SECURITY_HEADERS)
  headers.set('x-request-id', id)
  let member: Member | undefined
  let response: Response
  try {
    const answer = await withTimeout(
      (async () => {
        await countRequest(ip, headers)
        member = await login(request.headers.get('authorization'))
        return handler(member)
      })(),
    )
    response = Response.json(answer, { status, headers })
  } catch (error) {
    const known = error instanceof HttpError ? error : new HttpError(500, 'Internal server error')
    if (known.status === 500) log({ level: 'error', requestId: id, error: String(error) })
    response = Response.json(
      { error: known.message, requestId: id },
      { status: known.status, headers },
    )
  }
  const ms = performance.now() - started
  measure(request.method, route, response.status, ms / 1000)
  log({
    level: 'info',
    time: new Date().toISOString(),
    msg: 'request',
    requestId: id,
    method: request.method,
    route,
    status: response.status,
    durationMs: Math.round(ms * 100) / 100,
    userId: member?.id,
  })
  return response
}

/** The value under a key in Redis, computed and kept for a minute when it is not there. */
export async function cached<T>(name: string, compute: () => Promise<T>): Promise<T> {
  const found = await redis.get(name)
  if (found !== null) return JSON.parse(found) as T
  const value = await compute()
  await redis.set(name, JSON.stringify(value), 'PX', 60_000)
  return value
}
