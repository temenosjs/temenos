# Hosted database tests

`plugins/drizzle/test/hosted.test.ts` runs the Drizzle plugin's checks against the hosted services
themselves, not local stand-ins. It is opt-in: each block runs only when its URL is set, and is skipped
with one line naming the unset variables otherwise. The normal `bun test` and CI are unchanged.

## What runs

| Block | Variable | Driver | Checks |
|---|---|---|---|
| Neon, serverless driver | `TEST_NEON_URL` | `@neondatabase/serverless` Pool (WebSocket) | Postgres set (below) |
| Neon, TCP | `TEST_NEON_URL` | node-postgres | Postgres set |
| Supabase, direct or session pooler | `TEST_SUPABASE_URL` | node-postgres | Postgres set |
| Supabase, transaction pooler (6543) | `TEST_SUPABASE_POOLER_URL` | postgres.js with `prepare: false`, and node-postgres | Postgres set |
| PlanetScale Postgres, direct (5432) | `TEST_PLANETSCALE_PG_URL` | node-postgres | Postgres set |
| PlanetScale Postgres, PgBouncer (6432) | `TEST_PLANETSCALE_PG_POOLER_URL` | node-postgres | Postgres set |
| PlanetScale MySQL (Vitess) | `TEST_PLANETSCALE_MYSQL_URL` | mysql2 over TLS | transactions and savepoints, classifier (unique, foreign key both ways, not-null), `GET_LOCK` cron lock, outbox claim |
| Turso | `TEST_TURSO_URL`, `TEST_TURSO_AUTH_TOKEN` | `@libsql/client` (remote) | transactions and savepoints, foreign keys enforced, classifier, two transactions overlap (no local queue), outbox claim |

The Postgres set is `test/fixtures/pg-checks.ts`, the same file `drivers.test.ts` runs locally: ping,
rollback and savepoints through `transaction()`, eight concurrent transactions, the classifier naming
schema properties, the advisory-lock cron lock, and an outbox event claimed once by two workers.

Every run makes its tables under a random prefix (`h<random>_...`) and drops them afterwards, so one
database can be shared by several runs and by other work.

## What the owner needs to provide

Free tiers are enough for all of them. Each URL should point at a database (or branch) used only for tests.

- **Neon:** the pooled or direct connection string from the project's Connect dialog
  (`postgresql://...neon.tech/...?sslmode=require`).
- **Supabase:** two strings from Connect: the session pooler (or direct, IPv6 only) URL for
  `TEST_SUPABASE_URL`, and the transaction pooler URL (port 6543) for `TEST_SUPABASE_POOLER_URL`.
- **PlanetScale Postgres:** a role's connection string, once for port 5432 and once for 6432. It can be
  pasted as given: the test strips `sslrootcert=system`, which node-postgres reads as a file name.
- **PlanetScale MySQL:** a password for a **development branch** (production branches with safe
  migrations refuse the `create table`), and **Allow foreign key constraints** turned on in the
  database settings. URL form `mysql://user:pass@aws.connect.psdb.cloud/db`.
- **Turso:** `turso db show <db> --url` and `turso db tokens create <db>`.

## Running it

Locally, put the variables in `.env.hosted` (ignored by git) and run:

```bash
bun --env-file=.env.hosted test plugins/drizzle/test/hosted.test.ts
```

In CI, `.github/workflows/hosted-db.yml` (**hosted-databases**) runs the file weekly, on pull requests and
pushes to main that touch `plugins/drizzle/`, and by hand from the Actions tab. It is not a required check,
so an outage at a hosted service never blocks a merge.

- **Neon always runs.** Without a `TEST_NEON_URL` secret the job makes a throwaway database with Claimable
  Neon (`scripts/neon-throwaway.ts`: an anonymous project nobody owns, Postgres 18, 100 MB, removed by
  Neon after 72 hours) and deletes it at the end. No account is needed, and pull requests from forks get it
  too. Setting the secret points the run at your own Neon database instead.
- **Every other service** runs when its repository secret (same names as above) is set and is skipped
  otherwise. The job summary has a table of which ran and which were skipped.

Locally, `bun scripts/neon-throwaway.ts create` prints a throwaway Neon URL and
`bun scripts/neon-throwaway.ts delete` removes it.

To try the file without any account, point the Postgres variables at the compose Postgres, the MySQL one
at the compose MySQL and `TEST_TURSO_URL` at `file:/tmp/t.db`. This was done on 2026-12-14: 33 pass,
Neon skipped (its local proxy image could not be pulled in that environment).

## Real runs

- **2026-12-19, Neon (throwaway database, PR 84):** 10 pass, over the serverless driver and node-postgres.
  Supabase, PlanetScale and Turso were skipped (no secrets yet).
- **2026-12-20, Neon + Supabase (eu-central-1, PR 94):** 25 pass. Supabase over node-postgres on the
  session pooler, and the transaction pooler (6543) over postgres.js (`prepare: false`) and node-postgres:
  the transaction-level advisory lock and the `SKIP LOCKED` outbox claim both work through transaction
  pooling. PlanetScale and Turso still skipped.

## Open questions the first real run answers

- **Turso foreign keys.** The plugin sends `pragma foreign_keys = on` once at setup. Over a remote
  connection each request may get a fresh server connection, in which case foreign keys are not enforced
  and the "foreign keys enforced" test fails. If it does, the fix belongs in `src/sqlite/plugin.ts`.
- **Vitess `GET_LOCK`.** Vitess supports it on a reserved connection inside `select` without a table,
  which is how the plugin calls it; not yet seen working.
- **PlanetScale pooler** (Supabase's answered 2026-12-20: works). The advisory lock is transaction-level and the outbox uses
  `SKIP LOCKED`, both of which should survive transaction pooling; the concurrent-transactions test
  exercises the pool.
