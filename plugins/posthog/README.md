# @temenosjs/posthog

Lets you switch features on and off from [PostHog](https://posthog.com), without a deploy: for everyone, for one customer, or for a share of people. Your code asks [`flags`](https://temenosjs.github.io/temenos/guides/flags); this plugin gets the answer from PostHog, through its official SDK.

## Install

```bash
bunx temenos add posthog
```

This adds the package, writes `.use(posthog())` in `src/app.ts` and lists the variables in `.env.example`.

Nobody needs an account to run the app: while the key is empty, as on a laptop, flags are read from variables such as `FLAG_NEW_FINE_RULES=true`.

## Set it up

1. In PostHog, open the project's settings and copy the **project token**.
2. On the same settings, make a **project secret API key** with the preset "Local feature flag evaluation". It is optional and worth it: the app then works flags out by itself, without a request for each person.
3. Put them in your host's settings for production:

   ```bash
   POSTHOG_PROJECT_TOKEN=phc_...
   POSTHOG_SECRET_KEY=phs_...
   POSTHOG_HOST=https://us.i.posthog.com   # or https://eu.i.posthog.com
   ```

4. Create a feature flag whose key is the name in your code, `new-fine-rules`. A `.` in a name becomes `_`.

## Usage

Declare each flag once, with the value to use when nobody says otherwise:

```ts
// src/modules/fines/fines.schema.ts
export const newFineRules = defineFlag('new-fine-rules', { default: false })
export const maxLoans = defineFlag('max-loans', { default: 5 })
```

Add the plugin:

```ts
// src/app.ts
import { posthog } from '@temenosjs/posthog'
import { createApp } from 'temenos'
import { fineRoutes } from './fines'

export const app = createApp()
  .use(posthog()) // POSTHOG_PROJECT_TOKEN, POSTHOG_SECRET_KEY, POSTHOG_HOST
  .use(fineRoutes)
```

Ask for the flag in a route, a service or a job:

```ts
// src/modules/fines/fines.service.ts
export const fineService = {
  async calculate(daysLate: number) {
    if (await flags.enabled(newFineRules)) return newRules(daysLate)
    return oldRules(daysLate)
  },
}
```

The person and the [tenant](https://temenosjs.github.io/temenos/guides/multi-tenancy) come from the request. To let rules look at something else, such as a plan or a country, pass it:

```ts
const limit = await flags.value(maxLoans, {
  attributes: { plan: library.plan, country: library.country },
})
```

Attributes leave your server: everything you pass is sent to PostHog as it is (as the person's properties), with the user's id and the tenant's id, on each evaluation. Send what a rule needs, and no names, email addresses or client addresses. Neither the plugin nor the PostHog SDK it uses has a setting that keeps single attributes private, so what must not leave must not be passed.

### Numbers and texts

For a flag like `max-loans`, give the flag a payload (`8`), or variants whose keys are the values. People outside the rollout get your default.

To switch off a flag whose default is `true`, set its rollout to 0% and leave it enabled. Without the secret key, PostHog does not mention a disabled flag, so the default would apply.

## Options

| Option | Default | What it does |
|---|---|---|
| `projectToken` | `POSTHOG_PROJECT_TOKEN` | The project's token |
| `host` | `POSTHOG_HOST` | The address of PostHog |
| `tenantGroup` | `'tenant'` | The group type a tenant is, such as the `'company'` you already use |
| `refreshSeconds` | `30` | How soon a change in PostHog reaches the app. With `POSTHOG_SECRET_KEY`, at least 5: newer versions of `posthog-node` do not ask more often |
| `sendEvents` | `true` | Reports who got which value, which experiments need |
| `startTimeoutSeconds` | `5` | How long the start may wait for PostHog |

## Environment variables

| Variable | What it is |
|---|---|
| `POSTHOG_PROJECT_TOKEN` | The project's token. Empty: flags come from `FLAG_` variables |
| `POSTHOG_SECRET_KEY` | The secret key for working flags out in the app. Optional |
| `POSTHOG_HOST` | Default `https://us.i.posthog.com` |

## When it fails

A flag never breaks a request. When PostHog cannot be reached:

- A running app keeps the last answer it had for a person, and after that the default you declared.
- An app that starts waits at most `startTimeoutSeconds`, logs a warning and goes on.

So choose defaults you would be happy to run on for an hour. `/ready` does not look at PostHog.

| What you see | Why | Fix |
|---|---|---|
| Always the default | The key differs from the flag's name, or the flag is off there | Compare them letter by letter |
| A warning that flags are read from `FLAG_` variables | The key is empty | Set it where the app runs |
| A warning about the type | The value there is not of the type you declared | Use the same type: on/off, number or text |

## Testing

`memoryFlags` answers in place of PostHog:

```ts
it('charges by the new rules once the flag is on', async () => {
  const t = testApp(app, { overrides: [[Flags, memoryFlags({ 'new-fine-rules': true })]] })
  expect((await t.as('asha').fines.rules.get()).data).toEqual({ rules: 'new' })
  await t.stop()
})
```

See the [feature flags guide](https://temenosjs.github.io/temenos/guides/flags) for rollouts, experiments and removing old flags.
