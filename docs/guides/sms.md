# Text messages (SMS)

`sms` sends texts through whichever SMS plugin the app has. To tell a person that something happened, on
the channels they chose, use [`notify()`](/guides/notifications).

## Send

```ts include=snippets/sms/sms.ts#send
```

A text is a **template** plus values: `{ to, template, variables }`. SMS templates are registered
with the provider (in India also with DLT), which fixes the text and the sender id, so your code only
names the template and fills its variables, which are strings. `to` must be in international
format with a `+` (`+919876543210`); the `Phone()` schema normalizes a field to that.

- `sms.send(message)` sends now and resolves when the provider accepted it; it throws when it fails.
- `sms.queue(message)` hands it to a background job: up to 3 tries (30 s, then 60 s), resolves when
  queued, not sent. With no queue plugin it is sent from memory in this process. Delivery is at
  least once: a retry after a timeout can send the text twice, and the queued job holds the number and
  variables (a one-time code too), so use `sms.send` when you need the answer, and give codes a short
  lifetime.

## Providers

```ts
import { msg91 } from '@temenosjs/msg91'

app.use(msg91({ templates: { 'due-reminder': '64f0c0ffee...' } })) // key in MSG91_AUTH_KEY
```

MSG91: `templates` maps your names to MSG91 template ids (a name not listed is sent as the id).
Variables are case sensitive: a template with `##title##` takes `{ title: '...' }`. A refused text
throws `Msg91Error` (`retryable` is true for 429 and 5xx); MSG91 can also refuse with a 200 and
`type: 'error'`, which is thrown too.

**Twilio** (`@temenosjs/twilio`, `tmn add twilio`) sends through Twilio's Messages API:

```ts
import { twilio } from '@temenosjs/twilio'

app.use(
  twilio({
    from: '+15005550006', // or messagingServiceSid: 'MG…'
    templates: {
      'due-reminder': 'Return {{title}} by Friday.', // a text with {{variables}}
      'due-rich': { contentSid: 'HX…' }, // or a Twilio Content template
    },
  }),
) // TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN
```

A text template is filled from `variables`; a Content template gets them as its `ContentVariables`. A name
that is not listed is used as a Content SID if it looks like one (`HX` and 32 hex digits) and refused
otherwise. A refused text throws `TwilioError` with Twilio's `code`; `retryable` is true for 429 and 5xx.
Twilio has no idempotency header, so a retry after a lost answer can send twice.

## Development

With no SMS plugin and `NODE_ENV` other than `production`, `sms.send` prints the template and
variables to the log (so you can read a login code) with the number masked as `+91••••••3210`.
In production a missing provider is an error.

## In tests

`t.sms.sent` has every text. `sms.queue` puts an `sms-send` job on `t.queue`;
`await t.queue.run('sms-send')` sends it.
