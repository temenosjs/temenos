// #region worker
// public/sw.js: your website serves it at /sw.js
self.addEventListener('push', (event) => {
  const message = event.data.json() // { title, body, url, tag, data }
  event.waitUntil(
    self.registration.showNotification(message.title, {
      body: message.body,
      tag: message.tag,
      icon: '/icon-192.png',
      data: { url: message.url },
    }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = new URL(event.notification.data.url ?? '/', self.location.origin)
  event.waitUntil(self.clients.openWindow(url.href))
})
// #endregion worker
