# @temenosjs/fcm

Sends push notifications to iOS and Android apps, and to browsers, with [Firebase Cloud Messaging](https://firebase.google.com/docs/cloud-messaging). Your code calls [`notify()`](https://temenosjs.github.io/temenos/guides/notifications); this plugin delivers the message to each of the person's devices. There is no SDK to install on the server.

If you have a website and no phone app, [`@temenosjs/web-push`](https://temenosjs.github.io/temenos/reference/plugins/web-push) needs no account. An app has one push plugin, so with both a website and a phone app use this one for both.

## Install

```bash
bunx temenos add fcm
```

This adds the package, writes `.use(fcm())` in `src/app.ts` and lists `FCM_CREDENTIALS` in `.env.example`.

## Set it up

1. In the [Firebase console](https://console.firebase.google.com), create a project and add your app to it.
2. Open **Project settings, Service accounts** and generate a new private key. A JSON file is downloaded. Put it on one line in `.env`, and in your host's settings for production. `jq -c . key.json` prints it that way:

   ```bash
   FCM_CREDENTIALS={"type":"service_account","project_id":"library", ...}
   ```

3. For iOS, open **Project settings, Cloud Messaging** and upload your APNs key from Apple.

On Google Cloud you can leave the key out and pass `fcm({ projectId: 'library' })`. The account the app runs as is used then.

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
  .use(fcm()) // the service account's JSON in FCM_CREDENTIALS
  .use(notifications({ types: [LoanDue] }))
```

### In the phone app

1. After login, get the registration token from the Firebase SDK and send it to your server. Do it again whenever the SDK reports a new token:

   ```bash
   curl -X POST https://api.library.example/notifications/devices \
     -H "authorization: Bearer $TOKEN" -H "content-type: application/json" \
     -d '{ "token": "the-registration-token", "platform": "ios" }'
   ```

   `platform` is `ios`, `android` or `web`. The answer has an `id`.

2. On logout, send `DELETE /notifications/devices/<id>`.
3. When someone taps a notification, open the screen named by `url` in the message's `data`. `type` and `notificationId` are there too.

## Options

| Option | Default | What it does |
|---|---|---|
| `projectId` | the one in the key | The Firebase project. Needed without a key |
| `ttl` | 7 days (`604800`) | How long a message waits for a phone that is off, in seconds. At most 28 days |
| `baseUrl` | Firebase's | Another address for the API, such as a stand-in in a test |

## Environment variables

| Variable | What it is |
|---|---|
| `FCM_CREDENTIALS` | The JSON of the service account key. Optional on Google Cloud |

## When it fails

A refused message throws `FcmError` with the `status`, Firebase's `code`, and `retryable`, which is `true` for 429 and 5xx. `notify()` sends in a job, which tries again by itself. A token of an app that was removed is forgotten.

| What you see | Why | Fix |
|---|---|---|
| Android gets it, an iPhone does not | Firebase has no APNs key | Upload it (step 3) |
| Status 403 | The key is for another project, or the messaging API is off | Use the key of the project your app is in |
| Nobody gets anything | No device is registered, or the person turned push off | Look at `GET /notifications/preferences`, and send the token again |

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

The plugin needs a key or a project when the app is made. In tests pass `projectId`, or put a key in `.env.test`.

See the [notifications guide](https://temenosjs.github.io/temenos/guides/notifications#push-to-phones).
