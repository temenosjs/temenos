// The HTTP half of scripts/e2e.sh: starts the app the way a user runs it (the bundle, `bun run start`,
// the compiled binary, the Docker image), talks to it over a real port, then stops it with SIGTERM.
// Everything here uses fetch() on a socket; nothing calls app.handle().
//
// usage: bun scripts/e2e/checks.ts single <label> <production|development> -- <command...>
//        bun scripts/e2e/checks.ts multi <label> -- <command...>
//   The command starts one instance; PORT and E2E_INSTANCE are set for it. DATABASE_URL, REDIS_URL and
//   JWT_SECRET come from this process's environment.

import { RedisClient } from 'bun'

const [scenario, label, mode, ...rest] = process.argv.slice(2)
const command = rest.slice(rest.indexOf('--') + 1)
if (!scenario || !label || !command.length) {
  console.error('usage: bun scripts/e2e/checks.ts single|multi <label> [mode] -- <command...>')
  process.exit(2)
}
const SECRET = need('JWT_SECRET')
const REDIS_URL = need('REDIS_URL')

function need(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set`)
  return value
}

// ---------------------------------------------------------------- assertions

let failures = 0
let passed = 0
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) {
    passed++
    return
  }
  failures++
  console.error(
    `  FAIL [${label}] ${name}${detail === undefined ? '' : `: ${JSON.stringify(detail)}`}`,
  )
}

// biome-ignore lint/suspicious/noExplicitAny: a JSON answer, read field by field in the checks
type Json = any
type Answer = { status: number; headers: Headers; body: Json; text: string }

async function call(base: string, path: string, init: RequestInit & { token?: string } = {}) {
  const headers = new Headers(init.headers)
  if (init.token) headers.set('authorization', `Bearer ${init.token}`)
  if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json')
  const response = await fetch(base + path, { ...init, headers, redirect: 'manual' })
  const text = await response.text()
  let body: Json
  try {
    body = JSON.parse(text)
  } catch {
    body = undefined
  }
  return { status: response.status, headers: response.headers, body, text } satisfies Answer
}

// ---------------------------------------------------------------- tokens (an identity provider's)

function b64url(data: string | ArrayBuffer): string {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data)
  return Buffer.from(bytes).toString('base64url')
}

async function token(claims: Record<string, unknown>, secret = SECRET, expiresIn = 600) {
  const now = Math.floor(Date.now() / 1000)
  const head = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const body = b64url(JSON.stringify({ iat: now, exp: now + expiresIn, ...claims }))
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(`${head}.${body}`),
  )
  return `${head}.${body}.${b64url(signature)}`
}

// ---------------------------------------------------------------- processes

type Instance = { proc: Bun.Subprocess; port: number; base: string; output: () => string }

let nextPort = 3400 + Math.floor(Math.random() * 400)

function start(instance: string, env: Record<string, string> = {}): Instance {
  const port = nextPort++
  const chunks: string[] = []
  const proc = Bun.spawn(command, {
    env: { ...process.env, ...env, PORT: String(port), E2E_INSTANCE: instance },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  for (const stream of [proc.stdout, proc.stderr]) {
    ;(async () => {
      for await (const chunk of stream as ReadableStream<Uint8Array>)
        chunks.push(new TextDecoder().decode(chunk))
    })()
  }
  return { proc, port, base: `http://127.0.0.1:${port}`, output: () => chunks.join('') }
}

async function waitUntilReady(server: Instance, seconds = 60) {
  const until = Date.now() + seconds * 1000
  while (Date.now() < until) {
    if (server.proc.exitCode !== null) break
    try {
      const response = await fetch(`${server.base}/ready`)
      if (response.status === 200) return
    } catch {}
    await Bun.sleep(200)
  }
  console.error(server.output())
  throw new Error(
    `[${label}] the app did not answer 200 on /ready (exit code ${server.proc.exitCode})`,
  )
}

/** SIGTERM with a request in flight: the request is answered and the process exits with 0. */
async function stopGracefully(server: Instance, name: string) {
  const inFlight = call(server.base, '/fines/slow/1500')
  await Bun.sleep(300)
  server.proc.kill('SIGTERM')
  const answer = await inFlight.catch((error) => ({ status: 0, body: String(error) }) as Answer)
  check(`${name}: a request running at SIGTERM is answered`, answer.status === 200, answer.status)
  const code = await Promise.race([server.proc.exited, Bun.sleep(40_000).then(() => 'timeout')])
  check(`${name}: exits with 0 after SIGTERM`, code === 0, code)
  if (code === 'timeout') server.proc.kill('SIGKILL')
  const logs = server.output()
  check(
    `${name}: logs a clean shutdown`,
    /shutdown complete/.test(logs) && !/"clean":false/.test(logs),
  )
  if (failures) console.error(logs)
}

async function flushRedis() {
  const redis = new RedisClient(REDIS_URL)
  await redis.send('FLUSHDB', [])
  redis.close()
}

// ---------------------------------------------------------------- one instance

async function single(production: boolean) {
  await flushRedis()
  const server = start('solo')
  try {
    await waitUntilReady(server)
    await singleChecks(server.base, production)
  } catch (error) {
    failures++
    console.error(error)
    console.error(server.output())
  }
  await stopGracefully(server, 'shutdown')
}

async function singleChecks(base: string, production: boolean) {
  const member = await token({ sub: 'u1', role: 'member' })
  const admin = await token({ sub: 'a1', role: 'admin' })

  // health and readiness
  let r = await call(base, '/health')
  check('/health is 200 ok', r.status === 200 && r.body?.status === 'ok', r.text)
  r = await call(base, '/ready')
  check('/ready is 200 with checks', r.status === 200 && Array.isArray(r.body?.checks), r.text)
  check(
    '/ready checks the database and redis',
    ['drizzle', 'redis'].every((p) => r.body?.checks?.some((c: Json) => c.plugin === p && c.ok)),
    r.body,
  )

  // routes with params (Bun 1.4 answered 500 over a socket for these)
  r = await call(base, '/fines/7')
  check('GET /fines/:id with a numeric param', r.status === 200 && r.body?.id === 7, r.text)
  r = await call(base, '/fines/3/members/m9')
  check('two params', r.status === 200 && r.body?.id === '3' && r.body?.memberId === 'm9', r.text)
  r = await call(base, '/fines/abc')
  check(
    'a bad param is 400 VALIDATION_FAILED',
    r.status === 400 && r.body?.code === 'VALIDATION_FAILED',
    r.text,
  )
  r = await call(base, '/fines/404')
  check(
    'a thrown NotFoundException is 404 with a request id',
    r.status === 404 && r.body?.code === 'NOT_FOUND' && typeof r.body?.requestId === 'string',
    r.text,
  )
  check('the request id is in the header too', r.headers.get('x-request-id') === r.body?.requestId)
  r = await call(base, '/no-such-route')
  check('an unknown path is 404', r.status === 404, r.status)

  // authentication and roles
  r = await call(base, '/fines/me')
  check('no token is 401', r.status === 401 && r.body?.code === 'UNAUTHORIZED', r.text)
  r = await call(base, '/fines/me', { token: await token({ sub: 'u1' }, 'x'.repeat(40)) })
  check('a forged token is 401', r.status === 401, r.status)
  r = await call(base, '/fines/me', { token: await token({ sub: 'u1' }, SECRET, -60) })
  check('an expired token is 401', r.status === 401, r.status)
  r = await call(base, '/fines/me', { token: member })
  check(
    'a valid token is the user',
    r.status === 200 && r.body?.id === 'u1' && r.body?.role === 'member',
    r.text,
  )
  r = await call(base, '/fines/admin', { token: member })
  check('the wrong role is 403', r.status === 403 && r.body?.code === 'FORBIDDEN', r.text)
  r = await call(base, '/fines/admin', { token: admin })
  check('the right role is 200', r.status === 200, r.status)

  // body validation
  r = await call(base, '/fines', {
    method: 'POST',
    token: member,
    body: JSON.stringify({ amount: 0 }),
  })
  check(
    'a bad body is 400 VALIDATION_FAILED with the fields',
    r.status === 400 && r.body?.code === 'VALIDATION_FAILED' && Array.isArray(r.body?.fields),
    r.text,
  )
  r = await call(base, '/fines', { method: 'POST', token: member, body: '{not json' })
  check('a body that is not JSON is 400', r.status === 400, r.text)
  r = await call(base, '/fines', {
    method: 'POST',
    token: member,
    body: JSON.stringify({ memberId: 'm1', amount: 5 }),
  })
  check('a good POST is 201', r.status === 201 && typeof r.body?.id === 'number', r.text)

  // idempotency keys
  const key = `e2e-${crypto.randomUUID()}`
  const fine = JSON.stringify({ memberId: 'm2', amount: 9 })
  const first = await call(base, '/fines', {
    method: 'POST',
    token: member,
    body: fine,
    headers: { 'idempotency-key': key },
  })
  const again = await idempotentRetry(base, member, fine, key)
  check(
    'the same Idempotency-Key replays the answer',
    again.status === 201 &&
      again.body?.id === first.body?.id &&
      again.headers.get('idempotent-replayed') === 'true',
    { first: first.text, again: again.text },
  )
  r = await call(base, '/fines', {
    method: 'POST',
    token: member,
    body: JSON.stringify({ memberId: 'm2', amount: 10 }),
    headers: { 'idempotency-key': key },
  })
  check(
    'the same key with another body is 422',
    r.status === 422 && r.body?.code === 'IDEMPOTENCY_KEY_REUSED',
    r.text,
  )

  // a resource() from @temenosjs/drizzle against Postgres; `tmn gen resource` keeps writes admin-only
  r = await call(base, '/members', {
    method: 'POST',
    token: member,
    body: JSON.stringify({ name: 'Ada' }),
  })
  check('resource create as a member is 403', r.status === 403, r.status)
  r = await call(base, '/members', {
    method: 'POST',
    token: admin,
    body: JSON.stringify({ name: 'Ada' }),
  })
  check('resource create is 201', r.status === 201 && typeof r.body?.id === 'number', r.text)
  const id = r.body?.id
  const version = r.body?.version
  r = await call(base, `/members/${id}`, { token: member })
  check('resource view by id', r.status === 200 && r.body?.name === 'Ada', r.text)
  r = await call(base, `/members/${id}`, {
    method: 'PATCH',
    token: admin,
    body: JSON.stringify({ name: 'Ada L', version }),
  })
  check(
    'resource update with the version read',
    r.status === 200 && r.body?.name === 'Ada L',
    r.text,
  )
  r = await call(base, `/members/${id}`, {
    method: 'PATCH',
    token: admin,
    body: JSON.stringify({ name: 'stale', version }),
  })
  check(
    'resource update from a stale copy is 409 STALE_VERSION',
    r.status === 409 && r.body?.code === 'STALE_VERSION',
    r.text,
  )
  r = await call(base, '/members?limit=10', { token: member })
  check('resource list', r.status === 200 && JSON.stringify(r.body).includes('Ada L'), r.text)
  r = await call(base, `/members/${id}`, { method: 'DELETE', token: member })
  check('resource delete needs admin', r.status === 403, r.status)
  r = await call(base, `/members/${id}`, { method: 'DELETE', token: admin })
  check('resource delete as admin', r.status === 200 || r.status === 204, r.status)
  r = await call(base, `/members/${id}`, { token: member })
  check('a deleted row is 404', r.status === 404, r.status)

  // rate limits: 3 per minute on this route
  await insideOneMinute()
  const limited = []
  for (let i = 0; i < 4; i++) limited.push(await call(base, '/fines/limited'))
  check(
    'the route budget allows 3',
    limited.slice(0, 3).every((a) => a.status === 200),
    limited.map((a) => a.status),
  )
  check(
    'the 4th is 429 RATE_LIMITED with Retry-After',
    limited[3]?.status === 429 &&
      limited[3]?.body?.code === 'RATE_LIMITED' &&
      !!limited[3]?.headers.get('retry-after'),
    limited[3]?.text,
  )
  check('RateLimit headers are sent', limited[0]?.headers.get('ratelimit-limit') === '3')

  // what NODE_ENV changes, read when the app runs (not when it was built)
  r = await call(base, '/fines/boom')
  check('an uncaught error is 500 INTERNAL', r.status === 500, r.text)
  check(
    'the 500 does not send the error message',
    !String(r.body?.message).includes('kaboom'),
    r.text,
  )
  if (production) check('production: no stack in the body', r.body?.stack === undefined, r.text)
  else check('development: a stack in the body', typeof r.body?.stack === 'string', r.text)
  r = await call(base, '/docs/json')
  if (production) check('production: /docs is off', r.status === 404, r.status)
  else
    check(
      'development: /docs/json is the OpenAPI document',
      r.status === 200 && !!r.body?.paths?.['/fines/{id}'],
      r.status,
    )
  r = await call(base, '/health')
  const hsts = r.headers.get('strict-transport-security')
  if (production) check('production: HSTS is sent', !!hsts, hsts)
  else check('development: no HSTS', !hsts, hsts)
}

/** A retry can land in the instant before the first answer is stored: 409 IN_PROGRESS, so retry. */
async function idempotentRetry(base: string, user: string, body: string, key: string) {
  let r: Answer = await call(base, '/fines', {
    method: 'POST',
    token: user,
    body,
    headers: { 'idempotency-key': key },
  })
  for (let i = 0; i < 10 && r.body?.code === 'IDEMPOTENCY_IN_PROGRESS'; i++) {
    await Bun.sleep(100)
    r = await call(base, '/fines', {
      method: 'POST',
      token: user,
      body,
      headers: { 'idempotency-key': key },
    })
  }
  return r
}

// ---------------------------------------------------------------- two instances behind a proxy

async function multi() {
  await flushRedis()
  const a = start('a')
  const b = start('b')
  let turn = 0
  const upstreams = [a, b]
  // the simplest round-robin proxy: every request goes to the next instance
  const proxy = Bun.serve({
    port: 0,
    async fetch(request) {
      const target = upstreams[turn++ % upstreams.length] as Instance
      const url = new URL(request.url)
      const forwarded = new Request(target.base + url.pathname + url.search, request)
      const response = await fetch(forwarded, { redirect: 'manual' })
      return new Response(response.body, response)
    },
  })
  const base = `http://127.0.0.1:${proxy.port}`
  try {
    await Promise.all([waitUntilReady(a), waitUntilReady(b)])
    await multiChecks(base, a, b)
  } catch (error) {
    failures++
    console.error(error)
    console.error(a.output(), b.output())
  }
  await stopGracefully(a, 'instance a shutdown')
  const r = await call(b.base, '/health')
  check('instance b keeps serving after a stops', r.status === 200, r.status)
  await stopGracefully(b, 'instance b shutdown')
  proxy.stop(true)
}

/** Shared windows start with the clock's minute: calls that cross it would get two budgets. */
async function insideOneMinute() {
  const left = 60_000 - (Date.now() % 60_000)
  if (left < 5_000) await Bun.sleep(left + 50)
}

async function multiChecks(base: string, a: Instance, b: Instance) {
  const member = await token({ sub: 'u1', role: 'member' })

  const seen = new Set<string>()
  for (let i = 0; i < 4; i++) seen.add((await call(base, '/fines/instance')).body?.instance)
  check('the proxy reaches both instances', seen.has('a') && seen.has('b'), [...seen])

  // one rate-limit budget across both instances (Redis)
  await insideOneMinute()
  const statuses = []
  for (let i = 0; i < 4; i++) statuses.push((await call(base, '/fines/limited')).status)
  check(
    'the rate limit is shared: 3 allowed, the 4th refused',
    statuses.join() === '200,200,200,429',
    statuses,
  )

  // one Idempotency-Key across both instances: the retry lands on the other one and is replayed
  const key = `e2e-${crypto.randomUUID()}`
  const fine = JSON.stringify({ memberId: 'm3', amount: 4 })
  const first = await call(base, '/fines', {
    method: 'POST',
    token: member,
    body: fine,
    headers: { 'idempotency-key': key },
  })
  const again = await idempotentRetry(base, member, fine, key)
  check(
    'an idempotent retry on the other instance is replayed, not run again',
    first.status === 201 &&
      again.body?.id === first.body?.id &&
      again.headers.get('idempotent-replayed') === 'true',
    { first: first.text, again: again.text },
  )
  // and both instances racing on one key run it once
  const raceKey = `e2e-${crypto.randomUUID()}`
  const race = await Promise.all(
    [a, b].map((s) =>
      call(s.base, '/fines', {
        method: 'POST',
        token: member,
        body: fine,
        headers: { 'idempotency-key': raceKey },
      }),
    ),
  )
  const ran = race.filter(
    (r) => r.status === 201 && r.headers.get('idempotent-replayed') !== 'true',
  )
  check(
    'two instances racing on one key run the handler once',
    ran.length === 1,
    race.map((r) => `${r.status} ${r.body?.code ?? ''}`),
  )

  // the cache is shared: the second instance gets what the first one computed
  const served = [await call(base, '/fines/served'), await call(base, '/fines/served')]
  check(
    'a cached value computed on one instance is read on the other',
    served[0]?.body?.at === served[1]?.body?.at && !!served[0]?.body?.instance,
    served.map((s) => s.text),
  )

  // the cron: both instances keep a timer, the Postgres advisory lock lets one run each occurrence
  const cronState = async () => {
    const [x, y] = [
      (await call(a.base, '/fines/instance')).body.cron,
      (await call(b.base, '/fines/instance')).body.cron,
    ]
    return { runs: x.runs + y.runs, doubles: x.doubles + y.doubles }
  }
  const before = await cronState()
  await Bun.sleep(8000)
  const cron = await cronState()
  // every second for 8 s: about 8 runs (the lock's clock-skew hold must not stretch the interval)
  check('the cron runs every second across both instances', cron.runs - before.runs >= 6, {
    before,
    after: cron,
  })
  check('no cron occurrence ran on both instances', cron.doubles === 0, cron)
}

// ---------------------------------------------------------------- main

const began = Date.now()
if (scenario === 'single') await single(mode === 'production')
else if (scenario === 'multi') await multi()
else throw new Error(`unknown scenario ${scenario}`)
const took = ((Date.now() - began) / 1000).toFixed(1)
if (failures) {
  console.error(`  [${label}] ${failures} failed, ${passed} passed (${took} s)`)
  process.exit(1)
}
console.log(`  ok [${label}]: ${passed} checks over HTTP (${took} s)`)
process.exit(0)
