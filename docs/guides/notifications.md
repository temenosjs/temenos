# Notifications

`notify()` tells someone that something happened. One call shows it in your app, emails it, texts it
and sends it to their phone or browser, and each person decides which of those they get.

You write what a notification says. Temenos JS stores it, follows each person's settings, sends the
messages in the background with retries, and gives your frontend the routes for a bell icon and a
settings page.

## Set it up

**1. Describe the notification.** Its data, what it says, and where it goes:

```ts include=snippets/notifications/loans.ts#define
```

**2. Add `notifications()` to the app** with every notification you have:

```ts include=snippets/notifications/loans.ts#app
```

**3. Send it** from a service, a listener or a job:

```ts include=snippets/notifications/loans.ts#send
```

That is enough to try it. In development, with no mail, SMS or push plugin, what would be sent is
printed in the log, and notifications are kept in memory. Before you deploy, [add the tables](#store-them-in-your-database)
and a provider for each channel you use:

| Channel | What it needs | How it gets there |
|---|---|---|
| `inApp` | nothing | stored, listed by a route, and sent live to open pages |
| `email` | a [mail plugin](/guides/mail#providers) and the person's `email` | a plain mail, or your template |
| `sms` | an [SMS plugin](/guides/sms#providers) and the person's `phone` | the SMS provider's template |
| `push` | a [push plugin](#push-to-browsers) and a registered device | their browser or phone |

In production the app does not start when a notification uses a channel that has no provider, so you find
out at deploy time and not when a message is missing.

## Store them in your database

Add three tables to your schema, then generate and run the migration (`tmn db generate`, `tmn db migrate`):

```ts include=snippets/notifications/schema.ts#schema
```

```ts include=snippets/notifications/tables.ts#app
```

`notificationTables()` is also in `@temenosjs/drizzle/mysql` and `@temenosjs/drizzle/sqlite`. The tables hold
what people were sent, the settings they chose, and their push devices. Notifications are deleted after
90 days; change it with `notifications({ keep: '30d' })`, or keep them with `keep: false`. When you delete an
account, delete its rows from the three tables too (`user_id`).

Inside `transaction()` a notification is part of the transaction: roll back, and nobody hears about
it. With an [outbox](/guides/events) the emails, texts and pushes also survive a crash right after the commit.

## Who gets it

`notify()` takes a user id, a user, or a list of either:

- **An id** is looked up with `users`, which gets all the ids at once: one query, however many people.
- **A user** you already loaded (`{ id, email, phone }`) is used as it is.

Someone without an email address or a phone number, or with no registered device, still gets the other channels.
A phone number must be in international format (`+919876543210`; the `Phone()` schema makes it so).

For a large group, send in batches from a job:

```ts include=snippets/notifications/loans.ts#many
```

## Send it once

Jobs, crons and event listeners can run twice. Give `notify()` a `key`, and a person who already got this
notification with that key does not get it again, on any channel:

```ts include=snippets/notifications/loans.ts#key
```

A key is remembered for as long as notifications are kept.

## What each channel says

By default every channel uses the `title`, `body` and `url`. Change one with a function of the data and the person:

```ts include=snippets/notifications/loans.ts#person
```

| Channel | You can give it |
|---|---|
| `email` | `true` for a plain mail with the title, body and link; a [`mailTemplate()`](/guides/mail#templates), filled with the notification's data; or a function that returns `{ subject, text, html }` or `{ template, props }` |
| `sms` | the name of the provider's template, whose variables are the text and number fields of the data; or a function that returns `{ template, variables }` |
| `push` | `true`, or a function that returns any of `{ title, body, url, tag, data }`. A push with the same `tag` replaces the earlier one on the device |

The data is stored and sent to the person's app, so put no secrets in it. Dates are ISO strings.

## What people choose

Everyone starts with every channel on. In a notification you decide what they can change:

- `category` is what they switch on and off. Notifications with the same category share one setting.
- `optIn` lists channels that stay off until a person turns them on. Use it for texts, which cost you money.
- `required` lists channels nobody can turn off, or `true` for all of them. Keep it for security and legal messages:

```ts include=snippets/notifications/loans.ts#required
```

Settings belong to the person, not to a tenant: someone who turned reminder emails off gets none from any
of your customers.

## Show them in your app

`notifications()` adds these routes. All need a login, and a person only ever sees their own:

| Route | Does |
|---|---|
| `GET /notifications?limit=20&before=&unread=true` | the list, newest first, with `meta.unread` for the badge. Pass `meta.next` as `before` for the next page |
| `GET /notifications/stream` | new ones as they arrive (Server-Sent Events, event `notification`) |
| `PUT /notifications/read` | marks `{ "ids": [...] }` read, or everything with no body |
| `DELETE /notifications/:id` | deletes one |
| `GET /notifications/preferences` | every category and channel, with `enabled` and `required` |
| `PUT /notifications/preferences` | changes one: `{ "category": "reminders", "channel": "email", "enabled": false }` |
| `GET /notifications/push` | the key a browser needs to subscribe |
| `POST /notifications/devices` | registers a browser or phone, answers its `id` |
| `DELETE /notifications/devices/:id` | forgets it |

A bell icon in the browser:

```js include=snippets/notifications/browser.js#inbox
```

And the calls behind a settings page:

```js include=snippets/notifications/browser.js#settings
```

Another path: `notifications({ prefix: '/me/notifications' })`. With several instances, add `redis()` so a
live message reaches a page connected to another one (see [Realtime](/guides/realtime)). In a multi-tenant app the
list shows the current tenant's notifications and those sent outside any tenant.

## Push to browsers

`@temenosjs/web-push` sends to Chrome, Edge, Firefox and Safari. It needs no account and no SDK, only a pair of
keys that you make once:

```bash
bunx tmn add web-push --yes
bunx @temenosjs/web-push      # prints VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY for .env
```

```ts include=snippets/notifications/push.ts#web-push
```

`subject` is how the browser makers can reach you about your messages: `mailto:` and an address, or an
`https:` page. `tmn add` reads it from `PUSH_SUBJECT`.

Keep the same keys: browsers that subscribed with the old public key stop getting messages when it changes.

On your website, a service worker shows the message, even when no page is open:

```js include=snippets/notifications/sw.js#worker
```

Then ask the person, and register their browser:

```js include=snippets/notifications/browser.js#subscribe
```

- Push needs HTTPS. `http://localhost` works for development.
- On an iPhone or iPad it works once the person has added your site to the Home Screen.
- A device belongs to the last person who registered it, so two people sharing a browser do not get each other's messages.
- Subscriptions the browser has dropped are removed by themselves. A person keeps their 20 most recent devices.

## Push to phones

For an iOS or Android app use Firebase Cloud Messaging:

```bash
bunx tmn add fcm --yes
```

```ts include=snippets/notifications/push.ts#fcm
```

1. In the Firebase console open Project settings, Service accounts, and generate a private key. Put the file's JSON, on one line,
   in `FCM_CREDENTIALS`. On Google Cloud you can leave it out and pass `fcm({ projectId })`: the machine's own account is used.
2. For iOS, upload your APNs key in Project settings, Cloud Messaging.
3. In the app, get the registration token from the Firebase SDK after login, and again whenever the SDK says it changed, and send it:
   `POST /notifications/devices` with `{ "token": "...", "platform": "ios" }` (or `android`, `web`).
4. On logout call `DELETE /notifications/devices/:id` with the `id` you got.

The app receives the title and body as a normal Firebase notification. `url`, `type` and `notificationId`
are in its `data`, so a tap can open the right screen.

An app has one push provider. If you have a website **and** a phone app, use `fcm()` for both: the Firebase web SDK
gives browsers a token too, registered with `"platform": "web"`.

## Test it

`testApp` keeps emails, texts and pushes in memory:

```ts include=snippets/notifications/loans.test.ts#test
```

In a script there is no request, so say which app it works for:

```ts include=snippets/notifications/loans.ts#script
```

## When something is missing

| What you see | Why | Fix |
|---|---|---|
| `this notification is not in the app's list` | it is not in `types` | add it to `notifications({ types: [...] })` |
| `was given a user id, but it sends by email` | there is no `users`, so the address is unknown | set `notifications({ users })`, or pass the user |
| `is sent by push, but the app has no Push provider` | production, and no plugin before `notifications()` | add the plugin above `notifications()` in `app.ts`, or drop the channel |
| `the data does not match its schema` | usually a `Date` | pass `date.toISOString()`, or a text ready to show |
| One person did not get an email | they turned it off, or have no address | set `LOG_LEVEL=debug`: every skipped channel is logged with its reason |
| `400 PUSH_DEVICE_REFUSED` | a phone token was sent to an app with `webPush()`, or a browser subscription to one with `fcm()` | use the provider that fits the device |
| `409 NOTIFICATION_REQUIRED` | the channel is `required` | disable that switch in your settings page (`required` is in the list) |

An email, text or push that fails is tried 5 times, each on its own, so one bad address never holds up the rest.

## Related

- [Email](/guides/mail) and [Text messages](/guides/sms)
- [Realtime](/guides/realtime)
- [Background jobs](/guides/jobs)
- [Multi-tenancy](/guides/multi-tenancy)
