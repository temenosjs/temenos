# Create your app

`createApp()` returns the Elysia app your whole API hangs from. It is a normal Elysia instance,
so you mount modules and plugins with `.use()` and export its type for typed clients.

## Quick start

```ts include=snippets/create-app/app.ts#app
```

Every request gets a request id (see "Read the current user anywhere"), and the response carries
it in the `x-request-id` header.

## Options

| Option | Meaning | Default |
|---|---|---|
| `timezone` | IANA timezone of your business, used by `temenos/time` and cron schedules | `'UTC'` |
| `docs.title`, `docs.version` | Title and version of the API reference | none |
| `docs.path` | Where the API reference is served | `'/docs'` |
| `docs.enabled` | Turn the API reference on or off | on, except when `NODE_ENV` is `production` |
| `service.name` | The app's name in a system of services ([microservices](./microservices.md)) | `SERVICE_NAME`, else none |

Options are checked when the app is created: a wrong timezone or docs path stops startup with a
message that says what to use instead.

## Common errors

| Message | Cause | Fix |
|---|---|---|
| `'Mars/Olympus' is not a known timezone` | Misspelled or non-IANA timezone | Use a name like `'Asia/Kolkata'` or `'UTC'` |
| `the path must start with '/'` | `docs.path` is `'docs'` or `'/docs/'` | Write it as `'/docs'` |

## Related

- Read the current user anywhere
- Errors and the `requestId` field in error bodies
