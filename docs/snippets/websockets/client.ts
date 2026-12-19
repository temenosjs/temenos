// #region client
// in the browser (or a phone app, or another server): no dependencies
import { connectSocket } from 'temenos/client'
import { clubMessages } from './chat' // a channel from your schema types the data; its name works too

type Send = { type: 'say'; text: string } | { type: 'typing' }

export function openClub(clubId: string, show: (from: string, text: string) => void) {
  const socket = connectSocket<Send>(`/clubs/${clubId}/live`)
  socket.on(clubMessages, (message) => show(message.from, message.text))
  socket.on('club-typing', (data: { from: string }) => console.log(`${data.from} is typing`))
  socket.on('presence', ({ userId, online }) => console.log(userId, online ? 'joined' : 'left'))
  socket.onError((error) => console.warn(error.code, error.message))
  socket.onStatus((status) => console.log(status)) // 'open', 'reconnecting', ...
  return socket // socket.send({ type: 'say', text }) queues while it reconnects
}
// #endregion client
