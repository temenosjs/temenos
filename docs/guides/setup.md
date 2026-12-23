# Choose your setup

Pick a database, a login, a queue and the services you use. The page prints the commands that install `tmn`, create the app and add the plugins. Copy them into a terminal.

<SetupBuilder />

## What each choice needs

`tmn new` asks the same six questions on a terminal. Some choices depend on the database:

| Choice | Needs |
|---|---|
| `--auth better-auth` | A database: it keeps users and sessions in tables |
| `--auth api-keys` | A database: it keeps the hashed keys in a table |
| `--queue pg-boss` | Postgres: it uses Postgres locks and `SKIP LOCKED` |
| `--queue bullmq`, `--cache redis` | A Redis server (`REDIS_URL`) |
| `--database none` | Nothing. Add one later with `tmn add drizzle` |

Every other feature is a plugin you add later with one `tmn add`, and remove with `tmn remove`. `tmn add` shows every change before it makes it. The [plugins](/reference/plugins) page lists them all.

## When you are not sure

- **Database:** Postgres. Every feature works on it, and pg-boss runs your jobs in it with nothing else to run.
- **Login:** Better Auth for people with an email and a password. JWT when another system signs the tokens. API keys when the callers are scripts and servers.
- **Queue:** pg-boss on Postgres. Without a queue, jobs run in memory and are lost when the app restarts.
- **Cache:** none until you run a second instance. Then add Redis, so rate limits and the cache are shared. `tmn doctor` warns you when you need it.
- **Email:** none until you send real mail. In development every mail is printed in the log.

You can change every choice later. `tmn add` and `tmn remove` change the app's files, and your modules stay the same.

## Related

- [What are you building?](/guides/start)
- [Install the `tmn` command](/guides/installation)
- [The `tmn` command line](/guides/cli)
- [Plugins](/guides/plugins)
