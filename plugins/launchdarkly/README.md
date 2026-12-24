# @temenosjs/launchdarkly

Lets you switch features on and off from [LaunchDarkly](https://launchdarkly.com), without a deploy: for everyone, for one customer, or for a share of people. Your code asks [`flags`](https://temenosjs.github.io/temenos/guides/flags); this plugin keeps LaunchDarkly's rules in the app through its official SDK, so a change arrives when you save it and asking a flag costs no request.

## Install

```bash
bunx temenos add launchdarkly
```

This adds the package, writes `.use(launchdarkly())` in `src/app.ts` and lists the variables in `.env.example`.

Nobody needs an account to run the app: while the key is empty, as on a laptop, flags are read from variables such as `FLAG_NEW_FINE_RULES=true`.

## Set it up

1. In LaunchDarkly, open **SDK keys** under the settings and copy the SDK key of the environment. Each environment has its own.
2. Put it in your host's settings for production:

   ```bash
   LAUNCHDARKLY_SDK_KEY=sdk-...
   ```

3. Create a flag whose key is the name in your code, `new-fine-rules`. Its variations have the type of your default: boolean for on and off, number for `max-loans`. Turn it on.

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
import { launchdarkly } from '@temenosjs/launchdarkly'
import { createApp } from 'temenos'
import { fineRoutes } from './fines'

export const app = createApp()
  .use(launchdarkly()) // LAUNCHDARKLY_SDK_KEY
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

Attributes leave your server: everything you pass, with the user's id and the tenant's id, is sent to LaunchDarkly as it is, and is stored there with the events the SDK sends about each evaluation. Send what a rule needs, and no names, email addresses or client addresses. The plugin has no list of attributes to keep private. The LaunchDarkly SDK does have one (`privateAttributes` and `allAttributesPrivate`, which keep attributes out of its events), but the plugin sets up the SDK itself and does not pass it on; `sendEvents: false` is the switch it offers, and it stops all events.

### Target one customer

The person is a `user` context and the tenant a `tenant` context. To give a feature to one customer first, add a rule on the `tenant` kind with the tenant's id as key.

## Options

| Option | Default | What it does |
|---|---|---|
| `sdkKey` | `LAUNCHDARKLY_SDK_KEY` | The SDK key |
| `region` | `'us'` | Where your account is: `'us'`, `'eu'` or `'federal'` |
| `relayUrl` | none | The address of your own Relay Proxy |
| `tenantKind` | `'tenant'` | The context kind a tenant is, such as the `'organization'` you already use |
| `sendEvents` | `true` | Reports who got which value, which experiments need |
| `startTimeoutSeconds` | `5` | How long the start may wait for LaunchDarkly |

## Environment variables

| Variable | What it is |
|---|---|
| `LAUNCHDARKLY_SDK_KEY` | The SDK key. Empty: flags come from `FLAG_` variables |

## When it fails

A flag never breaks a request. When LaunchDarkly cannot be reached:

- A running app keeps the last rules it received, and after that the default you declared.
- An app that starts waits at most `startTimeoutSeconds`, logs a warning and goes on.

So choose defaults you would be happy to run on for an hour. `/ready` does not look at LaunchDarkly.

| What you see | Why | Fix |
|---|---|---|
| Always the default | The key differs from the flag's name, or the flag is off there | Compare them letter by letter |
| A warning that flags are read from `FLAG_` variables | The key is empty | Set it where the app runs |
| A warning about the type | The value there is not of the type you declared | Use the same type: on/off, number or text |

## Testing

`memoryFlags` answers in place of LaunchDarkly:

```ts
it('charges by the new rules once the flag is on', async () => {
  const t = testApp(app, { overrides: [[Flags, memoryFlags({ 'new-fine-rules': true })]] })
  expect((await t.as('asha').fines.rules.get()).data).toEqual({ rules: 'new' })
  await t.stop()
})
```

See the [feature flags guide](https://temenosjs.github.io/temenos/guides/flags) for rollouts, experiments and removing old flags.
