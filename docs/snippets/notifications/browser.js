// #region inbox
// the list and the unread count when the page opens, then each new one as it arrives
export async function openInbox(show) {
  const live = new EventSource('/notifications/stream', { withCredentials: true })
  live.addEventListener('notification', (e) => show([JSON.parse(e.data)]))

  const res = await fetch('/notifications?limit=20')
  const { data, meta } = await res.json()
  show(data)
  return { unread: meta.unread, next: meta.next, close: () => live.close() }
}

export const markAllRead = () => fetch('/notifications/read', { method: 'PUT' })
// #endregion inbox

const json = (method, body) => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

// #region settings
export async function loadSettings() {
  const res = await fetch('/notifications/preferences')
  return (await res.json()).data // [{ category, channels: [{ channel, enabled, required }] }]
}

export const saveSetting = (category, channel, enabled) =>
  fetch('/notifications/preferences', json('PUT', { category, channel, enabled }))
// #endregion settings

// #region subscribe
// call it from a click ("Notify me on this device"): browsers ignore a prompt nobody asked for
export async function turnOnPush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return 'not supported'
  if ((await Notification.requestPermission()) !== 'granted') return 'refused'

  await navigator.serviceWorker.register('/sw.js')
  const worker = await navigator.serviceWorker.ready
  const { publicKey } = await (await fetch('/notifications/push')).json()
  const subscription = await worker.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: publicKey,
  })
  const res = await fetch('/notifications/devices', json('POST', subscription))
  const { id } = await res.json()
  localStorage.setItem('push-device', id) // for logout
  return 'on'
}

// call it when the person logs out, while they are still logged in
export async function turnOffPush() {
  const id = localStorage.getItem('push-device')
  if (id) await fetch(`/notifications/devices/${id}`, { method: 'DELETE' })
  localStorage.removeItem('push-device')
}
// #endregion subscribe
