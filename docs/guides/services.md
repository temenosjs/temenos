# Services: mail, sms, storage, cache

Your code talks to four ready-made service objects, never to a vendor:

| Object | Does | Provider plugins (examples) |
|---|---|---|
| `mail` | `send({ to, subject, html or text or template, props })` | Resend, SendGrid, Amazon SES, Postmark, Mailgun, Brevo, SMTP |
| `sms` | `send({ to, template, variables })` | MSG91, Twilio |
| `storage` | `put`, `get`, `delete`, `signedUrl`, `presignUpload` | local disk, S3-compatible |
| `cache` | `get`, `set(key, value, { ttl })`, `delete`, `increment`, `wrap` | memory (default), Redis |

```ts include=snippets/services/loans.ts#service
```

Each call goes to the provider the running app has installed, looked up at the moment of the call.
So the same service code runs against Resend in production and a fake in tests, and two apps in one
process never mix their providers.

To reach a person on several of these at once (in the app, by email, SMS or push, as they prefer), use
[`notify()`](notifications.md).

## Install a provider

A provider is a plugin that implements the contract (see Plugins). Add it before the modules that use it:

```ts include=snippets/services/loans.ts#provider
```

## When something is missing

| Message | Cause | Fix |
|---|---|---|
| `mail.send() needs a Mail provider, but none is installed. Add a mail plugin…` | No plugin provides `Mail` | `app.use(...)` a mail plugin before your modules |
| `mail.send() was called outside a request or job` | Called at import time or in a plain script | Call it from a handler, a service a handler calls, or a job |
| `The Mail provider 'x' does not implement mail.send()` | An old or partial provider | Use a provider that implements the method |

These calls return a promise, so a missing provider rejects (it never throws before the `await`). In a
request it ends as a generic `500`, and the full message is in the logs with the `requestId`.

`queue` is in the [jobs guide](jobs.md), and `http` in the [http guide](http.md).

## Related

- Plugins
- Logging
