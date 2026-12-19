import { createApp, currentUser, defineChannel, realtime, routes, t } from 'temenos'

// #region schema
// src/modules/book-club/book-club.schema.ts: what the sockets in a room hear
export const clubMessages = defineChannel(
  'club-message',
  t.Object({ from: t.String(), text: t.String(), at: t.String() }),
)
export const clubTyping = defineChannel('club-typing', t.Object({ from: t.String() }))
// #endregion schema

// #region socket
// src/modules/book-club/book-club.socket.ts
export const clubSocket = routes('/clubs')
  .ws('/:clubId/live', {
    body: t.Union([
      t.Object({ type: t.Literal('say'), text: t.String({ minLength: 1, maxLength: 2000 }) }),
      t.Object({ type: t.Literal('typing') }),
    ]),
    channels: [clubMessages, clubTyping], // what this socket can hear
    presence: true, // the room knows who is online
    messageLimit: { max: 20, per: '10s' },
    // runs as the member who connected: join the room of the URL
    open: (ws) => realtime.join(ws.data.params.clubId),
    async message(ws, body) {
      const room = ws.data.params.clubId
      const from = String(currentUser()?.id)
      if (body.type === 'typing') {
        // everyone in the room but the one typing
        return realtime.publish(clubTyping, { from }, { to: { room }, skipSender: true })
      }
      // save it first (your database), then tell the room
      await realtime.publish(
        clubMessages,
        { from, text: body.text, at: new Date().toISOString() },
        { to: { room } },
      )
    },
  })
  // who is in the room right now, on every instance
  .get('/:clubId/online', ({ params }) => realtime.online(params.clubId))
// #endregion socket

export const app = createApp().use(clubSocket)
