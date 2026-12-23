# {{title}}

A plugin for [Temenos JS](https://github.com): `{{name}}`.

## Use

```ts
import { createApp } from 'temenos'
import { {{camel}} } from 'temenos-plugin-{{name}}'

export const app = createApp().use({{camel}}({ prefix: '/{{name}}' }))
```

It adds `GET <prefix>/status` and the command `tmn {{name}} status`.

## Develop

| | |
|---|---|
| `bun test` | run the tests |
| `bun run typecheck` | check the types |
| `bun run check` | `tmn plugin check`: is this a well-formed Temenos JS plugin? |
| `bun run build` | build `dist/` for publishing |

Where things are: `src/index.ts` is the `definePlugin` call; `src/{{name}}.schema.ts`, `.service.ts` and `.routes.ts`
hold the schemas, the logic and the routes, and `src/{{name}}.test.ts` the tests.
