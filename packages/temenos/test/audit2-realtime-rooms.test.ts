import { afterEach, describe, expect, it } from 'bun:test'
import {
  createApp,
  currentUser,
  defineChannel,
  realtime,
  routes,
  t,
  tenantFromHeader,
} from '../src'
import { type TestApp, testApp } from '../src/testing'

const clubMessages = defineChannel('club-message', t.Object({ from: t.String(), text: t.String() }))

/** A book club app whose sockets name the room in a message, with an optional tenant. */
function bookClubs() {
  return createApp({ logger: { level: 'silent' }, tenant: tenantFromHeader('x-tenant') }).use(
    routes('/clubs')
      .ws('/live', {
        body: t.Object({ type: t.String(), room: t.String(), text: t.Optional(t.String()) }),
        channels: [clubMessages],
        presence: true,
        async message(_ws, body) {
          if (body.type === 'join') {
            await realtime.join(body.room)
            return { joined: body.room }
          }
          await realtime.publish(
            clubMessages,
            { from: String(currentUser()?.id), text: body.text ?? '' },
            { to: { room: body.room } },
          )
          return undefined
        },
      })
      .get('/online', ({ query }) =>
        realtime.online(String(query.room), query.tenant ? { tenantId: String(query.tenant) } : {}),
      )
      .get('/stream', ({ request, query }) =>
        realtime.stream(clubMessages, request, { room: String(query.room) }),
      ),
  )
}

let app: TestApp<ReturnType<typeof bookClubs>>
afterEach(async () => {
  await app?.stop()
})

describe('rooms of a tenant and rooms outside any tenant', () => {
  it('a room joined without a tenant is never a room of a tenant, whatever its name', async () => {
    app = testApp(bookClubs())
    const ada = await app.socket('/clubs/live', { user: 'ada', headers: { 'x-tenant': 't1' } })
    ada.send({ type: 'join', room: '42' })
    expect(await ada.next()).toEqual({ joined: '42' })
    await ada.next('presence')

    const guest = await app.socket('/clubs/live', { user: 'guest' })
    for (const room of ['t1/42', '/42', 't1//42']) {
      guest.send({ type: 'join', room })
      expect(await guest.next()).toEqual({ joined: room })
    }
    guest.send({ type: 'say', room: 't1/42', text: 'from outside' })
    ada.send({ type: 'say', room: '42', text: 'for the club' })
    expect(await ada.next('club-message')).toEqual({ from: 'ada', text: 'for the club' })
    await Bun.sleep(50)
    expect(ada.frames.filter((f) => JSON.stringify(f).includes('guest'))).toEqual([])
    expect(guest.frames.filter((f) => JSON.stringify(f).includes('ada'))).toEqual([])

    const asTenant = await app.request('/clubs/online?room=42', {
      user: 'ada',
      headers: { 'x-tenant': 't1' },
    })
    expect(await asTenant.json()).toEqual(['ada'])
    const outside = await app.request('/clubs/online?room=t1/42', { user: 'guest' })
    expect(await outside.json()).toEqual(['guest'])
  })

  it('a stream opened without a tenant does not hear a tenant room', async () => {
    app = testApp(bookClubs())
    const { url } = await app.serve()
    const response = await fetch(`${url}/clubs/stream?room=t1/42`, {
      headers: { 'x-temenos-test-user': JSON.stringify({ id: 'guest' }) },
    })
    const ada = await app.socket('/clubs/live', { user: 'ada', headers: { 'x-tenant': 't1' } })
    ada.send({ type: 'say', room: '42', text: 'for the club' })
    ada.send({ type: 'join', room: '42' })
    await ada.next()
    const reader = (response.body as ReadableStream<Uint8Array>).getReader()
    let text = ''
    const read = (async () => {
      for (;;) {
        const chunk = await reader.read().catch(() => ({ done: true, value: undefined }))
        if (chunk.done) return
        text += new TextDecoder().decode(chunk.value)
      }
    })()
    await Bun.sleep(150)
    await reader.cancel()
    await read
    expect(text).toContain('retry')
    expect(text).not.toContain('for the club')
  })

  it('a tenant id that could not be a tenant is refused as a room owner', async () => {
    app = testApp(bookClubs())
    const plain = await app.request('/clubs/online?room=42&tenant=t1', { user: 'ada' })
    expect(plain.status).toBe(200)
    const odd = await app.request('/clubs/online?room=42&tenant=a%2Fb', { user: 'ada' })
    expect(odd.status).toBe(500)
  })
})
