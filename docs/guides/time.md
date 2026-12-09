# Work with dates in your timezone

Store moments in time as UTC (a `Date` or `timestamptz`). Show and group them in the business
timezone you set once in `createApp({ timezone })`. `temenos/time` does that conversion for you, so
a loan due at 02:00 in Kolkata is on the right day even though the server runs in UTC.

## Quick start

```ts include=snippets/time/loans.ts#app
```

## What is available

| Function | Returns |
|---|---|
| `localDay(date)` | `'YYYY-MM-DD'` of the moment in the app timezone |
| `localHour(date)` | hour of day, `0` to `23` |
| `formatLocal(date, pattern?)` | text; pattern tokens `YYYY MM DD HH mm ss`, default `'YYYY-MM-DD HH:mm'` |
| `addMinutes(date, n)` | a new `Date`, `n` minutes later (earlier if negative) |
| `hoursUntil(date, from?)` | hours from `from` (default now) to `date`; negative when past |
| `hoursBefore(date, n)` | a new `Date`, `n` hours earlier (for reminders) |
| `isOnTheHour(date)` | `true` when the local clock shows exactly `HH:00:00` |

Every function takes a `Date`, a millisecond timestamp or an ISO string. Functions that read the
clock accept a last argument `{ timezone }` to use another zone, for example in a script or a test.

## Which timezone is used

1. `{ timezone }` passed to the call, if any.
2. The `timezone` of the app handling the current request or job.
3. `UTC` when there is no app (a plain script).

Two apps in one process each use their own timezone. An unknown timezone in `createApp` fails at
startup; in a call it throws an error that names the fix.

## Common errors

| Symptom | Cause | Fix |
|---|---|---|
| Day is one off near midnight | Used `date.toISOString().slice(0, 10)` (UTC) | Use `localDay(date)` |
| `is not a valid date` | Passed an unparseable string | Pass a `Date`, a timestamp or an ISO string |
| `is not a known timezone` | Typo in `{ timezone }` | Use an IANA name such as `'Asia/Kolkata'` |

## Related

- Application setup (`timezone` option)
- Scheduled jobs (cron uses the same timezone)
