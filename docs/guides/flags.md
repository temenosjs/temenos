# Feature flags

A flag lets you ship code switched off and turn it on later, for everyone or for a share of people,
without a deploy. Start with environment variables, and add [PostHog or LaunchDarkly](#change-flags-from-a-dashboard)
when you want to change flags from a dashboard.

## Declare and use

```ts
// src/modules/fines/fine.schema.ts
import { defineFlag } from 'temenos'

export const newFineRules = defineFlag('new-fine-rules', { default: false })
export const maxLoans = defineFlag('max-loans', { default: 5 })
```

```ts
import { flags } from 'temenos'

if (await flags.enabled(newFineRules)) return newFines.calculate(loan)
const limit = await flags.value(maxLoans)
```

The default's type is the flag's type: `false` makes an on/off flag, a number or a string makes a
value. `flags.enabled` and `flags.value` take an optional context
(`{ userId, tenantId, attributes }`); `userId` and `tenantId` are taken from the request when you
leave them out, so they work in services and jobs too.

An unknown flag, a provider that fails, or a value of the wrong type gives the **declared default**
(and a warning in the log, once). A flag service being down never breaks a request.

## Where values come from

With no plugin, from the environment:

| `FLAG_NEW_FINE_RULES=` | Meaning |
|---|---|
| `true`, `on`, `1` | On for everyone |
| `false`, `off`, `0` | Off for everyone |
| `25%` | On for that share of users, chosen by a stable hash of the user id (the same person stays in as the share grows). Nobody logged in: off |
| anything else | The value of a string or number flag |
| not set | The declared default |

The name is the flag name in capitals with `-` and `.` as `_`, after `FLAG_`. Values are read at each
call, but a change means changing the environment of every instance. To change flags from a dashboard,
add a flag service.

## Change flags from a dashboard

[PostHog](https://posthog.com) and [LaunchDarkly](https://launchdarkly.com) both let you switch a flag,
raise a rollout and target people without touching the server. One plugin connects either; the code that
declares and reads flags stays as it is.

| | PostHog | LaunchDarkly |
|---|---|---|
| Add it | `bunx tmn add posthog` | `bunx tmn add launchdarkly` |
| A change arrives | within 30 seconds (`refreshSeconds`) | when you save it (streamed) |
| A request per flag | no with a secret key; without one, one request per person every 30 seconds | no |
| Key of `new-fine-rules` | `new-fine-rules` | `new-fine-rules` |
| Key of `catalog.theme` | `catalog_theme` (`.` becomes `_`) | `catalog.theme` |
| A tenant is | a group of type `tenant` | a context of kind `tenant` |

An app has one flag service. While its key is empty (your laptop, CI), flags are read from the `FLAG_`
variables above, so nobody needs an account to run the app. In production that logs a warning.

### PostHog

1. Add the plugin:

   ```bash
   bunx tmn add posthog
   ```

   ```ts include=snippets/flags/posthog.ts#app
   ```

2. Put the project token in the production environment. In PostHog's project settings, also make a
   **project secret API key** with the *Local feature flag evaluation* preset:

   ```bash
   POSTHOG_PROJECT_TOKEN=phc_...
   POSTHOG_SECRET_KEY=phs_...  # optional, recommended
   POSTHOG_HOST=https://us.i.posthog.com  # or eu.i.posthog.com
   ```

   With the secret key, the flag definitions are loaded at the start and flags are worked out in your
   process. Without it, PostHog is asked for all flags of a person at once and the answer is kept for
   `refreshSeconds`.

3. Create a feature flag in PostHog whose key is the flag's name, `new-fine-rules`, and choose who gets it.

For a **number or text** flag (`max-loans`), give the flag a payload (`8`), or variants whose keys are the
values (`5`, `8`). A number flag reads the payload first, a text flag the variant first. People outside
the rollout get the declared default.

::: warning Turn a flag off with 0%, not by disabling it
Without the secret key, PostHog leaves a disabled flag out of its answer, so it looks like a flag that
does not exist and the declared default applies. For a flag whose default is `true`, set the rollout to
0% instead. With the secret key, a disabled flag is off.
:::

Options: `projectToken`, `host`, `tenantGroup` (default `'tenant'`: set it to the group type you already
use, such as `'company'`), `refreshSeconds` (30), `sendEvents` (`true`), `startTimeoutSeconds` (5).

### LaunchDarkly

1. Add the plugin:

   ```bash
   bunx tmn add launchdarkly
   ```

   ```ts include=snippets/flags/launchdarkly.ts#app
   ```

2. Put the SDK key of the environment (LaunchDarkly's **SDK keys** page, under Settings) in the production
   environment:

   ```bash
   LAUNCHDARKLY_SDK_KEY=sdk-...
   ```

3. Create a flag whose key is the flag's name, with variations of the same type as its default: boolean
   for `new-fine-rules`, number for `max-loans`. Turn it on.

Options: `sdkKey`, `region` (`'us'`, `'eu'` or `'federal'`), `relayUrl` (your Relay Proxy), `tenantKind`
(default `'tenant'`), `sendEvents` (`true`), `startTimeoutSeconds` (5).

### Who a rule can target

The logged-in user's id and the tenant are sent on their own. To target anything else, such as a plan
or a country, pass it as `attributes`:

```ts include=snippets/flags/fines.ts#attributes
```

- A rule can read an attribute on the user (a PostHog person property, a LaunchDarkly user attribute) or
  on the tenant (a group property, a `tenant` context attribute).
- **Attributes leave your server.** Send what rules need, not names or email addresses.
- To turn a feature on for one customer first, target the tenant: the group key or context key is the
  tenant id.
- With nobody logged in, everyone counts as one person: a flag at 100% is on and at 0% off, but a rollout
  in between is on for all of them or none. Pass your own id for visitors: `{ userId: visitorId }`.

### Experiments

Both plugins report which user got which value, which A/B tests and flag usage pages need. PostHog gets a
`$feature_flag_called` event, once per user and value. Turn it off with `sendEvents: false`. PostHog
gets no event about people who are not logged in.

### When the service is down

- The app starts anyway, after at most `startTimeoutSeconds`, with a warning.
- Running apps keep the last values they received. For a person PostHog was never asked about, the
  declared default is used, and PostHog is left alone for 10 seconds so requests do not queue behind it.
- [`/ready`](./operations.md) does not check the flag service: the app works without it.

So choose defaults you would be happy to run on for an hour.

## Testing

`memoryFlags` replaces any provider, so tests never reach a flag service:

```ts include=snippets/flags/flags.test.ts#test
```

A value can be a function of the context: `memoryFlags({ 'new-fine-rules': (c) => c.userId === 'ada' })`.
Remove a flag and its old branch once it is fully rolled out.

## Another flag service

Write a plugin that provides `Flags`: one method, `evaluate(name, context, fallback)`, that returns the
value or `undefined` for a flag it does not know. `flagsContract` from `temenos/testing/contracts` checks
it. See [Write a plugin](./plugins.md).
