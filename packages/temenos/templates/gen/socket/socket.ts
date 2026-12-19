import { currentUser, realtime, routes, t } from 'temenos'
import { {{camel}}Messages } from './{{name}}.schema'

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
    open: (ws) => realtime.join(ws.data.params.room),
    async message(ws, body) {
      // runs as the user who opened the socket, like a request
      await realtime.publish(
        {{camel}}Messages,
        { from: String(currentUser()?.id ?? 'guest'), text: body.text, at: new Date().toISOString() },
        { to: { room: ws.data.params.room } },
      )
    },
  })
  .get('/:room/online', ({ params }) => realtime.online(params.room))
