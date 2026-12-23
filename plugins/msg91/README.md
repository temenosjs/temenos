# @temenosjs/msg91

Sends text messages through [MSG91](https://msg91.com), a service much used in India. Your code calls [`sms.send` or `sms.queue`](https://temenosjs.github.io/temenos/guides/sms) with the name of a template; this plugin sends it with MSG91's Flow API. There is no SDK to install.

## Install

```bash
bunx temenos add msg91
```

This adds the package, writes `.use(msg91())` in `src/app.ts` and lists `MSG91_AUTH_KEY` in `.env.example`.

## Set it up

1. In India, register your sender id and the text of each message on a DLT portal first. Your operator refuses texts that are not registered.
2. In MSG91, open **SMS, Templates, Create Template**. Write the text with a variable where a value goes (`##title##`), and give the DLT template id and the sender id that belongs to it.
3. When MSG91 has approved it, copy the **Template ID** from the list of templates.
4. Create an auth key in MSG91 and put it in `.env`, and in your host's settings for production:

   ```bash
   MSG91_AUTH_KEY=...
   ```

## Usage

`templates` gives each MSG91 template a name of your own, so your code never holds an id:

```ts
// src/app.ts
import { msg91 } from '@temenosjs/msg91'
import { createApp } from 'temenos'
import { reminderRoutes } from './modules/loans/reminders.routes'

export const app = createApp()
  .use(msg91({ templates: { 'due-reminder': '64f0c0ffee0123456789abcd' } })) // MSG91_AUTH_KEY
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

- The text and the sender belong to the template in MSG91. Your code only fills in the variables: `{ title }` fills `##title##`. Capitals count.
- `sms.queue` sends in a background job, with up to 3 tries. Use it for reminders.
- `sms.send` sends now and throws when MSG91 refuses. Use it when the person is waiting, as for a login code.
- `to` is an international number. `Phone({ country: 'IN' })` turns `98765 43210` into `+919876543210`.

## Options

| Option | Default | What it does |
|---|---|---|
| `templates` | `{}` | Your name for each template, and its MSG91 id. A name that is not listed is sent as the id |

## Environment variables

| Variable | What it is |
|---|---|
| `MSG91_AUTH_KEY` | The auth key of your MSG91 account |

The app does not start without it.

## When it fails

`sms.send` throws `Msg91Error` with the `status`; `retryable` is `true` for 429 and 5xx. MSG91 also refuses some texts with a status of 200 and an error in the body, and that throws too. `sms.queue` tries again by itself, and the last failure is in the log.

| What you see | Why | Fix |
|---|---|---|
| The key is refused | A wrong auth key, or your server's address is not allowed for it | Check the key and its allowed addresses in MSG91 |
| The template is refused | The id is wrong, or not approved yet | Copy the Template ID again |
| Accepted, but nobody gets it | The text or sender does not match the DLT registration | Look at the message in MSG91's reports |

A retry after a lost answer can send the same text twice.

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

The plugin still reads its variable when the app is made. Give it a placeholder in `.env.test`, which `bun test` reads:

```bash
# .env.test
MSG91_AUTH_KEY=test
```

See the [SMS guide](https://temenosjs.github.io/temenos/guides/sms), and [notifications](https://temenosjs.github.io/temenos/guides/notifications) to let people choose how you reach them.
