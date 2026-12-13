# Feature flags

A flag lets you ship code switched off and turn it on later, for everyone or for a share of people,
without a deploy.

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
call. A plugin that provides the `Flags` contract (a hosted flag service) replaces the environment.

## Testing

```ts
import { Flags } from 'temenos'
import { memoryFlags, testApp } from 'temenos/testing'

const t = await testApp(app, { overrides: [[Flags, memoryFlags({ 'new-fine-rules': true })]] })
```

A value can be a function of the context: `memoryFlags({ 'new-fine-rules': (c) => c.userId === 'ada' })`.
Remove a flag and its old branch once it is fully rolled out.
