# @temenosjs/react-email

## 1.1.2

### Patch Changes

- d2942b7: Security fixes and hardening from the second audit (ADR-201). Every app should update.
  
  **Fixes**
  
  - **Routing:** the route is chosen from the path of the request address on plain HTTP and on TLS; a request with a missing, empty or malformed `Host` answers `400 INVALID_HOST`.
  - **Storage:** keys with `.` or `..` parts, a leading slash, a backslash or control characters are refused (`400 INVALID_STORAGE_KEY`) in core and in the Azure, S3 and GCS plugins.
  - **Tenants:** `resource()` filters by tenant on every database, not only with row-level security. A job's tenant can no longer be set through its payload. A realtime room outside a tenant never equals a tenant's room. `audit.list({ allTenants })` takes only `true`.
  - **Requests:** hooks that return a promise are awaited; an `.all()` route no longer lends `public` or other options to a route with its own method; `x-timeout-ms` counts only between services; `transaction()` does not start for a request nobody waits for; the timeout answer carries the usual headers.
  - **Auth:** Better Auth login limits follow the account each route reads and cover more routes; dashboard operators cannot change users who outrank them; an API key with an unreadable expiry is expired; a JWT needs a finite `exp`.
  - **Logs and traces:** values of failed queries stay out of logs, trackers and spans in more cases; more credential names are hidden, and passwords inside addresses.
  - **Outgoing calls:** `http` follows a redirect to another origin without your headers and never with a body. A client made with `http.create({ baseUrl })` refuses a path that leaves its base address (`//host`, `..`), and a full address of another origin is called without the client's own headers.
  - **`tmn`:** `--version`, `--help` and `tmn new` load no project code; a global `tmn` hands over only to the project's own `temenos`; skills from packages outside `@temenosjs/` ask first in more cases.
  - **Generated files:** images no longer hold other services, `.npmrc`, keys or dumps; production Compose gives each service its own database role and passwords for Redis and the broker; Kubernetes gets default-deny NetworkPolicies.
  
  **New**
  
  - `realtime.disconnect({ userId, tenantId? })` ends a user's sockets and streams on every instance. Sockets and streams close when their login expires (`AuthSession.expiresAt`).
  - `@temenosjs/drizzle`: `resource(table, { shared: true })` and `tenant.sharedSchemas`.
  - `@temenosjs/opentelemetry`: `trustIncomingTrace`.
  
  **You may need to change something**
  
  - **Schema per tenant:** `public` is no longer searched after the tenant's schema. For tables every tenant shares, add `tenant: { schema, sharedSchemas: ['public'] }` (the earlier behaviour) or move them to their own schema.
  - **`resource()` on a table with a tenant column and a request with no tenant** now sees no rows; use `shared: true` for a table every tenant shares.
  - **With `SERVICE_SECRET`:** jobs carry a signed tenant and saga replies must be signed. During a rolling upgrade set `JOBS_UNSIGNED_TENANT_UNTIL` and `SAGAS_UNSIGNED_REPLIES_UNTIL` to a time shortly after the deploy, and upgrade workers first.
  - **In production:** a named service does not start without a strong `SERVICE_SECRET`; `oauth()` does not start without `APP_URL` or `baseUrl`; an ops token under 8 characters is refused.
  - **Realtime:** rooms outside a tenant use a new key, so old and new instances do not share them during a rolling deploy. The 101st socket of one user on an instance is refused.
  - **Mail:** several recipients go in an array, not in one comma-separated string.
  - **Tracing:** a `traceparent` from outside is not continued unless `trustIncomingTrace: true`.
  - **Generated production Compose** needs a database password per service, `REDIS_PASSWORD` and the broker password; run `init.sh` once on an existing stack (see the CLI guide). `.dockerignore` now leaves out `*.pem`, `*.key` and similar files: add a `!path` line for one the app needs.
  - **Logs:** a text longer than 16,384 characters is cut in the log.
  - **Raw `format: 'uri'`, `'email'` and similar** refuse very long values (8,192 characters; `email` 320).
- Updated dependencies [375edab]
- Updated dependencies [a533176]
- Updated dependencies [7f5e056]
- Updated dependencies [1b7fd0b]
- Updated dependencies [d2942b7]
- Updated dependencies [b450947]
  - temenos@1.16.0

## 1.1.1

### Patch Changes

- 2b4d54d: A `transaction()` three levels deep no longer waits forever on Prisma, Kysely and MongoDB, and neither does a `transaction()` in a test with `database: 'rollback'` there. Those databases have no nested transactions of their own, so the plugins give the inner one the outer one's handle, and Temenos took the two for the same and let it wait for itself.
  
  Every plugin's README now says how to use the plugin: what `tmn add` writes, how to get the credentials, a whole example, every option and environment variable, what happens when the service is down, and how to test. The code in them is tested.
- f8034bb: The framework is called Temenos JS now, in the docs, READMEs, `llms.txt`, the AI kit and the messages of `tmn` (ADR-193). Packages, commands, imports, and the names of alerts, metrics and message headers stay the same, so there is nothing to change in an app.
- Updated dependencies [f761e0f]
- Updated dependencies [f761e0f]
- Updated dependencies [6c24363]
- Updated dependencies [6789286]
- Updated dependencies [f21791f]
- Updated dependencies [558bff4]
- Updated dependencies [11c46f8]
- Updated dependencies [2b4d54d]
- Updated dependencies [709dd55]
- Updated dependencies [af9560a]
- Updated dependencies [aebe1da]
- Updated dependencies [4ec68c5]
- Updated dependencies [f8034bb]
- Updated dependencies [75fc54a]
  - temenos@1.15.0

## 1.1.0

### Minor Changes

- 203c930: React Email as a plugin (ADR-150). `tmn add react-email` sets an app up for React Email 6 templates (`react-email`, `react`, `react-dom`, JSX in `tsconfig.json`) and adds the development tool `@temenosjs/react-email`: `tmn dev` serves a preview of every `mailTemplate()` in `src/**/*.mail.tsx` (desktop, mobile, plain text and HTML, props from the schema's `examples` and editable, refreshed on save), and `tmn mail` lists templates or prints one rendered. New `renderMail(template, props)` in `temenos` renders a template exactly as `mail.send` does, for previews and tests.

### Patch Changes

- Updated dependencies [a7a4d80]
- Updated dependencies [2e9c29e]
- Updated dependencies [52644b4]
- Updated dependencies [203c930]
- Updated dependencies [f65cf5a]
- Updated dependencies [248351b]
  - temenos@1.12.0
