import {
  type AuthUser,
  createApp,
  currentUser,
  defineChannel,
  ForbiddenException,
  realtime,
  routes,
  t,
} from 'temenos'

// #region schema
// src/modules/book-club/book-club.schema.ts: what the sockets in a room hear
export const clubMessages = defineChannel(
  'club-message',
  t.Object({ from: t.String(), text: t.String(), at: t.String() }),
)
export const clubTyping = defineChannel('club-typing', t.Object({ from: t.String() }))
// #endregion schema

// #region access
// src/modules/book-club/book-club.service.ts: who may be in a club's room. The room comes from the
// URL, so without this rule any member could open any club's room.
// (in a real app this reads your memberships table; a Map keeps the example short)
export const clubMembers = new Map<string, Set<string>>([
  ['7', new Set(['asha', 'ravi'])],
  ['8', new Set(['mei'])],
])

export async function canJoin(user: AuthUser | null, clubId: string): Promise<boolean> {
  return user !== null && (clubMembers.get(clubId)?.has(user.id) ?? false)
}
// #endregion access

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
    // runs as the member who connected: the room of the URL, if they may be in it. The catch-up
    // after a reconnect and the presence of the room come with the join, so they pass the same check
    async open(ws) {
      const room = ws.data.params.clubId
      if (!(await canJoin(currentUser(), room))) {
        ws.close(1008, 'not a member of this club')
        return
      }
      await realtime.join(room)
    },
    async message(ws, body) {
      const room = ws.data.params.clubId
      // asked again: a member can leave the club while their socket is open
      if (!(await canJoin(currentUser(), room))) throw new ForbiddenException('Not your club')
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
  .get('/:clubId/online', async ({ params }) => {
    if (!(await canJoin(currentUser(), params.clubId)))
      throw new ForbiddenException('Not your club')
    return realtime.online(params.clubId)
  })
// #endregion socket

export const app = createApp().use(clubSocket)
