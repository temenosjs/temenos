import { afterAll, expect, it } from 'bun:test'
import { sign } from '@temenosjs/jwt'
import { app, SECRET } from './chat'

const server = app.listen(0)
afterAll(() => server.stop(true))

/** A member's socket, logged in with a token, that keeps what it hears. */
async function join(member: string) {
  const token = await sign({ sub: member }, { secret: SECRET })
  const heard: { event?: string; data?: unknown; error?: { code: string } }[] = []
  const ws = new WebSocket(`ws://localhost:${server.server?.port}/book-club/7/live`, {
    headers: { authorization: `Bearer ${token}` },
  } as never)
  ws.onmessage = (e) => heard.push(JSON.parse(String(e.data)))
  await new Promise((resolve) => {
    ws.onopen = resolve
  })
  return { ws, heard }
}
const until = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i++) await Bun.sleep(10)
}

// #region test
it('a message reaches everyone in the room; a bad one gets an error frame', async () => {
  const asha = await join('asha')
  const ravi = await join('ravi')

  asha.ws.send(JSON.stringify({ text: 'Chapter 3 tonight?' }))
  await until(() => ravi.heard.some((f) => f.event === 'club-message'))
  expect(ravi.heard.find((f) => f.event === 'club-message')).toMatchObject({
    event: 'club-message',
    data: { from: 'asha', text: 'Chapter 3 tonight?' },
  })

  ravi.ws.send(JSON.stringify({ text: '' }))
  await until(() => ravi.heard.some((f) => f.error))
  expect(ravi.heard.find((f) => f.error)?.error?.code).toBe('VALIDATION_FAILED')

  asha.ws.close()
  ravi.ws.close()
})
// #endregion test

it('someone who is not in the club is not let into its room', async () => {
  const mei = await join('mei')
  let closed: number | undefined
  mei.ws.onclose = (e) => {
    closed = e.code
  }
  await until(() => closed !== undefined)
  expect(closed).toBe(1008)
  expect(mei.heard.filter((f) => f.event)).toEqual([])
})
