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
import { memoryPresence } from '../src/realtime'
import { type TestApp, testApp } from '../src/testing'

const clubMessages = defineChannel('club-message', t.Object({ from: t.String(), text: t.String() }))
const typing = defineChannel('typing', t.Object({ from: t.String() }))
const notices = defineChannel('notice', t.Object({ text: t.String() }))

function bookClubs() {
  return createApp({ logger: { level: 'silent' }, tenant: tenantFromHeader('x-tenant') }).use(
    routes('/clubs')
      .ws('/:clubId/live', {
        body: t.Object({
          type: t.Union([
            t.Literal('say'),
            t.Literal('typing'),
            t.Literal('leave'),
            t.Literal('join'),
          ]),
          text: t.Optional(t.String()),
          club: t.Optional(t.String()),
        }),
        channels: [clubMessages, typing, notices],
        presence: true,
        open: (ws) => realtime.join(ws.data.params.clubId),
        async message(ws, body) {
          const me = currentUser()?.id as string
          const room = body.club ?? ws.data.params.clubId
          if (body.type === 'say') {
            await realtime.publish(
              clubMessages,
              { from: me, text: body.text ?? '' },
              { to: { room } },
            )
          } else if (body.type === 'typing') {
            await realtime.publish(typing, { from: me }, { to: { room }, skipSender: true })
          } else if (body.type === 'join') {
            await realtime.join(room)
            return { joined: room }
          } else {
            await realtime.leave(room)
            return { left: room }
          }
        },
      })
      .get('/:clubId/online', ({ params }) => realtime.online(params.clubId))
      .post('/:clubId/notice', async ({ params }) => {
        await realtime.publish(notices, { text: 'closing soon' }, { to: { room: params.clubId } })
        return { ok: true }
      })
      .post('/notice', async () => {
        await realtime.publish(notices, { text: 'everyone' })
        return { ok: true }
      }),
  )
}

let app: TestApp<ReturnType<typeof bookClubs>>
afterEach(async () => {
  await app?.stop()
})

describe('rooms', () => {
  it('a message published to a room reaches only the sockets that joined it', async () => {
    app = testApp(bookClubs())
    const ada = await app.socket('/clubs/42/live', { user: 'ada' })
    const bob = await app.socket('/clubs/42/live', { user: 'bob' })
    const cy = await app.socket('/clubs/7/live', { user: 'cy' })
    // every socket hears the others come online first
    await ada.next('presence')
    ada.send({ type: 'say', text: 'hello' })
    expect(await bob.next('club-message')).toEqual({ from: 'ada', text: 'hello' })
    expect(await ada.next('club-message')).toEqual({ from: 'ada', text: 'hello' })
    await expect(cy.next('club-message', { timeout: 150 })).rejects.toThrow(/no 'club-message'/)
  })

  it('an HTTP route or job publishes to a room; without a room every socket of the channel hears it', async () => {
    app = testApp(bookClubs())
    const ada = await app.socket('/clubs/42/live', { user: 'ada' })
    const cy = await app.socket('/clubs/7/live', { user: 'cy' })
    expect((await app.as('staff').clubs({ clubId: '42' }).notice.post()).status).toBe(201)
    expect(await ada.next('notice')).toEqual({ text: 'closing soon' })
    await expect(cy.next('notice', { timeout: 150 })).rejects.toThrow()
    await app.as('staff').clubs.notice.post()
    expect(await ada.next('notice')).toEqual({ text: 'everyone' })
    expect(await cy.next('notice')).toEqual({ text: 'everyone' })
  })

  it('skipSender: everyone in the room but the sender', async () => {
    app = testApp(bookClubs())
    const ada = await app.socket('/clubs/42/live', { user: 'ada' })
    const bob = await app.socket('/clubs/42/live', { user: 'bob' })
    ada.send({ type: 'typing' })
    expect(await bob.next('typing')).toEqual({ from: 'ada' })
    await expect(ada.next('typing', { timeout: 150 })).rejects.toThrow()
  })

  it('a socket joins and leaves more rooms while open', async () => {
    app = testApp(bookClubs())
    const ada = await app.socket('/clubs/42/live', { user: 'ada' })
    const bob = await app.socket('/clubs/7/live', { user: 'bob' })
    expect(await ada.next('presence')).toEqual({ room: '42', userId: 'ada', online: true })
    ada.send({ type: 'join', club: '7' })
    expect(await ada.next('presence')).toEqual({ room: '7', userId: 'ada', online: true })
    expect(await ada.next()).toEqual({ joined: '7' })
    bob.send({ type: 'say', text: 'in 7' })
    expect(await ada.next('club-message')).toEqual({ from: 'bob', text: 'in 7' })
    ada.send({ type: 'leave', club: '7' })
    expect(await ada.next()).toEqual({ left: '7' })
    bob.send({ type: 'say', text: 'still 7' })
    expect(await bob.next('club-message')).toEqual({ from: 'bob', text: 'in 7' })
    expect(await bob.next('club-message')).toEqual({ from: 'bob', text: 'still 7' })
    await expect(ada.next('club-message', { timeout: 150 })).rejects.toThrow()
  })

  it("rooms belong to the tenant: one tenant's room 42 never hears another's", async () => {
    app = testApp(bookClubs())
    const north = await app.socket('/clubs/42/live', {
      user: 'ada',
      headers: { 'x-tenant': 'north' },
    })
    const south = await app.socket('/clubs/42/live', {
      user: 'bob',
      headers: { 'x-tenant': 'south' },
    })
    north.send({ type: 'say', text: 'north only' })
    expect(await north.next('club-message')).toEqual({ from: 'ada', text: 'north only' })
    await expect(south.next('club-message', { timeout: 150 })).rejects.toThrow()
  })

  it('refuses a bad room name and join() outside a socket', async () => {
    const other = testApp(
      createApp({ logger: { level: 'silent' } }).use(
        routes('/x')
          .get('/join', async () => {
            await realtime.join('a')
          })
          .ws('/bad', { channels: [notices], open: () => realtime.join('') }),
      ),
    )
    const res = await other.as('ada').x.join.get()
    expect(res.status).toBe(500)
    const bad = await other.socket('/x/bad', { user: 'ada' })
    expect(await bad.next()).toMatchObject({ error: { code: 'INTERNAL_SERVER_ERROR' } })
    await other.stop()
  })
})

describe('presence', () => {
  it('the room hears who comes online and goes offline; online() lists them', async () => {
    app = testApp(bookClubs())
    const ada = await app.socket('/clubs/42/live', { user: 'ada' })
    expect(await ada.next('presence')).toEqual({ room: '42', userId: 'ada', online: true })
    const bob = await app.socket('/clubs/42/live', { user: 'bob' })
    expect(await ada.next('presence')).toEqual({ room: '42', userId: 'bob', online: true })
    // a second tab of bob's is not news
    const bob2 = await app.socket('/clubs/42/live', { user: 'bob' })
    expect((await app.as('ada').clubs({ clubId: '42' }).online.get()).data).toEqual(['ada', 'bob'])
    await bob.close()
    await expect(ada.next('presence', { timeout: 150 })).rejects.toThrow()
    await bob2.close()
    expect(await ada.next('presence')).toEqual({ room: '42', userId: 'bob', online: false })
    expect((await app.as('ada').clubs({ clubId: '42' }).online.get()).data).toEqual(['ada'])
  })

  it('memoryPresence: entries expire unless refreshed', async () => {
    const presence = memoryPresence()
    expect(presence.add('r', 'ada', 'c1', 0.05)).toBe(true)
    expect(presence.add('r', 'ada', 'c2', 0.05)).toBe(false)
    expect(presence.list('r')).toEqual(['ada'])
    await Bun.sleep(80)
    expect(presence.list('r')).toEqual([])
    expect(presence.add('r', 'ada', 'c1', 60)).toBe(true)
    expect(presence.remove('r', 'ada', 'c1')).toBe(true)
    expect(presence.remove('r', 'ada', 'c1')).toBe(false)
  })
})

describe('reconnecting', () => {
  it('a socket that reconnects with ?lastEventId= gets what it missed in its rooms', async () => {
    app = testApp(bookClubs())
    const ada = await app.socket('/clubs/42/live', { user: 'ada' })
    const bob = await app.socket('/clubs/42/live', { user: 'bob' })
    ada.send({ type: 'say', text: 'one' })
    await bob.next('club-message')
    const seen = bob.frames.findLast((f) => (f as { event?: string }).event === 'club-message') as {
      id: string
    }
    await bob.close()
    ada.send({ type: 'say', text: 'two' })
    ada.send({ type: 'say', text: 'three' })
    await ada.next('club-message')
    await ada.next('club-message')
    await ada.next('club-message')
    const back = await app.socket(`/clubs/42/live?lastEventId=${seen.id}`, { user: 'bob' })
    expect(await back.next('club-message')).toEqual({ from: 'ada', text: 'two' })
    expect(await back.next('club-message')).toEqual({ from: 'ada', text: 'three' })
  })

  it('the catch-up covers the rooms joined while the socket opens; a room joined later starts from its next message', async () => {
    app = testApp(bookClubs())
    const ada = await app.socket('/clubs/7/live', { user: 'ada' })
    ada.send({ type: 'say', text: 'first in 7' })
    await ada.next('club-message')
    const seen = ada.frames.findLast((f) => (f as { event?: string }).event === 'club-message') as {
      id: string
    }
    ada.send({ type: 'say', text: 'before bob came' })
    await ada.next('club-message')
    const bob = await app.socket(`/clubs/42/live?lastEventId=${seen.id}`, { user: 'bob' })
    bob.send({ type: 'join', club: '7' })
    expect(await bob.next()).toEqual({ joined: '7' })
    await expect(bob.next('club-message', { timeout: 150 })).rejects.toThrow()
    expect(bob.frames.some((f) => (f as { resync?: boolean }).resync)).toBe(false)
  })
})
