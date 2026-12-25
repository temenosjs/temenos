# Path: webhooks and integrations

You are building the part of an app that talks to other systems. Stripe, GitHub or Resend call you when something happens, your app calls their APIs, and other servers call yours with a key. At the end every call to you is proven to be real and handled exactly once, and every call you make has a timeout and stops when the other side is down.

## 1. Create the app

```bash
bun add -g temenos    # once: installs the tmn command
tmn new library-api --database postgres --auth api-keys --queue pg-boss --yes --install
cd library-api && cp .env.example .env    # then fill in the values it lists
docker run -d --name library-api-db -p 5432:5432 -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=library_api postgres:17    # or your own Postgres
tmn db generate && tmn db migrate    # the login tables
```

API keys are for callers that are programs, not people. Only a hash of each key is stored, and each key belongs to a user, so `role` routes work as they do for people. Use `--auth better-auth` or `--auth jwt` instead if people log in too.

## 2. Build it, in this order

1. [Webhooks](/guides/webhooks): `verifyWebhook` checks the provider's signature and refuses an old or repeated call. It knows Stripe, Razorpay, PayPal, Paddle, Paystack, Cashfree, GitHub and Standard Webhooks.
2. [Background jobs](/guides/jobs): answer the webhook at once and do the work in a job, so a slow step never makes the provider retry.
3. [Idempotency keys](/guides/idempotency): a client that sends the same request twice gets the first answer, and the work is done once.
4. [Calling other services](/guides/http): `http` with a timeout, retries and your request id, and `circuitBreaker` for a service that is down.
5. [API keys](/guides/api-keys): issue a key, show it once, and revoke it with `revokeApiKey`.
6. [Hashing and encryption](/guides/crypto): keep the tokens other services gave you encrypted in your database.
7. [Rate limiting](/guides/rate-limiting): a budget per key, so one caller cannot use up the server.
8. [Outgoing webhooks](/guides/outgoing-webhooks): send your own events to other systems, signed, retried and logged.

## 3. Copy a finished example

- [Recipes: borrow a book exactly once](/guides/recipes#borrow-a-book-exactly-once): the `Idempotency-Key` header, with the test.
- [Add plugins](/guides/example-plugins): a Stripe payment page and the webhook that hears the payment succeeded.

## 4. Before you ship

- Copy each webhook secret from the provider's dashboard into the platform's secret store, never into the code.
- `tmn routes` shows which routes are public. A webhook route is public, and its signature is the check.

## Related

- [What are you building?](/guides/start)
- [Payments](/guides/payments)
- [Subscriptions](/guides/subscriptions)
- [Security](/guides/security)
