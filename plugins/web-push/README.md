# @temenosjs/web-push

Sends push notifications to browsers: Chrome, Edge, Firefox and Safari, on computers and phones, even when your site is closed. Your code calls [`notify()`](https://temenosjs.github.io/temenos/guides/notifications); this plugin encrypts the message for each browser and hands it to the browser's own push service. You need no account anywhere and there is no SDK to install.

For an iOS or Android app use [`@temenosjs/fcm`](https://temenosjs.github.io/temenos/reference/plugins/fcm).

## Install

```bash
bunx temenos add web-push
```

This adds the package, writes `.use(webPush({ subject: env.PUSH_SUBJECT }))` in `src/app.ts`, declares `PUSH_SUBJECT` in `src/config/env.ts` and lists the keys in `.env.example`.

## Set it up

1. Make a pair of keys:

   ```bash
   bunx @temenosjs/web-push
   ```

2. Put what it prints in `.env`, and in your host's settings for production, with an address where the browser makers can reach you:

   ```bash
   PUSH_SUBJECT=mailto:help@library.example
   VAPID_PUBLIC_KEY=...
   VAPID_PRIVATE_KEY=...
   ```

Make the keys once and keep them. A browser that subscribed with the old public key gets nothing after you change it.

## Usage

Say what a notification contains, once:

```ts
// src/modules/loans/loans.notifications.ts
export const LoanDue = defineNotification('loan-due', {
  data: t.Object({ loanId: t.String(), title: t.String(), dueOn: t.String() }),
  title: (d) => `"${d.title}" is due soon`,
  body: (d) => `Please return it by ${d.dueOn}.`,
  url: (d) => `/loans/${d.loanId}`,
  channels: { inApp: true, email: true, push: true, sms: 'due-reminder' },
  category: 'reminders',
  optIn: ['sms'], // off until a person turns it on
})
```

Send it from a service or a job. It goes out in the background, to every channel the person has on:

```ts
// src/modules/loans/loans.service.ts
export const loanService = {
  async remind(loan: { id: string; memberId: string; title: string; dueOn: string }) {
    await notify(loan.memberId, LoanDue, {
      loanId: loan.id,
      title: loan.title,
      dueOn: loan.dueOn,
    })
  },
}
```

Add the plugin before `notifications()`:

```ts
createApp()
  .use(webPush({ subject: 'mailto:help@library.example' })) // how a push service can reach you
  .use(notifications({ types: [LoanDue] }))
```

### On your website

A service worker shows the message, also when no page is open:

```js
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
```

Then ask the person, after a click, and register their browser:

```js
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
```

- Push needs HTTPS. `http://localhost` works while you develop.
- On an iPhone or iPad it works once the person has added your site to the Home Screen.

## Options

| Option | Default | What it does |
|---|---|---|
| `subject` | required | How to reach you: `mailto:` and an address, or an `https:` page |
| `ttl` | 7 days (`604800`) | How long a message waits for a browser that is closed, in seconds. At most 28 days |
| `services` | `[]` | More push services to accept. Those of the big browsers are known; others are refused, because the address comes from the client |

## Environment variables

| Variable | What it is |
|---|---|
| `VAPID_PUBLIC_KEY` | The public key. Browsers get it from your app |
| `VAPID_PRIVATE_KEY` | The private key |

The app does not start without them.

## When it fails

A refused message throws `WebPushError` with the `status`; `retryable` is `true` for 429 and 5xx. `notify()` sends in a job, which tries again by itself. A subscription the browser gave up is forgotten.

| What you see | Why | Fix |
|---|---|---|
| Status 403 | The browser subscribed with another public key | Subscribe it again, and keep the keys from now on |
| The browser never asks | You asked without a click, or the person said no before | Ask from a button. After a no, only the browser's settings help |
| Nothing shows although it was sent | The service worker is not at `/sw.js`, or the system hides notifications | Open the site's service workers in the developer tools |
| The message is too big | It may be 3993 bytes at most | Send a short text and a `url` |

## Testing

`testApp()` collects notifications and sends nothing:

```ts
it('reminds the member in the app, by email and on their phone', async () => {
  await t.as('asha').notifications.devices.post({ token: 'phone-1', platform: 'ios' })

  await t.as('desk-1').loans({ id: 'loan-1' }).remind.post()
  await t.queue.run('notification-send') // emails, texts and pushes go out in a job

  expect(t.mail.sent[0]?.subject).toBe('"Dune" is due soon')
  expect(t.push.sent[0]?.message.body).toBe('Please return it by 5 Jan.')
  expect(t.sms.sent).toHaveLength(0) // `optIn`: Asha has not turned texts on

  const mine = await t.as('asha').notifications.get({ query: {} })
  expect(mine.data?.meta.unread).toBe(1)
})

it('respects a setting', async () => {
  const setting = { category: 'reminders', channel: 'email', enabled: false } as const
  await t.as('asha').notifications.preferences.put(setting)

  await t.as('desk-1').loans({ id: 'loan-1' }).remind.post()
  expect(t.queue.scheduled('notification-send')).toHaveLength(0) // no email to send
})
```

The plugin still reads its keys when the app is made. Run `bunx @temenosjs/web-push` once more and put that pair in `.env.test`, which `bun test` reads.

See the [notifications guide](https://temenosjs.github.io/temenos/guides/notifications#push-to-browsers).
