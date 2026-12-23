# Plugins and contracts

How a feature such as email, storage or a database is added to an app, and how you change its provider without changing your code.

## The problem

An app needs to send email. Today it uses one provider; next year, another. If every service imports the provider's SDK, switching means editing every service, and tests send real messages.

## Contracts and providers

Temenos JS separates **what** from **who does it**:

- A **contract** is a small, fixed set of methods: `Mail` has `send`, `Cache` has `get`, `set` and `delete`. Your code calls the facade built on it (`mail.send(...)`) and never an SDK.
- A **provider** is a plugin that implements one contract: `@temenosjs/resend`, `@temenosjs/sendgrid` and `@temenosjs/smtp` all implement `Mail`.

```
your service ──► mail.send()  ──►  Mail contract  ──►  provider plugin  ──►  the service's API
                                         ▲
                              test fake replaces it in tests
```

The contracts are `Mail`, `Sms`, `Push`, `Storage`, `Cache`, `Queue`, `Auth`, `Database`, `ErrorTracker`, `Tracing`, `Search`, `Payments`, `Ai`, `Broker`, `Flags` and `Realtime`. The framework builds features on top of them, so a provider gets them free: `mail.queue()` and templates work with any `Mail` provider, rate limits and webhook replay protection work with any `Cache` that has `increment`.

## One way to add anything

Every integration, official or your own, is added with `.use()`:

```ts
createApp()
  .use(drizzle(db))        // implements Database
  .use(resend())           // implements Mail
  .use(redis())            // implements Cache
  .use(loanRoutes)         // your module
```

Start order is `.use()` order; stop runs in reverse. A plugin starts on `listen` or on the first request, and its options and environment variables are checked then: a wrong option stops startup with its name, and a plugin that cannot start makes the process exit with code `1`.

## Rules that keep this predictable

- **One provider per contract.** Two `Mail` plugins are an error at startup, not a coin toss. `Auth` is the exception: Better Auth or OAuth for browsers and API keys for scripts can sign people in side by side ([auth](/guides/auth#several-ways-to-sign-in)). `Payments` is the other: several of them can be installed, such as Stripe and Razorpay, and each call names one ([payments](/guides/payments#two-providers-in-one-app)).
- **Contracts stay small.** New abilities arrive as optional methods with a fallback in the framework, so an older provider keeps working. A breaking change ships as a new contract version beside the old.
- **Names are prefixed.** A plugin's routes sit under its `prefix`, its tables and event names carry its name, so two plugins never collide.
- **You can move or switch off a plugin's routes.** The `prefix` option moves them, and a plugin lets you disable a route such as `routes: { webhook: false }`.
- **Defaults without a plugin.** Mail prints in development, storage writes to local disk, cache lives in memory, flags read environment variables. A plugin replaces the default.

## What it means for your code

- Services call facades: `mail`, `sms`, `storage`, `cache`, `search`, `payments`, `flags`, `realtime`.
- Tests use `testApp()`, which swaps every contract for a fake and records what was sent ([Test your routes](/guides/testing)).
- To read the implementation itself, `provider(Contract)` returns it; most code never needs to.

## Related

- [Plugins](/guides/plugins) (writing one)
- [Official plugins](/reference/plugins)
- [Mail](/guides/mail), [Storage](/guides/storage), [Cache](/guides/cache)
