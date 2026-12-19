import { jwt } from '@temenosjs/jwt'
import { createApp, currentUser, defineChannel, realtime, routes, t } from 'temenos'

export const SECRET = 'a-very-long-test-secret-value-0123456789' // env.JWT_SECRET

// #region chat
// book-club.schema.ts: what every member in the room hears
export const clubMessages = defineChannel(
  'club-message',
  t.Object({ from: t.String(), text: t.String() }),
)

// book-club.socket.ts: logged in like any route; each message is checked and rate limited
export const clubSocket = routes('/book-club').ws('/:clubId/live', {
  body: t.Object({ text: t.String({ minLength: 1, maxLength: 500 }) }),
  channels: [clubMessages], // what the socket can hear
  presence: true, // the room hears who comes and goes; realtime.online(clubId) lists them
  messageLimit: { max: 20, per: '10s' },
  open: (ws) => realtime.join(ws.data.params.clubId), // runs as the member who connected
  async message(ws, body) {
    const member = currentUser()
    if (!member) return
    await realtime.publish(
      clubMessages,
      { from: member.id, text: body.text },
      { to: { room: ws.data.params.clubId } },
    )
  },
})
// #endregion chat

export const app = createApp()
  .use(jwt({ secret: SECRET }))
  .use(clubSocket)
