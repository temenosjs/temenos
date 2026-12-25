# Path: jobs, schedules and events

You are building work that happens outside the request: a mail after a loan, a report every morning, a count updated when something changes, a slow call that should not make anyone wait. At the end the work survives a restart, is retried when it fails, and runs once even when you run several instances.

## 1. Create the app

```bash
bun add -g temenos    # once: installs the tmn command
tmn new library-api --database postgres --auth jwt --queue pg-boss --yes --install
cd library-api && cp .env.example .env    # then fill in the values it lists
docker run -d --name library-api-db -p 5432:5432 -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=library_api postgres:17    # or your own Postgres
```

pg-boss keeps the jobs in your Postgres, so there is nothing else to run. If you already run Redis, `--queue bullmq` works the same way. To add a queue to an app you already have, run `tmn add pg-boss --yes`.

## 2. Build it, in this order

1. [Events](/guides/events): `emit` says that something happened and `on` reacts to it. Add the outbox table so an event is kept in your database until it is delivered, and a restart does not lose it.
2. [Background jobs](/guides/jobs): define a job, add it from a route, and choose how often it is retried.
3. [Background jobs: scheduled work](/guides/jobs#scheduled-work-cron): `cron` with a time zone, which runs on one instance at a time.
4. [Job dashboard](/guides/jobs-dashboard): see what failed and run it again, in the browser.
5. [Mail](/guides/mail): `mail.queue` sends each mail as its own job, so one bad address does not stop the rest.
6. [Realtime](/guides/realtime): tell the browser that a long job has finished.
7. [Graceful shutdown](/guides/graceful-shutdown): a deploy lets running jobs finish before the process stops.

## 3. Copy a finished example

- [Recipes: email overdue reminders every morning](/guides/recipes#email-overdue-reminders-every-morning): a cron, a mail per member, and the test that runs it.
- [Add plugins](/guides/example-plugins): a mail on every loan through an event, and a cron that fines late returns.

## 4. Before you ship

- In tests nothing waits for a worker: `t.queue.run(...)` runs a job at once. See [Background jobs: in tests](/guides/jobs#in-tests).
- With the outbox table, `/metrics` shows how many events wait to be delivered and how old the oldest is: see [Health and metrics](/guides/operations).

## Related

- [What are you building?](/guides/start)
- [Transactions and context](/guides/concepts-context)
- [Deploy to production](/guides/deployment)
