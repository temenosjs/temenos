# Recipes

Short, complete solutions to jobs people ask about, each with a test. Take one, change the names, and read the linked guide when you want the details.

## Borrow a book exactly once

A member's phone loses the connection after sending the request. They tap again. The book must not be borrowed twice, and the second answer must be the first one.

```ts include=snippets/recipes/borrow.ts#borrow
```

Nothing to turn on: a POST honours the `Idempotency-Key` header. The app sends the same key on every retry:

- first request: `201`, and the answer is remembered for 24 hours;
- retry with the same key and body: the same `201` with `Idempotent-Replayed: true`, and the handler does not run;
- a new attempt with a different key: the rule decides, here `409 ALREADY_ON_LOAN`.

The test shows all three:

```ts include=snippets/recipes/borrow.test.ts#borrow
```

See [Idempotency keys](/guides/idempotency) and [Errors](/guides/errors).

## Email overdue reminders every morning

Run once a day, on one server even when you run several, and send each member their own mail.

```ts include=snippets/recipes/digest.ts#digest
```

- `cron` takes a name, a schedule and a time zone. It runs on one instance at a time, however many you run ([Jobs](/guides/jobs) says how).
- `mail.queue` sends in the background and retries each mail on its own, so one bad address does not stop the rest.
- In tests nothing is sent: `t.queue.run(...)` runs the job now and `t.mail.sent` has the messages.

```ts include=snippets/recipes/digest.test.ts#digest
```

See [Jobs and scheduling](/guides/jobs) and [Mail](/guides/mail).

## More tasks, and where they are

| You want to | Start here |
|---|---|
| Accept a payment and react to it | [Payments](/guides/payments) and [Webhooks](/guides/webhooks) |
| List with pagination, filters and search | [Lists](/guides/lists) |
| Soft delete | [Columns](/guides/columns) and [`resource()`](/guides/resource) |
| Accept an upload and give a signed link | [Storage](/guides/storage) |
| Limit a login route to 5 tries per 15 minutes | [Rate limiting](/guides/rate-limiting) |
| Remember an expensive answer | [Cache](/guides/cache) |
| Roll out a feature to 10% of users | [Feature flags](/guides/flags) |
| Push updates to a browser | [Realtime](/guides/realtime) |
| Answer in the member's language | [i18n](/guides/i18n) |

## Related

- [Your first API](/guides/tutorial)
- [Test your routes](/guides/testing)
