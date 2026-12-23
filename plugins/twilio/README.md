# @temenosjs/twilio

Sends text messages through [Twilio](https://www.twilio.com). Your code calls [`sms.send` or `sms.queue`](https://temenosjs.github.io/temenos/guides/sms) with the name of a template; this plugin holds the texts and talks to Twilio. There is no SDK to install.

## Install

```bash
bunx temenos add twilio
```

This adds the package, writes `.use(twilio({ from: env.TWILIO_FROM }))` in `src/app.ts`, declares `TWILIO_FROM` in `src/config/env.ts` and lists the account's variables in `.env.example`. You write the `templates` yourself, as below.

## Set it up

1. Get a phone number that can send texts, or a Messaging Service, in the Twilio console.
2. Copy the Account SID and the Auth Token from the console.
3. Put them in `.env`, and in your host's settings for production:

   ```bash
   TWILIO_FROM=+15551234567
   TWILIO_ACCOUNT_SID=AC...
   TWILIO_AUTH_TOKEN=...
   ```

To try it without sending or paying, use Twilio's **test credentials** (on the page "API keys & tokens") with the sender `+15005550006`. Twilio then checks the request and answers as usual, and no text goes out.

Many countries have rules for who may text. In the United States you register the sender first, and in India you register the text too. Twilio's console says what your country needs.

## Usage

Give every text a name, and write it with `{{variables}}`:

```ts
// src/app.ts
import { twilio } from '@temenosjs/twilio'
import { createApp } from 'temenos'
import { env } from './config/env'
import { reminderRoutes } from './modules/loans/reminders.routes'

export const app = createApp()
  .use(
    twilio({
      from: env.TWILIO_FROM,
      templates: { 'due-reminder': 'Please return {{title}} by {{dueOn}}.' },
    }),
  )
  .use(reminderRoutes)
```

A route that sends one:

```ts
// src/modules/loans/reminders.routes.ts
import { routes, sms, t } from 'temenos'
import { Phone } from 'temenos/schemas'

export const reminderRoutes = routes('/reminders').post(
  '/',
  async ({ body }) => {
    await sms.queue({
      to: body.phone, // '98765 43210' became '+919876543210'
      template: 'due-reminder', // the name you gave it in app.ts
      variables: { title: body.title, dueOn: body.dueOn },
    })
    return { queued: true }
  },
  { body: t.Object({ phone: Phone({ country: 'IN' }), title: t.String(), dueOn: t.String() }) },
)
```

- `sms.queue` sends in a background job, with up to 3 tries. Use it for reminders.
- `sms.send` sends now and throws when Twilio refuses. Use it when the person is waiting, as for a login code.
- `to` is an international number. The `Phone()` schema turns what people type into one.

### A Messaging Service, or a text made in Twilio

```ts
twilio({
  messagingServiceSid: 'MG0123456789abcdef0123456789abcdef', // instead of `from`
  templates: {
    'due-reminder': { contentSid: 'HX0123456789abcdef0123456789abcdef' },
  },
}),
```

Use `messagingServiceSid` in place of `from` to send from a pool of numbers. A `contentSid` names a text you made in Twilio's Content Template Builder, which some countries and channels ask for; the `variables` of the message fill it in.

## Options

| Option | Default | What it does |
|---|---|---|
| `from` | | The sender: a number, or a name where that is allowed |
| `messagingServiceSid` | | Send through a Messaging Service (`MG...`). Give this or `from` |
| `templates` | `{}` | Your names for the texts, each a string with `{{variables}}` or a `{ contentSid }` |
| `baseUrl` | Twilio's | Another address for the API, such as a stand-in in a test |

## Environment variables

| Variable | What it is |
|---|---|
| `TWILIO_ACCOUNT_SID` | The account's id, `AC...` |
| `TWILIO_AUTH_TOKEN` | The account's secret token |

The app does not start without them.

## When it fails

`sms.send` throws `TwilioError`, with the `status`, Twilio's own `code`, and `retryable`, which is `true` for 429 and 5xx. `sms.queue` tries again by itself, and the last failure is in the log.

| What you see | Why | Fix |
|---|---|---|
| `code` 21211 | The number is not valid | Check it with `Phone()` before sending |
| `code` 21608 | A trial account can only text numbers you verified | Verify the number, or upgrade the account |
| `code` 20003, status 401 | Wrong SID or token | Copy both again |
| The template is refused | The name is not in `templates` | Add it, or fix the name |

A retry after a lost answer can send the same text twice, because Twilio has no way to recognise a repeat.

## Testing

`testApp()` collects texts and sends nothing:

```ts
it('texts the member a reminder', async () => {
  const t = testApp(smsApp) // nothing is sent, and no account is needed
  const body = { phone: '98765 43210', title: 'Dune', dueOn: '5 January' }
  await t.as('asha').reminders.post(body)
  await t.queue.run('sms-send') // sms.queue() sends in a job

  expect(t.sms.sent[0]).toMatchObject({ to: '+919876543210', template: 'due-reminder' })
  await t.stop()
})
```

The plugin still reads its variables when the app is made. Give it placeholders in `.env.test`, which `bun test` reads:

```bash
# .env.test
TWILIO_FROM=+15005550006
TWILIO_ACCOUNT_SID=test
TWILIO_AUTH_TOKEN=test
```

See the [SMS guide](https://temenosjs.github.io/temenos/guides/sms), and [notifications](https://temenosjs.github.io/temenos/guides/notifications) to let people choose how you reach them.
