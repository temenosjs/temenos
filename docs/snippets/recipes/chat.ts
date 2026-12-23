import { jwt } from '@temenosjs/jwt'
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

export const SECRET = 'a-very-long-test-secret-value-0123456789' // env.JWT_SECRET

// #region chat
// book-club.schema.ts: what every member in the room hears
export const clubMessages = defineChannel(
  'club-message',
  t.Object({ from: t.String(), text: t.String() }),
)

// book-club.service.ts: who may be in a club's room (your memberships table; a Map keeps this short)
export const clubMembers = new Map<string, Set<string>>([['7', new Set(['asha', 'ravi'])]])

export async function canJoin(user: AuthUser | null, clubId: string): Promise<boolean> {
  return user !== null && (clubMembers.get(clubId)?.has(user.id) ?? false)
}

// book-club.socket.ts: logged in like any route; each message is checked and rate limited
export const clubSocket = routes('/book-club').ws('/:clubId/live', {
  body: t.Object({ text: t.String({ minLength: 1, maxLength: 500 }) }),
  channels: [clubMessages], // what the socket can hear
  presence: true, // the room hears who comes and goes; realtime.online(clubId) lists them
  messageLimit: { max: 20, per: '10s' },
  // runs as the member who connected: only a member of the club gets into its room
  async open(ws) {
    if (!(await canJoin(currentUser(), ws.data.params.clubId))) {
      ws.close(1008, 'not a member of this club')
      return
    }
    await realtime.join(ws.data.params.clubId)
  },
  async message(ws, body) {
    const member = currentUser()
    if (!member || !(await canJoin(member, ws.data.params.clubId))) {
      throw new ForbiddenException('Not your club')
    }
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
