import { afterAll, expect, it } from 'bun:test'
import { createApp, defineChannel, routes, t } from 'temenos'
import { jwt, sign } from '../src'

const SECRET = 'a-very-long-test-secret-value-0123456789'
const loanUpdates = defineChannel('loan-updates', t.Object({ loanId: t.String() }))
const app = createApp({ logger: { level: 'silent' } })
  .use(jwt({ secret: SECRET }))
  .use(routes('/loans').ws('/live', { channels: [loanUpdates] }))
  .listen(0)
afterAll(() => app.stop(true))

function open(token: string) {
  const ws = new WebSocket(`ws://localhost:${app.server?.port}/loans/live`, {
    headers: { authorization: `Bearer ${token}` },
  } as never)
  const opened = new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve()
    ws.onerror = () => reject(new Error('refused'))
  })
  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    ws.onclose = (e) => resolve({ code: e.code, reason: e.reason })
  })
  return { ws, opened, closed }
}

it('a socket opened with a token is closed when the token expires', async () => {
  const short = open(await sign({ sub: 'ada' }, { secret: SECRET, expiresIn: '2s' }))
  const long = open(await sign({ sub: 'bob' }, { secret: SECRET, expiresIn: '1h' }))
  await short.opened
  await long.opened
  const first = await Promise.race([short.closed, Bun.sleep(4000).then(() => 'still open')])
  expect(first).toEqual({ code: 1008, reason: 'login expired' })
  expect(await Promise.race([long.closed, Bun.sleep(100).then(() => 'still open')])).toBe(
    'still open',
  )
  long.ws.close()
})
