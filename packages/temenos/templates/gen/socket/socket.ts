import {
  type AuthUser,
  currentUser,
  ForbiddenException,
  realtime,
  routes,
  t,
} from 'temenos'
import { {{camel}}Messages } from './{{name}}.schema'

/**
 * Who may be in a room. Nobody, until you write the rule: a room name comes from the URL, so
 * anyone could ask for any room. Joining, catching up after a reconnect, sending and the online
 * list all ask here first.
 */
export const {{camel}}Access = {
  async canJoin(user: AuthUser | null, room: string): Promise<boolean> {
    // TODO: write the rule, for example: `return user !== null && (await clubs.isMember(room, user.id))`
    void user
    void room
    return false
  },
}

const notInRoom = () => new ForbiddenException('You are not in this room')

/**
 * A live {{title}} room: open `/{{name}}/<room>/live`, send `{ text }`, and every socket in the
 * room hears it. `presence` tells the room who comes online and goes offline;
 * `realtime.online(room)` lists them. Browser side: connectSocket() from 'temenos/client'.
 */
// @if auth=none
export const {{camel}}Socket = routes('/{{name}}', { public: true })
// @else
export const {{camel}}Socket = routes('/{{name}}')
// @end
  .ws('/:room/live', {
    body: t.Object({ text: t.String({ minLength: 1, maxLength: 2000 }) }),
    channels: [{{camel}}Messages],
    presence: true,
    messageLimit: { max: 20, per: '10s' },
    async open(ws) {
      const room = ws.data.params.room
      if (!(await {{camel}}Access.canJoin(currentUser(), room))) {
        ws.close(1008, 'not allowed in this room')
        return
      }
      await realtime.join(room)
    },
    async message(ws, body) {
      // runs as the user who opened the socket, like a request; asked again, since access can end
      // while a socket is open
      const room = ws.data.params.room
      if (!(await {{camel}}Access.canJoin(currentUser(), room))) throw notInRoom()
      await realtime.publish(
        {{camel}}Messages,
        { from: String(currentUser()?.id ?? 'guest'), text: body.text, at: new Date().toISOString() },
        { to: { room } },
      )
    },
  })
  .get('/:room/online', async ({ params }) => {
    if (!(await {{camel}}Access.canJoin(currentUser(), params.room))) throw notInRoom()
    return realtime.online(params.room)
  })
