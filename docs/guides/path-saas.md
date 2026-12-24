# Path: a SaaS backend

You are building one app that serves many customers. Each customer (a tenant) sees only its own data, people in a customer have roles, the customer pays you, and the app sends email. At the end the database itself keeps tenants apart, payments arrive through a verified webhook, and every mail is retried until it is sent.

## 1. Create the app

```bash
bun add -g temenos    # once: installs the tmn command
tmn new library-cloud --database postgres --auth better-auth --queue pg-boss --mail resend --yes --install
cd library-cloud && cp .env.example .env    # then fill in the values it lists
docker run -d --name library-cloud-db -p 5432:5432 -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=library_cloud postgres:17    # or your own Postgres
tmn db generate && tmn db migrate    # the login tables
tmn add stripe --yes       # or razorpay, or paddle (it also handles sales tax)
```

## 2. Build it, in this order

1. [Your first API](/guides/tutorial) and [part 2](/guides/tutorial-2), if you have not built a Temenos JS app yet.
2. [Multi-tenancy](/guides/multi-tenancy): find the tenant of each request, and let Postgres row-level security keep tenants apart, so a forgotten `where` cannot leak another tenant's rows.
3. [Authentication](/guides/auth#better-auth) and [Authorization](/guides/authorization): users, sessions and roles inside a tenant.
4. [Payments](/guides/payments): send the customer to the provider's page. Card details never reach your server.
5. [Subscriptions](/guides/subscriptions): monthly and yearly plans, trials, seats and cancelling, with one row per customer that says whether they have access.
6. [Webhooks](/guides/webhooks): hear that a payment succeeded, with the signature checked.
7. [Mail](/guides/mail) and [Background jobs](/guides/jobs): welcome mails, receipts and reminders, sent in the background and retried.
8. [Notifications](/guides/notifications): one call tells a person in the app, by email, SMS or push, and they choose which.
9. [Idempotency keys](/guides/idempotency): a retried request does not create a second invoice.
10. [Outgoing webhooks](/guides/outgoing-webhooks): let your customers' own systems receive your events, signed and retried.
11. [Audit log](/guides/audit-log): who changed what, when and from where. Business customers ask for it, and it is one option on a `resource()`.
12. [Feature flags](/guides/flags): turn a feature on for one tenant before everyone, from PostHog or LaunchDarkly if you like.
13. [User dashboard](/guides/user-dashboard) and [Job dashboard](/guides/jobs-dashboard): pages in the app for support and operations, to find a user, ban or sign them out, and retry a failed job.

## 3. Copy a finished example

[Add plugins](/guides/example-plugins) adds a queue, email, a shared cache and Stripe to the library API, with a cron that fines late returns every morning and a page where members pay the fine.

## 4. Before you ship

- Run `tmn add redis` before the second instance, so rate limits, idempotency keys and the cache are shared. `tmn doctor` warns you until you do.
- Send errors and traces somewhere: `tmn add sentry` and [Tracing](/guides/tracing).
- [Deploy to production](/guides/deployment), with migrations before the new version starts.

## Related

- [What are you building?](/guides/start)
- [Security](/guides/security)
- [Health and metrics](/guides/operations)
