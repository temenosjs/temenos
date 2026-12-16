# Example: add plugins to an app

You will take the [library API](/guides/example-library) and add four plugins: a durable queue, email, a shared cache and online payments. Members get a mail when they borrow a book, late returns are fined every morning, members pay fines on Stripe's page, and the busiest list is computed once for every server.

| | |
|---|---|
| You build | A loan confirmation mail, a daily fines job, fine payment, a cached "popular" list |
| You use | `tmn add`, `emit` and `on`, `mail.queue`, `cron`, `cache.wrap`, `payments.checkout`, `PaymentSucceeded` |
| Plugins | `@temenosjs/pg-boss`, `@temenosjs/resend`, `@temenosjs/redis`, `@temenosjs/stripe` |
| Time | About 30 minutes, after the library example |

Your code never names a provider. It calls `mail`, `queue`, `cache` and `payments`; the plugin you add decides where the work goes. Swap Resend for SMTP or Stripe for Razorpay with `tmn add`, and the modules stay the same.

## 1. Add the plugins

```bash
bunx tmn add pg-boss --yes   # jobs and crons, in your Postgres
bunx tmn add resend --yes    # email
bunx tmn add redis --yes     # one cache, rate limit and idempotency store for every server
bunx tmn add stripe --yes    # payments on Stripe Checkout
```

Without `--yes`, `tmn add` only shows what it would change. Each one adds the package, its `.use()` in `src/app.ts` and its variables in `.env.example`. Fill them in `.env`:

| Variable | From |
|---|---|
| `RESEND_API_KEY`, `MAIL_FROM` | Resend, with a sending domain you verified |
| `REDIS_URL` | Your Redis. Left empty, the cache stays in memory (fine on one server) |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Stripe, in test mode until you go live |

Every plugin checks its own variables when the app starts, so a missing key stops the app with its name instead of failing on the first payment.

## 2. Mail the member when they borrow

Declare what happened, in the loans schema file:

```ts include=snippets/examples/plugins/src/modules/loans/loans.schema.ts#event
```

Emit it from `borrow`, inside its transaction:

```ts include=snippets/examples/plugins/src/modules/loans/loans.service.ts#emit
```

An email is a React component with a name, its data and a subject:

```ts include=snippets/examples/plugins/src/modules/loans/loans.mail.tsx#template
```

Then listen. The loans service no longer needs to know that a mail goes out:

```ts include=snippets/examples/plugins/src/modules/loans/loans.service.ts#listener
```

- The event is stored in the same transaction as the loan, through the outbox table, and delivered after the commit. A loan that rolls back sends no mail.
- `mail.queue` hands the mail to a pg-boss job. If Resend is down, the job retries, and Resend's idempotency key keeps it from sending twice.

Add the outbox table to your schema, then run `bunx tmn db generate` and `bunx tmn db migrate`:

```ts include=snippets/examples/plugins/src/database/schema.ts#outbox
```

Rendering mail needs React: `bun add @react-email/render react`.

## 3. Fine late returns every morning

A fine belongs to a loan, and the unique `loanId` makes the job safe to run twice:

```ts include=snippets/examples/plugins/src/modules/fines/fines.schema.ts#schema
```

```ts include=snippets/examples/plugins/src/modules/fines/fines.service.ts#charge
```

`cron` runs it every morning. With pg-boss it runs once across all your servers, and a failed run is retried:

```ts include=snippets/examples/plugins/src/modules/fines/fines.service.ts#jobs
```

The second half of that block is step 4's listener; both go into `app.ts` with `.use()`.

## 4. Take payment for a fine

`payments.checkout` opens a page on Stripe and returns its address. Card details never reach your server:

```ts include=snippets/examples/plugins/src/modules/fines/fines.service.ts#pay
```

```ts include=snippets/examples/plugins/src/modules/fines/fines.routes.ts#routes
```

The member pays on Stripe. Stripe then calls `POST /payments/webhook`, which the plugin mounts and checks the signature of, and the app emits `PaymentSucceeded`. The `markFinePaid` listener above marks the fine paid. The redirect to `successUrl` proves nothing, so only the webhook marks a fine paid.

In the Stripe dashboard, point a webhook at `https://your-app/payments/webhook` with the events listed in [Payments](/guides/payments). For local work, `stripe listen --forward-to localhost:3000/payments/webhook` forwards them.

## 5. Cache the popular list

```ts include=snippets/examples/plugins/src/modules/loans/loans.service.ts#popular
```

```ts include=snippets/examples/plugins/src/modules/loans/loans.routes.ts#route
```

With Redis, every server reads the one cached answer, and rate limits and idempotency keys are shared too. If Redis goes down, `cache.wrap` computes the value and the request still succeeds.

## 6. Put it together

```ts include=snippets/examples/plugins/src/app.ts#app
```

Plugins come first, then modules, listeners and jobs. Run `bunx tmn doctor` after adding plugins: it checks that their versions fit and that the app starts with them.

## 7. Test it, with nothing sent

In `testApp()` the mail, queue and cache are in-memory fakes, whichever plugins the app installs. Nothing reaches Resend or Redis, and you run jobs when you choose:

```ts include=snippets/examples/plugins/src/modules/loans/loans.test.ts#test
```

There is no fake payment provider, on purpose. Give the app a stand-in, and call the webhook the way Stripe does, signed with your `STRIPE_WEBHOOK_SECRET`:

```ts include=snippets/examples/plugins/src/modules/fines/fines.test.ts#test
```

`stripeCalls` signs the body as Stripe does: an HMAC-SHA256 of `"<time>.<body>"` with the webhook secret, sent as `stripe-signature: t=<time>,v1=<hex>`. The full test file is in the repository, in `docs/snippets/examples/plugins/`.

## Where to go next

| You want to | Read |
|---|---|
| Use SMTP, Razorpay, Memcached or BullMQ instead | [Plugins](/guides/plugins) and the [plugin list](/reference/plugins) |
| Send an SMS too | [SMS](/guides/sms) |
| Know when a listener is retried | [Events](/guides/events) |
| Add an AI feature | [Example: an AI feature](/guides/example-ai) |

## Related

- [Background jobs](/guides/jobs)
- [Email](/guides/mail)
- [Cache](/guides/cache)
- [Payments](/guides/payments)
