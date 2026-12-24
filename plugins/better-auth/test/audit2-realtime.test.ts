import { Database } from 'bun:sqlite'
import { afterAll, beforeAll, expect, it } from 'bun:test'
import { betterAuth as createAuth } from 'better-auth'
import { createApp, defineChannel, routes, t } from 'temenos'
import { betterAuth } from '../src'

const auth = createAuth({
  database: new Database(':memory:'),
  emailAndPassword: { enabled: true },
  secret: 'a-very-long-test-secret-value-0123456789',
  baseURL: 'http://localhost',
  session: { expiresIn: 3 },
})
const loanUpdates = defineChannel('loan-updates', t.Object({ loanId: t.String() }))
const app = createApp({ logger: { level: 'silent' } })
  .use(betterAuth(auth, { rateLimit: false }))
  .use(routes('/loans').ws('/live', { channels: [loanUpdates] }))
  .listen(0)
const host = () => `localhost:${app.server?.port}`

beforeAll(async () => {
  await (await auth.$context).runMigrations()
})
afterAll(() => app.stop(true))

async function signUp(email: string): Promise<string> {
  const res = await fetch(`http://${host()}/api/auth/sign-up/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'password1234', name: 'Member' }),
  })
  expect(res.status).toBe(200)
  return (res.headers.get('set-cookie') ?? '').split(';')[0] ?? ''
}

function open(cookie: string) {
  const ws = new WebSocket(`ws://${host()}/loans/live`, { headers: { cookie } } as never)
  const opened = new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve()
    ws.onerror = () => reject(new Error('refused'))
  })
  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    ws.onclose = (e) => resolve({ code: e.code, reason: e.reason })
  })
  return { ws, opened, closed }
}

const within = <T>(promise: Promise<T>, ms: number) =>
  Promise.race([promise, Bun.sleep(ms).then(() => 'still open' as const)])

it("signing out closes the member's open sockets, and nobody else's", async () => {
  const ann = await signUp('ann@example.com')
  const raj = await signUp('raj@example.com')
  const annSocket = open(ann)
  const rajSocket = open(raj)
  await annSocket.opened
  await rajSocket.opened
  const out = await fetch(`http://${host()}/api/auth/sign-out`, {
    method: 'POST',
    headers: { cookie: ann, 'content-type': 'application/json' },
    body: '{}',
  })
  expect(out.status).toBe(200)
  expect(await within(annSocket.closed, 2000)).toEqual({ code: 1008, reason: 'logged out' })
  expect(await within(rajSocket.closed, 100)).toBe('still open')
  // a socket is closed when its session ends
  expect(await within(rajSocket.closed, 5000)).toEqual({ code: 1008, reason: 'login expired' })
}, 15_000)
